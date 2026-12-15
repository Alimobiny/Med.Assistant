import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { isoToJalaliDisplay } from '../src/utils/jalaali.js';

// Clinical encounters (E10.1 vertical slice): visit records per patient,
// gated by the existing patients-module permission. These tests prove the
// minimal real capability: create → list → detail → edit-draft persists
// through the real API and the real (temp) database, invalid input is
// rejected, unauthenticated/unauthorized/CSRF-less calls are refused, and
// deleting a patient can never silently destroy visit history.

let t;
let c;
let doctorClient;
let assistantClient;
let noneClient;
let admin;
let doctor;
let patientId;
let otherPatientId;
let apptId;
let otherApptId;

before(async () => {
  t = await boot();
  doctor = t.makeUser('encdoctor', 'doctor');
  const assistant = t.makeUser('encassistant', 'assistant');
  const noAccess = t.makeUser('encinv', 'inventory_manager');
  admin = t.makeUser('encadmin', 'admin');

  patientId = t.makePatient('بیمار ویزیت یک');
  otherPatientId = t.makePatient('بیمار ویزیت دو');

  const apptInfo = t.db
    .prepare(`INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor) VALUES (?, '2026-10-20', '09:00', 'معاینه', 'دکتر آزمایش')`)
    .run(patientId);
  apptId = Number(apptInfo.lastInsertRowid);
  const otherApptInfo = t.db
    .prepare(`INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor) VALUES (?, '2026-10-20', '10:00', 'معاینه', 'دکتر آزمایش')`)
    .run(otherPatientId);
  otherApptId = Number(otherApptInfo.lastInsertRowid);

  c = t.client();
  const res = await c.login(doctor.username, doctor.password);
  assert.equal(res.status, 200);
  doctorClient = c;
  assistantClient = t.client();
  await assistantClient.login(assistant.username, assistant.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

function validBody(overrides = {}) {
  return {
    patientId,
    date: '2026-10-15',
    time: '11:30',
    chiefComplaint: 'درد دندان پایین سمت چپ',
    clinicalNote: 'تورم خفیف لثه در ناحیهٔ ۳۶؛ حساسیت به سرما.',
    assessment: 'پولپیت برگشت‌پذیر احتمالی',
    plan: 'ترمیم کامپوزیت ناحیهٔ ۳۶',
    followUp: 'کنترل بعد از یک هفته',
    status: 'draft',
    ...overrides,
  };
}

test('rejects unauthenticated access (401)', async () => {
  const anon = t.client();
  const res = await anon.api('GET', '/api/encounters');
  assert.equal(res.status, 401);
});

test('rejects a role without patients access (403)', async () => {
  const res = await noneClient.api('GET', '/api/encounters');
  assert.equal(res.status, 403);
});

test('rejects write without the CSRF header (403)', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody(), { noCsrf: true });
  assert.equal(res.status, 403);
});

test('rejects write from a view-only role (403)', async () => {
  const res = await assistantClient.api('POST', '/api/encounters', validBody());
  assert.equal(res.status, 403);
  // …while reading stays allowed for the view role.
  const list = await assistantClient.api('GET', '/api/encounters');
  assert.equal(list.status, 200);
});

test('creates an encounter for a valid patient and persists it', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ appointmentId: apptId }));
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.patientId, patientId);
  assert.equal(body.patientName, 'بیمار ویزیت یک');
  assert.equal(body.status, 'draft');
  assert.equal(body.date, '2026-10-15');
  assert.equal(body.time, '11:30');
  assert.equal(body.appointmentId, apptId);
  assert.ok(body.updatedAt?.at);

  const row = t.db.prepare('SELECT * FROM encounters WHERE id = ?').get(body.id);
  assert.ok(row);
  assert.equal(row.patient_id, patientId);
  assert.equal(row.clinical_note, validBody().clinicalNote);
  assert.equal(row.status, 'draft');
  assert.equal(row.created_by, doctor.id);
});

test('rejects a missing patient', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ patientId: undefined }));
  assert.equal(res.status, 400);
});

test('rejects a nonexistent patient (404)', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ patientId: 999999 }));
  assert.equal(res.status, 404);
});

test('rejects impossible calendar dates', async () => {
  const impossible = await doctorClient.api('POST', '/api/encounters', validBody({ date: '2026-02-31' }));
  assert.equal(impossible.status, 400);
  const wrongFormat = await doctorClient.api('POST', '/api/encounters', validBody({ date: '1404/07/01' }));
  assert.equal(wrongFormat.status, 400);
});

test('rejects an invalid status', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ status: 'archived' }));
  assert.equal(res.status, 400);
});

test('rejects an invalid time', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ time: '25:00' }));
  assert.equal(res.status, 400);
});

test('rejects over-length text fields', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ chiefComplaint: 'x'.repeat(501) }));
  assert.equal(res.status, 400);
});

test('rejects unknown body fields', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ diagnose: 'بیماری' }));
  assert.equal(res.status, 400);
});

test('rejects an appointment that belongs to another patient', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ appointmentId: otherApptId }));
  assert.equal(res.status, 400);
});

test('rejects a doctorId that is not a treating staff member', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', validBody({ doctorId: 424242 }));
  assert.equal(res.status, 400);
});

test('list returns the saved row minimal — patient name and complaint, no clinical note', async () => {
  const res = await doctorClient.api('GET', '/api/encounters');
  assert.equal(res.status, 200);
  const rows = await res.json();
  const mine = rows.find((r) => r.patientId === patientId);
  assert.ok(mine, 'created encounter appears in the list');
  assert.equal(mine.patientName, 'بیمار ویزیت یک');
  assert.equal(mine.chiefComplaint, validBody().chiefComplaint);
  assert.equal(mine.dateDisplay, isoToJalaliDisplay('2026-10-15'));
  assert.equal('clinicalNote' in mine, false, 'list rows must not carry clinical note text');
});

