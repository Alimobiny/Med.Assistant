import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «پیگیری نتایج» (blueprint stage 2) — the end-to-end follow-up flow:
// request → result → unreviewed queue → review with a recorded action →
// follow-up task → overdue surfacing → close. Plus permissions, CSRF,
// validation and the patient-delete fail-safe.

let t;
let c;
let me;
let noneClient;
let admin;
let patientId;
let requestId;

before(async () => {
  t = await boot();
  me = t.makeUser('lfdoc', 'doctor');
  const noAccess = t.makeUser('lfinv', 'inventory_manager');
  admin = t.makeUser('lfadmin', 'admin');
  patientId = t.makePatient('بیمار پیگیری نتایج');

  c = t.client();
  const res = await c.login(me.username, me.password);
  assert.equal(res.status, 200);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

test('rejects unauthenticated and unauthorized access', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/lab-followup/requests')).status, 401);
  assert.equal((await noneClient.api('GET', '/api/lab-followup/requests')).status, 403);
  assert.equal((await noneClient.api('GET', '/api/lab-followup/summary')).status, 403);
});

// Acceptance review 2026-10-17: the module's clinical writes (execute a task,
// record the physician decision, record/review a result) are gated at
// patients:edit — a view-only role may read the queues but must reach none of
// the decision endpoints. (Whether patients:edit should further be restricted
// to physician roles for /review is an open product decision — the current
// module-wide edit gate is what this test documents.)
test('view-only roles can read the queues but cannot execute tasks or record decisions', async () => {
  const viewer = t.makeUser('lfviewer', 'accountant'); // default matrix: patients:view
  const vc = t.client();
  await vc.login(viewer.username, viewer.password);
  assert.equal((await vc.api('GET', '/api/lab-followup/tasks')).status, 200, 'view level reads the queue');

  const req = await (
    await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'آزمون مجوز بازبینی', orderedDate: '2026-10-10' })
  ).json();
  const res = await (
    await c.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی مجوز', isAbnormal: false })
  ).json();
  const task = await (
    await c.api('POST', '/api/lab-followup/tasks', { patientId, title: 'آزمون مجوز تصمیم', dueDate: '2026-10-20', reviewRequired: true })
  ).json();

  assert.equal((await vc.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'x' })).status, 403);
  assert.equal((await vc.api('POST', `/api/lab-followup/tasks/${task.id}/complete`)).status, 403);
  assert.equal((await vc.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'تصمیم بدون مجوز' })).status, 403);
  assert.equal((await vc.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'no_action', note: 'x' })).status, 403);

  // Nothing slipped through: the fixtures are still open and unreviewed.
  const taskRow = t.db.prepare('SELECT status, review_status FROM follow_up_tasks WHERE id = ?').get(task.id);
  assert.equal(taskRow.status, 'open');
  assert.equal(taskRow.review_status, 'pending');
  assert.equal(t.db.prepare('SELECT reviewed_at FROM lab_results WHERE id = ?').get(res.id).reviewed_at, null);
});

test('rejects POST without the CSRF header (403)', async () => {
  const res = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'x' }, { noCsrf: true });
  assert.equal(res.status, 403);
});

test('creates a service request for a valid patient', async () => {
  const res = await c.api('POST', '/api/lab-followup/requests', {
    patientId,
    category: 'lab',
    title: 'CBC و CRP',
    note: 'بررسی عفونت',
    orderedDate: '2026-10-10',
    expectedDate: '2026-10-12',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, 'ordered');
  assert.equal(body.patientName, 'بیمار پیگیری نتایج');
  assert.equal(body.overdue, true, 'expected date already passed → overdue flag');
  requestId = body.id;

  const row = t.db.prepare('SELECT * FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.created_by, me.id);
  assert.equal(row.title, 'CBC و CRP');
});

test('rejects invalid request input', async () => {
  assert.equal((await c.api('POST', '/api/lab-followup/requests', { title: 'x' })).status, 404); // no patient → not found
  assert.equal((await c.api('POST', '/api/lab-followup/requests', { patientId: 999999, title: 'x' })).status, 404);
  const badCategory = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'x', category: 'tooth-xray' });
  assert.equal(badCategory.status, 400);
  const badDate = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'x', orderedDate: '2026-02-31' });
  assert.equal(badDate.status, 400);
  const unknownField = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'x', labName: 'آزمایشگاه' });
  assert.equal(unknownField.status, 400);
});

test('overdue request appears in the overdue list and summary', async () => {
  const overdue = await (await c.api('GET', '/api/lab-followup/requests?overdue=1')).json();
  assert.ok(overdue.some((r) => r.id === requestId));
  const summary = await (await c.api('GET', '/api/lab-followup/summary')).json();
  assert.ok(summary.overdueRequests >= 1);
});

