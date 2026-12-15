import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// E2E critical path (architecture backlog item 7 — «E2E مسیر بحرانی
// login→بیمار→ویزیت→بکاپ→restore»، تک-فایل سبک). ONE flowing happy-path story
// over real HTTP against boot()'s in-process server, in business order:
//
//   login → Persian patient intake → visit with structured vitals (036) →
//   numeric lab results on two different dates (033/038) → trend series →
//   patient file upload → full encrypted export (DCENC1) → chunked upload →
//   preview → RESTORE → the Phase-2 restore contract verified on the live
//   clinic (rows, vitals, trend, append-only activity_log, upload swap).
//
// This file is deliberately the LIGHT critical-path pass. It does NOT cover
// the adversarial/denial surface — write-scope denials, encounter identity
// (OD-S11-02), clinical:edit ≠ enough, role gates, tampered envelopes,
// generic-500 shape, boot-log secret hygiene — that deep scenario is
// e2e-s16.test.js's job, and the worker contract itself (idempotent double
// restore, concurrency mid-restore, worker timeouts/failures, legacy v1
// path, applyV2Restore unit rules) is pinned in restore-worker.test.js.
//
// Cast — what the permission model actually allows (read from the routes):
// the DOCTOR performs every clinical step: POST /api/patients and
// POST /api/encounters need only patients:edit (creation is the scope
// exception; the author then gains the relation via patientScope.js sources
// 3/4), results need clinical:edit + in-scope (owner/author passes), trends
// need patients:view + scope. The ADMIN does ONLY the backup chapter:
// backup.js wraps export/upload/preview/restore in requireAdmin (role
// 'admin' ONLY) — and admin holds no clinical grant and no patient
// relation, so the cast stays exactly two people.
//
// UPLOAD-ROOTS NOTE (same as restore-worker.test.js): a successful restore
// wipes the REAL upload roots (uploads/avatars + uploads/patient-files —
// hardcoded as FILE_ROOTS in backupRestoreApply.js) and swaps in the ones
// staged from the archive. before() therefore snapshots both roots and
// after() puts them back exactly, even on mid-run failure.

const BACKUP_KEY = crypto.randomBytes(32).toString('hex');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
// Same resolution as src/utils/dataDir.js: the sandboxed runner
// (scripts/run-tests.mjs) redirects the writable data root per run.
const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(backendDir, 'data');
const avatarsDir = path.join(dataDir, 'uploads', 'avatars');
const patientFilesDir = path.join(dataDir, 'uploads', 'patient-files');

const PATIENT_NAME = 'بیمار مسیر بحرانی';
const COMPLAINT = 'درد دندان هنگام جویدن';
const VISIT_NOTE = 'شرح حال ویزیت مسیر بحرانی';
const VITALS = { bpSys: 118, bpDia: 76, hr: 72, rr: 16, temp: 36.8, spo2: 98, note: 'پایدار' };
const LAB_TITLE = 'قند خون ناشتا'; // canonical analyte (038) — one trend line
const FILE_NAME = 'پانورامیک مسیر بحرانی';

// The trend's date axis is lab_results.received_at — a server-side audit
// stamp (DEFAULT datetime('now')), deliberately NOT settable through the
// API. To have two results on two DIFFERENT dates (a real trend), the first
// result's stamp is backdated one week directly in the test DB right after
// the HTTP recording — the same setup-only direct-DB pattern e2e-s16 uses
// for its inventory row.
const EARLIER_DATE = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
const EARLIER_STAMP = `${EARLIER_DATE} 09:15:00`;

// A real 1×1 PNG (magic bytes 89 50 4E 47) — the multipart upload path must
// accept it and the restore must swap the exact bytes back in.
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

