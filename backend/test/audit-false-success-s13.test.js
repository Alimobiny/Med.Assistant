import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot } from './helpers.js';

// S13 (Agent D — Clinical Workflow & Audit) — the decision-lock §1/§3/§7 pins
// for the modules this agent owns:
//   * AUDIT-01 false-success deletes: DELETE /api/appointments/:id,
//     DELETE /api/services/:id and DELETE /api/staff/ledger/:recordId used to
//     answer {ok:true} for a nonexistent id. Now: 404, DB byte-identical, and
//     {ok:true} only after a real delete.
//   * AUDIT-01 trails: the admin-ish deletes (appointments, services, staff
//     ledger, users delete) and the workflow transitions (task complete,
//     task cancel, request status change / reopen) all leave logActivity rows
//     (actor = activity_log.user_id; no extra content — reasons/amounts stay
//     off the log).
//   * OD-S11-01/03 write scope on EXISTING lab-followup records: the module or
//     clinical capability grant alone is no longer enough — the caller must be
//     inPatientScope of the record's patient (403 Persian, fingerprint
//     identical). Creation keeps its documented exceptions (X3 request
//     creation, task assignment creation); override-close keeps its
//     capability-only break-glass (X6, pinned in request-closure-audit).
// The whole-database fingerprint helper follows clinical-module-writes-s11.

let t;
let docOwn; // doctor — owns the fixture chapter → in scope via source 3
let docOut; // doctor — clinical:edit, zero relation to the fixture patient
let recep; // reception — patients:edit, no relation (module grant ≠ scope)
let nurse; // assistant (runtime patients:edit) — task assignee via source 2
let admin;
let cOwn, cOut, cRec, cNur, cAdm;
let pid;

const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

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

function lastActivity(userId, needle) {
  return t.db
    .prepare('SELECT * FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1')
    .get(userId, `%${needle}%`);
}

// The fixture chapter is built through the real API by docOwn — owner of
// every request (source 3), so docOwn is in scope for everything below while
// docOut/recep stay verifiably outside it.
async function makeRequest(title) {
  const res = await cOwn.api('POST', '/api/lab-followup/requests', { patientId: pid, title, orderedDate: '2026-10-10' });
  assert.equal(res.status, 201, `fixture request «${title}»`);
  return (await res.json()).id;
}
async function makeResult(requestId, valueText) {
  const res = await cOwn.api('POST', `/api/lab-followup/requests/${requestId}/results`, { valueText, isAbnormal: true });
  assert.equal(res.status, 201, 'fixture result');
  return (await res.json()).id;
}
async function makeTask(v) {
  const res = await cOwn.api('POST', '/api/lab-followup/tasks', { patientId: pid, dueDate: '2026-11-01', ...v });
  assert.equal(res.status, 201, `fixture task «${v.title}»`);
  return (await res.json()).id;
}

before(async () => {
  t = await boot();
  // The executing nurse needs patients:edit to reach the task endpoints (the
  // runtime grant pattern of workstation.test.js); the scope relation itself
  // comes from the assignment (source 2), never from the role.
  t.db.prepare("UPDATE role_permissions SET access = 'edit' WHERE role = 'assistant' AND module = 'patients'").run();

  docOwn = t.makeUser('afs_own', 'doctor');
  docOut = t.makeUser('afs_out', 'doctor');
  recep = t.makeUser('afs_rec', 'reception');
  nurse = t.makeUser('afs_nur', 'assistant');
  admin = t.makeUser('afs_adm', 'admin');
  pid = t.makePatient('بیمار دامنهٔ نوشتن S13');

  cOwn = t.client();
  cOut = t.client();
  cRec = t.client();
  cNur = t.client();
  cAdm = t.client();
  for (const [c, u] of [[cOwn, docOwn], [cOut, docOut], [cRec, recep], [cNur, nurse], [cAdm, admin]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200, `login ${u.username}`);
  }
});

after(async () => {
  await t.stop();
});

