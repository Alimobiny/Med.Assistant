import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { boot, randomPassword } from './helpers.js';
import { runAdminRecovery } from '../scripts/admin-recovery.mjs';

// Local admin-recovery (scripts/admin-recovery.mjs) — isolated characterization
// against the in-process core `runAdminRecovery` (the CLI is a thin wrapper over
// this exact function): it must refuse without confirm, apply EXACTLY the
// one-admin reset with confirm (username=1 / password=1, active, no forced
// reset, token_version +1, own refresh tokens revoked), and refuse an ambiguous
// (two-admin) target. The real clinic database is never touched — everything
// runs against boot()'s throwaway database.

let t;
let adminBefore, otherBefore, patientName;
let adminTokenId, otherTokenId;
let rolePermsBefore, usersBefore;

const dbFile = () => process.env.DB_PATH; // boot() pointed this at its throwaway db
const openDb = () => new DatabaseSync(dbFile());

before(async () => {
  t = await boot();
  const db = t.db;

  adminBefore = db
    .prepare("SELECT id, username, password_hash, status, token_version, must_change_password, temp_password_expires_at FROM users WHERE role='admin'")
    .get();
  assert.ok(adminBefore, 'seeded admin exists');

  const other = t.makeUser('rec_other_user', 'doctor', randomPassword());
  otherBefore = db.prepare('SELECT id, username, password_hash, status, token_version FROM users WHERE id = ?').get(other.id);
  patientName = 'بیمار تست recovery';
  t.makePatient(patientName);

  const mkToken = (userId, label) =>
    Number(db.prepare('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(userId, `rec-${label}-token`, Date.now() + 3600 * 1000).lastInsertRowid);
  adminTokenId = mkToken(adminBefore.id, 'admin');
  otherTokenId = mkToken(other.id, 'other');

  rolePermsBefore = db.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n;
  usersBefore = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

  // Release the database file before the recovery core opens its own
  // connection (Windows: drop sockets + close the singleton). The tmp dir
  // itself stays on disk — the helpers' exit hook cleans it after the run.
  t.server.closeAllConnections?.();
  await new Promise((resolve) => t.server.close(resolve));
  db.close();
});

after(() => {
  try {
    openDb().close();
  } catch { /* nothing held */ }
});

test('without confirm: dry-run only, zero changes', async () => {
  const r = await runAdminRecovery({ dbPath: dbFile(), confirm: false, stdin: null });
  assert.equal(r.ok, false);
  assert.equal(r.changed, false);
  assert.equal(r.dryRun, true);
  assert.ok(String(r.reason).includes('--confirm'));
  assert.equal(r.plan.admin.id, adminBefore.id, 'the plan names the inspected admin');

  const d = openDb();
  const row = d.prepare('SELECT username, password_hash, status, token_version FROM users WHERE id = ?').get(adminBefore.id);
  d.close();
  assert.equal(row.username, adminBefore.username, 'username untouched');
  assert.equal(row.password_hash, adminBefore.password_hash, 'hash untouched');
  assert.equal(row.token_version, adminBefore.token_version, 'token_version untouched');
});

test('with confirm: exactly the one admin account is reset, nothing else moves', async () => {
  const r = await runAdminRecovery({ dbPath: dbFile(), confirm: true, stdin: null });
  assert.equal(r.ok, true, `recovery must succeed: ${r.reason || ''}`);
  assert.equal(r.changed, true);
  assert.equal(r.applied.updatedRows, 1);
  assert.equal(r.applied.revokedTokens, 1);
  assert.equal(r.tokenVersionAfter, adminBefore.token_version + 1);
  assert.ok(r.notice.some((l) => l.includes('فقط برای استفادهٔ شخصی و محلی')), 'local/personal-only warning present');

  const d = openDb();
  const admin = d.prepare('SELECT username, password_hash, status, must_change_password, temp_password_expires_at, token_version FROM users WHERE id = ?').get(adminBefore.id);
  const adminToken = d.prepare('SELECT revoked_at FROM refresh_tokens WHERE id = ?').get(adminTokenId);
  const otherToken = d.prepare('SELECT revoked_at FROM refresh_tokens WHERE id = ?').get(otherTokenId);
  const otherAfter = d.prepare('SELECT id, username, password_hash, status, token_version FROM users WHERE id = ?').get(otherBefore.id);
  const patient = d.prepare('SELECT COUNT(*) AS n FROM patients WHERE name = ?').get(patientName).n;
  const rolePermsAfter = d.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n;
  const usersAfter = d.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  d.close();

  // the one account
  assert.equal(admin.username, '1');
  assert.equal(bcrypt.compareSync('1', admin.password_hash), true, 'password 1 verifies against bcrypt');
  assert.equal(admin.status, 'active');
  assert.equal(admin.must_change_password, 0);
  assert.equal(admin.temp_password_expires_at, null);
  assert.equal(admin.token_version, adminBefore.token_version + 1, 'token_version bumped exactly once');
  assert.ok(Number.isFinite(adminToken.revoked_at), "admin's refresh token revoked");
  // everything else is byte-stable
  assert.equal(otherToken.revoked_at, null, "other user's token untouched");
  assert.deepEqual(otherAfter, otherBefore, 'other user row identical');
  assert.equal(patient, 1, 'patient row untouched');
  assert.equal(rolePermsAfter, rolePermsBefore, 'role_permissions untouched');
  assert.equal(usersAfter, usersBefore, 'no account created or deleted');
});

test('ambiguous target (two admins): refuses with zero changes', async () => {
  const d = openDb();
  const ins = d
    .prepare("INSERT INTO users (name, username, password_hash, role, level_label, status) VALUES ('ادمین دوم', 'rec_second_admin', ?, 'admin', '', 'active')")
    .run(bcrypt.hashSync(randomPassword(), 10));
  d.close();

  const r = await runAdminRecovery({ dbPath: dbFile(), confirm: true, stdin: null });
  assert.equal(r.ok, false);
  assert.equal(r.changed, false);
  assert.match(String(r.reason), /ambiguous/);

  const d2 = openDb();
  const admin = d2.prepare('SELECT username, password_hash, token_version FROM users WHERE id = ?').get(adminBefore.id);
  assert.equal(admin.username, '1', 'previous reset intact — no new change');
  assert.equal(bcrypt.compareSync('1', admin.password_hash), true);
  assert.equal(admin.token_version, adminBefore.token_version + 1);
  d2.prepare('DELETE FROM users WHERE id = ?').run(Number(ins.lastInsertRowid));
  d2.close();
});
