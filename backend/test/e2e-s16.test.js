import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot, patientFilesDir } from './helpers.js';
import { WRITE_SCOPE_DENIED } from '../src/utils/patientScope.js';

// S16 (Phase 4 gate) — E2E scenario pass over real HTTP against the live
// in-process app (boot()'s ephemeral listener IS the isolated server), running
// one flowing clinic story through the S13/S14 hardening in business order:
//
//   reception intake → doctor visit → follow-up lab chapter → task → file →
//   inventory consumption → role gates → full encrypted backup round-trip →
//   generic-500 shape → boot-console secret hygiene.
//
// Every denial is expected to match the S12-B decision lock
// (design-workbench/S12_Access_Backup_Hardening/01_S12B_DECISIONS.md):
// write scope (OD-S11-01 + X1..X5), encounter identity (OD-S11-02),
// clinical:edit ≠ enough (OD-S11-03), DCENC1 fail-closed backup (Backup-C),
// generic internal errors (SEC-02) and the no-secret boot log (SEC-01).
//
// Cast note: the receptionist who records the first structured history (X4)
// is deliberately IN scope from then on (scope source 5 — patientScope.js
// documents this intake consequence), so the out-of-scope front-desk denial
// in the visit chapter is exercised by a SECOND receptionist with no relation.

const BACKUP_KEY = crypto.randomBytes(32).toString('hex');
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';
const PATIENT_IMMUTABLE = 'تغییر بیمارِ ویزیت مجاز نیست؛ ویزیت را حذف/ثبت مجدد نکنید — انتقال ویزیت قابلیت جداگانه‌ای است.';

const PATIENT_NAME = 'بیمار رشتهٔ S16';
const OTHER_PATIENT_NAME = 'بیمار دیگر S16';
const INTAKE_NOTE = 'شرح حال اولیه — S16';
const FIRST_NOTE = 'یادداشت اولیهٔ ویزیت — S16';
const EDITED_NOTE = 'یادداشت ویرایش‌شدهٔ نویسندهٔ ویزیت — S16';
const PLAN_TITLE = 'ترمیم کامپوزیت S16';
const TASK_TITLE = 'تماس یادآوری پس از درمان S16';
const FILE_NAME = 'پانورامیک S16';
const STRANGER_FILE_NAME = 'پانورامیک بیگانه S16';
const COND_VALUE = 'دیابت نوع ۲ — S16';
const ADM_COND_VALUE = 'ثبت توسط مدیر بدون رابطه — S16';
const CANARY = 'S16-INTERNAL-CANARY sqlite disk image malformed at /etc/shadow';

// A real 1×1 PNG (magic bytes 89 50 4E 47) — the multipart upload path must
// accept it and store the exact bytes.
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