// --- AUDIT-01: no more false success on nonexistent ids -----------------------
test('nonexistent ids: DELETE answers 404 (no false {ok:true}) and the DB stays byte-identical', async () => {
  const before = tableFingerprints();
  const a = await cAdm.api('DELETE', '/api/appointments/999999');
  assert.equal(a.status, 404, 'appointment delete of a ghost id');
  const s = await cAdm.api('DELETE', '/api/services/999999');
  assert.equal(s.status, 404, 'service delete of a ghost id');
  const l = await cAdm.api('DELETE', '/api/staff/ledger/999999');
  assert.equal(l.status, 404, 'staff ledger delete of a ghost id');
  const u = await cAdm.api('DELETE', '/api/users/999999');
  assert.equal(u.status, 404, 'users delete was already honest — pinned so it stays');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'ghost deletes changed nothing, not even the activity log');
});

// --- AUDIT-01: real deletes land AND leave their trail ------------------------
test('real deletes land and leave their logActivity rows (appointments, services, staff ledger, users)', async () => {
  const appt = await cAdm.api('POST', '/api/appointments', { patientId: pid, date: '2026-10-20', time: '07:42', treatment: 'آزمون حذف S13' });
  assert.equal(appt.status, 201);
  const apptId = (await appt.json()).id;

  const svc = await cAdm.api('POST', '/api/services', { name: 'خدمت آزمون S13', price: 100000 });
  assert.equal(svc.status, 201);
  const svcId = (await svc.json()).id;

  const st = await cAdm.api('POST', '/api/staff', { name: 'کارمند آزمون S13' });
  assert.equal(st.status, 201);
  const stId = (await st.json()).id;
  const led = await cAdm.api('POST', `/api/staff/${stId}/ledger`, { kind: 'bonus', amount: 500000, note: 'S13' });
  assert.equal(led.status, 201);
  const ledId = (await led.json()).id;

  const usr = await cAdm.api('POST', '/api/users', { name: 'کاربر آزمون S13', role: 'assistant' });
  assert.equal(usr.status, 201);
  const usrId = (await usr.json()).id;

  // Appointments: row gone + trail naming the admin as the deleter.
  assert.equal((await cAdm.api('DELETE', `/api/appointments/${apptId}`)).status, 200);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM appointments WHERE id = ?').get(apptId).n, 0);
  const aTrail = lastActivity(admin.id, 'نوبت');
  assert.ok(aTrail && aTrail.action.includes('حذف کرد'), `appointment delete is audited: ${aTrail?.action}`);

  // Services.
  assert.equal((await cAdm.api('DELETE', `/api/services/${svcId}`)).status, 200);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM services WHERE id = ?').get(svcId).n, 0);
  const sTrail = lastActivity(admin.id, 'خدمت آزمون S13');
  assert.ok(sTrail && sTrail.action.includes('حذف کرد'), `service delete is audited: ${sTrail?.action}`);

  // Staff ledger (kind only — no amounts on the log).
  assert.equal((await cAdm.api('DELETE', `/api/staff/ledger/${ledId}`)).status, 200);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM staff_ledger WHERE id = ?').get(ledId).n, 0);
  const lTrail = lastActivity(admin.id, 'دفتر پرسنل');
  assert.ok(lTrail && lTrail.action.includes('حذف کرد') && lTrail.action.includes('bonus'), `ledger delete is audited: ${lTrail?.action}`);

  // Users delete.
  assert.equal((await cAdm.api('DELETE', `/api/users/${usrId}`)).status, 200);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(usrId).n, 0);
  const uTrail = lastActivity(admin.id, 'کاربر آزمون S13');
  assert.ok(uTrail && uTrail.action.includes('حذف کرد'), `users delete is audited: ${uTrail?.action}`);
});

// --- OD-S11-03 §3: recording a result ------------------------------------------
test('recording a result: out-of-scope clinical:edit holder → 403, DB identical; the request owner succeeds', async () => {
  const requestId = await makeRequest('آزمون دامنهٔ ثبت نتیجه');

  const before = tableFingerprints();
  const denied = await cOut.api('POST', `/api/lab-followup/requests/${requestId}/results`, { valueText: 'نتیجهٔ بی‌ربط S13', isAbnormal: true });
  assert.equal(denied.status, 403, 'clinical:edit without a patient relation is denied');
  assert.equal((await denied.json()).error, SCOPE_DENIED);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'denied recording wrote nothing anywhere');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE request_id = ?').get(requestId).n, 0);

  const ok = await cOwn.api('POST', `/api/lab-followup/requests/${requestId}/results`, { valueText: 'نتیجهٔ مالک S13', isAbnormal: false });
  assert.equal(ok.status, 201, 'the owner (source 3) still records');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE request_id = ?').get(requestId).n, 1);
});

