import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// S03 clinical capability (Agent A) — the `clinical` module contract:
//   * one shared capability (clinical:edit) gates all three decision writes:
//     record a result, review/close a result, physician task decision;
//   * doctor holds it by default; every other role — admin included — does
//     NOT (fail-closed; runtime grant via PUT /api/permissions is the only
//     widening path);
//   * `clinical_override` is registered in the module list but granted to
//     nobody by default (Agent C's break-glass consumes it in wave 2b);
//   * absent module row in role_permissions = denied (can() deny-by-default).
// Anti-weakening: exact statuses (403), full row snapshots on denials, and a
// positive control for every denied action.

let t;
let doctor; // clinical:edit (default matrix)
let admin; // users:full — but NO clinical (S03 owner decision 6)
let docC;
let adminC;

function iso(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function row(table, id) {
  return t.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

async function login(client, user) {
  const res = await client.login(user.username, user.password);
  assert.equal(res.status, 200, `fixture login failed for ${user.username}`);
}

async function makeReviewFixture(pid) {
  const task = await (
    await docC.api('POST', '/api/lab-followup/tasks', { patientId: pid, title: 'کار قابلیت بالینی', dueDate: iso(0), reviewRequired: true })
  ).json();
  const req = await (
    await docC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'درخواست قابلیت بالینی' })
  ).json();
  const res = await (
    await docC.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی قابلیت', isAbnormal: true })
  ).json();
  return { task, req, res };
}

before(async () => {
  t = await boot();
  doctor = t.makeUser('ccldoc', 'doctor');
  admin = t.makeUser('ccladmin', 'admin');
  docC = t.client();
  adminC = t.client();
  await login(docC, doctor);
  await login(adminC, admin);
});

after(async () => {
  await t.stop();
});

// --- C1: the seeded matrix -----------------------------------------------------
test('fresh boot: clinical is registered; doctor=edit; every other role (admin included) denied', async () => {
  const res = await adminC.api('GET', '/api/permissions');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.modules.includes('clinical'), 'clinical is a real module');
  assert.ok(body.modules.includes('clinical_override'), 'the break-glass module is registered');
  assert.equal(body.matrix.doctor.clinical, 'edit');
  for (const role of ['admin', 'hygienist', 'reception', 'office_manager', 'assistant', 'accountant', 'inventory_manager']) {
    const access = body.matrix[role]?.clinical;
    assert.ok(!access || access === 'none', `${role} must not hold clinical (got '${access}')`);
    const override = body.matrix[role]?.clinical_override;
    assert.ok(!override || override === 'none', `${role} must not hold clinical_override (got '${override}')`);
  }
});

// --- C2: doctor's positive control over all three decision writes --------------
test('doctor (clinical:edit) records a result, reviews it, and records the physician decision', async () => {
  const pid = t.makePatient('بیمار قابلیت مثبت');
  const { task, res } = await makeReviewFixture(pid);

  const rr = await docC.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'followup', followupDate: iso(3), note: 'پیگیری قابلیت' });
  assert.equal(rr.status, 200);
  const reviewed = (await rr.json()).result;
  assert.equal(reviewed.reviewAction, 'followup');
  assert.ok(reviewed.closedAt, 'review closes the result');

  const tr = await docC.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'تصمیم قابلیت' });
  assert.equal(tr.status, 200);
  const decided = await tr.json();
  assert.equal(decided.reviewStatus, 'done');
  assert.equal(row('follow_up_tasks', task.id).reviewed_by, doctor.id, 'the decision is attributed to the doctor');
});

