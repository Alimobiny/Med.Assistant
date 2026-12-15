import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { isoToJalaliDisplay } from '../src/utils/jalaali.js';

// فهرست مسائل (POMR problem list, migration 037) — the end-to-end flow:
// a clinician asserts a problem → edits it with FREE status transitions →
// visits chain to it (سیر بیماری) → the course columns (تعداد ویزیت‌های
// پیوندی + آخرین ویزیت) reconstruct from the links → unlink undoes a
// mis-tagging. DELETE is refused (append-only), scope gates every operation
// (creation included), and validation/CSRF/module gates hold.

let t;
let c;
let strangerClient; // doctor with the same module grant but ZERO patient relation
let assistantClient; // patients:view, delegated a task on the patient → read scope
let noneClient; // inventory_manager — no patients access at all
let doctor;
let patientId;
let otherPatientId;
let encA1; // first visit of the patient (2026-10-02)
let encA2; // second visit of the patient (2026-10-20)
let encB; // a visit of ANOTHER patient
let problemId;

before(async () => {
  t = await boot();
  doctor = t.makeUser('pldoc', 'doctor');
  const stranger = t.makeUser('plstranger', 'doctor');
  const assistant = t.makeUser('plasst', 'assistant');
  const noAccess = t.makeUser('plinv', 'inventory_manager');
  patientId = t.makePatient('بیمار فهرست مسائل');
  otherPatientId = t.makePatient('بیمار دیگر مسائل');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  strangerClient = t.client();
  await strangerClient.login(stranger.username, stranger.password);
  assistantClient = t.client();
  await assistantClient.login(assistant.username, assistant.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);

  // The doctor authors visits for both patients → read/write scope (S04
  // source 4: encounters.created_by); the assistant is delegated a task on
  // the patient → read scope (source 2), the patient-scope.test.js fixture
  // pattern.
  encA1 = await (
    await c.api('POST', '/api/encounters', { patientId, date: '2026-10-02', chiefComplaint: 'ویزیت اول مسئله', status: 'completed' })
  ).json();
  encA2 = await (
    await c.api('POST', '/api/encounters', { patientId, date: '2026-10-20', chiefComplaint: 'ویزیت دوم مسئله', status: 'completed' })
  ).json();
  encB = await (
    await c.api('POST', '/api/encounters', { patientId: otherPatientId, date: '2026-10-11', chiefComplaint: 'ویزیت بیمار دیگر', status: 'completed' })
  ).json();
  await c.api('POST', '/api/lab-followup/tasks', { patientId, title: 'کار واگذاری برای دامنهٔ خواندن', dueDate: '2026-10-25', assignedTo: assistant.id });
});

after(async () => {
  await t.stop();
});

test('rejects unauthenticated, module-less and CSRF-less calls', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/problems?patientId=${patientId}`)).status, 401);
  assert.equal((await noneClient.api('GET', `/api/problems?patientId=${patientId}`)).status, 403);
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: 'مسئلهٔ بدون CSRF' }, { noCsrf: true })).status, 403);
  assert.equal((await c.api('GET', '/api/problems')).status, 400, 'patientId is required');
});

test('creates a clinician-asserted problem and lists it with zero course columns', async () => {
  const res = await c.api('POST', '/api/problems', {
    patientId,
    title: 'دیابت نوع ۲',
    onsetDate: '2024-05-01',
    note: 'تشخیص به قول پزشک',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, 'active', 'status defaults to active — never a smarter initial state');
  assert.equal(body.statusDisplay, 'فعال');
  assert.equal(body.onsetDate, '2024-05-01');
  assert.equal(body.encounterCount, 0);
  assert.equal(body.lastEncounterDate, null);
  problemId = body.id;

  const row = t.db.prepare('SELECT * FROM patient_problems WHERE id = ?').get(problemId);
  assert.equal(row.created_by, doctor.id);
  assert.equal(row.onset_date, '2024-05-01');

  const list = await (await c.api('GET', `/api/problems?patientId=${patientId}`)).json();
  assert.equal(list.problems.length, 1);
  assert.equal(list.problems[0].title, 'دیابت نوع ۲');
});

test('rejects invalid input: unknown field, empty/long title, bad date, bad status, missing patient', async () => {
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: 'x', severity: 'شدید' })).status, 400);
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: '   ' })).status, 400);
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: 'طولانی'.repeat(80) })).status, 400);
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: 'x', onsetDate: '2026-02-31' })).status, 400);
  assert.equal((await c.api('POST', '/api/problems', { patientId, title: 'x', status: 'gone' })).status, 400);
  assert.equal((await c.api('POST', '/api/problems', { patientId: 999999, title: 'x' })).status, 404);
});

test('an unrelated doctor is denied on read AND write (403), writing nothing', async () => {
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM patient_problems').get().n;
  assert.equal((await strangerClient.api('GET', `/api/problems?patientId=${patientId}`)).status, 403);
  // Creation is scope-gated too: a doctor with no relationship to the
  // patient asserts nothing about them.
  assert.equal((await strangerClient.api('POST', '/api/problems', { patientId, title: 'مسئلهٔ بدون رابطه' })).status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_problems').get().n, before, 'the denial wrote nothing');
});

test('a view-level user in scope reads the list but cannot assert problems', async () => {
  const res = await assistantClient.api('GET', `/api/problems?patientId=${patientId}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).problems.length, 1);
  assert.equal((await assistantClient.api('GET', `/api/problems?patientId=${patientId}&status=resolved`)).status, 200);
  assert.equal((await (await assistantClient.api('GET', `/api/problems?patientId=${patientId}&status=resolved`)).json()).problems.length, 0, 'status filter holds');
  assert.equal((await assistantClient.api('POST', '/api/problems', { patientId, title: 'مسئلهٔ بدون مجوز ثبت' })).status, 403);
});

