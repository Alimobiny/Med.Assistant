import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
// Pure date util (jalaali-js only, no db) — safe to import statically.
import { isoToJalaliDisplay } from '../src/utils/jalaali.js';

// «امکانات تکمیلی پرتال» (M13, migration 048, modules/portal) — the second
// patient-surface router + the staff read side. What this file pins:
//   * uploads: real multipart bytes land in the sandbox uploads dir with a row
//     AND an auto staff notification; the files.js whitelist/12MB/error texts
//     hold verbatim and a rejection never writes a byte; ownership is the
//     WHERE (another patient's id is 404 on content AND delete); DELETE removes
//     row + bytes (row first — a dangling file must never resurrect);
//   * appointment self-cancellation: only 'scheduled', only with the full 24h
//     window (clinic wall-clock), ownership 404, staff notified, trail logged;
//   * billing: the patient's OWN transactions only, plain-Persian subset (no
//     staff internals), balance = Σout − Σin over ALL rows, empty → 0;
//   * CROSS-AUTH: a staff cookie is nothing on the new /api/portal/me/* routes
//     and a patient cookie is nothing on /api/portal-staff/uploads;
//   * rule 8 (RULES.md #8, the sms.test.js/portal.test.js pattern): a post-048
//     archive restores patient_uploads point-in-time, a pre-048 legacy archive
//     leaves live rows untouched, and migration 048 re-runs idempotently.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BAD_MIME = 'فرمت مجاز: تصویر PNG/JPEG/WebP یا PDF.';
const TOO_LATE = 'تا نوبت شما کمتر از ۲۴ ساعت است؛ لطفاً با مطب تماس بگیرید.';
const NOT_CANCELLABLE = 'این نوبت قابل لغو نیست؛ برای تغییر با مطب تماس بگیرید.';
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// The same physical directory patientFeaturesRoutes writes into, resolved
// exactly like src/utils/dataDir.js (the runner's DENTCLINIC_DATA_DIR sandbox).
const uploadsRoot = () => path.join(process.env.DENTCLINIC_DATA_DIR, 'uploads', 'patient-uploads');

function isoInDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Hand-rolled multipart body (the patients-import.test.js helper shape); the
// file part is optional so the missing-file case can be built too.
function multipartBody(fields, file) {
  const boundary = `----pf${crypto.randomBytes(8).toString('hex')}`;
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

let t;
let admin, docIn, docOut;
let cAdm, cDocIn, cDocOut;
let pMain, pOther, pEmpty;
let pc; // the main patient's session (echoes dc_pat_csrf)
let pc2, pc3;

// The portal keeps its own CSRF pair — mirror what the SPA client does, but
// echo the dc_pat_csrf cookie (test/portal.test.js's patientClient).
function patientClient() {
  const c = t.client();
  const inner = c.api;
  c.api = async (method, url, body, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && c.jar.has('dc_pat_csrf') && !opts.noCsrf && !headers['X-CSRF-Token']) {
      headers['X-CSRF-Token'] = c.jar.get('dc_pat_csrf');
    }
    return inner(method, url, body, { ...opts, headers });
  };
  return c;
}

const issueCode = async (patientId) =>
  (await (await cDocIn.api('POST', `/api/patients/${patientId}/portal-code`)).json()).code;

async function patientLogin(phone, code) {
  const c = patientClient();
  const res = await c.api('POST', '/api/portal/login', { phone, code }, { noCsrf: true });
  assert.equal(res.status, 200);
  return c;
}

before(async () => {
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });

  admin = t.makeUser('pf_adm', 'admin'); // backup export/restore for rule 8
  docIn = t.makeUser('pf_docin', 'doctor'); // watchlist on the fixtures → in scope
  docOut = t.makeUser('pf_docout', 'doctor'); // zero relations → out of scope everywhere

  pMain = t.makePatient('بیمار فایل‌ها');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09121110001', pMain);
  pOther = t.makePatient('بیمار دوم');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09121110002', pOther);
  pEmpty = t.makePatient('بیمار بدون تراکنش');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09121110003', pEmpty);

  // The S04 read-scope relation for the in-scope doctor — also the write scope
  // that lets docIn issue every fixture's portal code.
  for (const pid of [pMain, pOther, pEmpty]) {
    t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(docIn.id, pid);
  }

  cAdm = t.client();
  cDocIn = t.client();
  cDocOut = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  assert.equal((await cDocIn.login(docIn.username, docIn.password)).status, 200);
  assert.equal((await cDocOut.login(docOut.username, docOut.password)).status, 200);

  pc = await patientLogin('09121110001', await issueCode(pMain));
  pc2 = await patientLogin('09121110002', await issueCode(pOther));
  pc3 = await patientLogin('09121110003', await issueCode(pEmpty));
});

