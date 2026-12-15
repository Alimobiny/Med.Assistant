import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// Regression suite for the staff.js / migration-020 breakage: staff.js kept
// referencing the dropped temp_password column, which 500'd the staff list and
// staff-login create/revoke, and minted weak 8-hex-char secrets without the
// forced-change flow. This file pins the SEC-002 behavior end-to-end.
let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.stop();
});

let adminSeq = 0;
async function adminClient() {
  const u = t.makeUser(`boss_${++adminSeq}`, 'admin');
  const c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
  return c;
}

test('staff list, login creation and revoke all work after migration 020', async () => {
  const admin = await adminClient();

  const created = await admin.api('POST', '/api/staff', { name: 'کارمند آزمون', role: 'دستیار' });
  assert.equal(created.status, 201);
  const staff = await created.json();

  // The original regression: GET /api/staff 500'd on any staff row with a
  // linked login, because serialize() selected the dropped column.
  const listBefore = await admin.api('GET', '/api/staff');
  assert.equal(listBefore.status, 200);
  const rowsBefore = await listBefore.json();
  assert.ok(Array.isArray(rowsBefore) && rowsBefore.some((r) => r.id === staff.id));

  const mk = await admin.api('POST', `/api/staff/${staff.id}/login`, { systemRole: 'assistant' });
  assert.equal(mk.status, 201);
  const body = await mk.json();

  // Strong one-time secret: 12 bytes hex (24 chars), not the old 8-char one.
  assert.match(body.tempPassword, /^[0-9a-f]{24}$/);
  assert.equal(body.login.pendingPasswordChange, true, 'account is flagged for forced change');
  assert.equal(body.login.tempPassword, undefined, 'list payload never carries the secret');

  const userRow = t.db.prepare('SELECT * FROM users WHERE username = ?').get(body.username);
  assert.ok(userRow, 'linked users row exists');
  assert.equal(userRow.must_change_password, 1);
  assert.ok(userRow.temp_password_expires_at > Date.now(), 'temp secret has a 72h-style expiry');
  assert.equal(
    t.db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name = 'temp_password'").get().n,
    0,
    'no plaintext column to store the secret in'
  );

  // The list stays healthy with a linked login present.
  const listAfter = await admin.api('GET', '/api/staff');
  assert.equal(listAfter.status, 200);

  // The temp password works at login but locks the account to self-service.
  const staffClient = t.client();
  const staffLogin = await staffClient.login(body.username, body.tempPassword);
  assert.equal(staffLogin.status, 200);
  const blocked = await staffClient.api('GET', '/api/dashboard/summary');
  assert.equal(blocked.status, 428, 'forced-reset state blocks normal API use');

  const changed = await staffClient.api('POST', '/api/auth/change-password', {
    currentPassword: body.tempPassword,
    newPassword: randomPassword(),
  });
  assert.equal(changed.status, 200);

  // Revoking the login deactivates the account and kills the live session.
  const revoke = await admin.api('DELETE', `/api/staff/${staff.id}/login`);
  assert.equal(revoke.status, 200);
  const gone = await staffClient.api('GET', '/api/dashboard/summary');
  assert.equal(gone.status, 401, 'token_version bump invalidates the access token');
});

test('module permission matrix is enforced on the patients module', async () => {
  const admin = await adminClient();
  t.makePatient('بیمار مجوز');

  const inv = t.makeUser('inv_mgr', 'inventory_manager');
  const invClient = t.client();
  await invClient.login(inv.username, inv.password);
  const denied = await invClient.api('GET', '/api/patients');
  assert.equal(denied.status, 403, 'inventory_manager has patients: none');

  const doc = t.makeUser('doc1', 'doctor');
  const docClient = t.client();
  await docClient.login(doc.username, doc.password);
  const allowed = await docClient.api('GET', '/api/patients');
  assert.equal(allowed.status, 200, 'doctor has patients: edit (>= view)');

  // And edit-level cannot delete: doctor DELETEs a patient → 403.
  const del = await docClient.api('DELETE', `/api/patients/${t.db.prepare('SELECT id FROM patients LIMIT 1').get().id}`);
  assert.equal(del.status, 403, 'edit level must not reach full-only actions');
});

test('deleting a doctor keeps their appointments but nulls the doctor reference', async () => {
  const admin = await adminClient();

  const created = await admin.api('POST', '/api/staff', { name: 'پزشک آزمون حذف', role: 'پزشک', isDoctor: true });
  assert.equal(created.status, 201);
  const doc = await created.json();
  assert.equal(doc.isDoctor, true);

  const pid = t.makePatient('بیمار نوبت پزشک');
  const appt = await admin.api('POST', '/api/appointments', { patientId: pid, time: '09:30', doctorId: doc.id });
  assert.equal(appt.status, 201);
  const a = await appt.json();
  assert.equal(a.doctorId, doc.id, 'appointment starts attributed to the doctor');

  const del = await admin.api('DELETE', `/api/staff/${doc.id}`);
  assert.equal(del.status, 200);

  const row = t.db.prepare('SELECT patient_id, doctor, doctor_id, status FROM appointments WHERE id = ?').get(a.id);
  assert.ok(row, 'the appointment row survives the staff deletion');
  assert.equal(row.patient_id, pid);
  assert.equal(row.doctor_id, null, 'doctor_id is nulled inside the same delete transaction');
  assert.equal(row.doctor, 'پزشک آزمون حذف', 'legacy free-text doctor name stays for display');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM staff WHERE id = ?').get(doc.id).n, 0, 'staff row is gone');

  // The canonical doctor-performance grouping (reportExport's buildDoctorPerformance
  // groups appointments by doctor_id and matches them against live staff ids) must
  // no longer count this appointment under the deleted doctor.
  const groups = t.db.prepare('SELECT doctor_id, COUNT(*) AS n FROM appointments GROUP BY doctor_id').all();
  assert.ok(!groups.some((g) => g.doctor_id === doc.id), 'no group keyed by the deleted doctor id remains');
  assert.ok(groups.some((g) => g.doctor_id === null && g.n >= 1), 'the appointment lands in the unassigned group');
});