// Hand-rolled multipart body (same helper shape as clinical-scope-s13).
function multipartBody(fields, file) {
  const boundary = `----s16${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
    chunks.push(file.data);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}

const FILES_ROOT = path.resolve(patientFilesDir);
const uploadedForCleanup = [];
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

// Read a JSON body exactly once — an eagerly-evaluated assert message that
// awaits .text() would consume the body before .json() runs (the s14 pitfall).
async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return { raw: await res.text().catch(() => '') };
  }
}

let t;
let bootOutput = '';
// Admin credential snapshotted at boot (see before()): null when the runner
// shares the process with an earlier file whose boot already ran seed.js.
let credPassword = null;

// Story state, filled in by the tests in order (node:test runs a file's
// top-level tests serially — the shared state IS the story).
let pid, otherPid, apptId, encId, planId, requestId, resultId, taskId, fileId, fileAbs, itemId;

let rec, rec2, doc, doc2, asst, acc, adm;
let cRec, cRec2, cDoc, cDoc2, cAsst, cAcc, cAdm;

before(async () => {
  // SEC-01: the console is captured across the whole boot so the late test can
  // prove the seeded admin password never crossed stdout (only the file
  // pointer). Same window trick as secret-logging-s14.
  const captured = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  try {
    for (const k of Object.keys(orig)) console[k] = (...args) => captured.push(args.map((a) => String(a)).join(' '));
    t = await boot({ backupEncryptionKey: BACKUP_KEY });
  } finally {
    for (const [k, fn] of Object.entries(orig)) console[k] = fn;
  }
  bootOutput = captured.join('\n');

  // Snapshot the seeded admin credential AT BOOT (SEC-01 chapter, last test).
  // seed.js runs its body once per process at first import: when the runner
  // shares one process between test files (the full-suite discovery mode),
  // an earlier file's boot already imported it and THIS boot writes no
  // credential file — the old late existsSync() then flaked. Capturing here
  // is the semantically right moment either way, and the deterministic
  // SEC-01 coverage lives in secret-logging-s14.test.js regardless.
  const credPathAtBoot = path.join(t.tmp, 'initial-admin-credential.txt');
  credPassword = fs.existsSync(credPathAtBoot) ? fs.readFileSync(credPathAtBoot, 'utf8').trim() : null;

  // The task endpoints sit behind requireModule('patients','edit'); the
  // assistant executes as the ASSIGNEE (X5, scope source 2) — the runtime
  // patients:edit grant for the assistant role follows the pattern of
  // audit-false-success-s13 (the relation itself never comes from the role).
  t.db.prepare("UPDATE role_permissions SET access = 'edit' WHERE role = 'assistant' AND module = 'patients'").run();

  rec = t.makeUser('s16_rec', 'reception'); // intake recorder — in scope via source 5 after X4
  rec2 = t.makeUser('s16_rec2', 'reception'); // front-desk colleague — zero relations
  doc = t.makeUser('s16_doc', 'doctor'); // treating physician — author/owner everywhere
  doc2 = t.makeUser('s16_doc2', 'doctor'); // unrelated doctor: clinical:edit, no relation
  asst = t.makeUser('s16_asst', 'assistant'); // task assignee (X5)
  acc = t.makeUser('s16_acc', 'accountant'); // patients:view only
  adm = t.makeUser('s16_adm', 'admin'); // patients:full, no clinical relation

  cRec = t.client(); cRec2 = t.client(); cDoc = t.client(); cDoc2 = t.client();
  cAsst = t.client(); cAcc = t.client(); cAdm = t.client();
  for (const [c, u] of [[cRec, rec], [cRec2, rec2], [cDoc, doc], [cDoc2, doc2], [cAsst, asst], [cAcc, acc], [cAdm, adm]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200, `login ${u.username}`);
  }

  otherPid = t.makePatient(OTHER_PATIENT_NAME);
});

after(async () => {
  for (const p of uploadedForCleanup) fs.rmSync(p, { force: true });
  await t.stop();
});

// --- ۱) پذیرش و ثبت ------------------------------------------------------------
test('پذیرش و ثبت: ثبت بیمار جدید (X1)، رزرو نوبت و شرح‌حال ساختاریافتهٔ اولیه (X4) همه موفق', async () => {
  const created = await cRec.api('POST', '/api/patients', { name: PATIENT_NAME, phone: '09121234567', sex: 'زن' });
  const body = await jsonOf(created);
  assert.equal(created.status, 201, `patient registration: ${JSON.stringify(body)}`);
  pid = body.id;
  assert.equal(body.name, PATIENT_NAME);
  assert.ok(Number.isInteger(pid) && pid > 0);

  const appt = await cRec.api('POST', '/api/appointments', { patientId: pid, time: '08:30', treatment: 'معاینهٔ اولیه' });
  const apptBody = await jsonOf(appt);
  assert.equal(appt.status, 201, `appointment booking: ${JSON.stringify(apptBody)}`);
  apptId = apptBody.id;
  assert.equal(apptBody.patientId, pid);
  assert.equal(apptBody.status, 'scheduled');

  // X4: no patient_medical_history row exists yet → the module gate alone is
  // enough for the FIRST intake; afterwards the recorder is in scope (source 5).
  const intake = await cRec.api('PUT', `/api/patients/${pid}/medical-history`, {
    data: { chiefComplaint: { category: 'checkup', note: INTAKE_NOTE }, historyMeta: { source: 'patient', reliability: 'reliable' } },
  });
  const intakeBody = await jsonOf(intake);
  assert.equal(intake.status, 200, `first structured history (X4): ${JSON.stringify(intakeBody)}`);

  const read = await cRec.api('GET', `/api/patients/${pid}/medical-history`);
  assert.equal(read.status, 200, 'the intake recorder reads it back (scope source 5)');
  const history = await jsonOf(read);
  assert.equal(history.data.chiefComplaint.category, 'checkup');
  assert.equal(history.updatedBy, rec.id);
});

// --- ۲) ویزیت و درمان ----------------------------------------------------------
test('ویزیت و درمان: پزشک ویزیت را ایجاد می‌کند (X2)، تشخیص، طرح درمان و چارت دندان ثبت می‌شود', async () => {
  const enc = await cDoc.api('POST', '/api/encounters', {
    patientId: pid,
    chiefComplaint: 'درد دندان',
    clinicalNote: FIRST_NOTE,
    status: 'completed',
  });
  const encBody = await jsonOf(enc);
  assert.equal(enc.status, 201, `encounter creation (X2): ${JSON.stringify(encBody)}`);
  encId = encBody.id;
  assert.equal(encBody.patientId, pid);
  assert.equal(encBody.clinicalNote, FIRST_NOTE);

  // The encounter author is now in the patient's scope (source 4) — the whole
  // treatment flow below runs through that relation, not through the role.
  const cond = await cDoc.api('POST', `/api/patients/${pid}/conditions`, { value: COND_VALUE });
  assert.equal(cond.status, 201, 'condition write by the encounter author');

  const plan = await cDoc.api('POST', `/api/patients/${pid}/treatment-plans`, { treatment: PLAN_TITLE, tooth: '36', cost: 2000000 });
  const planBody = await jsonOf(plan);
  assert.equal(plan.status, 201, `treatment plan: ${JSON.stringify(planBody)}`);
  planId = planBody.id;
  assert.equal(planBody.treatment, PLAN_TITLE);
  assert.equal(planBody.status, 'proposed');

  const tooth = await cDoc.api('PUT', `/api/patients/${pid}/tooth-chart/36`, { status: 'filling' });
  assert.equal(tooth.status, 200);
  assert.equal((await tooth.json())['36'], 'filling');
});

// --- ۳) ویرایش ویزیت: دامنه و هویت بیمار --------------------------------------
test('ویرایش ویزیت: همکار بی‌رابطهٔ پذیرش ۴۰۳؛ تغییر patientId با پیام قرارداد ۴۰۰؛ ویرایش نویسنده ۲۰۰', async () => {
  // rec2 holds patients:edit (module) but has no relation with the patient —
  // the intake recorder (rec) would pass via source 5, a colleague does not.
  const before = t.db.prepare('SELECT clinical_note, patient_id FROM encounters WHERE id = ?').get(encId);
  const denied = await cRec2.api('PUT', `/api/encounters/${encId}`, { clinicalNote: 'دستکاری پذیرش بی‌رابطه S16' });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, SCOPE_DENIED);
  assert.equal(t.db.prepare('SELECT clinical_note FROM encounters WHERE id = ?').get(encId).clinical_note, before.clinical_note, 'denial wrote nothing');

  // OD-S11-02: the AUTHOR (in scope) attempts to retarget the visit — 400 with
  // the fixed contract message, and the record keeps its patient.
  const retarget = await cDoc.api('PUT', `/api/encounters/${encId}`, { patientId: otherPid });
  const retargetBody = await jsonOf(retarget);
  assert.equal(retarget.status, 400, `patientId change must be a 400: ${JSON.stringify(retargetBody)}`);
  assert.equal(retargetBody.error, PATIENT_IMMUTABLE);

  const still = await cDoc.api('GET', `/api/encounters/${encId}`);
  assert.equal(still.status, 200);
  assert.equal((await jsonOf(still)).patientId, pid, 'the encounter keeps its patient');

  // The author edits the note normally.
  const edit = await cDoc.api('PUT', `/api/encounters/${encId}`, { clinicalNote: EDITED_NOTE });
  const editBody = await jsonOf(edit);
  assert.equal(edit.status, 200, `author edit: ${JSON.stringify(editBody)}`);
  assert.equal(editBody.clinicalNote, EDITED_NOTE);
  assert.equal(t.db.prepare('SELECT clinical_note FROM encounters WHERE id = ?').get(encId).clinical_note, EDITED_NOTE);
});

// --- ۴) پیگیری آزمایش ----------------------------------------------------------
test('پیگیری آزمایش: درخواست (X3)؛ پزشک بیگانه در ثبت نتیجه و بازبینی ۴۰۳؛ مالک چرخه را می‌بندد', async () => {
  const req = await cDoc.api('POST', '/api/lab-followup/requests', {
    patientId: pid,
    title: 'رادیوگرافی پانورامیک S16',
    category: 'imaging',
    expectedDate: '2026-10-22',
  });
  const reqBody = await jsonOf(req);
  assert.equal(req.status, 201, `request creation (X3): ${JSON.stringify(reqBody)}`);
  requestId = reqBody.id;
  assert.equal(reqBody.ownerId, doc.id, 'the creator owns the request (source 3)');
  assert.equal(reqBody.status, 'ordered');

  // OD-S11-03: clinical:edit alone is not enough — an unrelated doctor may not
  // record the result.
  const deniedResult = await cDoc2.api('POST', `/api/lab-followup/requests/${requestId}/results`, { valueText: 'نتیجهٔ جعلی S16', isAbnormal: true });
  assert.equal(deniedResult.status, 403);
  assert.equal((await jsonOf(deniedResult)).error, SCOPE_DENIED);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE request_id = ?').get(requestId).n, 0, 'no result row was written');

  const result = await cDoc.api('POST', `/api/lab-followup/requests/${requestId}/results`, { valueText: 'تحلیل تصویر S16', isAbnormal: true });
  const resultBody = await jsonOf(result);
  assert.equal(result.status, 201, `owner records the result: ${JSON.stringify(resultBody)}`);
  resultId = resultBody.id;

  // Same split for the review decision.
  const deniedReview = await cDoc2.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'بازبینی بیگانه S16' });
  assert.equal(deniedReview.status, 403);
  assert.equal(t.db.prepare('SELECT reviewed_at FROM lab_results WHERE id = ?').get(resultId).reviewed_at, null, 'no review happened');

  const review = await cDoc.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'followup', followupDate: '2026-11-05' });
  const reviewBody = await jsonOf(review);
  assert.equal(review.status, 200, `owner review: ${JSON.stringify(reviewBody)}`);
  assert.ok(reviewBody.result.closedAt, 'the review closes the result');

  const closed = await cDoc.api('GET', `/api/lab-followup/requests/${requestId}`);
  assert.equal(closed.status, 200);
  assert.equal((await jsonOf(closed)).status, 'closed', 'the chapter auto-closes with the review');
});

// --- ۵) وظیفه ------------------------------------------------------------------
test('وظیفه: تخصیص به دستیار (X5)؛ لغو توسط غریبه ۴۰۳؛ تکمیل توسط مسئول با ردپای ممیزی', async () => {
  const task = await cDoc.api('POST', '/api/lab-followup/tasks', {
    patientId: pid,
    title: TASK_TITLE,
    dueDate: '2026-11-02',
    assignedTo: asst.id,
  });
  const taskBody = await jsonOf(task);
  assert.equal(task.status, 201, `task assignment: ${JSON.stringify(taskBody)}`);
  taskId = taskBody.id;
  assert.equal(taskBody.assignedTo, asst.id);
  assert.equal(taskBody.status, 'open');

  const deniedCancel = await cDoc2.api('POST', `/api/lab-followup/tasks/${taskId}/cancel`, { reason: 'لغوی بی‌ربط S16' });
  assert.equal(deniedCancel.status, 403, 'an unrelated doctor is neither creator, assignee, nor in scope');
  assert.equal(t.db.prepare('SELECT status FROM follow_up_tasks WHERE id = ?').get(taskId).status, 'open');

  // X5 positive: the assignee executes (scope source 2) — AUDIT-01 leaves the
  // trail with the actor in activity_log.user_id.
  const done = await cAsst.api('POST', `/api/lab-followup/tasks/${taskId}/complete`, {});
  const doneBody = await jsonOf(done);
  assert.equal(done.status, 200, `assignee completes (X5): ${JSON.stringify(doneBody)}`);
  assert.equal(doneBody.task.doneBy, asst.id);
  assert.equal(doneBody.task.status, 'done');

  const trail = t.db
    .prepare('SELECT * FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1')
    .get(asst.id, `%${TASK_TITLE}%`);
  assert.ok(trail, 'task execution leaves an activity_log row');
  assert.ok(trail.action.includes('انجام شد'), `neutral trail text: ${trail.action}`);
});

// --- ۶) فایل -------------------------------------------------------------------
test('فایل: بارگذاری PNG واقعی توسط پزشک؛ تلاش بیگانه ۴۰۳ بدون هیچ بایت روی دیسک؛ حذف با ممیزی', async () => {
  const { body, headers } = multipartBody(
    { fileType: 'رادیوگرافی', name: FILE_NAME },
    { filename: 's16.png', mime: 'image/png', data: PNG_BYTES }
  );
  const up = await cDoc.api('POST', `/api/patients/${pid}/files`, body, { headers });
  assert.equal(up.status, 201, `real PNG upload: ${up.status}`);
  const filesListed = await jsonOf(up);
  assert.ok(Array.isArray(filesListed) && filesListed.some((f) => f.name === FILE_NAME), 'the upload is listed in the response');

  const row = t.db.prepare('SELECT id, file_path FROM patient_files WHERE patient_id = ? AND name = ?').get(pid, FILE_NAME);
  assert.ok(row?.file_path, 'the upload stored a server-generated path');
  fileId = row.id;
  fileAbs = path.resolve(FILES_ROOT, row.file_path);
  assert.ok(fileAbs === FILES_ROOT || fileAbs.startsWith(FILES_ROOT + path.sep), 'path stays inside the clinical-files root');
  uploadedForCleanup.push(fileAbs);
  assert.ok(fs.existsSync(fileAbs) && fs.readFileSync(fileAbs).equals(PNG_BYTES), 'byte-identical payload on disk');

  // Out-of-scope doctor: denied BEFORE any disk write — no row, no bytes.
  const listingBefore = fs.readdirSync(FILES_ROOT).sort();
  const { body: sBody, headers: sHeaders } = multipartBody(
    { fileType: 'رادیوگرافی', name: STRANGER_FILE_NAME },
    { filename: 's16-stranger.png', mime: 'image/png', data: PNG_BYTES }
  );
  const denied = await cDoc2.api('POST', `/api/patients/${pid}/files`, sBody, { headers: sHeaders });
  assert.equal(denied.status, 403);
  assert.equal((await jsonOf(denied)).error, WRITE_SCOPE_DENIED);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_files WHERE name = ?').get(STRANGER_FILE_NAME).n, 0, 'no row for the stranger upload');
  await settle();
  assert.deepEqual(fs.readdirSync(FILES_ROOT).sort(), listingBefore, 'no disk file appeared for the denied upload');

  // The doctor deletes the file later — 200, row gone, trail present.
  const del = await cDoc.api('DELETE', `/api/patients/${pid}/files/${fileId}`);
  assert.equal(del.status, 200, `file delete: ${del.status}`);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_files WHERE id = ?').get(fileId).n, 0);
  const trail = t.db
    .prepare('SELECT * FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1')
    .get(doc.id, `%${FILE_NAME}%`);
  assert.ok(trail && trail.action.includes('حذف کرد'), `file delete is audited: ${trail?.action}`);
  await settle();
  assert.equal(fs.existsSync(fileAbs), false, 'the disk file is gone too');
});

// --- ۷) انبار ------------------------------------------------------------------
test('انبار: مصرف ماده در طرح درمان توسط کاربر مرتبط؛ موجودی کم می‌شود و گردش ثبت می‌گردد؛ بیگانه ۴۰۳', async () => {
  itemId = Number(
    t.db.prepare(`INSERT INTO inventory_items (name, qty, unit, price) VALUES ('آمپول بی‌حسی S16', 50, 'عدد', 5000)`).run().lastInsertRowid
  );

  const consume = await cDoc.api('POST', `/api/patients/treatment-plans/${planId}/materials`, { inventoryItemId: itemId, qty: 3 });
  const consumeBody = await jsonOf(consume);
  assert.equal(consume.status, 201, `linked consumption: ${JSON.stringify(consumeBody)}`);
  assert.equal(consumeBody.qty, 3);
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(itemId).qty, 47, 'stock deducted');
  const movement = t.db
    .prepare(`SELECT * FROM inventory_movements WHERE item_id = ? AND qty = 3 AND type = 'out' AND patient_id = ?`)
    .get(itemId, pid);
  assert.ok(movement, 'the movement row is linked to the patient');

  const denied = await cDoc2.api('POST', `/api/patients/treatment-plans/${planId}/materials`, { inventoryItemId: itemId, qty: 1 });
  assert.equal(denied.status, 403, 'a plan deep link does not bypass the write scope');
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(itemId).qty, 47, 'stock untouched by the denial');
});

// --- ۸) نقش‌ها ------------------------------------------------------------------
test('نقش‌ها: حسابدار در نوشتن بالینی ۴۰۳ (گیت ماژول)؛ مدیر بدون رابطه ۴۰۳ (هیچ نقشی دامنه را دور نمی‌زند)', async () => {
  const accWrite = await cAcc.api('PUT', `/api/patients/${pid}/tooth-chart/46`, { status: 'filling' });
  assert.equal(accWrite.status, 403, 'accountant holds patients:view only — the module gate denies first');

  const admWrite = await cAdm.api('POST', `/api/patients/${pid}/conditions`, { value: ADM_COND_VALUE });
  assert.equal(admWrite.status, 403, 'patients:full does not replace the patient relation');
  assert.equal((await jsonOf(admWrite)).error, WRITE_SCOPE_DENIED);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_conditions WHERE value = ?').get(ADM_COND_VALUE).n, 0, 'nothing written');
});

// --- ۹) بکاپ/ریستور رمزنگاری‌شده --------------------------------------------------
test('بکاپ/ریستور کامل (DCENC1): خروجی مدیر → بارگذاری → پیش‌نمایش → بازگردانی؛ داده و سیاست دامنه هر دو زنده می‌مانند', async () => {
  const patientsCount = t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;

  const exported = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exported.status, 200, `export: ${exported.status}`);
  const archive = Buffer.from(await exported.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'fail-closed export is the encrypted envelope');

  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive);
  const upBody = await jsonOf(up);
  assert.equal(up.status, 200, `chunked staging: ${JSON.stringify(upBody)}`);
  assert.ok(Number.isInteger(upBody.received) && upBody.received === archive.length, 'the whole archive was staged');

  const preview = await cAdm.api('POST', '/api/backup/preview', { uploadId });
  assert.equal(preview.status, 200, `preview decrypts and validates: ${preview.status}`);
  const summary = (await jsonOf(preview)).summary;
  assert.equal(summary.patients, patientsCount, 'preview counts the archived patients');
  assert.ok(summary.appointments >= 1, 'preview shows the booked appointment');
  assert.ok(summary.treatments >= 1, 'preview shows the treatment plan');
  assert.ok(typeof summary.createdAt === 'string' && summary.createdAt.length > 0, 'archive metadata (createdAt) is reported');

  const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
  const rb = await restore.json();
  assert.equal(restore.status, 200, `encrypted restore: ${JSON.stringify(rb).slice(0, 200)}`);
  assert.equal(rb.ok, true);
  assert.ok(rb.policy.clinicalGrantRowsPreserved >= 1, 'the clinical capability grants survived the restore');

  // The data survived — read back through the real GET endpoints.
  const patient = await cAdm.api('GET', `/api/patients/${pid}`);
  assert.equal(patient.status, 200);
  assert.equal((await patient.json()).name, PATIENT_NAME);

  const encounter = await cDoc.api('GET', `/api/encounters/${encId}`);
  assert.equal(encounter.status, 200, 'the author still reads the encounter after restore');
  const encBody = await encounter.json();
  assert.equal(encBody.clinicalNote, EDITED_NOTE);
  assert.equal(encBody.patientId, pid);

  const plans = await cDoc.api('GET', `/api/patients/${pid}/treatment-plans`);
  assert.equal(plans.status, 200);
  const planRow = (await plans.json()).find((p) => p.id === planId);
  assert.ok(planRow && planRow.treatment === PLAN_TITLE, 'the treatment plan survived');

  const appts = await cRec.api('GET', '/api/appointments');
  assert.equal(appts.status, 200);
  assert.ok((await appts.json()).some((a) => a.id === apptId), 'the booked appointment survived');

  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(itemId).qty, 47, 'the consumed stock state survived');

  // The scope policy came back with the data: the same 403s still hold.
  assert.equal((await cDoc2.api('PUT', `/api/encounters/${encId}`, { clinicalNote: 'دستکاری پس از بازگردانی S16' })).status, 403, 'unrelated doctor still denied on the encounter');
  assert.equal((await cRec2.api('GET', `/api/patients/${pid}/tooth-chart`)).status, 403, 'relation-free receptionist still denied on the chart read');
  assert.equal((await cAdm.api('POST', `/api/patients/${pid}/conditions`, { value: ADM_COND_VALUE })).status, 403, 'admin still gets no role bypass');
});

// --- ۱۰) خطای عمومی --------------------------------------------------------------
test('خطای عمومی: خطای داخلی اجباری → ۵۰۰ جنریک با شناسهٔ همبسته؛ پیام خام هرگز عبور نمی‌کند', async () => {
  let status = 0;
  let body = null;
  const orig = t.db.prepare.bind(t.db);
  try {
    t.db.prepare = (sql) => {
      if (/FROM patients\b/i.test(String(sql))) throw new Error(CANARY);
      return orig(sql);
    };
    const res = await cAdm.api('GET', '/api/patients');
    status = res.status;
    body = await res.json();
  } finally {
    delete t.db.prepare;
  }

  assert.equal(status, 500, `internal fault is a 500, got ${status}`);
  assert.equal(body.error, 'خطای داخلی سرور', 'the fixed generic Persian message');
  assert.match(body.ref, /^[0-9a-f]{8}$/, 'a short correlation id rides along');
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('S16-INTERNAL-CANARY') && !raw.includes('/etc/shadow'), 'no internals leak');

  const ok = await cAdm.api('GET', '/api/patients');
  assert.equal(ok.status, 200, 'the surface recovers once the fault clears');
});

// --- ۱۱) راز در لاگ ---------------------------------------------------------------
test('راز در لاگ: رمز اولیهٔ مدیر فقط در فایل تحویل است؛ خروجی بوت تنها اشاره‌گر فایل را دارد', async () => {
  if (credPassword === null) {
    // Shared-process runner (full-suite discovery): seed.js already ran for an
    // earlier file's boot — no credential file/banner belongs to THIS boot, so
    // there is nothing of ours that could leak. Deterministic SEC-01 coverage
    // (fresh child process, file + banner + login) is secret-logging-s14's job.
    assert.doesNotMatch(bootOutput, /initial-admin-credential\.txt/, 'no foreign boot banner may leak into this capture');
    return;
  }
  assert.ok(credPassword.length >= 14, `a real generated password (got ${credPassword.length} chars)`);

  assert.ok(!bootOutput.includes(credPassword), 'the password never appears in the boot console output');
  assert.ok(!bootOutput.includes(credPassword.slice(0, 8)), 'not even a leading fragment is printed');
  assert.match(bootOutput, /initial-admin-credential\.txt/, 'the console carries the file pointer');
  assert.match(bootOutput, /[\u0600-\u06FF]/, 'the pointer message is Persian');
});