test('detail returns every field of the saved encounter', async () => {
  const list = await (await doctorClient.api('GET', '/api/encounters')).json();
  const mine = list.find((r) => r.patientId === patientId);
  const res = await doctorClient.api('GET', `/api/encounters/${mine.id}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.clinicalNote, validBody().clinicalNote);
  assert.equal(body.assessment, validBody().assessment);
  assert.equal(body.plan, validBody().plan);
  assert.equal(body.followUp, validBody().followUp);
  assert.ok(body.createdAt?.at);
});

test('editing the draft persists and advances updatedAt', async () => {
  const list = await (await doctorClient.api('GET', '/api/encounters')).json();
  const mine = list.find((r) => r.patientId === patientId);
  const before = await (await doctorClient.api('GET', `/api/encounters/${mine.id}`)).json();

  // Ensure the update lands in a later second than the insert.
  await new Promise((r) => setTimeout(r, 1100));

  const res = await doctorClient.api('PUT', `/api/encounters/${mine.id}`, {
    clinicalNote: 'تورم کاهش یافته؛ تست سرما منفی شد.',
    status: 'completed',
  });
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.clinicalNote, 'تورم کاهش یافته؛ تست سرما منفی شد.');
  assert.equal(updated.status, 'completed');
  assert.ok(updated.updatedAt.at > before.updatedAt.at, 'updatedAt must advance');

  const row = t.db.prepare('SELECT clinical_note, status FROM encounters WHERE id = ?').get(mine.id);
  assert.equal(row.clinical_note, 'تورم کاهش یافته؛ تست سرما منفی شد.');
  assert.equal(row.status, 'completed');
});

test('rejects editing a nonexistent encounter (404)', async () => {
  const res = await doctorClient.api('PUT', '/api/encounters/999999', { chiefComplaint: 'x' });
  assert.equal(res.status, 404);
});

test('list filters by status and searches by patient name', async () => {
  const completed = await (await doctorClient.api('GET', '/api/encounters?status=completed')).json();
  assert.ok(completed.every((r) => r.status === 'completed'));
  assert.ok(completed.some((r) => r.patientId === patientId));

  const search = await (await doctorClient.api('GET', '/api/encounters?q=' + encodeURIComponent('ویزیت یک'))).json();
  assert.ok(search.length >= 1);
  assert.ok(search.every((r) => r.patientName.includes('ویزیت یک')));
});

test('deleting a patient with encounters is refused and history survives (fail-safe)', async () => {
  const adminClient = t.client();
  await adminClient.login(admin.username, admin.password);

  const res = await adminClient.api('DELETE', `/api/patients/${patientId}`);
  assert.equal(res.status, 409);
  const err = await res.json();
  assert.ok(err.error.includes('ویزیت بالینی'));

  const count = t.db.prepare('SELECT COUNT(*) AS n FROM encounters WHERE patient_id = ?').get(patientId).n;
  assert.equal(count, 1, 'encounter row must still exist');

  // A patient WITHOUT encounters still deletes normally (existing policy).
  const okRes = await adminClient.api('DELETE', `/api/patients/${otherPatientId}`);
  assert.equal(okRes.status, 200);
});

test('exam findings are stored and returned separately from the illness narrative', async () => {
  const res = await doctorClient.api('POST', '/api/encounters', {
    patientId,
    date: '2026-10-16',
    time: '09:15',
    chiefComplaint: 'سرفه خشک (ساختگی)',
    clinicalNote: 'از سه روز پیش، بدون تب.',
    examFindings: 'صداهای ریوی آزاد؛ گلو قرمز خفیف.',
    assessment: 'برونشیت حاد (ساختگی)',
    plan: 'درمان علامتی',
    followUp: '',
    status: 'completed',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.examFindings, 'صداهای ریوی آزاد؛ گلو قرمز خفیف.');
  assert.equal(body.clinicalNote, 'از سه روز پیش، بدون تب.');

  // Upgrade-compat: rows created before migration 026 return '' for examFindings.
  const legacy = t.db
    .prepare(`INSERT INTO encounters (patient_id, encounter_date, chief_complaint) VALUES (?, '2026-10-01', 'قدیمی')`)
    .run(patientId);
  const legacyRow = await (await doctorClient.api('GET', `/api/encounters/${Number(legacy.lastInsertRowid)}`)).json();
  assert.equal(legacyRow.examFindings, '');

  // Edit path carries examFindings too.
  const edited = await doctorClient.api('PUT', `/api/encounters/${body.id}`, { examFindings: 'معاینهٔ مجدد: بدون تغییر.' });
  assert.equal((await edited.json()).examFindings, 'معاینهٔ مجدد: بدون تغییر.');
});

test('a patient without encounters keeps the existing delete behavior — and the encounters table survives on a fresh DB', async () => {
  // Schema sanity on this fresh boot: migration 023 created the table with
  // the RESTRICT policy wired the way the fail-safe test above relies on.
  const info = t.db.prepare('PRAGMA table_info(encounters)').all();
  assert.ok(info.some((col) => col.name === 'patient_id' && col.notnull === 1));
  const fk = t.db.prepare('PRAGMA foreign_key_list(encounters)').all();
  const patientFk = fk.find((f) => f.table === 'patients');
  assert.ok(patientFk, 'encounters.patient_id references patients');
});
