import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot } from './helpers.js';

// S11 → S13 (updated at the S12-B decision lock): characterization of the
// WRITE paths in the clinical modules (encounters, medical-history,
// lab-followup, workstation). Reads on every one of these surfaces are
// patient-scope bounded (patient-scope.test.js, S04/S05); until S11 the
// writes followed their module/capability gates only — the recorded S05/S06
// design. S13 (OD-S11-01/02/03, decision doc 01_S12B_DECISIONS.md)
// deliberately REVERSED that: writes on existing records now also require a
// valid relationship (inPatientScope / plan owner / task creator-or-assignee
// per exception X5), patientId on encounters is immutable, and the
// capability gates (clinical:edit, clinical_override) sit ON TOP of the
// relation check, not instead of it.
// This file pins the real behavior and proves the negative layers that
// exist: anonymous 401, module 403, capability 403 and override fail-closed
// leave the database byte-identical; 404/409 guards change nothing; and
// out-of-scope holders — admin and unrelated doctors included — are DENIED
// with before/after table diffs proving nothing landed.

let t;
let pIn, pOther;
let docIn, docOut, recep, hyg, asst, admin;
let cIn, cOut, cRec, cHyg, cAsst, cAdm;
let encIn, reqIn, resIn, taskIn, taskRev;
const ANON_CSRF = { extraCookie: 'dc_csrf=s11-anon', headers: { 'X-CSRF-Token': 's11-anon' } };

// Whole-database fingerprint — a denied write must leave nothing behind
// anywhere (the mission's before/after requirement, not just status codes).
function tableFingerprints() {
  const names = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .filter((n) => /^[a-z_]+$/.test(n))
    .sort();
  const out = {};
  for (const n of names) {
    out[n] = crypto.createHash('sha256').update(JSON.stringify(t.db.prepare(`SELECT * FROM ${n}`).all())).digest('hex');
  }
  return out;
}
function changedTables(before, after) {
  return Object.keys(before).filter((k) => before[k] !== after[k]);
}

// patients:edit write paths aimed at real fixture rows.
function moduleWriteTargets() {
  return [
    ['POST', '/api/encounters', { patientId: pIn, chiefComplaint: 'S11-SWEEP' }],
    ['PUT', `/api/encounters/${encIn.id}`, { clinicalNote: 'S11-SWEEP' }],
    ['PUT', `/api/patients/${pIn}/medical-history`, { data: { chiefComplaint: { category: 'checkup' } } }],
    ['POST', '/api/lab-followup/requests', { patientId: pIn, title: 'S11-SWEEP' }],
    ['PUT', `/api/lab-followup/requests/${reqIn.id}`, { title: 'S11-SWEEP' }],
    ['POST', `/api/lab-followup/requests/${reqIn.id}/close`, { reason: 'S11-SWEEP' }],
    ['POST', '/api/lab-followup/tasks', { patientId: pIn, title: 'S11-SWEEP', dueDate: '2026-11-02' }],
    ['PUT', `/api/lab-followup/tasks/${taskIn.id}`, { title: 'S11-SWEEP' }],
    ['POST', `/api/lab-followup/tasks/${taskIn.id}/complete`, {}],
    ['POST', `/api/lab-followup/tasks/${taskIn.id}/cancel`, { reason: 'S11-SWEEP' }],
    ['POST', '/api/workstation/watchlist', { patientId: pIn }],
  ];
}

// clinical:edit decision writes (S03) aimed at real fixture rows.
function clinicalWriteTargets() {
  return [
    ['POST', `/api/lab-followup/requests/${reqIn.id}/results`, { valueText: 'S11-SWEEP' }],
    ['POST', `/api/lab-followup/results/${resIn.id}/review`, { action: 'no_action', note: 'S11-SWEEP' }],
    ['POST', `/api/lab-followup/tasks/${taskRev.id}/review`, { note: 'S11-SWEEP' }],
  ];
}