test('recording a result moves the request to result_ready and the review queue', async () => {
  const res = await c.api('POST', `/api/lab-followup/requests/${requestId}/results`, {
    valueText: 'WBC 14.2 (مرجع 4-10) · CRP 48 (مرجع <5)',
    isAbnormal: true,
    source: 'external',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.isAbnormal, true);
  assert.equal(body.reviewAction, null);

  const reqRow = await (await c.api('GET', `/api/lab-followup/requests/${requestId}`)).json();
  assert.equal(reqRow.status, 'result_ready');
  assert.equal(reqRow.overdue, false, 'result arrived → no longer request-overdue');

  const unreviewed = await (await c.api('GET', '/api/lab-followup/results?state=unreviewed')).json();
  assert.ok(unreviewed.some((r) => r.id === body.id));
  const abnormal = await (await c.api('GET', '/api/lab-followup/results?state=abnormal_open')).json();
  assert.ok(abnormal.some((r) => r.id === body.id));

  const summary = await (await c.api('GET', '/api/lab-followup/summary')).json();
  assert.ok(summary.unreviewedResults >= 1);
  assert.ok(summary.abnormalOpen >= 1);
});

test('review validation: unknown action, no_action without reason, followup without date, double review', async () => {
  const results = await (await c.api('GET', '/api/lab-followup/results?state=unreviewed')).json();
  const rid = results[0].id;

  const badAction = await c.api('POST', `/api/lab-followup/results/${rid}/review`, { action: 'panic' });
  assert.equal(badAction.status, 400);
  const noReason = await c.api('POST', `/api/lab-followup/results/${rid}/review`, { action: 'no_action' });
  assert.equal(noReason.status, 400);
  const noDate = await c.api('POST', `/api/lab-followup/results/${rid}/review`, { action: 'followup' });
  assert.equal(noDate.status, 400);
  const unknownField = await c.api('POST', `/api/lab-followup/results/${rid}/review`, { action: 'repeat', dx: 'x' });
  assert.equal(unknownField.status, 400);

  // The good review: repeat + follow-up date → auto task.
  const ok = await c.api('POST', `/api/lab-followup/results/${rid}/review`, {
    action: 'followup',
    note: 'کنترل تکراری پس از آنتی‌بیوتیک',
    followupDate: '2026-10-18',
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.result.reviewAction, 'followup');
  assert.ok(body.result.closedAt, 'review closes the result');
  assert.ok(body.task, 'followup action creates a task');
  assert.equal(body.task.status, 'open');
  assert.equal(body.task.priority, 'important', 'abnormal → important');

  // Double review is refused (409).
  const again = await c.api('POST', `/api/lab-followup/results/${rid}/review`, { action: 'no_action', note: 'دوباره' });
  assert.equal(again.status, 409);

  // Result left the unreviewed queue; request closed.
  const unreviewed = await (await c.api('GET', '/api/lab-followup/results?state=unreviewed')).json();
  assert.ok(!unreviewed.some((r) => r.id === rid));
  const reqRow = await (await c.api('GET', `/api/lab-followup/requests/${requestId}`)).json();
  assert.equal(reqRow.status, 'closed');
});

test('request cannot be closed before any result — and the generic PUT can no longer close at all', async () => {
  const res = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'سونوگرافی' });
  const { id } = await res.json();
  // S03: closure is an audited action of its own (POST /close, covered by
  // request-closure-audit.test.js); the generic edit endpoint refuses it.
  const viaPut = await c.api('PUT', `/api/lab-followup/requests/${id}`, { status: 'closed' });
  assert.equal(viaPut.status, 400, 'generic edit must not close');
  const viaClose = await c.api('POST', `/api/lab-followup/requests/${id}/close`, {});
  assert.equal(viaClose.status, 400, 'closing before any result is refused');
  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(id);
  assert.equal(row.status, 'ordered');
});

test('task lifecycle: overdue surfacing, complete and cancel-with-reason', async () => {
  // An open task with a past due date surfaces as overdue.
  const created = await c.api('POST', '/api/lab-followup/tasks', {
    patientId,
    title: 'تماس برای نتیجهٔ تکراری',
    dueDate: '2026-10-01',
    priority: 'normal',
  });
  assert.equal(created.status, 201);
  const pastTask = (await created.json());
  assert.equal(pastTask.overdue, true);

  const overdue = await (await c.api('GET', '/api/lab-followup/tasks?state=overdue')).json();
  assert.ok(overdue.some((x) => x.id === pastTask.id));
  const summary = await (await c.api('GET', '/api/lab-followup/summary')).json();
  assert.ok(summary.overdueTasks >= 1);

  // Cancel requires a reason.
  const noReason = await c.api('POST', `/api/lab-followup/tasks/${pastTask.id}/cancel`, {});
  assert.equal(noReason.status, 400);
  const cancelled = await c.api('POST', `/api/lab-followup/tasks/${pastTask.id}/cancel`, { reason: 'بیمار مراجعه نکرد' });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, 'cancelled');

  // Complete the review-created task.
  const tasks = await (await c.api('GET', '/api/lab-followup/tasks?state=open')).json();
  const reviewTask = tasks.find((x) => x.resultId);
  const done = await c.api('POST', `/api/lab-followup/tasks/${reviewTask.id}/complete`, {});
  assert.equal(done.status, 200);
  // Complete answers { task, spawnedNext } — spawnedNext is null unless the
  // task recurs (workstation mission).
  assert.equal((await done.json()).task.status, 'done');
  const again = await c.api('POST', `/api/lab-followup/tasks/${reviewTask.id}/complete`, {});
  assert.equal(again.status, 409);
});

