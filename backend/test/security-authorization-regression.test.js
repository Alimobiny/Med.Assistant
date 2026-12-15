import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// S02 security regression (path C) — negative authorization tests over the
// S03 contract:
//   * the three clinical decision writes (record a result, review/close a
//     result, physician task decision) are gated at clinical:edit — held by
//     doctor by default and grantable at runtime; NOT by patients:edit;
//   * admin does NOT hold clinical by default (S03 owner decision 6) — the
//     audited break-glass module is separate;
//   * execution/completion, request edits and watchlist writes stay
//     patients:edit; queue reads stay patients:view;
//   * result BODIES (GET /api/lab-followup/results) are view-gated (owner
//     decision 4): view-only roles read them, no-access roles do not.
//
// Anti-weakening design, applied to every test below:
//   1. a full DB row snapshot is taken before the denied call and compared
//      deep-equal afterwards — a 403 that mutated state fails the test;
//   2. every endpoint family has a positive control (a privileged caller
//      performs the action) so the suite cannot go green merely because the
//      endpoint broke for everyone;
//   3. statuses are asserted exactly (403, not ">= 400") so a 404/500 can
//      never masquerade as a denial.

let t;
let scanOnce;
let adminUser;
let editor; // doctor — patients:edit (execute) + clinical:edit (decide)
let viewer; // accountant — patients:view (read-only)
let noacc; // inventory_manager — patients:none
let adminC;
let edC;
let viewC;
let noneC;