before(async () => {
  t = await boot();
  pIn = t.makePatient('بیمار-س۱۱-ماژول-داخل');
  pOther = t.makePatient('بیمار-س۱۱-ماژول-بیرون');

  docIn = t.makeUser('s11_min', 'doctor'); // owns the fixture chapter on pIn → in scope
  docOut = t.makeUser('s11_mout', 'doctor'); // zero responsibility rows → out of scope everywhere
  recep = t.makeUser('s11_mrec', 'reception'); // patients:edit, no clinical
  hyg = t.makeUser('s11_mhyg', 'hygienist'); // patients:edit, no clinical
  asst = t.makeUser('s11_mast', 'assistant'); // patients:view only
  admin = t.makeUser('s11_madm', 'admin'); // patients:full, no clinical, no override

  cIn = t.client(); cOut = t.client(); cRec = t.client(); cHyg = t.client(); cAsst = t.client(); cAdm = t.client();
  for (const [c, u] of [[cIn, docIn], [cOut, docOut], [cRec, recep], [cHyg, hyg], [cAsst, asst], [cAdm, admin]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }

  // docIn's chapter on pIn, built through the real API (owner/author of every
  // row → read scope on pIn through sources 3/4).
  encIn = await (await cIn.api('POST', '/api/encounters', { patientId: pIn, chiefComplaint: 'S11-CC', clinicalNote: 'S11-SECRET-NOTE-IN', status: 'completed' })).json();
  reqIn = await (await cIn.api('POST', '/api/lab-followup/requests', { patientId: pIn, title: 'S11-SECRET-REQ-IN' })).json();
  resIn = await (await cIn.api('POST', `/api/lab-followup/requests/${reqIn.id}/results`, { valueText: 'S11-SECRET-RESULT-IN', isAbnormal: true })).json();
  taskIn = await (await cIn.api('POST', '/api/lab-followup/tasks', { patientId: pIn, title: 'S11-SECRET-TASK-IN', dueDate: '2026-11-01' })).json();
  taskRev = await (await cIn.api('POST', '/api/lab-followup/tasks', { patientId: pIn, title: 'S11-REVIEW-TASK', dueDate: '2026-11-01', reviewRequired: true })).json();

  // docIn's own watch row (source 1) for the self-bound delete test.
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(docIn.id, pIn);
});

after(async () => {
  await t.stop();
});

test('module-write sweep — anonymous (csrf echo passes, auth fails): 401 everywhere, DB byte-identical', async () => {
  const anon = t.client();
  for (const [method, url, body] of moduleWriteTargets()) {
    const before = tableFingerprints();
    const res = await anon.api(method, url, body, ANON_CSRF);
    assert.equal(res.status, 401, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('module-write sweep — patients:view without edit (assistant): 403 everywhere, DB byte-identical', async () => {
  for (const [method, url, body] of moduleWriteTargets()) {
    const before = tableFingerprints();
    const res = await cAsst.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('clinical-decision sweep — every role WITHOUT the clinical capability: 403 everywhere, DB byte-identical', async () => {
  // S03 migration 029: clinical:edit is fail-closed for every role except
  // doctor — patients:edit/full does NOT reach the decision writes.
  for (const client of [cAsst, cRec, cHyg, cAdm]) {
    for (const [method, url, body] of clinicalWriteTargets()) {
      const before = tableFingerprints();
      const res = await client.api(method, url, body);
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
    }
  }
});

test('override-close is fail-closed for every seeded role — admin and doctor included', async () => {
  for (const [client, who] of [[cAdm, 'admin'], [cIn, 'doctor'], [cRec, 'reception']]) {
    const before = tableFingerprints();
    const res = await client.api('POST', `/api/lab-followup/results/${resIn.id}/override-close`, { reason: 'S11-TRY' });
    assert.equal(res.status, 403, `${who} must not reach the break-glass module (never seeded)`);
    assert.deepEqual(changedTables(before, tableFingerprints()), []);
  }
  const anon = t.client();
  const before = tableFingerprints();
  assert.equal((await anon.api('POST', `/api/lab-followup/results/${resIn.id}/override-close`, { reason: 'S11-TRY' }, ANON_CSRF)).status, 401);
  assert.deepEqual(changedTables(before, tableFingerprints()), []);
});

test('out-of-scope doctor (clinical:edit) is DENIED on another doctor\'s request — the capability alone no longer decides (OD-S11-03)', async () => {
  // S13 reversal of the former capability-only pin: the decision writes now
  // also require a patient relationship. An unrelated doctor holding
  // clinical:edit gets a uniform 403 and nothing lands anywhere.
  const before = tableFingerprints();
  const rec = await cOut.api('POST', `/api/lab-followup/requests/${reqIn.id}/results`, { valueText: 'S11-DOCOUT-RESULT', isAbnormal: true });
  assert.equal(rec.status, 403);
  const review = await cOut.api('POST', `/api/lab-followup/results/${resIn.id}/review`, { action: 'no_action', note: 'S11-DOCOUT-DECISION' });
  assert.equal(review.status, 403);

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'neither write left a trace');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM lab_results WHERE reviewed_by = ?').get(docOut.id).c, 0, 'no decision is attributed to the out-of-scope doctor');
  assert.equal(t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(reqIn.id).status, 'result_ready', 'docIn\'s request chapter was never closed by a stranger');
});

test('out-of-scope reception cannot rewrite a doctor\'s encounter note NOR retarget it to another patient (OD-S11-01/02)', async () => {
  // S13 reversal of the former module-gate-only pin: PUT /api/encounters/:id
  // now requires a patient relationship, and patientId is immutable.
  const before = tableFingerprints();
  const rewrite = await cRec.api('PUT', `/api/encounters/${encIn.id}`, { clinicalNote: 'S11-RECEP-REWRITE' });
  assert.equal(rewrite.status, 403);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'denied rewrite left nothing behind');
  assert.notEqual(t.db.prepare('SELECT clinical_note FROM encounters WHERE id = ?').get(encIn.id).clinical_note, 'S11-RECEP-REWRITE');

  // The author (source 4) still can; the identity guard then rejects a
  // retarget attempt outright while the row keeps its original patient.
  const retarget = await cIn.api('PUT', `/api/encounters/${encIn.id}`, { patientId: pOther });
  assert.equal(retarget.status, 400, 'retargeting is explicitly refused (OD-S11-02)');
  const bodyText = JSON.stringify(await retarget.json());
  assert.equal(bodyText.includes('تغییر بیمار'), true, 'the explicit Persian rejection message is returned');
  const row = t.db.prepare('SELECT patient_id, created_by FROM encounters WHERE id = ?').get(encIn.id);
  assert.equal(row.patient_id, pIn, 'the clinical note still belongs to the original patient');
  assert.equal(row.created_by, docIn.id, 'authorship unchanged');

  // The author keeps reading and editing his own note; a stranger still cannot.
  assert.equal((await cIn.api('GET', `/api/encounters/${encIn.id}`)).status, 200);
  assert.equal((await cRec.api('GET', `/api/encounters/${encIn.id}`)).status, 403, 'the out-of-scope writer gains no read scope');
  assert.equal((await cIn.api('GET', `/api/lab-followup/requests?patientId=${pIn}`)).status, 200);
});

test('out-of-scope hygienist is DENIED on another team\'s follow-up task (OD-S11-01, exception X5)', async () => {
  const before = tableFingerprints();
  const res = await cHyg.api('POST', `/api/lab-followup/tasks/${taskIn.id}/complete`, {});
  assert.equal(res.status, 403);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'denied execution left nothing behind');
  assert.equal(t.db.prepare('SELECT done_by FROM follow_up_tasks WHERE id = ?').get(taskIn.id).done_by, null, 'execution is attributed to nobody');
});

test('writing intake grants the documented read scope (OD-S06-06 sources 4/5, task assignment source 2)', async () => {
  // Encounter authorship: out of scope before, author after.
  assert.equal((await cOut.api('GET', `/api/encounters?patientId=${pIn}`)).status, 403, 'docOut starts outside pIn');
  const enc = await cOut.api('POST', '/api/encounters', { patientId: pIn, chiefComplaint: 'S11-INTAKE', status: 'completed' });
  assert.equal(enc.status, 201);
  assert.equal((await cOut.api('GET', `/api/encounters?patientId=${pIn}`)).status, 200, 'authoring the encounter puts pIn in scope');

  // Structured history: reception records the intake history (the exact
  // front-desk flow the module comment documents) and becomes a reader.
  assert.equal((await cRec.api('GET', `/api/patients/${pIn}/medical-history`)).status, 403, 'reception starts outside pIn');
  const put = await cRec.api('PUT', `/api/patients/${pIn}/medical-history`, { data: { chiefComplaint: { category: 'checkup' } } });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).updatedBy, recep.id, 'updated_by names the recorder');
  assert.equal((await cRec.api('GET', `/api/patients/${pIn}/medical-history`)).status, 200, 'recording the history puts pIn in scope');

  // Assigned task: assignment is a scope source for the assignee.
  const task = await cOut.api('POST', '/api/lab-followup/tasks', { patientId: pIn, title: 'S11-DOCOUT-TASK', dueDate: '2026-11-03', assignedTo: docOut.id });
  assert.equal(task.status, 201);
  assert.equal((await cOut.api('GET', `/api/lab-followup/tasks?patientId=${pIn}`)).status, 200, 'the assignee can now list pIn tasks');
});

test('nonexistent targets: 404 everywhere, DB byte-identical, no payload echo', async () => {
  const before = tableFingerprints();
  const calls = [
    ['POST', '/api/lab-followup/requests', { patientId: 999999, title: 'S11-GHOST' }],
    ['POST', '/api/lab-followup/requests/999999/results', { valueText: 'S11-GHOST' }],
    ['POST', '/api/lab-followup/results/999999/review', { action: 'no_action', note: 'S11-GHOST' }],
    ['PUT', '/api/lab-followup/tasks/999999', { title: 'S11-GHOST' }],
    ['POST', '/api/lab-followup/tasks/999999/complete', {}],
    ['POST', '/api/lab-followup/tasks/999999/cancel', { reason: 'S11-GHOST' }],
    ['PUT', '/api/encounters/999999', { clinicalNote: 'S11-GHOST' }],
    ['PUT', '/api/patients/999999/medical-history', { data: { chiefComplaint: { category: 'checkup' } } }],
    ['POST', '/api/workstation/watchlist', { patientId: 999999 }],
  ];
  for (const [method, url, body] of calls) {
    const res = await cOut.api(method, url, body); // doctor holds every gate these routes check
    assert.equal(res.status, 404, `${method} ${url}`);
    assert.equal((JSON.stringify(await res.json())).includes('S11-GHOST'), false, `${url} must not echo the payload`);
  }
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'ghost writes changed nothing');
});

test('state guards answer 409 with the DB byte-identical (reviewed/done/closed/non-review)', async () => {
  // The fixtures' owner (docIn — request owner, in scope) drives the state
  // machine to its terminal states first, then every repeat hits a 409.
  const fresh = await cIn.api('POST', `/api/lab-followup/requests/${reqIn.id}/results`, { valueText: 'S13-STATE-RESULT' });
  assert.equal(fresh.status, 201);
  const resultId = (await fresh.json()).id;
  assert.equal((await cIn.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'S13-STATE-REVIEW' })).status, 200, 'the owner reviews his own result');
  assert.equal((await cIn.api('POST', `/api/lab-followup/tasks/${taskIn.id}/complete`, {})).status, 200, 'a related user completes the task');

  const calls = [
    ['POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'again' }],
    ['POST', `/api/lab-followup/tasks/${taskIn.id}/complete`, {}],
    ['POST', `/api/lab-followup/tasks/${taskIn.id}/review`, { note: 'no review required' }],
    ['POST', `/api/lab-followup/requests/${reqIn.id}/close`, { reason: 'again' }],
  ];
  for (const [method, url, body] of calls) {
    const before = tableFingerprints();
    const res = await cIn.api(method, url, body);
    assert.equal(res.status, 409, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('workstation watchlist is self-bound: anyone may add a patient to THEIR OWN board, nobody else\'s', async () => {
  const before = tableFingerprints();
  const add = await cOut.api('POST', '/api/workstation/watchlist', { patientId: pOther, note: 'S11' });
  assert.equal(add.status, 201, 'adding to my own board is the documented self-service scope source');
  assert.deepEqual(changedTables(before, tableFingerprints()).sort(), ['activity_log', 'patient_watchlist']);

  // docIn has a watch row on pIn; docOut's delete of it is a 404 no-op.
  const beforeDel = tableFingerprints();
  assert.equal((await cOut.api('DELETE', `/api/workstation/watchlist/${pIn}`)).status, 404, 'not on docOut\'s board');
  assert.ok(t.db.prepare('SELECT 1 FROM patient_watchlist WHERE user_id = ? AND patient_id = ?').get(docIn.id, pIn), 'docIn\'s row survived');
  assert.deepEqual(changedTables(beforeDel, tableFingerprints()), []);
  assert.equal((await cIn.api('DELETE', `/api/workstation/watchlist/${pIn}`)).status, 200, 'the owner removes his own row');
});

test('owner\'s audited close: status change and ledger row land together (positive control)', async () => {
  const reqOwn = await (await cIn.api('POST', '/api/lab-followup/requests', { patientId: pIn, title: 'S11-OWN-REQ' })).json();
  await cIn.api('POST', `/api/lab-followup/requests/${reqOwn.id}/results`, { valueText: 'S11-OWN-RESULT', isAbnormal: true });

  const before = tableFingerprints();
  const close = await cIn.api('POST', `/api/lab-followup/requests/${reqOwn.id}/close`, { reason: 'S11-CLOSE-REASON' });
  assert.equal(close.status, 200);
  assert.deepEqual(changedTables(before, tableFingerprints()).sort(), ['activity_log', 'clinical_audit_events', 'service_requests']);
  const audit = t.db
    .prepare('SELECT event_type, ref_table, ref_id, actor_id, patient_id, reason FROM clinical_audit_events WHERE ref_table = ? AND ref_id = ?')
    .get('service_requests', reqOwn.id);
  assert.equal(audit.event_type, 'request_close_unreviewed');
  assert.equal(audit.actor_id, docIn.id);
  assert.equal(audit.patient_id, pIn);
  assert.equal(audit.reason, 'S11-CLOSE-REASON');
});

test('owner\'s physician decision on a review-requiring task (positive control)', async () => {
  const before = tableFingerprints();
  const res = await cIn.api('POST', `/api/lab-followup/tasks/${taskRev.id}/review`, { note: 'S11-PHYSICIAN-DECISION' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reviewStatus, 'done');
  assert.deepEqual(changedTables(before, tableFingerprints()).sort(), ['activity_log', 'follow_up_tasks']);
});

test('denial bodies leak no clinical canaries', async () => {
  const samples = [
    await cAsst.api('POST', `/api/lab-followup/requests/${reqIn.id}/results`, { valueText: 'S11-PROBE' }),
    await cRec.api('POST', `/api/lab-followup/results/${resIn.id}/review`, { action: 'no_action', note: 'S11-PROBE' }),
    await cAdm.api('POST', `/api/lab-followup/results/${resIn.id}/override-close`, { reason: 'S11-PROBE' }),
    // hyg has zero responsibility rows — pOther is out of scope for her even
    // after docOut watchlisted it in the earlier test.
    await cHyg.api('GET', `/api/encounters?patientId=${pOther}`),
  ];
  for (const res of samples) {
    const text = JSON.stringify(await res.json());
    assert.ok([401, 403, 404].includes(res.status), `expected a denial, got ${res.status}`);
    for (const canary of ['S11-SECRET-NOTE-IN', 'S11-SECRET-REQ-IN', 'S11-SECRET-RESULT-IN', 'S11-SECRET-TASK-IN', 'S11-DOCOUT-DECISION']) {
      assert.equal(text.includes(canary), false, `${canary} must not appear in a denial body`);
    }
  }
});
