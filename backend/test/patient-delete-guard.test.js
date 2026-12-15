import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// M17 — «گارد حذف بیمار». The guard used to count three chapters only (the
// RESTRICTed tables); every other per-patient table cascades, so a patient
// with prescriptions, a problem list, referrals, an admission (and with it the
// append-only handover ledger), live invoices, portal uploads or just an
// uploaded X-ray could be deleted with all of it gone in silence.
//
// Doctrine pinned here: any chapter of the medical record BLOCKS the delete
// (409 naming what the patient has, with counts); scheduling and communication
// are removed with the patient but said out loud first; the money ledger is
// kept, detached. Seeding is by direct insert — the guard is a COUNT, and the
// API paths that write these rows are covered by their own modules' tests.

let t;
let admin, doctor;
let ca, cd;

const count = (table, patientId) => t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE patient_id = ?`).get(patientId).n;
const impact = (id) => ca.api('GET', `/api/patients/${id}/deletion-impact`);
const remove = (id, c = ca) => c.api('DELETE', `/api/patients/${id}`);
const keys = (list) => list.map((c) => c.key);

// Each blocked chapter: [key, the words the refusal uses, its table, a seed
// that writes exactly ONE row]. The 409 must name exactly that chapter.
let invoiceSeq = 0;
const CHAPTERS = [
  ['visits', 'ویزیت بالینی', 'encounters', (id) => t.db.prepare("INSERT INTO encounters (patient_id, encounter_date) VALUES (?, '2026-12-01')").run(id)],
  ['history', 'شرح حال پزشکی', 'patient_medical_history', (id) => t.db.prepare("INSERT INTO patient_medical_history (patient_id, schema_version, data) VALUES (?, 1, '{}')").run(id)],
  ['followup', 'درخواست/کار پیگیری', 'service_requests', (id) => t.db.prepare("INSERT INTO service_requests (patient_id, title, ordered_date) VALUES (?, 'آزمایش خون', '2026-12-01')").run(id)],
  ['prescriptions', 'نسخه', 'prescriptions', (id) => t.db.prepare("INSERT INTO prescriptions (patient_id, drug_name, started_at) VALUES (?, 'متفورمین', '2026-12-01')").run(id)],
  ['problems', 'مسئله در فهرست مسائل', 'patient_problems', (id) => t.db.prepare("INSERT INTO patient_problems (patient_id, title) VALUES (?, 'فشار خون بالا')").run(id)],
  ['referrals', 'ارجاع بیرونی', 'referrals', (id) => t.db.prepare("INSERT INTO referrals (patient_id, kind, destination, sent_date) VALUES (?, 'lab', 'آزمایشگاه', '2026-12-01')").run(id)],
  ['inpatient', 'بستری', 'inpatient_admissions', (id) => t.db.prepare("INSERT INTO inpatient_admissions (patient_id, reason, admitted_at) VALUES (?, 'بستری کوتاه', '2026-12-01')").run(id)],
  ['followup_plans', 'برنامهٔ پیگیری', 'followup_plans', (id) => t.db.prepare("INSERT INTO followup_plans (patient_id, title, interval_days) VALUES (?, 'کنترل فشار خون', 30)").run(id)],
  ['invoices', 'فاکتور رسمی', 'invoices', (id) => t.db.prepare("INSERT INTO invoices (invoice_no, patient_id, issue_date) VALUES (?, ?, '2026-12-01')").run(`PG-${++invoiceSeq}`, id)],
  ['education', 'مطلب آموزشی', 'patient_education_shares', (id) => t.db.prepare("INSERT INTO patient_education_shares (patient_id, title) VALUES (?, 'کنترل فشار خون در خانه')").run(id)],
  ['portal_uploads', 'فایل ارسالی بیمار از پرتال', 'patient_uploads', (id) => t.db.prepare("INSERT INTO patient_uploads (patient_id, name, file_path, mime, size) VALUES (?, 'javab.jpg', 'x/javab.jpg', 'image/jpeg', 10)").run(id)],
  ['portal_vitals', 'علائم خوداظهاری بیمار', 'patient_vitals', (id) => t.db.prepare("INSERT INTO patient_vitals (patient_id, measured_at) VALUES (?, '2026-12-01')").run(id)],
  ['legacy_lists', 'سوابق پزشکی', 'patient_allergies', (id) => t.db.prepare("INSERT INTO patient_allergies (patient_id, value) VALUES (?, 'پنی‌سیلین')").run(id)],
  ['files', 'فایل پرونده', 'patient_files', (id) => t.db.prepare("INSERT INTO patient_files (patient_id, name) VALUES (?, 'تصویر قفسهٔ سینه')").run(id)],
  ['dental_chart', 'نمودار دندان', 'tooth_records', (id) => t.db.prepare('INSERT INTO tooth_records (patient_id, tooth_number) VALUES (?, 36)').run(id)],
  ['treatment_plans', 'طرح درمان', 'treatment_plans', (id) => t.db.prepare("INSERT INTO treatment_plans (patient_id, treatment) VALUES (?, 'ترمیم')").run(id)],
];

before(async () => {
  t = await boot();
  admin = t.makeUser('pg_adm', 'admin');
  doctor = t.makeUser('pg_doc', 'doctor'); // patients:edit — not enough to delete
  ca = t.client();
  cd = t.client();
  assert.equal((await ca.login(admin.username, admin.password)).status, 200);
  assert.equal((await cd.login(doctor.username, doctor.password)).status, 200);
});

after(async () => {
  await t.stop();
});

test('every chapter of the medical record blocks the delete — 409, the chapter named, nothing destroyed', async () => {
  for (const [key, label, table, seed] of CHAPTERS) {
    const patientId = t.makePatient(`بیمار فصل ${key}`);
    seed(patientId);
    assert.equal(count(table, patientId), 1, `${key}: fixture`);

    const preview = await impact(patientId);
    assert.equal(preview.status, 200, key);
    const body = await preview.json();
    assert.deepEqual(keys(body.blocked), [key], `${key}: the impact names the chapter`);

    const res = await remove(patientId);
    assert.equal(res.status, 409, `${key} must block the delete`);
    const refused = await res.json();
    assert.ok(refused.error.includes(label), `${key}: the refusal names it — ${refused.error}`);
    assert.deepEqual(keys(refused.chapters), [key]);

    assert.ok(t.db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId), `${key}: the patient is still there`);
    assert.equal(count(table, patientId), 1, `${key}: the record row is still there`);
  }
});

test('a claim is blocked too — it hangs off a treatment plan, which blocks first', async () => {
  const patientId = t.makePatient('بیمار مطالبه');
  const plan = t.db.prepare("INSERT INTO treatment_plans (patient_id, treatment) VALUES (?, 'ترمیم')").run(patientId);
  // A claim needs an insurer row; FKs are relaxed only for this fixture and
  // restored right after — the guard is a COUNT and owns no FK behaviour.
  t.db.exec('PRAGMA foreign_keys = OFF');
  try {
    t.db.prepare("INSERT INTO insurance_claims (treatment_plan_id, insurer_id, patient_id, amount) VALUES (?, 1, ?, 1000)").run(Number(plan.lastInsertRowid), patientId);
  } finally {
    t.db.exec('PRAGMA foreign_keys = ON');
  }
  const body = await (await impact(patientId)).json();
  assert.deepEqual(keys(body.blocked), ['treatment_plans', 'insurance_claims']);
});

test('several chapters are all named, each with its count', async () => {
  const patientId = t.makePatient('بیمار چند فصل');
  for (const drug of ['متفورمین', 'آتورواستاتین']) {
    t.db.prepare("INSERT INTO prescriptions (patient_id, drug_name, started_at) VALUES (?, ?, '2026-12-01')").run(patientId, drug);
  }
  t.db.prepare("INSERT INTO patient_problems (patient_id, title) VALUES (?, 'دیابت')").run(patientId);

  const res = await remove(patientId);
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.deepEqual(body.chapters.map((c) => [c.key, c.count]), [
    ['prescriptions', 2],
    ['problems', 1],
  ]);
  assert.equal(body.error, 'این پرونده قابل حذف نیست: 2 نسخه، 1 مسئله در فهرست مسائل ثبت‌شده دارد. سابقهٔ بالینی بدون بررسی از بین نمی‌رود.');
});

test('a VOID invoice does not block: only a draft or an issued one is a live document — but it is still announced', async () => {
  const voided = t.makePatient('بیمار فاکتور لغوشده');
  t.db.prepare("INSERT INTO invoices (invoice_no, patient_id, issue_date, status) VALUES (?, ?, '2026-12-01', 'cancelled')").run(`PG-void-${++invoiceSeq}`, voided);
  const preview = await (await impact(voided)).json();
  assert.deepEqual(keys(preview.blocked), []);
  assert.deepEqual(keys(preview.removed), ['invoices_cancelled'], 'the voided invoice goes with the patient — said first');
  assert.equal((await remove(voided)).status, 200);

  const draft = t.makePatient('بیمار فاکتور پیش‌نویس');
  t.db.prepare("INSERT INTO invoices (invoice_no, patient_id, issue_date, status) VALUES (?, ?, '2026-12-01', 'draft')").run(`PG-draft-${++invoiceSeq}`, draft);
  assert.equal((await remove(draft)).status, 409);
});

test('everything that goes with the patient is said first, and every detached ledger is named', async () => {
  const patientId = t.makePatient('بیمار فقط نوبت و حساب');
  const watcher = t.makeUser('pg_watcher', 'doctor');
  t.db.prepare("INSERT INTO appointments (patient_id, appt_date, appt_time, doctor) VALUES (?, '2026-12-20', '10:00', 'دکتر')").run(patientId);
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id, note) VALUES (?, ?, ?)').run(watcher.id, patientId, 'پیگیری فشار خون');
  t.db.prepare("INSERT INTO invoices (invoice_no, patient_id, issue_date, status) VALUES (?, ?, '2026-12-01', 'cancelled')").run(`PG-void-${++invoiceSeq}`, patientId);
  t.db.prepare("INSERT INTO appointment_requests (patient_id, preferred_date) VALUES (?, '2026-12-21')").run(patientId);
  t.db.prepare("INSERT INTO patient_messages (patient_id, sender, body) VALUES (?, 'patient', 'سلام')").run(patientId);
  t.db.prepare("INSERT INTO patient_access_codes (patient_id, code_hash, expires_at) VALUES (?, 'h', '2027-01-01')").run(patientId);
  const txn = t.db.prepare("INSERT INTO transactions (patient_id, amount, type) VALUES (?, 50000, 'in')").run(patientId);
  const audit = t.db.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, patient_id, reason) VALUES ('request_close_clean', 'service_requests', 1, ?, 'دمو')").run(patientId);
  const log = t.db.prepare("INSERT INTO assistant_log (kind, patient_id, prompt_version, status) VALUES ('lab_review', ?, 'p', 'ok')").run(patientId);
  const sms = t.db.prepare("INSERT INTO sms_outbox (patient_id, phone, body) VALUES (?, '09120000000', 'یادآور نوبت')").run(patientId);

  const preview = await (await impact(patientId)).json();
  assert.deepEqual(preview.blocked, []);
  assert.deepEqual(keys(preview.removed), ['appointments', 'watchlist', 'invoices_cancelled', 'portal_messages', 'portal_requests', 'access_codes']);
  assert.deepEqual(keys(preview.kept), ['transactions', 'clinical_audit_events', 'assistant_log', 'sms_outbox']);

  assert.equal((await remove(patientId)).status, 200);
  for (const table of ['appointments', 'patient_watchlist', 'invoices', 'appointment_requests', 'patient_messages', 'patient_access_codes']) {
    assert.equal(count(table, patientId), 0, `${table} removed with the patient`);
  }
  for (const [table, info] of [['transactions', txn], ['clinical_audit_events', audit], ['assistant_log', log], ['sms_outbox', sms]]) {
    const kept = t.db.prepare(`SELECT patient_id FROM ${table} WHERE id = ?`).get(Number(info.lastInsertRowid));
    assert.equal(kept.patient_id, null, `${table}: the row survives, detached`);
  }
});

test('the schema decides: every table tied to a patient is classified — blocked, removed or kept', () => {
  // Read from the database itself, so a future table with a patients FK fails
  // here until the guard learns to announce it. Nothing may cascade (or detach)
  // in silence.
  const tied = t.db
    .prepare("SELECT m.name AS tbl, p.on_delete AS ond FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) p WHERE p.[table] = 'patients' AND m.type = 'table'")
    .all();
  const classified = new Set([
    // blocked — a chapter of the record (RESTRICT or counted by the guard)
    'encounters', 'patient_medical_history', 'service_requests', 'follow_up_tasks', 'prescriptions', 'patient_problems',
    'referrals', 'inpatient_admissions', 'followup_plans', 'invoices', 'patient_education_shares', 'patient_uploads',
    'patient_vitals', 'patient_history', 'patient_allergies', 'patient_medications', 'patient_conditions',
    'patient_files', 'tooth_records', 'treatment_plans', 'insurance_claims',
    // removed with the patient, said first
    'appointments', 'appointment_requests', 'patient_messages', 'patient_access_codes', 'patient_watchlist',
    // kept, detached
    'transactions', 'inventory_movements', 'clinical_audit_events', 'assistant_log', 'sms_outbox',
  ]);
  const names = tied.map((r) => r.tbl);
  assert.deepEqual(names.filter((tbl) => !classified.has(tbl)).sort(), [], 'a table with a patients FK the guard does not announce');
  assert.deepEqual([...classified].filter((tbl) => !names.includes(tbl)).sort(), [], 'a classification with no table behind it');
  // The SET NULL tables are exactly the ones the guard keeps and names.
  assert.deepEqual(names.filter((_, i) => tied[i].ond === 'SET NULL').sort(), ['assistant_log', 'clinical_audit_events', 'inventory_movements', 'sms_outbox', 'transactions']);
});

test('the impact preview is guarded like the delete itself', async () => {
  const patientId = t.makePatient('بیمار گارد پیش‌نمایش');
  assert.equal((await remove(patientId, cd)).status, 403, 'a doctor (patients:edit) cannot delete');
  assert.equal((await cd.api('GET', `/api/patients/${patientId}/deletion-impact`)).status, 403, '…nor preview it');
  assert.equal((await t.client().api('GET', `/api/patients/${patientId}/deletion-impact`)).status, 401, 'signed out');
  assert.equal((await impact(999999)).status, 404);
  assert.ok(t.db.prepare('SELECT 1 FROM patients WHERE id = ?').get(patientId));
});