after(async () => {
  await t.stop();
});

// --- 1. uploads: the happy path ------------------------------------------------------

test('uploads: bytes land on disk, row + auto staff notification, list/content on both sides', async () => {
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'), crypto.randomBytes(3 * 1024)]);
  const mp = multipartBody({ note: 'گزارش آزمایش اخیر' }, { filename: 'lab-report.pdf', mime: 'application/pdf', data: pdf });
  const res = await pc.api('POST', '/api/portal/me/uploads', mp.body, { headers: mp.headers });
  assert.equal(res.status, 201);
  const row = await res.json();
  assert.equal(row.name, 'lab-report.pdf', 'name defaults to originalname');
  assert.equal(row.note, 'گزارش آزمایش اخیر');
  assert.equal(row.mime, 'application/pdf');
  assert.equal(row.size, pdf.length, 'size = buffer length');
  assert.match(row.sizeLabel, /کیلوبایت/, '3 KB → kilobyte label');
  assert.ok(row.createdAt && row.createdAt.at, 'utcStamp-shaped createdAt');
  assert.ok(!('file_path' in row) && !('patientId' in row), 'no internal fields leave');

  const dbRow = t.db.prepare('SELECT * FROM patient_uploads WHERE id = ?').get(row.id);
  assert.equal(dbRow.patient_id, pMain);
  assert.ok(dbRow.file_path, 'server-generated filename stored');
  const abs = path.join(uploadsRoot(), dbRow.file_path);
  assert.ok(fs.existsSync(abs), 'bytes exist in the sandbox uploads dir');
  assert.deepStrictEqual(fs.readFileSync(abs), pdf, 'exact bytes on disk');

  // The auto notification lands in the staff inbox conversation naturally.
  const convs = await (await cDocIn.api('GET', '/api/portal-staff/messages')).json();
  const conv = convs.find((c) => c.patientId === pMain);
  assert.ok(conv, 'conversation appears for the in-scope doctor');
  assert.ok(conv.unreadCount >= 1, 'the notification is unread');
  assert.ok(conv.lastMessageBody.startsWith('فایل جدید آپلود شد: lab-report.pdf'), 'preview is the notification');
  const thread = await (await cDocIn.api('GET', `/api/portal-staff/messages/${pMain}`)).json();
  assert.ok(thread.some((m) => m.sender === 'patient' && m.body === 'فایل جدید آپلود شد: lab-report.pdf'));

  // The patient's own list — the serializer subset only.
  const list = await (await pc.api('GET', '/api/portal/me/uploads')).json();
  const mine = list.find((u) => u.id === row.id);
  assert.ok(mine, 'listed');
  assert.deepEqual(Object.keys(mine).sort(), ['createdAt', 'id', 'mime', 'name', 'note', 'size', 'sizeLabel']);

  // Content streams inline with the stored mime — patient side.
  const content = await pc.api('GET', `/api/portal/me/uploads/${row.id}/content`);
  assert.equal(content.status, 200);
  assert.equal(content.headers.get('Content-Type'), 'application/pdf');
  assert.ok(/inline/.test(content.headers.get('Content-Disposition')), 'inline disposition');
  assert.deepStrictEqual(Buffer.from(await content.arrayBuffer()), pdf, 'same bytes back');

  // Staff side: in-scope list with patientName + content; out-of-scope 403.
  const staffList = await (await cDocIn.api('GET', `/api/portal-staff/uploads?patientId=${pMain}`)).json();
  const sRow = staffList.find((u) => u.id === row.id);
  assert.ok(sRow && sRow.patientName === 'بیمار فایل‌ها', 'staff list carries patientName');
  const sContent = await cDocIn.api('GET', `/api/portal-staff/uploads/${row.id}/content`);
  assert.equal(sContent.status, 200);
  assert.deepStrictEqual(Buffer.from(await sContent.arrayBuffer()), pdf);
  assert.equal((await cDocOut.api('GET', `/api/portal-staff/uploads?patientId=${pMain}`)).status, 403, 'out-of-scope list');
  assert.equal((await cDocOut.api('GET', `/api/portal-staff/uploads/${row.id}/content`)).status, 403, 'out-of-scope content');
  assert.equal((await cDocIn.api('GET', '/api/portal-staff/uploads?patientId=abc')).status, 400, 'bad patientId');
});