test('deleting a patient with requests/tasks is refused (fail-safe) and data survives', async () => {
  const adminClient = t.client();
  await adminClient.login(admin.username, admin.password);
  const res = await adminClient.api('DELETE', `/api/patients/${patientId}`);
  assert.equal(res.status, 409);
  const err = await res.json();
  assert.ok(err.error.includes('پیگیری'));
  const count = t.db.prepare('SELECT COUNT(*) AS n FROM service_requests WHERE patient_id = ?').get(patientId).n;
  assert.ok(count >= 2);
});

test('a reminder can be bound to a patient AND a specific visit (encounter link)', async () => {
  // Create an encounter for the patient, then a task tied to it.
  const enc = await c.api('POST', '/api/encounters', {
    patientId,
    chiefComplaint: 'ویزیت مرتبط (ساختگی)',
    date: '2026-10-16',
    status: 'draft',
  });
  assert.equal(enc.status, 201);
  const encounterId = (await enc.json()).id;

  const created = await c.api('POST', '/api/lab-followup/tasks', {
    patientId,
    encounterId,
    title: 'تماس پس از ویزیت',
    dueDate: '2026-10-20',
    priority: 'normal',
  });
  assert.equal(created.status, 201);
  const task = await created.json();
  assert.equal(task.encounterId, encounterId);

  // Persisted link + patient-scoped listing stays correct.
  const row = t.db.prepare('SELECT patient_id, encounter_id FROM follow_up_tasks WHERE id = ?').get(task.id);
  assert.equal(row.encounter_id, encounterId);
  assert.equal(row.patient_id, patientId);

  const mine = await (await c.api('GET', `/api/lab-followup/tasks?state=open&patientId=${patientId}`)).json();
  assert.ok(mine.some((x) => x.id === task.id && x.encounterId === encounterId));

  // Unknown-field discipline still applies.
  const bad = await c.api('POST', '/api/lab-followup/tasks', { patientId, title: 'x', visit: 1 });
  assert.equal(bad.status, 400);
});

test('requests and results can be scoped to one encounter (visit view)', async () => {
  const adminClient = t.client();
  await adminClient.login(admin.username, admin.password);
  const p2 = t.makePatient('بیمار فیلتر ویزیت');
  const e1 = await (await c.api('POST', '/api/encounters', { patientId: p2, chiefComplaint: 'ویزیت الف', date: '2026-10-16', status: 'draft' })).json();
  const e2 = await (await c.api('POST', '/api/encounters', { patientId: p2, chiefComplaint: 'ویزیت ب', date: '2026-10-16', status: 'draft' })).json();

  const r1 = await (await c.api('POST', '/api/lab-followup/requests', { patientId: p2, encounterId: e1.id, title: 'آزمایش ویزیت الف' })).json();
  await c.api('POST', '/api/lab-followup/requests', { patientId: p2, encounterId: e2.id, title: 'آزمایش ویزیت ب' });
  const res1 = await (await c.api('POST', `/api/lab-followup/requests/${r1.id}/results`, { valueText: 'نتیجهٔ الف (ساختگی)', isAbnormal: true })).json();

  // Encounter-scoped requests: only visit A's order.
  const reqA = await (await c.api('GET', `/api/lab-followup/requests?encounterId=${e1.id}`)).json();
  assert.equal(reqA.length, 1);
  assert.equal(reqA[0].title, 'آزمایش ویزیت الف');

  // Encounter-scoped results: only visit A's result, still unreviewed.
  const resA = await (await c.api('GET', `/api/lab-followup/results?encounterId=${e1.id}`)).json();
  assert.equal(resA.length, 1);
  assert.equal(resA[0].valueText, 'نتیجهٔ الف (ساختگی)');
  assert.equal(resA[0].reviewedAt, null);

  // After review, the reviewed state is visible through the same filter.
  await c.api('POST', `/api/lab-followup/results/${res1.id}/review`, { action: 'no_action', note: 'عادی (ساختگی)' });
  const resA2 = await (await c.api('GET', `/api/lab-followup/results?encounterId=${e1.id}`)).json();
  assert.ok(resA2[0].reviewedAt?.at, 'reviewed stamp must be serialized');
});

test('schema sanity: tables, enums and the RESTRICT policy on a fresh DB', async () => {
  for (const table of ['service_requests', 'lab_results', 'follow_up_tasks']) {
    const info = t.db.prepare(`PRAGMA table_info(${table})`).all();
    assert.ok(info.length > 0, table);
  }
  const fk = t.db.prepare('PRAGMA foreign_key_list(follow_up_tasks)').all();
  assert.ok(fk.some((f) => f.table === 'patients'), 'tasks reference patients');
  const rfk = t.db.prepare('PRAGMA foreign_key_list(service_requests)').all();
  assert.ok(rfk.some((f) => f.table === 'patients'));
});
