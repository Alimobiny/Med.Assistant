import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { scopePatientIds, inPatientScope } from '../src/utils/patientScope.js';

// S04 (Path A) — patient-level read scope for clinical surfaces.
//
// One definition (utils/patientScope.js): watchlist ∪ assigned follow-up
// tasks (any status) ∪ owned service requests (any status) ∪ authored
// encounters ∪ recorded medical history. This file proves the definition
// itself and its enforcement on every gated read surface: lab-followup
// (requests/results/tasks/summary), encounters, medical-history and the
// tooth chart — lists are filtered, explicit out-of-scope ids are 403, no
// role (admin included) bypasses the boundary, and the module-level gate
// stays intact as the outer layer.

let t;
let docA; // doctor owning requests/results for patients A and B
let docB; // doctor with NO responsibility rows
let acct; // accountant — patients:view, no clinical role
let admin; // admin — must NOT bypass the scope
let asst; // assistant — gets a task assigned on patient A
let pA, pB, pC;
let reqA, reqB, resA, resB, encB, taskA;
let cA, cB, cAcc, cAdm, cAsst;

before(async () => {
  t = await boot();
  docA = t.makeUser('ps_docA', 'doctor');
  docB = t.makeUser('ps_docB', 'doctor');
  acct = t.makeUser('ps_acct', 'accountant');
  admin = t.makeUser('ps_adm', 'admin');
  asst = t.makeUser('ps_asst', 'assistant');
  pA = t.makePatient('بیمار دامنه آ');
  pB = t.makePatient('بیمار دامنه ب');
  pC = t.makePatient('بیمار دامنه پ');

  const mk = (u) => t.client();
  cA = mk(); cB = mk(); cAcc = mk(); cAdm = mk(); cAsst = mk();
  for (const [c, u] of [[cA, docA], [cB, docB], [cAcc, acct], [cAdm, admin], [cAsst, asst]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }

  // docA owns the follow-up chapter of A and B; B additionally has an
  // encounter (authored by docA) whose clinical note is the leak canary.
  reqA = await (await cA.api('POST', '/api/lab-followup/requests', { patientId: pA, title: 'درخواست آ', orderedDate: '2026-10-10' })).json();
  reqB = await (await cA.api('POST', '/api/lab-followup/requests', { patientId: pB, title: 'درخواست ب', orderedDate: '2026-10-10' })).json();
  resA = await (await cA.api('POST', `/api/lab-followup/requests/${reqA.id}/results`, { valueText: 'SECRET-RESULT-A', isAbnormal: true })).json();
  resB = await (await cA.api('POST', `/api/lab-followup/requests/${reqB.id}/results`, { valueText: 'SECRET-RESULT-B', isAbnormal: false })).json();
  encB = await (await cA.api('POST', '/api/encounters', { patientId: pB, chiefComplaint: 'شکایت ب', clinicalNote: 'SECRET-NOTE-B', assessment: 'ارزیابی ب', status: 'completed' })).json();
  // assistant is assigned an open task on patient A — the delegated-work source
  taskA = await (await cA.api('POST', '/api/lab-followup/tasks', { patientId: pA, title: 'کار واگذاری دستیار', dueDate: '2026-10-20', assignedTo: asst.id })).json();
});

after(async () => {
  await t.stop();
});

test('scope definition: watchlist ∪ assigned tasks ∪ owned requests ∪ authored rows', () => {
  assert.deepEqual(scopePatientIds(docA.id).sort(), [pA, pB].sort(), 'docA: owned requests + authored encounter');
  assert.deepEqual(scopePatientIds(docB.id), [], 'docB has no responsibility rows');
  assert.deepEqual(scopePatientIds(asst.id), [pA], 'assistant: the assigned task, exactly');
  assert.equal(inPatientScope(docA.id, pA), true);
  assert.equal(inPatientScope(docB.id, pA), false);
  assert.equal(inPatientScope(docA.id, 999999), false, 'a nonexistent patient is simply out of scope');
  assert.equal(inPatientScope(docA.id, 'not-a-number'), false, 'garbage ids deny, never throw');
});

test('GET /results: in-scope doctor reads the bodies; out-of-scope reader gets nothing', async () => {
  const own = await cA.api('GET', `/api/lab-followup/results?patientId=${pB}`);
  assert.equal(own.status, 200);
  assert.ok((await own.json()).some((r) => r.valueText === 'SECRET-RESULT-B'), 'the owner reads the result body');

  // docB: same module permission, zero responsibility — explicit id is 403…
  const deep = await cB.api('GET', `/api/lab-followup/results?patientId=${pB}`);
  assert.equal(deep.status, 403);
  assert.ok(!(JSON.stringify(await deep.json())).includes('SECRET-RESULT-B'), 'no body through the denial');
  // …and the unfiltered list is filtered, not a leak
  const list = await cB.api('GET', '/api/lab-followup/results');
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 0, 'out-of-scope doctor sees no result rows at all');
});