// Hand-rolled multipart body (helper shape shared by e2e-s16).
function multipartBody(fields, file) {
  const boundary = `----crit${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
  chunks.push(file.data);
  chunks.push(Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}

// Read a JSON body exactly once — an eagerly-awaited assert message would
// consume the body before .json() runs (the s14 pitfall, same as e2e-s16).
async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return { raw: await res.text().catch(() => '') };
  }
}

let t;
let doc, adm;
let cDoc, cAdm;
let preserved; // OS-temp snapshot of the upload roots before any restore ran

// Story state, filled in by the tests in order (node:test runs a file's
// top-level tests serially — the shared state IS the story).
let pid, encId, resultA, resultB, fileRelPath, fileAbs;
let patientsAtExport, activityBeforeRestore;
let trendPointsBefore;

before(async () => {
  // Upload-roots preserve (see header): snapshot both roots before boot so
  // the restore's swap can never eat anything that was there before us.
  preserved = fs.mkdtempSync(path.join(os.tmpdir(), 'e2ecrit-preserve-'));
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(preserved, `${i}-${name}`));
    }
  }

  t = await boot({ backupEncryptionKey: BACKUP_KEY });
  doc = t.makeUser(`critdoc_${crypto.randomBytes(3).toString('hex')}`, 'doctor');
  adm = t.makeUser(`critadm_${crypto.randomBytes(3).toString('hex')}`, 'admin');
  cDoc = t.client();
  cAdm = t.client();
});

after(async () => {
  await t.stop();
  // Put the upload roots back exactly as they were, even on mid-run failure
  // (the successful restore replaced their contents with the archive's).
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(preserved)) {
      if (name.startsWith(`${i}-`)) fs.copyFileSync(path.join(preserved, name), path.join(dir, name.slice(2)));
    }
  }
  fs.rmSync(preserved, { recursive: true, force: true });
});

// --- ۱) ورود ---------------------------------------------------------------------
test('ورود: پزشک و مدیر با رمز خود وارد می‌شوند (۲۰۰)', async () => {
  assert.equal((await cDoc.login(doc.username, doc.password)).status, 200, 'doctor login');
  assert.equal((await cAdm.login(adm.username, adm.password)).status, 200, 'admin login');
});

// --- ۲) بیمار --------------------------------------------------------------------
test('بیمار: ثبت بیمار با نام فارسی از طریق API (۲۰۱) و خواندن همان نام', async () => {
  const created = await cDoc.api('POST', '/api/patients', { name: PATIENT_NAME, phone: '09121234567', sex: 'زن' });
  const body = await jsonOf(created);
  assert.equal(created.status, 201, `patient intake: ${JSON.stringify(body)}`);
  pid = body.id;
  assert.ok(Number.isInteger(pid) && pid > 0, 'a real patient id');
  assert.equal(body.name, PATIENT_NAME, 'the Persian name round-trips byte-identical');
});

// --- ۳) ویزیت + علائم حیاتی --------------------------------------------------------
test('ویزیت: ثبت ویزیت با شرح حال و علائم حیاتی ساختاریافته (۰۳۶) — اعداد عدد می‌مانند', async () => {
  const enc = await cDoc.api('POST', '/api/encounters', {
    patientId: pid,
    chiefComplaint: COMPLAINT,
    clinicalNote: VISIT_NOTE,
    status: 'completed',
    vitals: VITALS,
  });
  const body = await jsonOf(enc);
  assert.equal(enc.status, 201, `encounter with vitals: ${JSON.stringify(body)}`);
  encId = body.id;
  assert.equal(body.patientId, pid);
  assert.equal(body.clinicalNote, VISIT_NOTE);
  assert.deepEqual(body.vitals, VITALS, 'vitals echo back exactly as recorded');

  // The author is now in the patient's scope (source 4) — every later
  // clinical write in this story runs through that relation.
  const row = t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId);
  assert.deepEqual(JSON.parse(row.vitals), VITALS, 'stored as the same JSON object');
});

// --- ۴) آزمایش عددی + روند --------------------------------------------------------
test('آزمایش عددی: دو نتیجه در دو تاریخ مختلف → سری روند هر دو نقطه را با محور تاریخ می‌دهد', async () => {
  // First chapter, one week ago (orderedDate is a real API field).
  const reqA = await cDoc.api('POST', '/api/lab-followup/requests', {
    patientId: pid,
    title: LAB_TITLE,
    category: 'lab',
    orderedDate: EARLIER_DATE,
  });
  const reqABody = await jsonOf(reqA);
  assert.equal(reqA.status, 201, `request A: ${JSON.stringify(reqABody)}`);
  assert.equal(reqABody.ownerId, doc.id, 'the creator owns the request (scope source 3)');
  assert.equal(reqABody.status, 'ordered');

  const resA = await cDoc.api('POST', `/api/lab-followup/requests/${reqABody.id}/results`, {
    valueText: 'FBS 92',
    valueNum: 92,
    unit: 'mg/dL',
    refLow: 70,
    refHigh: 100,
  });
  const resABody = await jsonOf(resA);
  assert.equal(resA.status, 201, `result A: ${JSON.stringify(resABody)}`);
  assert.equal(resABody.valueNum, 92, 'numbers stay numbers');
  resultA = resABody.id;
  // received_at is a server audit stamp with no API setter — backdate it so
  // the two points sit on two different dates (see comment at EARLIER_STAMP).
  t.db.prepare('UPDATE lab_results SET received_at = ? WHERE id = ?').run(EARLIER_STAMP, resultA);

  // Second chapter, today.
  const reqB = await cDoc.api('POST', '/api/lab-followup/requests', { patientId: pid, title: LAB_TITLE, category: 'lab' });
  const reqBBody = await jsonOf(reqB);
  assert.equal(reqB.status, 201, `request B: ${JSON.stringify(reqBBody)}`);
  const resB = await cDoc.api('POST', `/api/lab-followup/requests/${reqBBody.id}/results`, {
    valueText: 'FBS 112',
    valueNum: 112,
    unit: 'mg/dL',
    refLow: 70,
    refHigh: 100,
  });
  const resBBody = await jsonOf(resB);
  assert.equal(resB.status, 201, `result B: ${JSON.stringify(resBBody)}`);
  resultB = resBBody.id;

  const trendRes = await cDoc.api('GET', `/api/lab-followup/trends?patientId=${pid}`);
  const trendBody = await jsonOf(trendRes);
  assert.equal(trendRes.status, 200, `trends: ${JSON.stringify(trendBody)}`);
  const glucose = trendBody.trends.find((x) => x.title === LAB_TITLE);
  assert.ok(glucose, 'both same-titled requests merged into ONE trend line');
  assert.equal(glucose.unit, 'mg/dL');
  assert.equal(glucose.min, 92);
  assert.equal(glucose.max, 112);
  assert.equal(glucose.points.length, 2, 'the series carries BOTH points');
  assert.deepEqual(
    glucose.points.map((p) => p.valueNum),
    [92, 112],
    'points ascend by received_at'
  );
  assert.equal(glucose.points[0].date, EARLIER_DATE, 'the backdated point keeps its date');
  assert.notEqual(glucose.points[1].date, glucose.points[0].date, 'the two points sit on different dates');
  assert.equal(glucose.points[0].resultId, resultA);
  assert.equal(glucose.points[1].resultId, resultB);
  trendPointsBefore = glucose.points;
});

// --- ۵) فایل بیمار (پیش از بکاپ تا سواپ آپلود واقعاً امتحان شود) -------------------
test('فایل: بارگذاری PNG واقعی برای بیمار پیش از خروجی — بایت‌ها روی دیسک اند', async () => {
  const { body, headers } = multipartBody(
    { fileType: 'رادیوگرافی', name: FILE_NAME },
    { filename: 'crit.png', mime: 'image/png', data: PNG_BYTES }
  );
  const up = await cDoc.api('POST', `/api/patients/${pid}/files`, body, { headers });
  const upBody = await jsonOf(up);
  assert.equal(up.status, 201, `file upload: ${JSON.stringify(upBody)}`);
  assert.ok(Array.isArray(upBody) && upBody.some((f) => f.name === FILE_NAME), 'listed in the response');

  const row = t.db.prepare('SELECT file_path FROM patient_files WHERE patient_id = ? AND name = ?').get(pid, FILE_NAME);
  assert.ok(row?.file_path, 'a server-generated stored path');
  fileRelPath = row.file_path;
  fileAbs = path.join(patientFilesDir, fileRelPath);
  assert.ok(fileAbs === patientFilesDir || fileAbs.startsWith(patientFilesDir + path.sep), 'inside the clinical-files root');
  assert.ok(fs.existsSync(fileAbs) && fs.readFileSync(fileAbs).equals(PNG_BYTES), 'byte-identical payload on disk');
});

// --- ۶) بکاپ کامل رمزنگاری‌شده: خروجی → آپلود دوده‌ای → پیش‌نمایش → بازگردانی ---------
test('بکاپ/بازگردانی: خروجی DCENC1 → آپلود دوده‌ای → پیش‌نمایش → بازگردانی با قرارداد فاز ۲', async () => {
  patientsAtExport = t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  assert.ok(patientsAtExport >= 1);

  const exported = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exported.status, 200, `export: ${exported.status}`);
  const archive = Buffer.from(await exported.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'fail-closed export is the encrypted envelope');

  // Chunked staging — TWO chunks so the append/resume path runs too.
  const uploadId = crypto.randomBytes(16).toString('hex');
  const mid = Math.max(1, Math.floor(archive.length / 2));
  const up1 = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive.subarray(0, mid));
  const up1Body = await jsonOf(up1);
  assert.equal(up1.status, 200, `first chunk: ${JSON.stringify(up1Body)}`);
  assert.equal(up1Body.received, mid);
  const up2 = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=${mid}`, archive.subarray(mid));
  const up2Body = await jsonOf(up2);
  assert.equal(up2.status, 200, `second chunk: ${JSON.stringify(up2Body)}`);
  assert.equal(up2Body.received, archive.length, 'the whole archive was staged');

  // Preview sanity: decrypts, counts the real archive, changes nothing.
  const preview = await cAdm.api('POST', '/api/backup/preview', { uploadId });
  const pv = await jsonOf(preview);
  assert.equal(preview.status, 200, `preview: ${JSON.stringify(pv)}`);
  assert.equal(pv.summary.patients, patientsAtExport, 'preview counts the archived patients');
  assert.ok(pv.summary.files >= 1, 'the uploaded patient file is in the archive');
  assert.ok(typeof pv.summary.createdAt === 'string' && pv.summary.createdAt.length > 0, 'archive metadata present');

  activityBeforeRestore = t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n;

  const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
  const rb = await jsonOf(restore);
  assert.equal(restore.status, 200, `restore: ${JSON.stringify(rb).slice(0, 300)}`);
  assert.equal(rb.ok, true);
  assert.equal(rb.summary.patients, patientsAtExport, 'restore counts match the archive');
  // The Phase-2 contract: the copy ran off the main thread, stated positively.
  assert.equal(rb.copyOffMainThread, true, 'Phase-2 marker present');
  assert.ok(!('createdAt' in rb.summary), 'restore summary keeps its legacy shape');
  assert.ok(
    rb.policy && 'clinicalGrantRowsPreserved' in rb.policy && 'auditMergeConflicts' in rb.policy,
    'policy telemetry block present'
  );
  assert.ok(rb.policy.clinicalGrantRowsPreserved >= 1, 'clinical grant rows survived the restore');
});