// --- OD-S11-03 §3: reviewing a result ------------------------------------------
test('reviewing a result: unrelated doctor → 403 fingerprint-identical; the owner reviews and the auto-close survives', async () => {
  const requestId = await makeRequest('آزمون دامنهٔ بازبینی');
  const resultId = await makeResult(requestId, 'مقدار بازبینی S13');

  const before = tableFingerprints();
  const denied = await cOut.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'تصمیم بی‌ربط' });
  assert.equal(denied.status, 403);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'denied review wrote nothing');
  assert.equal(t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId).status, 'result_ready');
  assert.equal(t.db.prepare('SELECT reviewed_at FROM lab_results WHERE id = ?').get(resultId).reviewed_at, null);

  const ok = await cOwn.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'دیده شد' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.result.closedAt, 'review closes the result');
  assert.equal(t.db.prepare('SELECT reviewed_by FROM lab_results WHERE id = ?').get(resultId).reviewed_by, docOwn.id);
  assert.equal(t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId).status, 'closed', 'the chapter auto-close still works');
});

// --- OD-S11-03 §3: closing a request -------------------------------------------
test('closing a request: patients:edit stranger → 403 (fingerprint identical, no audit row); the owner closes with the audit row', async () => {
  const requestId = await makeRequest('آزمون دامنهٔ بستن');
  await makeResult(requestId, 'نتیجهٔ بستن S13'); // unreviewed → reason mandatory, audited close

  const before = tableFingerprints();
  const denied = await cRec.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'بستن توسط غریبهٔ دارای patients:edit' });
  assert.equal(denied.status, 403, 'the module grant alone no longer closes another team\'s chapter');
  assert.equal((await denied.json()).error, SCOPE_DENIED);
  assert.deepEqual(changedTables(before, tableFingerprints()), []);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM clinical_audit_events WHERE ref_table = ? AND ref_id = ?').get('service_requests', requestId).n, 0);
  assert.equal(t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId).status, 'result_ready');

  // Owner close: same shape as pinned in request-closure-audit (§3: the owner
  // passes via source 3 — reason + clinical_audit_events transaction untouched).
  const ok = await cOwn.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'دلیل معتبر بستن S13' });
  assert.equal(ok.status, 200);
  const ev = t.db.prepare('SELECT * FROM clinical_audit_events WHERE ref_table = ? AND ref_id = ?').get('service_requests', requestId);
  assert.ok(ev, 'audit row exists');
  assert.equal(ev.event_type, 'request_close_unreviewed');
  assert.equal(ev.actor_id, docOwn.id);
  assert.equal(ev.patient_id, pid);
  assert.equal(ev.reason, 'دلیل معتبر بستن S13');
});