// --- 2. uploads: the guards never write a byte ----------------------------------------

test('uploads: bad mime, over-cap and long note/name rejected — nothing written, no rows', async () => {
  const filesBefore = fs.readdirSync(uploadsRoot()).sort();
  const rowsBefore = t.db.prepare('SELECT COUNT(*) AS n FROM patient_uploads').get().n;

  const bad = multipartBody({}, { filename: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello') });
  const badRes = await pc.api('POST', '/api/portal/me/uploads', bad.body, { headers: bad.headers });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error, BAD_MIME, 'the files.js whitelist text verbatim');

  const big = multipartBody({}, { filename: 'xray.png', mime: 'image/png', data: Buffer.alloc(12 * 1024 * 1024 + 1024) });
  const bigRes = await pc.api('POST', '/api/portal/me/uploads', big.body, { headers: big.headers });
  assert.equal(bigRes.status, 400, 'over the 12MB cap');

  const pdf = Buffer.from('%PDF-1.4 small');
  const longNote = multipartBody({ note: 'x'.repeat(201) }, { filename: 'a.pdf', mime: 'application/pdf', data: pdf });
  assert.equal((await pc.api('POST', '/api/portal/me/uploads', longNote.body, { headers: longNote.headers })).status, 400, 'note ≤ 200');
  const longName = multipartBody({ name: 'ن'.repeat(201) }, { filename: 'b.pdf', mime: 'application/pdf', data: pdf });
  assert.equal((await pc.api('POST', '/api/portal/me/uploads', longName.body, { headers: longName.headers })).status, 400, 'name ≤ 200');
  const noFile = multipartBody({ name: 'بدون فایل' });
  const noFileRes = await pc.api('POST', '/api/portal/me/uploads', noFile.body, { headers: noFile.headers });
  assert.equal(noFileRes.status, 400, 'file part required');

  assert.deepEqual(fs.readdirSync(uploadsRoot()).sort(), filesBefore, 'no bytes written for any rejection');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_uploads').get().n, rowsBefore, 'no rows either');
});

// --- 3. uploads: ownership + delete ---------------------------------------------------

test('uploads: ownership is the WHERE (cross-patient 404); DELETE removes row and bytes', async () => {
  const mine = multipartBody({ name: 'عکس دندان' }, { filename: 'tooth.jpg', mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) });
  const mineRes = await pc.api('POST', '/api/portal/me/uploads', mine.body, { headers: mine.headers });
  assert.equal(mineRes.status, 201);
  const mineRow = await mineRes.json();
  assert.equal(mineRow.name, 'عکس دندان', 'explicit name wins over originalname');
  const minePath = t.db.prepare('SELECT file_path FROM patient_uploads WHERE id = ?').get(mineRow.id).file_path;

  const hers = multipartBody({}, { filename: 'hers.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4 hers') });
  const hersRes = await pc2.api('POST', '/api/portal/me/uploads', hers.body, { headers: hers.headers });
  assert.equal(hersRes.status, 201);
  const hersRow = await hersRes.json();

  // pMain's session sees NOTHING of the other patient's upload — content and
  // delete both answer 404 (no existence signal), and the row survives.
  assert.equal((await pc.api('GET', `/api/portal/me/uploads/${hersRow.id}/content`)).status, 404);
  assert.equal((await pc.api('DELETE', `/api/portal/me/uploads/${hersRow.id}`)).status, 404);
  assert.ok(t.db.prepare('SELECT 1 FROM patient_uploads WHERE id = ?').get(hersRow.id), "the other patient's row survived");

  // DELETE own: row first (no route can reach the bytes again), then bytes.
  const del = await pc.api('DELETE', `/api/portal/me/uploads/${mineRow.id}`);
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { ok: true });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_uploads WHERE id = ?').get(mineRow.id).n, 0, 'row gone');
  // The unlink is async best-effort (the files.js delete ordering) — the
  // response can beat the disk by a tick, so poll briefly for the bytes.
  const goneAbs = path.join(uploadsRoot(), minePath);
  const deadline = Date.now() + 2000;
  while (fs.existsSync(goneAbs) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.equal(fs.existsSync(goneAbs), false, 'bytes gone');
  assert.equal((await pc.api('GET', `/api/portal/me/uploads/${mineRow.id}/content`)).status, 404, 'content 404 after delete');
  const list = await (await pc.api('GET', '/api/portal/me/uploads')).json();
  assert.ok(!list.some((u) => u.id === mineRow.id), 'not listed after delete');
});