// --- ۷) راستی‌آزمایی پس از بازگردانی ----------------------------------------------
test('پس از بازگردانی: بیمار/ویزیت/علائم حیاتی/روند زنده‌اند؛ گزارش فعالیت کوچک نشد؛ فایل سواپ شد', async () => {
  // Patient — same id, same Persian name, through the real GET.
  const patient = await cAdm.api('GET', `/api/patients/${pid}`);
  const patientBody = await jsonOf(patient);
  assert.equal(patient.status, 200, `patient after restore: ${JSON.stringify(patientBody).slice(0, 200)}`);
  assert.equal(patientBody.name, PATIENT_NAME);

  // Encounter + vitals — the author still reads the identical clinical row.
  const encounter = await cDoc.api('GET', `/api/encounters/${encId}`);
  const encBody = await jsonOf(encounter);
  assert.equal(encounter.status, 200, `encounter after restore: ${JSON.stringify(encBody).slice(0, 200)}`);
  assert.equal(encBody.patientId, pid);
  assert.equal(encBody.clinicalNote, VISIT_NOTE);
  assert.equal(encBody.chiefComplaint, COMPLAINT);
  assert.deepEqual(encBody.vitals, VITALS, 'vitals identical after the round-trip');

  // Lab rows + trend — both points, identical values and dates.
  const trendRes = await cDoc.api('GET', `/api/lab-followup/trends?patientId=${pid}`);
  const trendBody = await jsonOf(trendRes);
  assert.equal(trendRes.status, 200, `trends after restore: ${JSON.stringify(trendBody)}`);
  const glucose = trendBody.trends.find((x) => x.title === LAB_TITLE);
  assert.ok(glucose, 'the trend line is still there after restore');
  assert.deepEqual(glucose.points, trendPointsBefore, 'both points identical — values, dates, ids, flags');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE id IN (?, ?)').get(resultA, resultB).n, 2, 'both result rows survived');

  // Append-only ledger never shrinks across a restore.
  const activityAfter = t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n;
  assert.ok(activityAfter >= activityBeforeRestore, `activity_log did not shrink (${activityBeforeRestore} → ${activityAfter})`);

  // No duplication — the replaceable table was replaced, not appended to.
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n, patientsAtExport, 'no patient duplication');

  // Upload swap: the file staged from the backup reappeared, byte-identical.
  assert.ok(fs.existsSync(fileAbs), 'the patient file reappeared in the upload root after the swap');
  assert.ok(fs.readFileSync(fileAbs).equals(PNG_BYTES), 'byte-identical after the restore swap');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_files WHERE patient_id = ? AND name = ?').get(pid, FILE_NAME).n, 1, 'its row survived too');
});
