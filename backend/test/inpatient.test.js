import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// بستری و تحویل شیفت (migration 045) — the end-to-end flow: admit ( Jalali
// date on the wire → ISO row, default today) → the board list joins patient
// name/code + admitting doctor name + the handover count/stamp → append-only
// handover notes (صبح/عصر/شب) → the one-way discharge (409 the second time,
// 409 for a handover on a discharged row). Scope gates every operation
// (admission included) — and because ADMITTING does not itself create read
// scope, the doctor's scope comes from encounter authorship (the S13 lesson:
// create the encounter FIRST). The module gate holds for view-only users,
// unknown fields are rejected everywhere, the doctor reference must be a real
// doctor USER, and migration 045 re-executes as a no-op (the 044 pattern).

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WRITE_DENIED = 'شما اجازهٔ ثبت یا ویرایش اطلاعات بالینی این بیمار را ندارید.';
const READ_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

let t;
let c; // in-scope doctor (encounter author — S04 scope source 4)
let strangerClient; // doctor with the same module grant but ZERO patient relation
let viewerClient; // assistant (patients:view) delegated a task → read scope only
let noneClient; // inventory_manager — patients:none
let doctor;
let reception; // a real user, but NOT a doctor — the doctor-validation fixture
let patientId;
let admissionId;

before(async () => {
  t = await boot();
  doctor = t.makeUser('ipdoc', 'doctor');
  const stranger = t.makeUser('ipstranger', 'doctor');
  const assistant = t.makeUser('ipasst', 'assistant');
  const noAccess = t.makeUser('ipinv', 'inventory_manager');
  reception = t.makeUser('ipfront', 'reception');
  patientId = t.makePatient('بیمار بستری');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  strangerClient = t.client();
  await strangerClient.login(stranger.username, stranger.password);
  viewerClient = t.client();
  await viewerClient.login(assistant.username, assistant.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);

  // S13 lesson: the encounter comes FIRST — authoring it is what puts the
  // doctor inside the patient's scope (encounters.created_by, source 4).
  // Admitting alone would NOT create scope; the honest limit is pinned by the
  // stranger test below.
  const enc = await c.api('POST', '/api/encounters', { patientId, chiefComplaint: 'ویزیت پیش از بستری', status: 'completed' });
  assert.equal(enc.status, 201);
  // The assistant is delegated a task on the patient → read scope (source 2).
  await c.api('POST', '/api/lab-followup/tasks', { patientId, title: 'کار واگذاری برای دامنهٔ خواندن', dueDate: '2026-11-10', assignedTo: assistant.id });
});

after(async () => {
  await t.stop();
});

test('rejects unauthenticated, module-less and CSRF-less calls; bad status filter is a 400', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/inpatient')).status, 401);
  assert.equal((await noneClient.api('GET', '/api/inpatient')).status, 403);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x' }, { noCsrf: true })).status, 403);
  assert.equal((await c.api('GET', '/api/inpatient?status=weird')).status, 400);
});

test('admit happy path: 201, row lands active with today default, doctor + Jalali date recorded', async () => {
  const res = await c.api('POST', '/api/inpatient', {
    patientId,
    reason: ' наблюдение پس از بیوپسی — درد و تورم تحت کنترل',
    ward: 'تحت نظر',
    admittingDoctorId: doctor.id,
    admittedDate: '1405/08/13',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, 'active');
  assert.equal(body.statusDisplay, 'بستری');
  assert.equal(body.patientName, 'بیمار بستری');
  assert.equal(body.admittingDoctorId, doctor.id);
  assert.equal(body.admittedAt, '2026-11-04', 'Jalali 1405/08/13 → ISO 2026-11-04');
  assert.equal(body.admittedAtDisplay, '1405/08/13');
  assert.equal(body.handoverCount, 0);
  assert.equal(body.handoverLastAt, null);
  admissionId = body.id;

  const row = t.db.prepare('SELECT * FROM inpatient_admissions WHERE id = ?').get(admissionId);
  assert.equal(row.patient_id, patientId);
  assert.equal(row.admitting_doctor_id, doctor.id);
  assert.equal(row.ward, 'تحت نظر');
  assert.equal(row.status, 'active');
  assert.equal(row.discharged_at, null);
});

test('admit defaults: omitted doctor and date → NULL doctor, today, ward \'\'', async () => {
  const res = await c.api('POST', '/api/inpatient', { patientId, reason: 'بستری کوتاه برای پایش' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.admittingDoctorId, null);
  // Clinic-LOCAL today — the UTC ISO slice flaked in the 00:00–03:30 window.
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date());
  assert.ok([localToday, new Date().toISOString().slice(0, 10)].includes(body.admittedAt), `no date → clinic-local today (got ${body.admittedAt})`);
  assert.equal(body.ward, '');
});

test('handover append: 201 rows in DESC order, author + shift labels recorded', async () => {
  const first = await c.api('POST', `/api/inpatient/${admissionId}/handover`, { shift: 'morning', note: ' stable، درد با مسکن کنترل شد.' });
  assert.equal(first.status, 201);
  assert.equal((await first.json()).shiftDisplay, 'صبح');
  const second = await c.api('POST', `/api/inpatient/${admissionId}/handover`, { shift: 'night', note: 'تب ۳۸ درجه، سرم تر سویه شد.' });
  assert.equal(second.status, 201);

  const rows = t.db.prepare('SELECT * FROM shift_handovers WHERE admission_id = ? ORDER BY id').all(admissionId);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].author_id, doctor.id);
  assert.equal(rows[1].shift, 'night');

  // The panel read: newest first, with the author's display name.
  const list = await c.api('GET', `/api/inpatient/${admissionId}/handovers`);
  assert.equal(list.status, 200);
  const notes = await list.json();
  assert.equal(notes.length, 2);
  assert.equal(notes[0].shift, 'night', 'newest first');
  assert.equal(notes[0].authorName, 'ipdoc');
  assert.equal(notes[1].shiftDisplay, 'صبح');

  // The board list carries the aggregate: count 2 + a parsed last stamp.
  const board = await (await c.api('GET', '/api/inpatient?status=active')).json();
  const card = board.find((r) => r.id === admissionId);
  assert.equal(card.handoverCount, 2);
  assert.ok(card.handoverLastAt && card.handoverLastAt.date, 'the latest handover stamp is zone-formatted for display');
});

