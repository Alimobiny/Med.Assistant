import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';
import { recordGrantEvent } from '../src/utils/grantAudit.js';
import { setPermission, permissionsFor } from '../src/permissions.js';
import { tx } from '../src/db/index.js';

// S05 (Path C): the admin persona cannot be minted by a non-admin on ANY path
// (user create, user update — including self-promotion —, staff login), a
// clinical-capable role is likewise admin-only to assign, sensitive changes
// require a reason, and every mutation lands in the structured grant ledger
// (migration 031) atomically — a failed audit insert rolls the grant back.

let t;
let admin;
let mgr; // custom role with users:full — the S04 self-elevation candidate
let mgrClient;
let staffMgr; // custom role with staff:full only

before(async () => {
  t = await boot();
  admin = t.makeUser('admin_s05', 'admin', randomPassword());

  // A custom role holding users:full (deny-by-default + one grant), mirroring
  // the S04 audit's custommgr01.
  t.db.prepare("INSERT INTO roles (key, label, protected, sort) VALUES ('role_mgr', 'مدیر آزمون', 0, 900)").run();
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('role_mgr', 'users', 'full')").run();
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('role_mgr', 'staff', 'full')").run();
  mgr = t.makeUser('mgr_full', 'role_mgr', randomPassword());
  mgrClient = t.client();
  await mgrClient.login(mgr.username, mgr.password);

  t.db.prepare("INSERT INTO roles (key, label, protected, sort) VALUES ('role_staff', 'کارمند آزمون', 0, 910)").run();
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('role_staff', 'staff', 'full')").run();
  staffMgr = t.makeUser('staff_full', 'role_staff', randomPassword());
});

after(async () => {
  await t.stop();
});

const ledgerRows = (where, ...params) =>
  t.db.prepare(`SELECT * FROM grant_audit_events ${where}`).all(...params);

test('users:full non-admin cannot mint an admin or a clinical-capable user', async () => {
  const usersBefore = t.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const sensitiveBefore = t.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role IN ('admin','doctor')").get().n;
  const res1 = await mgrClient.api('POST', '/api/users', { name: 'مهاجم یک', role: 'admin', reason: 'دلیل' });
  assert.equal(res1.status, 403);
  const res2 = await mgrClient.api('POST', '/api/users', { name: 'مهاجم دو', role: 'doctor', reason: 'دلیل' });
  assert.equal(res2.status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, usersBefore, 'no users were created');
  assert.equal(
    t.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role IN ('admin','doctor')").get().n,
    sensitiveBefore,
    'no admin/doctor rows appeared'
  );
});

test('users:full non-admin cannot self-promote (PUT, own session)', async () => {
  const res = await mgrClient.api('PUT', `/api/users/${mgr.id}`, { role: 'admin', reason: 'دلیل' });
  assert.equal(res.status, 403);
  const res2 = await mgrClient.api('PUT', `/api/users/${mgr.id}`, { role: 'doctor', reason: 'دلیل' });
  assert.equal(res2.status, 403);
  const row = t.db.prepare('SELECT role FROM users WHERE id = ?').get(mgr.id);
  assert.equal(row.role, 'role_mgr', 'role untouched');
});

test('staff:full (weaker gate) cannot mint an admin login either', async () => {
  // A staff row to attach the login to.
  const info = t.db
    .prepare("INSERT INTO staff (name, role, is_doctor, status, hire_date) VALUES ('کارمند آزمون', 'دستیار', 0, 'active', '2026-01-01')")
    .run();
  const adminsBefore = t.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
  const c = t.client();
  await c.login(staffMgr.username, staffMgr.password);
  const res = await c.api('POST', `/api/staff/${Number(info.lastInsertRowid)}/login`, { systemRole: 'admin', reason: 'دلیل' });
  assert.equal(res.status, 403);
  assert.equal(
    t.db.prepare('SELECT COUNT(*) AS n FROM users WHERE role = ?').get('admin').n,
    adminsBefore,
    'no new admin was minted'
  );
});