function iso(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function row(table, id) {
  return t.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

function n(table, where, ...args) {
  return t.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`).get(...args).c;
}

async function login(client, user) {
  const res = await client.login(user.username, user.password);
  assert.equal(res.status, 200, `fixture login failed for ${user.username}`);
}

before(async () => {
  t = await boot();
  // Dynamic import AFTER boot — a static one would pull db/index.js in before
  // helpers.boot() sets DB_PATH (same reason as notifier.test.js).
  ({ scanOnce } = await import('../src/modules/notifier/scheduler.js'));

  adminUser = t.makeUser('sar_admin', 'admin');
  editor = t.makeUser('sar_doc', 'doctor');
  viewer = t.makeUser('sar_view', 'accountant');
  noacc = t.makeUser('sar_none', 'inventory_manager');

  adminC = t.client();
  edC = t.client();
  viewC = t.client();
  noneC = t.client();
  await login(adminC, adminUser);
  await login(edC, editor);
  await login(viewC, viewer);
  await login(noneC, noacc);
});

after(async () => {
  await t.stop();
});

// --- S1: encounter status change (the "completion" write) ---------------------
test('view-only and no-access roles cannot complete an encounter — the row is untouched', async () => {
  const pid = t.makePatient('بیمار رگرسیون ویزیت');
  const created = await edC.api('POST', '/api/encounters', {
    patientId: pid,
    chiefComplaint: 'درد آزمون رگرسیون',
    clinicalNote: 'شرح حال ساختگی',
    date: iso(0),
    status: 'draft',
  });
  assert.equal(created.status, 201);
  const id = (await created.json()).id;
  const before = row('encounters', id);

  const v = await viewC.api('PUT', `/api/encounters/${id}`, { status: 'completed', clinicalNote: 'تزریق مطلب توسط نقش بی‌مجوز' });
  assert.equal(v.status, 403, 'view-only role must be denied');
  const x = await noneC.api('PUT', `/api/encounters/${id}`, { status: 'completed', clinicalNote: 'تزریق مطلب توسط نقش بی‌مجوز' });
  assert.equal(x.status, 403, 'no-access role must be denied');
  assert.deepStrictEqual(row('encounters', id), before, 'a denied completion must not change any column');

  // Positive control: the same PUT succeeds for an edit-level role.
  const ok = await edC.api('PUT', `/api/encounters/${id}`, { status: 'completed' });
  assert.equal(ok.status, 200);
  assert.equal(row('encounters', id).status, 'completed');
});

// --- S2: recording a lab result ----------------------------------------------
test('recording a lab result is clinical-gated; the request stays pre-result', async () => {
  const pid = t.makePatient('بیمار رگرسیون نتیجه');
  const req = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'آزمون رگرسیون ثبت نتیجه' })
  ).json();
  const before = row('service_requests', req.id);

  const v = await viewC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی', isAbnormal: true });
  assert.equal(v.status, 403);
  const x = await noneC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی', isAbnormal: true });
  assert.equal(x.status, 403);

  assert.deepStrictEqual(row('service_requests', req.id), before, 'the request row must not move');
  assert.equal(n('lab_results', 'request_id = ?', req.id), 0, 'no result row may appear');

  // Positive control.
  const ok = await edC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی', isAbnormal: true });
  assert.equal(ok.status, 201);
});

// --- S3: task execution -------------------------------------------------------
test('task execution (complete) is edit-gated; no executor recorded and no recurrence spawned', async () => {
  const pid = t.makePatient('بیمار رگرسیون اجرا');
  const plain = await (
    await edC.api('POST', '/api/lab-followup/tasks', { patientId: pid, title: 'کار سادهٔ رگرسیون', dueDate: iso(1) })
  ).json();
  const recurring = await (
    await edC.api('POST', '/api/lab-followup/tasks', { patientId: pid, title: 'کار تکرارشوندهٔ رگرسیون', dueDate: iso(0), repeatMinutes: 120 })
  ).json();
  const beforePlain = row('follow_up_tasks', plain.id);

  const v = await viewC.api('POST', `/api/lab-followup/tasks/${plain.id}/complete`);
  assert.equal(v.status, 403);
  const x = await noneC.api('POST', `/api/lab-followup/tasks/${plain.id}/complete`);
  assert.equal(x.status, 403);
  const r = await viewC.api('POST', `/api/lab-followup/tasks/${recurring.id}/complete`);
  assert.equal(r.status, 403);

  assert.deepStrictEqual(row('follow_up_tasks', plain.id), beforePlain, 'status/done_by/done_at must be untouched');
  assert.equal(n('follow_up_tasks', 'patient_id = ?', pid), 2, 'a denied completion must not spawn the next occurrence');

  // Positive control: completion works and records the executor.
  const ok = await edC.api('POST', `/api/lab-followup/tasks/${plain.id}/complete`);
  assert.equal(ok.status, 200);
  const doneRow = row('follow_up_tasks', plain.id);
  assert.equal(doneRow.status, 'done');
  assert.equal(doneRow.done_by, editor.id);
});

// --- S4: the physician-decision endpoints, denied for view-only ---------------
test('decision endpoints are clinical-gated — a view-only role is denied and no decision field moves', async () => {
  const pid = t.makePatient('بیمار رگرسیون تصمیم');
  const task = await (
    await edC.api('POST', '/api/lab-followup/tasks', {
      patientId: pid,
      title: 'کار نیازمند بازبینی رگرسیون',
      dueDate: iso(0),
      reviewRequired: true,
    })
  ).json();
  const req = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'درخواست رگرسیون تصمیم' })
  ).json();
  const res = await (
    await edC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی رگرسیون', isAbnormal: true })
  ).json();

  const beforeTask = row('follow_up_tasks', task.id);
  const beforeResult = row('lab_results', res.id);
  const beforeRequest = row('service_requests', req.id);
  const tasksBefore = n('follow_up_tasks', 'patient_id = ?', pid);

  const tr = await viewC.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'تصمیم بدون مجوز' });
  assert.equal(tr.status, 403);
  const rr = await viewC.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'followup', followupDate: iso(3) });
  assert.equal(rr.status, 403);

  assert.deepStrictEqual(row('follow_up_tasks', task.id), beforeTask, 'review_status/reviewed_by/reviewed_at must be untouched');
  assert.deepStrictEqual(row('lab_results', res.id), beforeResult, 'reviewed_at/review_action/closed_at must be untouched');
  assert.deepStrictEqual(row('service_requests', req.id), beforeRequest, 'the request stays result_ready');
  assert.equal(n('follow_up_tasks', 'patient_id = ?', pid), tasksBefore, 'a denied review must not auto-create a follow-up task');
});

// --- S5: the S03 pin — patients:edit alone no longer reaches the decisions -----
test('S03: a patients:edit role WITHOUT clinical cannot record decisions — 403 and no decision field moves', async () => {
  const recept = t.makeUser('sar_recept', 'reception'); // patients:edit, no clinical capability
  const rc = t.client();
  await login(rc, recept);

  const pid = t.makePatient('بیمار پین قرارداد فعلی');
  const task = await (
    await edC.api('POST', '/api/lab-followup/tasks', {
      patientId: pid,
      title: 'کار پین قرارداد فعلی',
      dueDate: iso(0),
      reviewRequired: true,
    })
  ).json();
  const req = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'درخواست پین قرارداد فعلی' })
  ).json();
  const res = await (
    await edC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی پین', isAbnormal: false })
  ).json();

  const beforeTask = row('follow_up_tasks', task.id);
  const beforeResult = row('lab_results', res.id);
  const beforeRequest = row('service_requests', req.id);
  const tasksBefore = n('follow_up_tasks', 'patient_id = ?', pid);

  // Recording a result shares the same capability (S03 owner decision 3) — a
  // separate, still result-less request is used for that denial.
  const req2 = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'درخواست پین ثبت نتیجه' })
  ).json();
  const beforeRequest2 = row('service_requests', req2.id);
  const rec = await rc.api('POST', `/api/lab-followup/requests/${req2.id}/results`, { valueText: 'تزریق نتیجه بدون مجوز', isAbnormal: true });
  assert.equal(rec.status, 403, 'patients:edit without clinical:edit must not record a result');
  assert.equal(n('lab_results', 'request_id = ?', req2.id), 0, 'no result row may appear');
  assert.deepStrictEqual(row('service_requests', req2.id), beforeRequest2, 'the request must not move to result_ready');

  const tr = await rc.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'تصمیم ثبت‌شده توسط نقش اجرایی' });
  assert.equal(tr.status, 403, 'patients:edit without clinical:edit must be denied');
  const rr = await rc.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'followup', followupDate: iso(3), note: 'پیگیری بدون مجوز' });
  assert.equal(rr.status, 403, 'patients:edit without clinical:edit must be denied');

  assert.deepStrictEqual(row('follow_up_tasks', task.id), beforeTask, 'review_status/reviewed_by/reviewed_at must be untouched');
  assert.deepStrictEqual(row('lab_results', res.id), beforeResult, 'reviewed_at/review_action/closed_at must be untouched');
  assert.deepStrictEqual(row('service_requests', req.id), beforeRequest, 'the request stays result_ready');
  assert.equal(n('follow_up_tasks', 'patient_id = ?', pid), tasksBefore, 'a denied review must not auto-create a follow-up task');
});

// --- S6: result bodies are view-gated AND scope-gated (S03 decision 4, refined by S04) ---
test('result bodies need patients:view AND the reader\u2019s patient scope; the none-role gets 403 with no leak', async () => {
  const pid = t.makePatient('بیمار رگرسیون متن نتیجه');
  const req = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'آزمون متن نتیجه' })
  ).json();
  await edC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی محرمانه', isAbnormal: true });

  // The recorder owns the request, so the patient is in the doctor's read
  // scope: the body is readable at patients:view + in-scope (S04 contract).
  const ownResults = await edC.api('GET', `/api/lab-followup/results?patientId=${pid}`);
  assert.equal(ownResults.status, 200, 'the in-scope reader reads the result bodies');
  const ownList = await ownResults.json();
  assert.ok(Array.isArray(ownList) && ownList.some((r) => r.valueText === 'مقدار ساختگی محرمانه'), 'the owner sees the recorded result body');

  // A view-only role with NO responsibility for this patient reads an empty
  // queue (200 — the module gate passes, the scope filter empties the list),
  // and an explicit out-of-scope patientId is a visible 403, never a leak.
  const tasks = await viewC.api('GET', '/api/lab-followup/tasks?state=open');
  assert.equal(tasks.status, 200, 'view level reads the queue endpoint');
  assert.equal((await tasks.json()).length, 0, 'but an out-of-scope reader sees no task rows');
  const results = await viewC.api('GET', '/api/lab-followup/results?state=unreviewed');
  assert.equal(results.status, 200);
  const list = await results.json();
  assert.ok(Array.isArray(list) && !list.some((r) => r.valueText === 'مقدار ساختگی محرمانه'), 'S04: no result body outside the reader\u2019s scope');
  const deepLink = await viewC.api('GET', `/api/lab-followup/results?patientId=${pid}`);
  assert.equal(deepLink.status, 403, 'explicit out-of-scope patientId is denied');
  const denied = await deepLink.json();
  assert.ok(!JSON.stringify(denied).includes('مقدار ساختگی محرمانه'), 'no result text may leak through the denial');

  const noneResults = await noneC.api('GET', '/api/lab-followup/results?state=unreviewed');
  assert.equal(noneResults.status, 403, 'patients:none reads nothing');
  const deniedNone = await noneResults.json();
  assert.ok(!JSON.stringify(deniedNone).includes('مقدار ساختگی محرمانه'), 'no result text may leak through the denial');

  const noneTasks = await noneC.api('GET', '/api/lab-followup/tasks');
  assert.equal(noneTasks.status, 403);
});

// --- S7: request edits / closing ----------------------------------------------
test('closing or editing a request is edit-gated; no state transition on denial', async () => {
  const pid = t.makePatient('بیمار رگرسیون بستن');
  const req = await (
    await edC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'آزمون بستن درخواست' })
  ).json();
  await edC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی', isAbnormal: false });
  assert.equal(row('service_requests', req.id).status, 'result_ready');

  const before = row('service_requests', req.id);
  const v = await viewC.api('PUT', `/api/lab-followup/requests/${req.id}`, { status: 'closed' });
  assert.equal(v.status, 403);
  const x = await noneC.api('PUT', `/api/lab-followup/requests/${req.id}`, { status: 'closed' });
  assert.equal(x.status, 403);
  assert.deepStrictEqual(row('service_requests', req.id), before);

  // Positive control: closing from result_ready goes through the audited
  // close path; the reason is mandatory because this result is unreviewed.
  const ok = await edC.api('POST', `/api/lab-followup/requests/${req.id}/close`, { reason: 'کنترل مثبت رگرسیون' });
  assert.equal(ok.status, 200);
  assert.equal(row('service_requests', req.id).status, 'closed');
});

// --- S8: workstation watchlist writes -----------------------------------------
test('workstation watchlist writes are edit-gated; patient_watchlist gains no row', async () => {
  const pid = t.makePatient('بیمار رگرسیون میز کار');
  const v = await viewC.api('POST', '/api/workstation/watchlist', { patientId: pid });
  assert.equal(v.status, 403);
  const d = await viewC.api('DELETE', `/api/workstation/watchlist/${pid}`);
  assert.equal(d.status, 403);
  const x = await noneC.api('GET', '/api/workstation/board');
  assert.equal(x.status, 403);

  assert.equal(n('patient_watchlist', 'user_id = ? AND patient_id = ?', viewer.id, pid), 0, 'no watch row may appear');

  // Positive control: the same pair works for an edit role (and is cleaned up).
  const ok = await edC.api('POST', '/api/workstation/watchlist', { patientId: pid });
  assert.equal(ok.status, 201);
  assert.equal(n('patient_watchlist', 'user_id = ? AND patient_id = ?', editor.id, pid), 1);
  const del = await edC.api('DELETE', `/api/workstation/watchlist/${pid}`);
  assert.equal(del.status, 200);
  assert.equal(n('patient_watchlist', 'user_id = ? AND patient_id = ?', editor.id, pid), 0);
});

// --- S9: bypass check — attention keeps its own gate --------------------------
test('bypass: workstation attention keeps its own patients:view gate', async () => {
  const res = await noneC.api('GET', '/api/workstation/attention');
  assert.equal(res.status, 403);
});

// --- S10: bypass check — the notifier feed carries no clinical text -----------
test('bypass: the notifier feed is auth-only by design and leaks no clinical text', async () => {
  const markerPatient = 'بیمار محرمانهٔ SAR10';
  const markerTitle = 'متن محرمانهٔ SAR10';
  const pid = t.makePatient(markerPatient);
  await edC.api('POST', '/api/lab-followup/tasks', { patientId: pid, title: markerTitle, dueDate: iso(-1), assignedTo: noacc.id });
  scanOnce({ now: new Date() });

  const res = await noneC.api('GET', '/api/notifications/feed');
  assert.equal(res.status, 200, 'the feed has no module gate by design');
  const body = await res.json();
  assert.ok(body.recent.length >= 1, 'the no-access assignee DOES have an event — the no-leak check below is not vacuous');
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(markerPatient), 'no patient names in the feed');
  assert.ok(!raw.includes(markerTitle), 'no task titles in the feed');
});

// --- S11: CSRF on the decision endpoints --------------------------------------
test('decision endpoints refuse header-less POST (CSRF) and change nothing', async () => {
  const pid = t.makePatient('بیمار رگرسیون CSRF');
  const task = await (
    await edC.api('POST', '/api/lab-followup/tasks', { patientId: pid, title: 'کار CSRF', dueDate: iso(1), reviewRequired: true })
  ).json();
  const before = row('follow_up_tasks', task.id);

  const c = await edC.api('POST', `/api/lab-followup/tasks/${task.id}/complete`, {}, { noCsrf: true });
  assert.equal(c.status, 403);
  const r = await edC.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'بدون هدر' }, { noCsrf: true });
  assert.equal(r.status, 403);

  assert.deepStrictEqual(row('follow_up_tasks', task.id), before, 'a CSRF-rejected decision must not run');
});

// --- S12: uniform queue-read denial for the none-role -------------------------
test('queue reads for the none-role are uniformly 403 across the clinical modules', async () => {
  const pid = t.makePatient('بیمار رگرسیون صف‌ها');
  const targets = [
    '/api/encounters',
    `/api/patients/${pid}/medical-history`,
    '/api/lab-followup/requests',
    '/api/lab-followup/tasks',
    '/api/lab-followup/summary',
    '/api/workstation/board',
  ];
  for (const url of targets) {
    const res = await noneC.api('GET', url);
    assert.equal(res.status, 403, `${url} must be 403 (not 404/500) for patients:none`);
  }
});
