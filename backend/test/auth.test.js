import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

let t;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.stop();
});

test('fresh database applies the full migration chain, SEC-002 schema included', () => {
  const names = t.db.prepare('SELECT name FROM _migrations').all().map((r) => r.name);
  assert.ok(names.includes('001_init.sql'), 'first migration applied');
  assert.ok(names.includes('020_temp_password_hardening.sql'), 'SEC-002 migration applied');
  const cols = t.db.prepare("SELECT name FROM pragma_table_info('users')").all().map((r) => r.name);
  assert.ok(!cols.includes('temp_password'), 'plaintext temp_password column must be dropped');
  assert.ok(cols.includes('must_change_password'), 'forced-reset flag exists');
});

test('login succeeds with valid credentials and sets auth cookies', async () => {
  const u = t.makeUser('authuser', 'admin');
  const c = t.client();
  const bad = await c.login('authuser', randomPassword());
  assert.equal(bad.status, 401);
  const ok = await c.login(u.username, u.password);
  assert.equal(ok.status, 200);
  assert.ok(c.jar.has('dc_at'), 'access cookie set');
  assert.ok(c.jar.has('dc_rt'), 'refresh cookie set');
  assert.ok(c.jar.has('dc_csrf'), 'csrf cookie set');
  const body = await ok.json();
  assert.equal(body.user.username, 'authuser');
});

test('login throttles per username after 8 failures', async () => {
  const realPass = randomPassword();
  t.makeUser('lockme', 'assistant', realPass);
  const c = t.client();
  for (let i = 0; i < 8; i++) {
    const r = await c.login('lockme', randomPassword());
    assert.equal(r.status, 401);
  }
  const locked = await c.login('lockme', realPass);
  assert.equal(locked.status, 429, 'even the correct password is throttled');
});

test('forced password change locks the API to self-service until resolved (428)', async () => {
  const u = t.makeUser('freshie', 'assistant');
  t.db
    .prepare('UPDATE users SET must_change_password = 1, temp_password_expires_at = ? WHERE id = ?')
    .run(Date.now() + 3600 * 1000, u.id);
  const c = t.client();
  const ok = await c.login('freshie', u.password);
  assert.equal(ok.status, 200, 'login itself is allowed for a forced-reset account');

  const blocked = await c.api('GET', '/api/dashboard/summary');
  assert.equal(blocked.status, 428);
  const me = await c.api('GET', '/api/auth/me');
  assert.equal(me.status, 200, 'self-service /me still reachable');

  const change = await c.api('POST', '/api/auth/change-password', {
    currentPassword: u.password,
    newPassword: randomPassword(),
  });
  assert.equal(change.status, 200);

  const after = await c.api('GET', '/api/dashboard/summary');
  assert.equal(after.status, 200, 'full access restored after password change');
});

test('refresh token rotates and the previous one is dead', async () => {
  const u = t.makeUser('rotator', 'doctor');
  const c = t.client();
  await c.login(u.username, u.password);
  const firstRt = c.jar.get('dc_rt');

  const refreshed = await c.api('POST', '/api/auth/refresh', undefined, { noCsrf: true });
  assert.equal(refreshed.status, 200);
  const secondRt = c.jar.get('dc_rt');
  assert.notEqual(firstRt, secondRt, 'refresh cookie rotated');

  const replay = await c.api('POST', '/api/auth/refresh', undefined, { noCsrf: true, extraCookie: `dc_rt=${firstRt}` });
  assert.equal(replay.status, 401, 'reusing the revoked refresh token fails');
});

test('expired temp password is rejected at login with 403', async () => {
  const u = t.makeUser('expiredtemp', 'assistant');
  t.db
    .prepare('UPDATE users SET must_change_password = 1, temp_password_expires_at = ? WHERE id = ?')
    .run(Date.now() - 1000, u.id);
  const c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.tempExpired, true);
});