test('admin CAN assign sensitive roles, with a structured ledger row', async () => {
  const c = t.client();
  await c.login(admin.username, admin.password);
  const res = await c.api('POST', '/api/users', { name: 'پزشک آزمون', role: 'doctor', reason: 'استخدام پزشک جدید' });
  assert.equal(res.status, 201);
  const rows = ledgerRows("WHERE event_type = 'role_assigned' AND after_access = 'doctor'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_id, admin.id);
  assert.equal(rows[0].reason, 'استخدام پزشک جدید');
  assert.equal(rows[0].before_access, null);
});

test('sensitive assignment without a reason is refused (admin included)', async () => {
  const c = t.client();
  await c.login(admin.username, admin.password);
  const res = await c.api('POST', '/api/users', { name: 'بدون دلیل', role: 'doctor' });
  assert.equal(res.status, 400);
  const res2 = await c.api('POST', '/api/users', { name: 'دلیل کوتاه', role: 'doctor', reason: 'ب' });
  assert.equal(res2.status, 400);
  assert.equal(ledgerRows("WHERE event_type = 'role_assigned' AND reason = ''").length, 0);
});

test('ordinary role assignment by users:full still works and is ledgered', async () => {
  const res = await mgrClient.api('POST', '/api/users', { name: 'پذیرش آزمون', role: 'reception' });
  assert.equal(res.status, 201);
  const rows = ledgerRows("WHERE event_type = 'role_assigned' AND after_access = 'reception'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, '', 'optional reason stored empty');
  assert.equal(rows[0].actor_id, mgr.id);
});

test('clinical permission change requires a reason (admin included) and writes a structured row', async () => {
  const c = t.client();
  await c.login(admin.username, admin.password);

  const noReason = await c.api('PUT', '/api/permissions', { role: 'hygienist', module: 'clinical', access: 'edit' });
  assert.equal(noReason.status, 400);
  assert.equal(permissionsFor('hygienist').clinical || 'none', 'none', 'matrix untouched without a reason');
  assert.equal(ledgerRows("WHERE event_type = 'permission_set' AND module = 'clinical'").length, 0);

  const ok = await c.api('PUT', '/api/permissions', { role: 'hygienist', module: 'clinical', access: 'edit', reason: 'نیاز موقت به ثبت نتیجه' });
  assert.equal(ok.status, 200);
  const rows = ledgerRows("WHERE event_type = 'permission_set' AND module = 'clinical'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject_role, 'hygienist');
  assert.ok(rows[0].before_access === null || rows[0].before_access === 'none');
  assert.equal(rows[0].after_access, 'edit');
  assert.equal(rows[0].reason, 'نیاز موقت به ثبت نتیجه');

  // Revert (also with a reason) so later assertions see a clean floor.
  const back = await c.api('PUT', '/api/permissions', { role: 'hygienist', module: 'clinical', access: 'none', reason: 'پایان نیاز موقت' });
  assert.equal(back.status, 200);
});

test('role deletion snapshots the destroyed matrix in both audit trails', async () => {
  const c = t.client();
  await c.login(admin.username, admin.password);
  await c.api('POST', '/api/roles', { label: 'نقش زودگذر' });
  const key = t.db.prepare("SELECT key FROM roles WHERE label = 'نقش زودگذر'").get().key;
  t.db.prepare('UPDATE role_permissions SET access = ? WHERE role = ? AND module = ?').run('view', key, 'reports');

  const res = await c.api('DELETE', `/api/roles/${key}`);
  assert.equal(res.status, 200);
  const rows = ledgerRows('WHERE event_type = ?', 'role_deleted');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject_role, key);
  assert.match(rows[0].reason, /reports:view/);
  const act = t.db.prepare('SELECT action FROM activity_log ORDER BY id DESC LIMIT 1').get().action;
  assert.match(act, /reports:view/);
});

test('a failed ledger insert rolls the whole grant back ("both or neither")', () => {
  const before = permissionsFor('reception').reports;
  assert.throws(() =>
    tx(() => {
      setPermission('reception', 'reports', before === 'view' ? 'full' : 'view');
      recordGrantEvent({ eventType: 'not-a-real-type', subjectRole: 'reception', module: 'reports', reason: 'x' });
    })
  );
  assert.equal(permissionsFor('reception').reports, before, 'the grant rolled back with the failed audit');
});
