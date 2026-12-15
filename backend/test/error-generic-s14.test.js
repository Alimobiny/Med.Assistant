import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// S14 / SEC-02 — the global error handler has two faces:
//   * operational errors (err.status set and < 500) keep their safe Persian
//     messages from the routes/middleware;
//   * everything else is an INTERNAL fault: the client receives the generic
//     «خطای داخلی سرور» plus a short correlation ref (8 hex) that also
//     prefixes the server-side log line — the raw message never crosses.
//
// Internal faults are injected by shadowing db.prepare with an own property
// on the shared singleton (node:sqlite looks the method up on the object) and
// removed with `delete` in a finally — the exact fault-injection pattern of
// backup-restore-integrity.test.js. No hooks in production code.

let t;
let adminC;

before(async () => {
  t = await boot();
  const admin = t.makeUser('s14_err_admin', 'admin', randomPassword());
  adminC = t.client();
  assert.equal((await adminC.login(admin.username, admin.password)).status, 200);
});

after(async () => {
  await t.stop();
});

const INTERNAL_CANARY = 'INTERNAL-CANARY sqlite disk image malformed at /etc/shadow';

test('SEC-02: an unhandled internal error answers the generic 500 + ref, without the raw message', async () => {
  let body = null;
  let status = 0;
  const orig = t.db.prepare.bind(t.db);
  try {
    // Throws only for the patients LIST query; auth (FROM users) and the
    // permission matrix (FROM role_permissions) keep working so the request
    // reaches the handler that blows up.
    t.db.prepare = (sql) => {
      if (/FROM patients\b/i.test(String(sql))) throw new Error(INTERNAL_CANARY);
      return orig(sql);
    };
    const res = await adminC.api('GET', '/api/patients');
    status = res.status;
    body = await res.json();
  } finally {
    delete t.db.prepare;
  }

  assert.equal(status, 500, `internal fault is a 500, got ${status}`);
  assert.equal(body.error, 'خطای داخلی سرور', 'the generic Persian message');
  assert.match(body.ref, /^[0-9a-f]{8}$/, 'a short correlation id rides along');
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('INTERNAL-CANARY'), 'the internal message is absent');
  assert.ok(!raw.includes('/etc/shadow'), 'no internals leak');

  // The route still works once the fault is gone — the shadow was the only
  // cause, and the error path left no lasting damage.
  const ok = await adminC.api('GET', '/api/patients');
  assert.equal(ok.status, 200);
});

test('SEC-02: /api/health reports a fixed generic message on its error path (no e.message)', async () => {
  let body = null;
  let status = 0;
  const orig = t.db.prepare.bind(t.db);
  try {
    t.db.prepare = (sql) => {
      if (/_migrations/.test(String(sql))) throw new Error(INTERNAL_CANARY);
      return orig(sql);
    };
    const res = await adminC.api('GET', '/api/health');
    status = res.status;
    body = await res.json();
  } finally {
    delete t.db.prepare;
  }

  assert.equal(status, 503);
  assert.equal(body.ok, false);
  assert.equal(body.db, 'inconsistent');
  assert.equal(body.detail, 'بررسی سلامت پایگاه داده ناموفق بود.', 'the fixed generic detail');
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('INTERNAL-CANARY'), 'no internal error text in the health payload');

  // And back to green once the fault clears.
  const ok = await adminC.api('GET', '/api/health');
  assert.equal((await ok.json()).ok, true);
});

test('SEC-02: operational 4xx messages are preserved verbatim (route, middleware and handler levels)', async () => {
  // 1) route level — wrong credentials.
  const stranger = t.client();
  const login = await stranger.api('POST', '/api/auth/login', { username: 's14_nobody', password: 'wrong-password' });
  assert.equal(login.status, 401);
  assert.equal((await login.json()).error, 'نام کاربری یا رمز عبور اشتباه است.');

  // 2) middleware level — no session at all.
  const anon = t.client();
  const guarded = await anon.api('GET', '/api/patients');
  assert.equal(guarded.status, 401);
  assert.equal((await guarded.json()).error, 'ورود انجام نشده است.');

  // 3) THROUGH the global handler — a body-parser parse error carries
  //    err.status 400, so its operational message must survive the same
  //    handler that genericizes 500s.
  const res = await fetch(`${t.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json at all',
  });
  assert.equal(res.status, 400, 'malformed JSON is an operational 400');
  const parsed = await res.json();
  assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0, 'a real message is kept');
  assert.notEqual(parsed.error, 'خطای داخلی سرور', 'NOT genericized — err.status < 500 keeps its message');
  assert.equal(parsed.ref, undefined, 'no internal-ref dressing on an operational error');
});

test('SEC-02: an operational status error routed through a route catch keeps its Persian text (backup upload id)', async () => {
  const res = await adminC.api('POST', '/api/backup/upload?uploadId=../../etc/passwd&offset=0', Buffer.from('x'));
  assert.equal(res.status, 400, 'traversal-looking upload ids are rejected client-side');
  assert.equal((await res.json()).error, 'شناسهٔ آپلود نامعتبر است.');
});
