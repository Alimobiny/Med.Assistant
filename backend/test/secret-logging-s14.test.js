import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot } from './helpers.js';

// S14 / SEC-01 — secrets never reach any console output or HTTP response.
//
//   1. First-boot seed: the random admin password is generated with a CSPRNG
//      (>= 14 url-safe chars), delivered ONLY to initial-admin-credential.txt
//      next to the database (0600 best effort), never printed. The console
//      gets a pointer to the file — without the secret inside it.
//   2. The credential-file password is the real one: it logs in.
//   3. A configured BACKUP_ENCRYPTION_KEY (a fresh sentinel per run) never
//      appears in any console line nor in the export response body.
//
// Console capture replaces console.* around boot()/requests and restores them
// in finally — the TAP stream is written by the test runner itself, not
// through console, so the runner's output is untouched.

const SENTINEL_KEY = crypto.randomBytes(32).toString('hex');

let t;
let bootOutput = '';

before(async () => {
  const captured = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  try {
    for (const [k, fn] of Object.entries(orig)) {
      console[k] = (...args) => captured.push(args.map((a) => String(a)).join(' '));
    }
    // Fresh empty DB -> db/seed.js runs INSIDE the capture window.
    t = await boot();
  } finally {
    for (const [k, fn] of Object.entries(orig)) console[k] = fn;
  }
  bootOutput = captured.join('\n');
});

after(async () => {
  await t.stop();
});

// Capture console.* while `fn` runs; resolves { result, output } where output
// is every line written through console.* during the window.
async function captureConsole(fn) {
  const captured = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  try {
    for (const k of Object.keys(orig)) {
      console[k] = (...args) => captured.push(args.map((a) => String(a)).join(' '));
    }
    const result = await fn();
    return { result, output: captured.join('\n') };
  } finally {
    for (const [k, cb] of Object.entries(orig)) console[k] = cb;
  }
}

test('SEC-01: the seeded admin password exists only in the credential file — never in any console output', async () => {
  const credPath = path.join(t.tmp, 'initial-admin-credential.txt'); // boot() puts the DB in t.tmp
  assert.ok(fs.existsSync(credPath), 'credential file was created next to the database');

  const password = fs.readFileSync(credPath, 'utf8').trim();
  assert.ok(password.length >= 14, `password is at least 14 chars (got ${password.length})`);
  assert.match(password, /^[A-Za-z0-9_-]+$/, 'url-safe (base64url) alphabet');

  // THE assertion: the secret value appears nowhere in the boot console output.
  assert.ok(!bootOutput.includes(password), 'the password never appears in console output');
  assert.ok(!bootOutput.includes(password.slice(0, 8)), 'not even a leading fragment is printed');

  // The pointer message names the file — without carrying the secret.
  assert.match(bootOutput, /initial-admin-credential\.txt/, 'a pointer to the file is printed');
  assert.match(bootOutput, /[\u0600-\u06FF]/, 'the pointer message is Persian');
});

test('SEC-01: the credential-file password is the real one — it logs in as admin', async () => {
  const password = fs.readFileSync(path.join(t.tmp, 'initial-admin-credential.txt'), 'utf8').trim();
  const c = t.client();
  const res = await c.login('admin', password);
  assert.equal(res.status, 200, 'the one-time file password authenticates the seeded admin');
});

test('SEC-01/B07: a configured backup key never leaks into console output or the export response', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = SENTINEL_KEY;
  const admin = t.makeUser('s14_sec_admin', 'admin');
  const c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);

  const { result, output } = await captureConsole(async () => {
    const res = await c.api('GET', '/api/backup/export');
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  });

  assert.equal(result.status, 200, 'export succeeds under the sentinel key');
  assert.equal(result.body.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'the archive is encrypted');
  assert.ok(!result.body.toString('binary').includes(SENTINEL_KEY), 'the key never appears in the response body');
  assert.ok(!output.includes(SENTINEL_KEY), 'the key never appears in any console line');
});