test('deep links: request/result/task details deny out-of-scope readers', async () => {
  assert.equal((await cB.api('GET', `/api/lab-followup/requests/${reqB.id}`)).status, 403);
  assert.equal((await cB.api('GET', `/api/lab-followup/tasks/${taskA.id}`)).status, 403);
  assert.equal((await cAcc.api('GET', `/api/lab-followup/requests/${reqA.id}`)).status, 403, 'patients:view without scope denies too');
  assert.equal((await cAsst.api('GET', `/api/lab-followup/requests/${reqA.id}`)).status, 200, 'the assigned assistant is in scope');
});

test('encounters: the author reads; outsiders get neither list rows nor the clinical note', async () => {
  const own = await cA.api('GET', `/api/encounters/${encB.id}`);
  assert.equal(own.status, 200);
  assert.equal((await own.json()).clinicalNote, 'SECRET-NOTE-B');

  const deep = await cAcc.api('GET', `/api/encounters/${encB.id}`);
  assert.equal(deep.status, 403);
  assert.ok(!(JSON.stringify(await deep.json())).includes('SECRET-NOTE-B'), 'no note text through the denial');
  const list = await cAcc.api('GET', '/api/encounters');
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 0, 'out-of-scope list is empty, no titles either');
  const byPatient = await cAcc.api('GET', `/api/encounters?patientId=${pB}`);
  assert.equal(byPatient.status, 403);
});

test('medical-history and tooth-chart follow the same boundary', async () => {
  await cA.api('PUT', `/api/patients/${pB}/medical-history`, { data: { chiefComplaint: { category: 'checkup' } } });
  assert.equal((await cA.api('GET', `/api/patients/${pB}/medical-history`)).status, 200, 'the recorder is in scope');
  assert.equal((await cAcc.api('GET', `/api/patients/${pB}/medical-history`)).status, 403);
  assert.equal((await cAcc.api('GET', `/api/patients/${pA}/tooth-chart`)).status, 403);
  assert.equal((await cA.api('GET', `/api/patients/${pA}/tooth-chart`)).status, 200);
});

test('no role bypasses the scope — admin included', async () => {
  assert.equal((await cAdm.api('GET', `/api/lab-followup/results?patientId=${pA}`)).status, 403, 'admin without responsibility is denied');
  // …and the honest way in is the self-service watchlist:
  assert.equal((await cAdm.api('POST', '/api/workstation/watchlist', { patientId: pA })).status, 201);
  const after = await cAdm.api('GET', `/api/lab-followup/results?patientId=${pA}`);
  assert.equal(after.status, 200, 'watching the patient puts it in scope');
  assert.ok((await after.json()).some((r) => r.valueText === 'SECRET-RESULT-A'));
});

test('the module gate stays the outer layer: patients:none still 403s', async () => {
  const invm = t.makeUser('ps_invm', 'inventory_manager');
  const cInv = t.client();
  await cInv.login(invm.username, invm.password);
  assert.equal((await cInv.api('GET', '/api/lab-followup/results')).status, 403);
  assert.equal((await cInv.api('GET', '/api/encounters')).status, 403);
});

test('lists and summary are scope-filtered; the assigned assistant sees their patient only', async () => {
  const tasks = await cAsst.api('GET', '/api/lab-followup/tasks?state=all');
  assert.equal(tasks.status, 200);
  const taskRows = await tasks.json();
  assert.ok(taskRows.length >= 1 && taskRows.every((r) => r.patientId === pA), 'only the assigned patient');

  const results = await cAsst.api('GET', '/api/lab-followup/results');
  assert.ok((await results.json()).some((r) => r.valueText === 'SECRET-RESULT-A'), 'delegated work grants result reading for that patient');

  const summary = await cAsst.api('GET', '/api/lab-followup/summary');
  assert.equal(summary.status, 200);
  const counts = await summary.json();
  assert.equal(counts.unreviewedResults, 1, 'summary counts only in-scope patients (A has one unreviewed, B is not the assistant\u2019s)');
  assert.ok(!(JSON.stringify(counts)).includes('SECRET'), 'counts never carry bodies');
});

test('id tampering in URL/query discloses nothing across the boundary', async () => {
  for (const url of [
    `/api/lab-followup/results?patientId=${pB + 1}`,
    `/api/lab-followup/requests/${reqB.id + 1000}`,
    `/api/encounters/${encB.id + 1000}`,
    `/api/patients/${pB + 1000}/tooth-chart`,
  ]) {
    const res = await cAcc.api('GET', url);
    assert.ok([403, 404].includes(res.status), `${url} must deny, got ${res.status}`);
    assert.ok(!(JSON.stringify(await res.json())).includes('SECRET'), `${url} must not leak clinical text`);
  }
});
