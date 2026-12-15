import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// S03 (Agent C) — the audited closure and the break-glass override:
//   * POST /api/lab-followup/requests/:id/close
//       Closing a request that still has an UNREVIEWED result is permitted
//       only with a backend-validated reason, writes its audit row in the
//       SAME transaction as the status change, never touches reviewed_*, and
//       never removes the item from the tracking center.
//   * POST /api/lab-followup/results/:id/override-close
//       Managerial break-glass on the independently granted
//       `clinical_override` capability (no default for ANY role, admin
//       included): mandatory reason, audit-first, distinguishable from a
//       physician review (reviewed_by/review_status stay untouched).

let t;
let c; // doctor: patients:edit + clinical:edit (default matrix)
let staff; // reception: patients:edit, NO clinical capability
let admin;
let manager; // office_manager: receives clinical_override at runtime
let patientId;

function auditRow(refTable, refId) {
  return t.db
    .prepare('SELECT * FROM clinical_audit_events WHERE ref_table = ? AND ref_id = ? ORDER BY id DESC LIMIT 1')
    .get(refTable, refId);
}

async function makeReadyRequest(title) {
  const req = await (
    await c.api('POST', '/api/lab-followup/requests', { patientId, title, orderedDate: '2026-10-10' })
  ).json();
  const res = await (
    await c.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: `نتیجهٔ ${title}`, isAbnormal: true })
  ).json();
  return { requestId: req.id, resultId: res.id };
}

before(async () => {
  t = await boot();
  const doctor = t.makeUser('rscdoc', 'doctor');
  staff = t.makeUser('rscstaff', 'reception');
  admin = t.makeUser('rscadmin', 'admin');
  manager = t.makeUser('rscmgr', 'office_manager');
  patientId = t.makePatient('بیمار بستن و ریزالو');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
});

after(async () => {
  await t.stop();
});

// --- audited closure (owner decision 5) --------------------------------------

test('closure is CSRF-protected and gated at patients:edit', async () => {
  const viewer = t.makeUser('rscviewer', 'accountant'); // patients:view only
  const vc = t.client();
  await vc.login(viewer.username, viewer.password);

  const { requestId } = await makeReadyRequest('آزمون گیت بستن');
  assert.equal((await c.api('POST', `/api/lab-followup/requests/${requestId}/close`, {}, { noCsrf: true })).status, 403);
  assert.equal((await vc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'x' })).status, 403);
  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.status, 'result_ready', 'denied closure changed nothing');
});

test('closing with an unreviewed result requires a non-empty trimmed reason', async () => {
  const sc = t.client();
  await sc.login(staff.username, staff.password);
  const { requestId } = await makeReadyRequest('آزمون دلیل الزامی');

  const noReason = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, {});
  assert.equal(noReason.status, 400);
  const blank = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: '   ' });
  assert.equal(blank.status, 400);
  const tooLong = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'x'.repeat(2001) });
  assert.equal(tooLong.status, 400);
  const unknownField = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'x', dx: 'y' });
  assert.equal(unknownField.status, 400);

  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.status, 'result_ready', 'refused closure changed nothing');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM clinical_audit_events').get().n, 0, 'no audit row without a closure');
});