// --- C3: admin does NOT hold clinical (owner decision 6) ------------------------
test('admin is denied on all three decision writes and nothing moves', async () => {
  const pid = t.makePatient('بیمار قابلیت ادمین');
  const { task, req, res } = await makeReviewFixture(pid);
  const req2 = await (
    await docC.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'درخواست قابلیت ادمین' })
  ).json();

  const beforeTask = row('follow_up_tasks', task.id);
  const beforeResult = row('lab_results', res.id);
  const beforeRequest = row('service_requests', req.id);
  const beforeRequest2 = row('service_requests', req2.id);

  const rec = await adminC.api('POST', `/api/lab-followup/requests/${req2.id}/results`, { valueText: 'تزریق ادمین' });
  assert.equal(rec.status, 403, 'admin must not record results without clinical');
  const rr = await adminC.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'no_action', note: 'ادمین' });
  assert.equal(rr.status, 403, 'admin must not review results without clinical');
  const tr = await adminC.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'ادمین' });
  assert.equal(tr.status, 403, 'admin must not record physician decisions without clinical');

  assert.deepStrictEqual(row('follow_up_tasks', task.id), beforeTask);
  assert.deepStrictEqual(row('lab_results', res.id), beforeResult);
  assert.deepStrictEqual(row('service_requests', req.id), beforeRequest);
  assert.deepStrictEqual(row('service_requests', req2.id), beforeRequest2, 'request2 must stay pre-result');
});

// --- C4: the runtime grant path — the only widening mechanism -------------------
test('a custom role gains the decisions ONLY when clinical:edit is granted at runtime', async () => {
  const created = await adminC.api('POST', '/api/roles', { label: 'اجرایی قابلیت' });
  assert.equal(created.status, 201);
  const roleKey = (await created.json()).role.key;

  // patients:edit alone is NOT enough (the S03 split).
  const p1 = await adminC.api('PUT', '/api/permissions', { role: roleKey, module: 'patients', access: 'edit' });
  assert.equal(p1.status, 200);
  const exec = t.makeUser('cclexec', roleKey);
  const ec = t.client();
  await login(ec, exec);

  const pid = t.makePatient('بیمار قابلیت گرنت');
  // S13 (OD-S11-01): the delegated executor holds a patient relation via the
  // self-service watchlist so the capability-grant mechanics stay the focus
  // of this test (relation is a separate, independently enforced axis).
  assert.ok([200, 201].includes((await ec.api('POST', '/api/workstation/watchlist', { patientId: pid })).status));
  const { task, req } = await makeReviewFixture(pid);
  const beforeTask = row('follow_up_tasks', task.id);

  const denied = await ec.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'بدون قابلیت' });
  assert.equal(denied.status, 403, 'patients:edit without clinical must be denied');
  assert.deepStrictEqual(row('follow_up_tasks', task.id), beforeTask);

  // Execution stays on patients:edit — the executor keeps their workflow.
  const done = await ec.api('POST', `/api/lab-followup/tasks/${task.id}/complete`);
  assert.equal(done.status, 200, 'patients:edit still executes tasks');
  assert.equal(row('follow_up_tasks', task.id).done_by, exec.id);

  // Granting the capability widens exactly the three decision writes.
  // S05: the clinical modules now demand a stated reason (ledger 031).
  const p2 = await adminC.api('PUT', '/api/permissions', { role: roleKey, module: 'clinical', access: 'edit', reason: 'آزمون اعطای بالینی' });
  assert.equal(p2.status, 200);
  const rec = await ec.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'نتیجهٔ گرنت‌شده' });
  assert.equal(rec.status, 201, 'runtime clinical:edit enables recording');
  const recorded = await rec.json();
  const rr = await ec.api('POST', `/api/lab-followup/results/${recorded.id}/review`, { action: 'no_action', note: 'دیده شد' });
  assert.equal(rr.status, 200, 'runtime clinical:edit enables review');

  // The break-glass module is grantable through the same validated path.
  const p3 = await adminC.api('PUT', '/api/permissions', { role: roleKey, module: 'clinical_override', access: 'edit', reason: 'آزمون اعطای اورراید' });
  assert.equal(p3.status, 200, 'clinical_override is a real, grantable module');
});

// --- C5: deny-by-default substrate — an absent module row is denied -------------
test('deleting the role\'s clinical row re-locks the decisions (absent module = deny)', async () => {
  const pid = t.makePatient('بیمار قابلیت حذف سطر');
  const { task } = await makeReviewFixture(pid);
  const before = row('follow_up_tasks', task.id);

  t.db.prepare("DELETE FROM role_permissions WHERE role = 'doctor' AND module = 'clinical'").run();
  const tr = await docC.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'بدون سطر' });
  assert.equal(tr.status, 403, 'can() denies a module absent from the stored grants');
  assert.deepStrictEqual(row('follow_up_tasks', task.id), before);

  // Restore for any later reader of this suite.
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('doctor', 'clinical', 'edit')").run();
});