// --- 4. appointment self-cancellation ------------------------------------------------

test('cancel: 24h window, status + ownership guards, staff notified and logged', async () => {
  const ins = t.db.prepare(
    "INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor, status) VALUES (?, ?, ?, 'معاینه', 'دکتر پرتال', ?)"
  );

  // Two days ahead at ANY clock time is always >24h out → cancellable.
  const far = Number(ins.run(pMain, isoInDays(2), '10:00', 'scheduled').lastInsertRowid);
  const ok = await pc.api('POST', `/api/portal/me/appointments/${far}/cancel`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.status, 'cancelled');
  assert.deepEqual(Object.keys(body).sort(), ['date', 'dateDisplay', 'doctor', 'id', 'status', 'time', 'treatment'], 'overview appointment shape');
  assert.equal(t.db.prepare('SELECT status FROM appointments WHERE id = ?').get(far).status, 'cancelled');
  const thread = await (await cDocIn.api('GET', `/api/portal-staff/messages/${pMain}`)).json();
  assert.ok(
    thread.some((m) => m.sender === 'patient' && m.body === `بیمار نوبت ${isoToJalaliDisplay(isoInDays(2))} ساعت 10:00 را لغو کرد`),
    'staff notified'
  );
  assert.ok(t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE '%لغو کرد%'").get().n >= 1, 'the trail is logged');

  // Today 23:59 is ALWAYS inside the 24h window → 409, row unchanged.
  const soon = Number(ins.run(pMain, isoInDays(0), '23:59', 'scheduled').lastInsertRowid);
  const tooLate = await pc.api('POST', `/api/portal/me/appointments/${soon}/cancel`);
  assert.equal(tooLate.status, 409);
  assert.equal((await tooLate.json()).error, TOO_LATE);
  assert.equal(t.db.prepare('SELECT status FROM appointments WHERE id = ?').get(soon).status, 'scheduled', 'unchanged');

  // Someone else's appointment id → 404 (ownership is the WHERE).
  const others = Number(ins.run(pOther, isoInDays(3), '09:00', 'scheduled').lastInsertRowid);
  assert.equal((await pc.api('POST', `/api/portal/me/appointments/${others}/cancel`)).status, 404);
  assert.equal(t.db.prepare('SELECT status FROM appointments WHERE id = ?').get(others).status, 'scheduled');

  // Non-scheduled rows are never cancellable.
  for (const st of ['done', 'cancelled']) {
    const r = Number(ins.run(pMain, isoInDays(2), '11:00', st).lastInsertRowid);
    const resp = await pc.api('POST', `/api/portal/me/appointments/${r}/cancel`);
    assert.equal(resp.status, 409, `${st} → 409`);
    assert.equal((await resp.json()).error, NOT_CANCELLABLE);
  }
  assert.equal((await pc.api('POST', '/api/portal/me/appointments/999999/cancel')).status, 404);
});

// --- 5. billing ------------------------------------------------------------------------

test('billing: own rows only, plain-Persian subset, balance = Σout − Σin, empty → 0', async () => {
  const insTx = t.db.prepare(
    'INSERT INTO transactions (patient_id, description, method, amount, type, txn_date) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insTx.run(pMain, 'قسط اول درمان', 'نقدی', 100000, 'in', '2026-01-01');
  insTx.run(pMain, 'کاشت ایمپلنت', 'کارتخوان', 500000, 'out', '2026-01-03');
  insTx.run(pMain, 'قسط دوم درمان', 'نقدی', 250000, 'in', '2026-01-02');
  insTx.run(pOther, 'جرم‌گیری', 'نقدی', 200000, 'out', '2026-01-05');

  const bill = await (await pc.api('GET', '/api/portal/me/billing')).json();
  assert.equal(bill.balance, 150000, '500000 out − 350000 in');
  assert.equal(bill.transactions.length, 3);
  assert.deepEqual(bill.transactions.map((r) => r.date), ['2026-01-03', '2026-01-02', '2026-01-01'], 'newest first');
  const outRow = bill.transactions[0];
  assert.deepEqual(
    Object.keys(outRow).sort(),
    ['amount', 'date', 'dateDisplay', 'description', 'id', 'method', 'type', 'typeLabel']
  );
  assert.equal(outRow.typeLabel, 'هزینه', "out → «هزینه»");
  assert.equal(outRow.dateDisplay, isoToJalaliDisplay('2026-01-03'));
  assert.equal(bill.transactions.find((r) => r.type === 'in').typeLabel, 'پرداخت', "in → «پرداخت»");
  assert.ok(!('doctorName' in outRow) && !('treatmentPlanId' in outRow) && !('patientName' in outRow), 'no staff internals');

  // Isolation: each patient sees only her own ledger.
  const other = await (await pc2.api('GET', '/api/portal/me/billing')).json();
  assert.equal(other.balance, 200000);
  assert.equal(other.transactions.length, 1);
  assert.equal(other.transactions[0].description, 'جرم‌گیری');
  assert.ok(!bill.transactions.some((r) => r.description === 'جرم‌گیری'), 'no cross-patient row');

  // A patient with no transactions at all.
  const empty = await (await pc3.api('GET', '/api/portal/me/billing')).json();
  assert.equal(empty.balance, 0);
  assert.deepEqual(empty.transactions, []);
});

// --- 6. cross-auth pins ------------------------------------------------------------------

test('cross-auth: a staff cookie is nothing on the new patient routes and vice versa', async () => {
  assert.equal((await cDocIn.api('GET', '/api/portal/me/uploads')).status, 401, 'staff dc_at rejected');
  assert.equal((await cDocIn.api('GET', '/api/portal/me/billing')).status, 401);
  const list = await (await pc.api('GET', '/api/portal/me/uploads')).json();
  assert.equal((await cDocIn.api('GET', `/api/portal/me/uploads/${list[0]?.id ?? 1}/content`)).status, 401);
  // A patient POST from a staff jar dies even earlier — it carries no
  // dc_pat_csrf cookie, so the portal CSRF pair refuses it before auth.
  const mp = multipartBody({}, { filename: 'x.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4') });
  assert.equal((await cDocIn.api('POST', '/api/portal/me/uploads', mp.body, { headers: mp.headers })).status, 403);

  assert.equal((await pc.api('GET', `/api/portal-staff/uploads?patientId=${pMain}`)).status, 401, 'patient dc_pat rejected');
  assert.equal((await pc.api('GET', '/api/portal-staff/uploads/1/content')).status, 401);
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/portal/me/uploads')).status, 401);
  assert.equal((await anon.api('GET', '/api/portal/me/billing')).status, 401);
});

// --- 7. rule 8: backup round-trip + migration idempotency/schema/header ------------------
// Runs LAST: the restores below rewind every table to an earlier point.

const uploadRows = () => t.db.prepare('SELECT * FROM patient_uploads ORDER BY id').all();

test('rule 8 round-trip + 048 idempotent re-run and schema pins', async () => {
  assert.ok(process.env.DENTCLINIC_DATA_DIR, 'run through `npm test` (the sandboxed runner): this test restores archives');

  async function stageAndRestore(buffer) {
    const uploadId = crypto.randomBytes(16).toString('hex');
    const up = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer, {
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(up.status, 200, 'archive staged');
    assert.equal((await cAdm.api('POST', '/api/backup/preview', { uploadId })).status, 200, 'preview validates');
    const res = await cAdm.api('POST', '/api/backup/restore', { uploadId });
    const body = await res.json();
    assert.equal(res.status, 200, `restore: ${JSON.stringify(body).slice(0, 200)}`);
  }

  // The fixtures from the tests above must be present (pOther's upload survived
  // test 3; test 1's row is on disk and in the table too).
  const before = uploadRows();
  assert.ok(before.length >= 1, 'fixture rows exist');

  // Half 1 — a post-048 archive carries patient_uploads (backup.js reads
  // sqlite_master) and restores it point-in-time.
  const exp = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exp.status, 200);
  const archive = Buffer.from(await exp.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n');
  const late = Number(
    t.db
      .prepare("INSERT INTO patient_uploads (patient_id, name, note, file_path, mime, size) VALUES (?, 'پس از آرشیو', '', 'late.pdf', 'application/pdf', 9)")
      .run(pMain).lastInsertRowid
  );
  await stageAndRestore(archive);
  assert.deepEqual(uploadRows(), before, 'the archived uploads table came back exactly');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_uploads WHERE id = ?').get(late).n, 0, 'point-in-time: the post-archive row is gone');

  // Half 2 — an archive from BEFORE 048 has no patient_uploads table at all (a
  // legacy v1 file without it): no row comes from it, the table is not a copy
  // target, and the live rows stay exactly as they were.
  t.db
    .prepare("INSERT INTO patient_uploads (patient_id, name, file_path, mime, size) VALUES (?, 'ردیف زنده پیش از بازگردانی قدیمی', 'live.pdf', 'application/pdf', 8)")
    .run(pMain);
  const liveBefore = uploadRows();
  const tables = {};
  for (const { name } of t.db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_migrations', 'patient_uploads')`
    )
    .all()) {
    tables[name] = t.db.prepare(`SELECT * FROM "${name}"`).all();
  }
  const v1 = zlib.gzipSync(Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 1, tables, files: {} })));
  await stageAndRestore(v1);
  assert.deepEqual(uploadRows(), liveBefore, 'a pre-048 archive leaves the live upload rows untouched');

  // Idempotent re-run: the same SQL verbatim without a new ledger row — 048 is
  // fully IF NOT EXISTS (the 044…047 pattern).
  const sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '048_patient_uploads.sql'), 'utf8');
  t.db.exec('BEGIN');
  try {
    t.db.exec(sql);
  } finally {
    t.db.exec('COMMIT');
  }
  assert.deepEqual(uploadRows(), liveBefore, 'no row changed by the re-run');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM _migrations WHERE name = '048_patient_uploads.sql'").get().n, 1, 'no ledger dup');
  assert.ok(t.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_pu_patient'").get(), 'index exists');

  // Schema as designed.
  const cols = Object.fromEntries(t.db.prepare('PRAGMA table_info(patient_uploads)').all().map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(cols), ['id', 'patient_id', 'name', 'note', 'file_path', 'mime', 'size', 'created_at']);
  assert.equal(cols.patient_id.notnull, 1);
  assert.equal(cols.note.dflt_value, "''", "note defaults to '' (the «غایب = ''» contract)");
  assert.equal(cols.created_at.dflt_value.includes('now'), true, 'created_at defaults to datetime(now)');
  const fks = t.db.prepare('PRAGMA foreign_key_list(patient_uploads)').all();
  assert.equal(fks.length, 1);
  assert.equal(fks[0].table, 'patients');
  assert.equal(fks[0].on_delete, 'CASCADE');

  // MIGRATION_POLICY §4 header.
  assert.ok(/048:\s*ADDITIVE/.test(sql), 'class declared in the first comment');
  assert.ok(sql.includes('CRITICAL_TABLES'), 'CRITICAL_TABLES position explained');
  assert.ok(sql.includes('restore'), 'old-backup restore behavior documented');
  assert.ok(sql.includes('idempotency') && /IF NOT EXISTS/.test(sql), 'idempotency stated and every CREATE guarded');
});