test('valid closure: status closed, reason audited, review untouched, item still tracked', async () => {
  const sc = t.client();
  await sc.login(staff.username, staff.password);
  // S13 (OD-S11-03): closing now needs a relation with the request's patient.
  // The front desk legitimately holds one via the self-service watchlist
  // (the designed scope-granting path), so the audited-closure semantics this
  // test pins are exercised on a related actor.
  assert.ok([200, 201].includes((await sc.api('POST', '/api/workstation/watchlist', { patientId })).status));
  const { requestId, resultId } = await makeReadyRequest('آزمون بستن معتبر');

  const res = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'آزمایشگاه نمونه را باطل کرد؛ پزشک فردا نتیجهٔ جدید را بررسی می‌کند' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'closed');
  assert.equal(body.unreviewedResults, 1, 'the unreviewed result is still tracked after the closure');

  // Audit row: actor, target, patient, time, reason, exception type.
  const ev = auditRow('service_requests', requestId);
  assert.ok(ev, 'audit row exists');
  assert.equal(ev.event_type, 'request_close_unreviewed');
  assert.equal(ev.actor_id, staff.id);
  assert.equal(ev.patient_id, patientId);
  assert.equal(ev.reason, 'آزمایشگاه نمونه را باطل کرد؛ پزشک فردا نتیجهٔ جدید را بررسی می‌کند');
  assert.ok(ev.created_at, 'audit row carries a timestamp');

  // The closure is NOT a review — the result stays unreviewed everywhere.
  const lr = t.db.prepare('SELECT reviewed_by, reviewed_at, review_action, closed_at FROM lab_results WHERE id = ?').get(resultId);
  assert.equal(lr.reviewed_by, null);
  assert.equal(lr.reviewed_at, null);
  assert.equal(lr.review_action, null);
  assert.equal(lr.closed_at, null, 'closure of the request never closes the result');

  const unreviewed = await (await c.api('GET', '/api/lab-followup/results?state=unreviewed')).json();
  assert.ok(unreviewed.some((r) => r.id === resultId), 'still in the unreviewed queue');
  const summary = await (await c.api('GET', '/api/lab-followup/summary')).json();
  assert.ok(summary.unreviewedResults >= 1, 'still counted in the summary');
  // The request owner (doctor) still sees it in the tracking center.
  const attention = await (await c.api('GET', '/api/workstation/attention')).json();
  const tracked = attention.unreviewedResults.find((r) => r.id === resultId);
  assert.ok(tracked, 'still in the attention center');
  assert.equal(tracked.overrideAt, null, 'no override marker on a plain closure');

  // Double close is refused.
  const again = await sc.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'دوباره' });
  assert.equal(again.status, 409);
});

test('the generic PUT endpoint can no longer close (no bypass path)', async () => {
  const { requestId } = await makeReadyRequest('آزمون مسیر جایگزین');
  const viaPut = await c.api('PUT', `/api/lab-followup/requests/${requestId}`, { status: 'closed' });
  assert.equal(viaPut.status, 400);
  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.status, 'result_ready');
  assert.equal(auditRow('service_requests', requestId), undefined, 'no audit row without a real closure');
});

test('closing with NO unreviewed result is the optional-reason path (distinct event type)', async () => {
  const { requestId, resultId } = await makeReadyRequest('آزمون بستن پاک');
  // A physician review closes the chapter itself…
  const reviewed = await c.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'عادی' });
  assert.equal(reviewed.status, 200);
  // …so re-open the chapter to result_ready (allowed by PUT — only the
  // →closed transition was removed) and close via the dedicated endpoint.
  const reopen = await c.api('PUT', `/api/lab-followup/requests/${requestId}`, { status: 'result_ready' });
  assert.equal(reopen.status, 200);

  const res = await c.api('POST', `/api/lab-followup/requests/${requestId}/close`, {});
  assert.equal(res.status, 200, 'reason optional when nothing is unreviewed');
  const body = await res.json();
  assert.equal(body.unreviewedResults, 0);
  const ev = auditRow('service_requests', requestId);
  assert.equal(ev.event_type, 'request_close_clean', 'distinct type for the normal path');
  assert.equal(ev.reason, '', 'optional reason stored as empty, never NULL');
});

// --- break-glass override (owner decision 6) ----------------------------------

test('override-close is denied without the capability — admin included', async () => {
  const ac = t.client();
  await ac.login(admin.username, admin.password);
  const { requestId, resultId } = await makeReadyRequest('آزمون ریزالو بدون مجوز');

  assert.equal((await ac.api('POST', `/api/lab-followup/results/${resultId}/override-close`, { reason: 'x' })).status, 403, 'admin has no clinical_override by default');
  assert.equal((await c.api('POST', `/api/lab-followup/results/${resultId}/override-close`, { reason: 'x' })).status, 403, 'doctor has none either');

  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.status, 'result_ready', 'denied override changed nothing');
  assert.equal(auditRow('lab_results', resultId), undefined, 'no audit row on denial');
});

test('runtime grant of clinical_override takes effect immediately; reason is mandatory', async () => {
  const ac = t.client();
  await ac.login(admin.username, admin.password);
  // The owner grants the break-glass capability through the REAL runtime path.
  // S05: the grant itself now also requires a stated reason (ledger 031).
  const grant = await ac.api('PUT', '/api/permissions', { role: 'office_manager', module: 'clinical_override', access: 'edit', reason: 'پوشش شبانهٔ آزمون' });
  assert.equal(grant.status, 200);

  const mc = t.client();
  await mc.login(manager.username, manager.password);
  const { resultId } = await makeReadyRequest('آزمون دلیل ریزالو');

  const noReason = await mc.api('POST', `/api/lab-followup/results/${resultId}/override-close`, {});
  assert.equal(noReason.status, 400);
  const blank = await mc.api('POST', `/api/lab-followup/results/${resultId}/override-close`, { reason: '  ' });
  assert.equal(blank.status, 400);
  assert.equal(auditRow('lab_results', resultId), undefined, 'no audit row without a valid reason');
});