test('edits fields; status transitions are free (clinician judgement); patient retarget is refused', async () => {
  const put = await c.api('PUT', `/api/problems/${problemId}`, { note: 'کنترل با دارو', onsetDate: '2024-06-15' });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).onsetDate, '2024-06-15');

  // Free transitions — forward to resolved AND back to active: the module
  // imposes no state machine on clinical judgement.
  for (const status of ['controlled', 'resolved', 'active']) {
    const res = await c.api('PUT', `/api/problems/${problemId}`, { status });
    assert.equal(res.status, 200, `transition to ${status} must be free`);
    assert.equal((await res.json()).status, status);
  }

  assert.equal((await c.api('PUT', `/api/problems/${problemId}`, { patientId: otherPatientId })).status, 400);
  assert.equal((await c.api('PUT', `/api/problems/${problemId}`, { title: 'x', severity: 'شدید' })).status, 400);
  assert.equal((await c.api('PUT', '/api/problems/999999', { title: 'x' })).status, 404);
});

test('refuses DELETE — the list is append-only; the row survives', async () => {
  const res = await c.api('DELETE', `/api/problems/${problemId}`);
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error.includes('حذف نمی‌شود'), 'the refusal says what to do instead');
  assert.ok(t.db.prepare('SELECT id FROM patient_problems WHERE id = ?').get(problemId), 'the row is still there');
});

test('links a visit to a problem idempotently; cross-patient link is refused', async () => {
  const link = await c.api('POST', '/api/problems/link', { encounterId: encA1.id, problemId });
  assert.equal(link.status, 200);
  assert.equal((await link.json()).alreadyLinked, false);

  const again = await c.api('POST', '/api/problems/link', { encounterId: encA1.id, problemId });
  assert.equal(again.status, 200, 're-asserting the same link is not an error');
  assert.equal((await again.json()).alreadyLinked, true);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM encounter_problems').get().n, 1, 'exactly one link row — idempotent');

  const cross = await c.api('POST', '/api/problems/link', { encounterId: encB.id, problemId });
  assert.equal(cross.status, 400, "the OTHER patient's visit never chains to this problem");
  assert.equal((await c.api('POST', '/api/problems/link', { encounterId: 999999, problemId })).status, 404);
  assert.equal((await c.api('POST', '/api/problems/link', { encounterId: encA1.id, problemId: 999999 })).status, 404);

  const ids = await (await c.api('GET', `/api/problems/encounter/${encA1.id}`)).json();
  assert.deepEqual(ids.problemIds, [problemId]);
  const none = await (await c.api('GET', `/api/problems/encounter/${encB.id}`)).json();
  assert.deepEqual(none.problemIds, []);
});

test('course columns count both linked visits and name the latest (سیر بیماری)', async () => {
  assert.equal((await c.api('POST', '/api/problems/link', { encounterId: encA2.id, problemId })).status, 200);
  const problems = (await (await c.api('GET', `/api/problems?patientId=${patientId}`)).json()).problems;
  const row = problems.find((p) => p.id === problemId);
  assert.equal(row.encounterCount, 2);
  assert.equal(row.lastEncounterDate, isoToJalaliDisplay('2026-10-20'), 'the LATER visit is the last step of the course');
});

test('unlink answers 404 when absent and 200 after; the course columns follow', async () => {
  assert.equal((await c.api('DELETE', `/api/problems/link/${encA2.id}/${problemId}`)).status, 200);
  assert.equal((await c.api('DELETE', `/api/problems/link/${encA2.id}/${problemId}`)).status, 404, 'a second unlink finds nothing');

  const ids = await (await c.api('GET', `/api/problems/encounter/${encA2.id}`)).json();
  assert.deepEqual(ids.problemIds, []);

  const problems = (await (await c.api('GET', `/api/problems?patientId=${patientId}`)).json()).problems;
  assert.equal(problems.find((p) => p.id === problemId).encounterCount, 1, 'back to one linked visit');
});