test('discharge: one-way close with summary; second discharge 409 Persian; handover after discharge 409', async () => {
  const res = await c.api('POST', `/api/inpatient/${admissionId}/discharge`, {
    dischargeSummary: ' stability؛ خروج با دارو و قرار ویزرت فردا.',
    dischargedDate: '1405/08/15',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'discharged');
  assert.equal(body.statusDisplay, 'ترخیص‌شده');
  assert.equal(body.dischargedAt, '2026-11-06');
  assert.equal(body.dischargeSummary.includes('stability'), true);

  const again = await c.api('POST', `/api/inpatient/${admissionId}/discharge`, { dischargeSummary: 'دوباره' });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'این بستری قبلاً ترخیص شده است.');

  const handover = await c.api('POST', `/api/inpatient/${admissionId}/handover`, { shift: 'morning', note: 'یادداشت بعد از ترخیص' });
  assert.equal(handover.status, 409);
  assert.equal((await handover.json()).error, 'این بستری ترخیص شده است؛ یادداشت شیفت جدید ندارد.');

  // History stays readable: the discharged episode lists under ?status=discharged.
  const history = await (await c.api('GET', '/api/inpatient?status=discharged')).json();
  assert.ok(history.some((r) => r.id === admissionId && r.dischargeSummary.length > 0));
  const active = await (await c.api('GET', '/api/inpatient?status=active')).json();
  assert.ok(!active.some((r) => r.id === admissionId), 'the closed episode left the active board');
});

test('an unrelated doctor is denied on admit, handover, discharge AND reads — writing nothing', async () => {
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM inpatient_admissions').get().n;
  const notesBefore = t.db.prepare('SELECT COUNT(*) AS n FROM shift_handovers').get().n;

  const ownPatient = t.makePatient('بیمارِ غریبه');
  // A stranger with NO relation to the patient (no encounter authored): the
  // module grant alone must not admit.
  const admit = await strangerClient.api('POST', '/api/inpatient', { patientId: ownPatient, reason: 'بستری بی‌ربط' });
  assert.equal(admit.status, 403);
  assert.equal((await admit.json()).error, WRITE_DENIED);
  const handover = await strangerClient.api('POST', `/api/inpatient/${admissionId}/handover`, { shift: 'morning', note: 'یادداشت بی‌ربط' });
  assert.equal(handover.status, 403);
  assert.equal((await handover.json()).error, WRITE_DENIED);
  const discharge = await strangerClient.api('POST', `/api/inpatient/${admissionId}/discharge`, { dischargeSummary: '' });
  assert.equal(discharge.status, 403);
  assert.equal((await discharge.json()).error, WRITE_DENIED);
  const handovers = await strangerClient.api('GET', `/api/inpatient/${admissionId}/handovers`);
  assert.equal(handovers.status, 403);
  assert.equal((await handovers.json()).error, READ_DENIED);

  // The board list is scope-bounded: the stranger authored nothing on this
  // patient, so the episode never rows their board.
  const board = await (await strangerClient.api('GET', '/api/inpatient')).json();
  assert.ok(!board.some((r) => r.id === admissionId));

  // Deep links by id deny the same way — no existence oracle (a missing id
  // and an out-of-scope id are indistinguishable).
  assert.equal((await strangerClient.api('POST', '/api/inpatient/999999/handover', { shift: 'morning', note: 'x' })).status, 403);
  assert.equal((await strangerClient.api('GET', '/api/inpatient/999999/handovers')).status, 403);
  assert.equal((await strangerClient.api('POST', '/api/inpatient/999999/discharge', {})).status, 403);

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM inpatient_admissions').get().n, before, 'the denials wrote nothing');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM shift_handovers').get().n, notesBefore);
});