test('granted override: audited, marked, and NEVER recorded as a physician review', async () => {
  const mc = t.client();
  await mc.login(manager.username, manager.password);
  const { requestId, resultId } = await makeReadyRequest('آزمون ریزالوی معتبر');
  const reason = 'پزشک در دسترس نیست؛ مدیر مسئول پیگیری تلفنی تا صبح';

  const res = await mc.api('POST', `/api/lab-followup/results/${resultId}/override-close`, { reason });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.request.status, 'closed', 'the override closes the request chapter');
  assert.ok(body.result.overrideAt, 'serializer exposes the override marker');
  assert.equal(body.result.overrideByName, manager.username, 'marker names the override actor');
  assert.equal(body.result.overrideReason, reason);

  // Audit row with its own distinguishable event type.
  const ev = auditRow('lab_results', resultId);
  assert.equal(ev.event_type, 'override_result_close');
  assert.equal(ev.actor_id, manager.id);
  assert.equal(ev.patient_id, patientId);
  assert.equal(ev.reason, reason);

  // NOT a physician review: every review field stays untouched.
  const lr = t.db.prepare('SELECT reviewed_by, reviewed_at, review_action, closed_at FROM lab_results WHERE id = ?').get(resultId);
  assert.equal(lr.reviewed_by, null);
  assert.equal(lr.reviewed_at, null);
  assert.equal(lr.review_action, null);
  assert.equal(lr.closed_at, null);

  // Still tracked — now WITH the override marker (who/when, no reason here).
  const attention = await (await c.api('GET', '/api/workstation/attention')).json();
  const tracked = attention.unreviewedResults.find((r) => r.id === resultId);
  assert.ok(tracked, 'overridden result stays in the tracking center');
  assert.ok(tracked.overrideAt, 'attention center shows the override marker');
  assert.equal(tracked.overrideByName, manager.username);

  // The physician review is still available afterwards — the override
  // consumed nothing.
  const stillReviewable = await c.api('POST', `/api/lab-followup/results/${resultId}/review`, { action: 'no_action', note: 'بازبینی پس از ریزالو' });
  assert.equal(stillReviewable.status, 200);
  const after = t.db.prepare('SELECT reviewed_by, reviewed_at FROM lab_results WHERE id = ?').get(resultId);
  assert.equal(after.reviewed_by, t.db.prepare('SELECT id FROM users WHERE username = ?').get('rscdoc').id, 'a real review records the physician');

  // Second override on the same result is refused (idempotency).
  const again = await mc.api('POST', `/api/lab-followup/results/${resultId}/override-close`, { reason: 'دوباره' });
  assert.equal(again.status, 409);
  // And an override on an already-reviewed result makes no sense → 409.
  const { resultId: reviewedId } = await makeReadyRequest('آزمون ریزالو پس از بازبینی');
  await c.api('POST', `/api/lab-followup/results/${reviewedId}/review`, { action: 'no_action', note: 'دیده شد' });
  const late = await mc.api('POST', `/api/lab-followup/results/${reviewedId}/override-close`, { reason: 'خیلی دیر' });
  assert.equal(late.status, 409);
});

test('audit-first: an audit write failure fails the whole operation (rollback)', async () => {
  // Deterministic simulation: remove the audit table so the INSERT inside the
  // transaction must fail; the closure must roll back with it. Runs LAST in
  // this file on purpose — the table stays gone for the remainder of the boot.
  const { requestId } = await makeReadyRequest('آزمون شکست audit');
  t.db.exec('DROP TABLE clinical_audit_events');

  const close = await c.api('POST', `/api/lab-followup/requests/${requestId}/close`, { reason: 'باید ناموفق بماند' });
  assert.equal(close.status, 500, 'audit failure must fail the closure');
  const row = t.db.prepare('SELECT status FROM service_requests WHERE id = ?').get(requestId);
  assert.equal(row.status, 'result_ready', 'the status change rolled back — never closed-but-unaudited');
});