// --- OD-S11-01 + X5: task writes on existing rows -------------------------------
test('task writes by unrelated users → 403 (PUT/complete/review/cancel) with the DB untouched; assignee and related users succeed with trails', async () => {
  const taskId = await makeTask({ title: 'کار دامنهٔ S13', assignedTo: nurse.id });
  const reviewTaskId = await makeTask({ title: 'کار بازبینی دامنهٔ S13', assignedTo: nurse.id, reviewRequired: true });
  const plainTaskId = await makeTask({ title: 'کار لغو دامنهٔ S13' });

  const before = tableFingerprints();
  assert.equal((await cOut.api('PUT', `/api/lab-followup/tasks/${taskId}`, { dueDate: '2026-11-09' })).status, 403, 'out-of-scope PUT');
  assert.equal((await cOut.api('POST', `/api/lab-followup/tasks/${taskId}/complete`, {})).status, 403, 'out-of-scope complete');
  assert.equal((await cOut.api('POST', `/api/lab-followup/tasks/${reviewTaskId}/review`, { note: 'تصمیم بی‌ربط' })).status, 403, 'out-of-scope physician decision');
  assert.equal((await cRec.api('POST', `/api/lab-followup/tasks/${plainTaskId}/cancel`, { reason: 'لغو غریبه' })).status, 403, 'out-of-scope cancel');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'every denial left the DB byte-identical');
  assert.equal(t.db.prepare('SELECT status FROM follow_up_tasks WHERE id = ?').get(taskId).status, 'open');

  // X5 positive: the assignee (source 2) executes — and now leaves a trail.
  const done = await cNur.api('POST', `/api/lab-followup/tasks/${taskId}/complete`, {});
  assert.equal(done.status, 200);
  assert.equal((await done.json()).task.doneBy, nurse.id);
  const trail = lastActivity(nurse.id, 'کار دامنهٔ S13');
  assert.ok(trail, 'task execution leaves a logActivity row');
  assert.ok(trail.action.includes('انجام شد'), `neutral text, actor via user_id: ${trail.action}`);

  // The chapter owner (in scope via the owned request) records the decision.
  const decided = await cOwn.api('POST', `/api/lab-followup/tasks/${reviewTaskId}/review`, { note: 'تصمیم مالک S13' });
  assert.equal(decided.status, 200);
  assert.equal((await decided.json()).reviewStatus, 'done');

  // Cancel by a related user leaves its trail too (reason stays off the log).
  const cancelled = await cOwn.api('POST', `/api/lab-followup/tasks/${plainTaskId}/cancel`, { reason: 'بیمار منصرف شد — متن آزمون' });
  assert.equal(cancelled.status, 200);
  const cTrail = lastActivity(docOwn.id, 'کار لغو دامنهٔ S13');
  assert.ok(cTrail && cTrail.action.includes('لغو شد'), `cancellation is audited: ${cTrail?.action}`);
  assert.equal(cTrail.action.includes('بیمار منصرف شد'), false, 'the cancel reason itself is not logged');
  assert.equal(t.db.prepare('SELECT status FROM follow_up_tasks WHERE id = ?').get(plainTaskId).status, 'cancelled');
});

// --- AUDIT-01: the reopen (status change through PUT) leaves its trail ----------
test('reopening a request via PUT status now leaves a logActivity row; out-of-scope reopen stays a 403', async () => {
  const requestId = await makeRequest('آزمون بازگشایی S13');
  await makeResult(requestId, 'نتیجهٔ بازگشایی S13');
  assert.equal((await cOwn.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'بستهٔ موقت' })).status, 200);

  const reopen = await cOwn.api('PUT', `/api/lab-followup/requests/${requestId}`, { status: 'result_ready' });
  assert.equal(reopen.status, 200, 'the owner reopens (request-closure-audit live path, line ~147)');
  assert.equal((await reopen.json()).status, 'result_ready');
  const ev = t.db
    .prepare('SELECT user_id, action FROM activity_log WHERE action LIKE ? ORDER BY id DESC LIMIT 1')
    .get('%آزمون بازگشایی S13%');
  assert.ok(ev, 'the status change is now audited in activity_log');
  assert.equal(ev.user_id, docOwn.id);
  assert.ok(ev.action.includes('تغییر کرد'), `status-transition text: ${ev.action}`);

  const denied = await cOut.api('PUT', `/api/lab-followup/requests/${requestId}`, { status: 'ordered' });
  assert.equal(denied.status, 403, 'an unrelated editor cannot rewrite the chapter state');
});

// --- X3 / assignment creation: the create exceptions stay ----------------------
test('creation keeps its documented exceptions: POST /requests and POST /tasks stay module-gated only (X3)', async () => {
  const p2 = t.makePatient('بیمار استثنای ایجاد S13');
  const created = await cOut.api('POST', '/api/lab-followup/requests', { patientId: p2, title: 'درخواست بی‌ربط S13', orderedDate: '2026-10-10' });
  assert.equal(created.status, 201, 'an unrelated doctor may still CREATE the request — and thereby owns it');
  const reqId = (await created.json()).id;
  const res = await cOut.api('POST', `/api/lab-followup/requests/${reqId}/results`, { valueText: 'نتیجهٔ مالک جدید S13' });
  assert.equal(res.status, 201, 'from creation on, the owner is in scope (source 3)');

  const task = await cRec.api('POST', '/api/lab-followup/tasks', { patientId: p2, title: 'کار واگذاری S13', dueDate: '2026-11-01', assignedTo: nurse.id });
  assert.equal(task.status, 201, 'task assignment creation keeps its module-only gate');
});