test('a view-level user in scope reads the board but cannot write (module gate)', async () => {
  const res = await viewerClient.api('GET', '/api/inpatient?status=all');
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.ok(rows.length >= 2);
  assert.equal((await viewerClient.api('POST', '/api/inpatient', { patientId, reason: 'x' })).status, 403);
  const handover = await viewerClient.api('POST', `/api/inpatient/${admissionId}/handover`, { shift: 'morning', note: 'x' });
  assert.equal(handover.status, 403);
  assert.equal((await handover.json()).error, 'دسترسی لازم برای این بخش را ندارید.');
  assert.equal((await viewerClient.api('POST', `/api/inpatient/${admissionId}/discharge`, {})).status, 403);
});

test('jalali dates: accepted (also with Persian digits) and rejected — never silently rolled', async () => {
  const ok = await c.api('POST', '/api/inpatient', { patientId, reason: 'تاریخ معتبر', admittedDate: '۱۴۰۵/۰۸/۲۰' });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).admittedAt, '2026-11-11');

  // 1405/08/32 does not exist — isValidJalaliDate must refuse the roll-over.
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x', admittedDate: '1405/08/32' })).status, 400);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x', admittedDate: 'tomorrow' })).status, 400);
  // The discharge date validates the same way.
  const bad = await c.api('POST', `/api/inpatient/${admissionId}/discharge`, { dischargedDate: '1405/13/01' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'تاریخ ترخیص معتبر نیست.');
});

test('doctor validation: a real but non-doctor user id is rejected; unknown doctor ids too', async () => {
  const notDoctor = await c.api('POST', '/api/inpatient', { patientId, reason: 'x', admittingDoctorId: reception.id });
  assert.equal(notDoctor.status, 400);
  assert.equal((await notDoctor.json()).error, 'پزشک پذیرش انتخاب‌شده معتبر نیست.');
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x', admittingDoctorId: 999999 })).status, 400);
  // Empty string means «no doctor» — valid, not an error.
  const none = await c.api('POST', '/api/inpatient', { patientId, reason: 'x', admittingDoctorId: '' });
  assert.equal(none.status, 201);
  assert.equal((await none.json()).admittingDoctorId, null);
});

test('strict bodies: unknown fields, empty/long reason, long ward/note/summary, bad shift', async () => {
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x', severity: 'شدید' })).status, 400);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: '' })).status, 400);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'ی'.repeat(501) })).status, 400);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId, reason: 'x', ward: 'ب'.repeat(81) })).status, 400);
  assert.equal((await c.api('POST', '/api/inpatient', { patientId: 999999, reason: 'x' })).status, 404);

  // A fresh active admission for the handover-side checks.
  const fresh = await (await c.api('POST', '/api/inpatient', { patientId, reason: 'بستری برای بررسی بدنه' })).json();
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/handover`, { shift: 'dawn', note: 'x' })).status, 400);
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/handover`, { shift: 'morning', note: '' })).status, 400);
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/handover`, { shift: 'morning', note: 'ی'.repeat(1001) })).status, 400);
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/handover`, { shift: 'morning', note: 'x', author: 'کسی' })).status, 400);
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/discharge`, { dischargeSummary: 'خ'.repeat(2001) })).status, 400);
  assert.equal((await c.api('POST', `/api/inpatient/${fresh.id}/discharge`, { note: 'فیلد ناشناخته' })).status, 400);
});

test('045: اجرای دوبارهٔ فایل روی اسکیمای جدید بی‌اثر است (idempotent) و کامنت سیاست حاضر است', () => {
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM inpatient_admissions').get().n;
  const notesBefore = t.db.prepare('SELECT COUNT(*) AS n FROM shift_handovers').get().n;
  assert.ok(before >= 3, 'fixtures from the API tests above are present');

  // «اجبار به اجرای دوباره»: همان SQL عیناً بدون ردیف لجر جدید (الگوی
  // migration-s03-idempotency و تست 044) — 045 کاملاً IF NOT EXISTS است.
  const sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '045_inpatient.sql'), 'utf8');
  t.db.exec('BEGIN');
  try {
    t.db.exec(sql);
  } finally {
    t.db.exec('COMMIT');
  }

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM inpatient_admissions').get().n, before, 'هیچ ردیفی تغییر نکرد');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM shift_handovers').get().n, notesBefore);
  for (const idx of ['idx_inpatient_admissions_status', 'idx_shift_handovers_admission']) {
    assert.ok(t.db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(idx), `ایندکس ${idx} باید وجود داشته باشد`);
  }
  // Policy checklist (بند ۴ MIGRATION_POLICY.md): the class declaration, the
  // deliberate non-registration in CRITICAL_TABLES and the restore row must
  // be stated in the header comment.
  assert.ok(/045:\s*ADDITIVE/.test(sql), 'طبقهٔ ADDITIVE در کامنت اول اعلام شده');
  assert.ok(sql.includes('CRITICAL_TABLES'), 'موقعیت جدول در CRITICAL_TABLES توضیح داده شده');
  assert.ok(sql.includes('restore'), 'رفتار restore بکاپ قدیمی‌تر مستند است');
  assert.ok(/IF NOT EXISTS/.test(sql), 'همهٔ CREATEها IF NOT EXISTS دارند');
});
