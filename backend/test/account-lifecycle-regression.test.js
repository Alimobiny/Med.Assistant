import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { boot, randomPassword } from './helpers.js';
import { resolveDrugStrict } from '../src/modules/prescriptions/engine.js';
import { INVENTORY_CATEGORIES } from '../../frontend/src/utils/constants.js';
import { writeBootChild, runBootChild } from './s03-migration-helpers.js';

// S02 account-lifecycle regression (path C) — pins the documented contract
// (S02 report 02, path B) for user creation, the one-time temp password, the
// forced-change lock, admin reset and staff-login mint/revoke:
//   * POST /api/users REJECTS a present `password` field (S03; any value,
//     including null or empty) with 400 + a fixed Persian message and no echo;
//     without it the route issues a one-time 24-hex temp secret (bcrypt-hashed,
//     72h TTL, must-change flag), disclosed exactly once in the create/reset
//     response — the admin never chooses a password;
//   * a duplicate EXPLICIT username answers 409 with the safe message of the
//     auth.js /username precedent (S03) — never a raw SQLite 500;
//   * error bodies never echo submitted credential values (S03);
//   * a must-change account is locked to self-service (428 everywhere else);
//   * issueTempPassword re-keys the account: token_version++, all refresh
//     tokens revoked — the old password and every live session die at once;
//   * an expired temp secret is refused at login AND refresh (403, no silent
//     session extension);
//   * all /api/users and staff-login mutations are full-only for the module.
//
// Plus one process-level regression: `npm run sample` (sampleData.js) must run
// clean on a fresh sandboxed database — it used to die on the temp_password
// column dropped by migration 020 (path B's S11 finding; fixed by path B).

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
const realDbPath = path.join(backendDir, 'data', 'dentclinic.db');

let t;
let adminUser;
let nonAdmin; // doctor — users:none, staff:view
let nonAdmin2; // accountant — users:none, staff:none
let adminC;
let docC;
let accC;

// State shared by the A1 → A2 → A3 sequence (tests run sequentially in this
// file, the repo's established pattern in lab-followup.test.js).
let createdUser; // the admin-created account from A1
let createdTemp; // its one-time temp secret

async function login(client, user) {
  const res = await client.login(user.username, user.password);
  assert.equal(res.status, 200, `fixture login failed for ${user.username}`);
}

before(async () => {
  t = await boot();
  adminUser = t.makeUser('alr_admin', 'admin');
  nonAdmin = t.makeUser('alr_doc', 'doctor');
  nonAdmin2 = t.makeUser('alr_acc', 'accountant');
  adminC = t.client();
  docC = t.client();
  accC = t.client();
  await login(adminC, adminUser);
  await login(docC, nonAdmin);
  await login(accC, nonAdmin2);
});

after(async () => {
  await t.stop();
});

function userRow(id) {
  return t.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

// --- A1: creation is full-only; a present password is refused; without one a temp secret is issued
test('creating a user is users:full — non-admins get 403, no row appears; a present password field is refused with 400 (S03) and without it the route issues a one-time secret', async () => {
  const countBefore = t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const name = 'قربانی رگرسیون A1';

  for (const c of [docC, accC]) {
    const res = await c.api('POST', '/api/users', { name, role: 'assistant' });
    assert.equal(res.status, 403);
  }
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, countBefore, 'denied creations must not insert anything');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users WHERE name = ?').get(name).c, 0);

  // S03: a present `password` field (any value — a string, null, even '') used
  // to be silently discarded; now it is a 400 with a fixed message and nothing
  // is created. The admin never sets a password — the account's only secret is
  // the one-time temp password issued below.
  const canary = `canary-${randomPassword()}`;
  for (const badPassword of [canary, null, '']) {
    const refused = await adminC.api('POST', '/api/users', { name, role: 'doctor', username: 'alr_pw_rejected', password: badPassword, reason: 'آزمون رگرسیون' });
    assert.equal(refused.status, 400, `password=${JSON.stringify(badPassword)} must be refused`);
    const refusedBody = await refused.json();
    assert.equal(typeof refusedBody.error, 'string');
    assert.ok(refusedBody.error.length > 0, 'a fixed human message, not a bare status');
    assert.ok(!JSON.stringify(refusedBody).includes(canary), 'the refused value must never be echoed');
  }
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, countBefore, 'refused creations must not insert anything');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users WHERE username = ?').get('alr_pw_rejected').c, 0);

  // Positive control — the documented contract: no password field; the
  // response carries the ONLY copy of the temp secret. S05: doctor is a
  // sensitive role, so the admin states a reason (ledger 031).
  const created = await adminC.api('POST', '/api/users', { name, role: 'doctor', username: 'alr_created', reason: 'آزمون رگرسیون' });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.equal(body.username, 'alr_created');
  assert.match(body.tempPassword, /^[0-9a-f]{24}$/);
  assert.ok(!('password' in body), 'no password field appears in the response');

  createdUser = userRow(body.id);
  assert.ok(createdUser);
  assert.equal(createdUser.must_change_password, 1);
  const ttl = createdUser.temp_password_expires_at - Date.now();
  assert.ok(ttl > 71 * 3600 * 1000 && ttl < 73 * 3600 * 1000, 'temp secret TTL is 72h');
  assert.ok(bcrypt.compareSync(body.tempPassword, createdUser.password_hash), 'hash matches the one-time secret');
  createdTemp = body.tempPassword;
});

// --- A1b: duplicate explicit username → 409, never a raw SQLite 500 (S03) -----
test('a duplicate explicit username answers 409 with the safe message and creates nothing', async () => {
  const countBefore = t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c;

  const dup = await adminC.api('POST', '/api/users', { name: 'تکراری رگرسیون A1b', role: 'assistant', username: 'alr_created' });
  assert.equal(dup.status, 409);
  const dupBody = await dup.json();
  assert.equal(dupBody.error, 'این نام کاربری قبلاً استفاده شده است.');
  assert.ok(!/UNIQUE|sqlite|users\.username/i.test(JSON.stringify(dupBody)), 'no raw SQLite constraint leak');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, countBefore, 'a conflicting creation must not insert anything');

  // A distinct explicit username still works — the pre-check must not over-block.
  const other = await adminC.api('POST', '/api/users', { name: 'یکتای رگرسیون A1b', role: 'reception', username: 'alr_unique_b' });
  assert.equal(other.status, 201);

  // Deterministic ordering: the contract-shape error (400) is reported before
  // the state conflict (409) when both apply.
  const both = await adminC.api('POST', '/api/users', { name: 'دوخطای رگرسیون', role: 'assistant', username: 'alr_created', password: randomPassword() });
  assert.equal(both.status, 400, 'the password guard runs before the duplicate check');
});

// --- A1c: error bodies never echo submitted credential values (S03) -----------
test('error responses carry no trace of submitted credential values', async () => {
  const secret = `sec-${randomPassword()}`;
  const echoUser = `echo${Date.now()}`;

  const res = await adminC.api('POST', '/api/users', { name: 'پیکاری رگرسیون A1c', role: 'assistant', username: echoUser, password: secret });
  assert.equal(res.status, 400);
  const text = JSON.stringify(await res.json());
  assert.ok(!text.includes(secret), 'no echo of the submitted password');
  assert.ok(!text.includes('password'), 'the field name itself is not reflected');

  // Same guarantee on the 409 path: fixed message, no username echo.
  const taken = await adminC.api('POST', '/api/users', { name: 'پیکارای دوم', role: 'assistant', username: 'alr_created' });
  assert.equal(taken.status, 409);
  const takenText = JSON.stringify(await taken.json());
  assert.ok(!takenText.includes('alr_created'), 'no echo of the submitted username');
});

// --- A2: the secret is never re-disclosed -------------------------------------
test('the one-time temp password never appears in any other response', async () => {
  const list = await adminC.api('GET', '/api/users');
  assert.equal(list.status, 200);
  const rows = await list.json();
  const mine = rows.find((u) => u.id === createdUser.id);
  assert.ok(mine, 'the created account is listed');
  assert.equal(mine.pendingPasswordChange, true, 'the list shows only the flag');
  assert.ok(!JSON.stringify(rows).includes(createdTemp), 'no response body may carry the secret itself');

  const staffList = await adminC.api('GET', '/api/staff');
  assert.equal(staffList.status, 200);
  assert.ok(!JSON.stringify(await staffList.json()).includes(createdTemp));

  const target = t.client();
  const loginRes = await target.login('alr_created', createdTemp);
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.mustChangePassword, true, 'login reveals the flag, never the secret');
  assert.ok(!JSON.stringify(loginBody).includes(createdTemp));

  const me = await target.api('GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.ok(!JSON.stringify(await me.json()).includes(createdTemp));
});

// --- A3: the forced-change lock -------------------------------------------------
test('a temp-password account is locked to self-service; denied clinical writes change nothing; a wrong current password does not clear the flag', async () => {
  const target = t.client();
  const loginRes = await target.login('alr_created', createdTemp);
  assert.equal(loginRes.status, 200);

  // This account's role is doctor (patients:edit) — only the forced-change lock
  // stands between it and a clinical write, which makes the 428 meaningful.
  const pid = t.makePatient('بیمار رگرسیون A3');
  const requestsBefore = t.db.prepare('SELECT COUNT(*) AS c FROM service_requests').get().c;
  const blocked = await target.api('POST', '/api/lab-followup/requests', { patientId: pid, title: 'نوشتار قفل‌شده' });
  assert.equal(blocked.status, 428);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM service_requests').get().c, requestsBefore, 'a locked account must not write');

  const me = await target.api('GET', '/api/auth/me');
  assert.equal(me.status, 200, 'self-service stays reachable');

  const wrong = await target.api('POST', '/api/auth/change-password', { currentPassword: randomPassword(), newPassword: randomPassword() });
  assert.equal(wrong.status, 401);
  const afterWrong = userRow(createdUser.id);
  assert.equal(afterWrong.must_change_password, 1, 'a failed change must not clear the flag');

  const own = randomPassword();
  const change = await target.api('POST', '/api/auth/change-password', { currentPassword: createdTemp, newPassword: own });
  assert.equal(change.status, 200);
  const after = userRow(createdUser.id);
  assert.equal(after.must_change_password, 0);
  assert.equal(after.temp_password_expires_at, null);
  assert.ok(!bcrypt.compareSync(createdTemp, after.password_hash), 'the used temp secret stops being the hash');

  const open = await target.api('GET', '/api/dashboard/summary');
  assert.equal(open.status, 200, 'full access restored after the password change');
});

// --- A4: admin reset re-keys the account ----------------------------------------
test('admin reset is users:full and re-keys the account — old password and old sessions die immediately (current contract)', async () => {
  const victim = t.makeUser('alr_t2', 'reception');
  const victimClient = t.client();
  await login(victimClient, victim);
  assert.equal((await victimClient.api('GET', '/api/auth/me')).status, 200, 'victim session alive before reset');

  const before = userRow(victim.id);
  const denied = await docC.api('POST', `/api/users/${victim.id}/reset-password`);
  assert.equal(denied.status, 403);
  assert.deepStrictEqual(userRow(victim.id), before, 'a denied reset must not touch the account');
  assert.equal((await victimClient.api('GET', '/api/auth/me')).status, 200, 'session unaffected by the denial');

  const reset = await adminC.api('POST', `/api/users/${victim.id}/reset-password`);
  assert.equal(reset.status, 200);
  const { tempPassword: newTemp } = await reset.json();
  assert.match(newTemp, /^[0-9a-f]{24}$/);
  assert.notEqual(newTemp, victim.password);

  const after = userRow(victim.id);
  assert.equal(after.must_change_password, 1);
  assert.equal(after.token_version, before.token_version + 1, 'token_version bump kills live access tokens');
  const ttl = after.temp_password_expires_at - Date.now();
  assert.ok(ttl > 71 * 3600 * 1000 && ttl < 73 * 3600 * 1000);

  assert.equal((await victimClient.api('GET', '/api/auth/me')).status, 401, 'the pre-reset session is dead');
  assert.equal((await t.client().login(victim.username, victim.password)).status, 401, 'the old password no longer logs in');

  const fresh = t.client();
  assert.equal((await fresh.login(victim.username, newTemp)).status, 200);
  assert.equal((await fresh.api('GET', '/api/dashboard/summary')).status, 428, 'reset re-enters the forced-change lock');
});

// --- A5: staff-login mint/revoke are staff:full ----------------------------------
test('staff-login mint and revoke are staff:full — a lesser role neither creates nor kills a login', async () => {
  const staff = await (
    await adminC.api('POST', '/api/staff', { name: 'کارمند رگرسیون A5', role: 'دستیار' })
  ).json();
  const usersBefore = t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c;

  const mint = await docC.api('POST', `/api/staff/${staff.id}/login`, { systemRole: 'assistant' });
  assert.equal(mint.status, 403, 'staff:view cannot mint a login');
  assert.equal(t.db.prepare('SELECT user_id FROM staff WHERE id = ?').get(staff.id).user_id, null, 'no link may appear');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM users').get().c, usersBefore, 'no users row may appear');

  // Positive control: admin mints; the staff member picks a password.
  const created = await adminC.api('POST', `/api/staff/${staff.id}/login`, { systemRole: 'assistant' });
  assert.equal(created.status, 201);
  const mintBody = await created.json();
  const staffClient = t.client();
  assert.equal((await staffClient.login(mintBody.username, mintBody.tempPassword)).status, 200);
  const own = randomPassword();
  assert.equal(
    (await staffClient.api('POST', '/api/auth/change-password', { currentPassword: mintBody.tempPassword, newPassword: own })).status,
    200
  );
  const linkedUserId = t.db.prepare('SELECT user_id FROM staff WHERE id = ?').get(staff.id).user_id;
  const userSnapshot = userRow(linkedUserId);

  const kill = await docC.api('DELETE', `/api/staff/${staff.id}/login`);
  assert.equal(kill.status, 403, 'staff:view cannot revoke a login');
  assert.deepStrictEqual(userRow(linkedUserId), userSnapshot, 'a denied revoke must not deactivate or re-key the account');
  assert.equal((await staffClient.api('GET', '/api/dashboard/summary')).status, 200, 'the staff session survives the denied revoke');

  const gone = await adminC.api('DELETE', `/api/staff/${staff.id}/login`);
  assert.equal(gone.status, 200);
  assert.equal((await staffClient.api('GET', '/api/dashboard/summary')).status, 401, 'the real revoke kills the session');
});

// --- A6: an expired temp secret is refused at login AND refresh ------------------
test('an expired temp password stops both login and refresh — no silent session extension', async () => {
  const made = await (
    await adminC.api('POST', '/api/users', { name: 'قربانی رگرسیون A6', role: 'assistant', username: 'alr_exp' })
  ).json();
  const holder = t.client();
  assert.equal((await holder.login('alr_exp', made.tempPassword)).status, 200, 'login works before expiry');

  t.db.prepare('UPDATE users SET temp_password_expires_at = ? WHERE id = ?').run(Date.now() - 1000, made.id);

  const refreshed = await holder.api('POST', '/api/auth/refresh', undefined, { noCsrf: true });
  assert.equal(refreshed.status, 403, 'refresh refuses an expired temp secret');
  const refreshBody = await refreshed.json();
  assert.equal(refreshBody.tempExpired, true);
  assert.equal((await holder.api('GET', '/api/auth/me')).status, 401, 'cookies were cleared — the session is gone');

  const again = await t.client().login('alr_exp', made.tempPassword);
  assert.equal(again.status, 403);
  assert.equal((await again.json()).tempExpired, true);
  const row = userRow(made.id);
  assert.equal(row.must_change_password, 1, 'expiry does not silently resolve the forced change');
});

// --- A7: status/role edits and deletion are full-only ---------------------------
test('user status, role and deletion are users:full — denials leave the row and the session intact', async () => {
  const target = t.makeUser('alr_t3', 'reception');
  const targetClient = t.client();
  await login(targetClient, target);

  const before = userRow(target.id);
  const deactivate = await docC.api('PUT', `/api/users/${target.id}`, { status: 'inactive' });
  assert.equal(deactivate.status, 403);
  const promote = await docC.api('PUT', `/api/users/${target.id}`, { role: 'admin' });
  assert.equal(promote.status, 403);
  const remove = await docC.api('DELETE', `/api/users/${target.id}`);
  assert.equal(remove.status, 403);

  assert.deepStrictEqual(userRow(target.id), before, 'no denial may touch status/role/token_version');
  assert.equal((await targetClient.api('GET', '/api/auth/me')).status, 200, 'the session survives the denials');

  // Positive control: the real deactivation kills the session at once.
  const off = await adminC.api('PUT', `/api/users/${target.id}`, { status: 'inactive' });
  assert.equal(off.status, 200);
  assert.equal((await targetClient.api('GET', '/api/auth/me')).status, 401);
});

// --- A8: sampleData regression (process-level, sandboxed child) -----------------
test('sampleData runs clean on a fresh sandboxed DB and creates the three demo users (regression for the dropped temp_password column)', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-sample-'));
  const dbPath = path.join(sandbox, 'sample.db');
  const sampleJs = path.join(backendDir, 'src', 'db', 'sampleData.js');

  // The S03 fix routes demo images through dataDir(), so under this sandboxed
  // run they must land in the temp data root — never in the repo's real
  // backend/data. The snapshot/cleanup below is kept as belt-and-suspenders:
  // with the fix it is a no-op, and it still protects the repo if the path
  // ever regresses to a repo-relative location.
  const sandboxFilesDir = path.join(sandbox, 'uploads', 'patient-files');
  const repoFilesDir = path.join(backendDir, 'data', 'uploads', 'patient-files');
  const dirExisted = fs.existsSync(repoFilesDir);
  const filesBefore = dirExisted ? fs.readdirSync(repoFilesDir) : [];

  const run = () =>
    spawnSync(process.execPath, [sampleJs], {
      cwd: backendDir,
      encoding: 'utf8',
      timeout: 120000,
      // The repo module path arrives via argv (never interpolated into a
      // script string) and all inputs via env — the static child pattern.
      env: { ...process.env, DB_PATH: dbPath, DENTCLINIC_DATA_DIR: sandbox },
    });

  try {
    const res = run();
    assert.equal(res.status, 0, `sampleData failed: ${res.stderr || ''}\n${res.stdout || ''}`);

    const sdb = new DatabaseSync(dbPath);
    try {
      const demoUsers = sdb
        .prepare("SELECT username, password_hash, must_change_password, status FROM users WHERE username IN ('reception1','sara','accountant1')")
        .all();
      assert.equal(demoUsers.length, 3, 'exactly the three demo users');
      for (const u of demoUsers) {
        assert.equal(u.status, 'active');
        assert.equal(u.must_change_password, 0, 'demo users are pre-authenticated demo fixtures (current fix)');
        assert.match(u.password_hash, /^\$2[aby]\$/);
        // The shared demo secret is published in sampleData.js itself —
        // sandbox-only demo data, never a usable credential elsewhere.
        assert.ok(bcrypt.compareSync('demo1234', u.password_hash), 'valid bcrypt hash of the demo secret');
      }
      // The original breakage class: migration 020 dropped the plaintext column.
      assert.equal(
        sdb.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('users') WHERE name = 'temp_password'").get().c,
        0
      );
      assert.ok(sdb.prepare('SELECT 1 FROM _migrations WHERE name = ?').get('__sample_data__'), 'idempotency marker present');

      // M17: the demo has to look right on a general-practice screen — every
      // seeded prescription names a drug the catalog resolves (otherwise the
      // warning engine and the pharmacopoeia card have nothing to say about
      // it), and every seeded inventory item sits in a category the inventory
      // filter offers a chip for.
      const demoDrugs = sdb.prepare('SELECT DISTINCT drug_name FROM prescriptions ORDER BY 1').all().map((r) => r.drug_name);
      assert.ok(demoDrugs.length >= 10, 'the demo carries a real prescription list');
      for (const name of demoDrugs) {
        assert.ok(resolveDrugStrict(name), `demo drug «${name}» must resolve in the catalog`);
      }
      const demoCategories = sdb.prepare('SELECT DISTINCT category FROM inventory_items').all().map((r) => r.category);
      for (const category of demoCategories) {
        assert.ok(INVENTORY_CATEGORIES.includes(category), `demo inventory category «${category}» must be one of the filter chips`);
      }

      // M17 (reviewer fix): a note that says «جواب مرور شد» is backed by
      // reviewed_at. Exactly ONE panel stays unreviewed on purpose — علیرضا's
      // recent lipids — so the review queue has something real to show. A
      // reviewed result closes its request, and is never dated before it was
      // received (both timestamps are moved to the story's own clock).
      const unreviewed = sdb
        .prepare('SELECT r.title FROM lab_results l JOIN service_requests r ON r.id = l.request_id WHERE l.reviewed_at IS NULL ORDER BY r.id')
        .all();
      assert.equal(unreviewed.length, 4, 'exactly one unreviewed panel in the demo');
      for (const row of unreviewed) assert.match(row.title, /کلسترول|تری‌گلیسیرید/, `unreviewed: ${row.title}`);
      const openWithReview = sdb
        .prepare("SELECT COUNT(*) AS c FROM lab_results l JOIN service_requests r ON r.id = l.request_id WHERE l.reviewed_at IS NOT NULL AND r.status != 'closed'")
        .get().c;
      assert.equal(openWithReview, 0, 'a reviewed result closes its request');
      assert.equal(
        sdb.prepare('SELECT COUNT(*) AS c FROM lab_results WHERE reviewed_at IS NOT NULL AND reviewed_at < received_at').get().c,
        0,
        'a result is never reviewed before it was received'
      );
      assert.ok(sdb.prepare('SELECT COUNT(*) AS c FROM lab_results WHERE reviewed_at IS NOT NULL').get().c >= 15, 'the older panels are all reviewed');
      // Every review carries a clinician's decision, not a bare flag.
      assert.equal(sdb.prepare('SELECT COUNT(*) AS c FROM lab_results WHERE reviewed_at IS NOT NULL AND (review_action IS NULL OR reviewed_by IS NULL)').get().c, 0);
    } finally {
      sdb.close();
    }

    // S03: demo images must be inside the sandboxed data root (dataDir fix) —
    // writing them into the repo's install directory was the old behavior.
    const images = fs.existsSync(sandboxFilesDir)
      ? fs.readdirSync(sandboxFilesDir).filter((f) => /^sample_.*\.png$/.test(f))
      : [];
    assert.ok(images.length > 0, 'demo images must land in the sandboxed data dir, not the repo');

    // Re-running is a no-op (marker) — no duplicate users.
    const again = run();
    assert.equal(again.status, 0, `second run failed: ${again.stderr || ''}`);
    const sdb2 = new DatabaseSync(dbPath);
    try {
      assert.equal(sdb2.prepare('SELECT COUNT(*) AS c FROM users').get().c, 3, 're-run adds nothing');
    } finally {
      sdb2.close();
    }

    // The repo's real database must never appear.
    assert.equal(fs.existsSync(realDbPath), false);
  } finally {
    if (fs.existsSync(repoFilesDir)) {
      const filesAfter = fs.readdirSync(repoFilesDir);
      for (const f of filesAfter) {
        if (!filesBefore.includes(f) && /^sample_.*\.png$/.test(f)) {
          fs.rmSync(path.join(repoFilesDir, f), { force: true });
        }
      }
      if (!dirExisted && fs.readdirSync(repoFilesDir).length === 0) {
        fs.rmSync(repoFilesDir, { recursive: true, force: true });
      }
    }
    try {
      fs.rmSync(sandbox, { recursive: true, force: true });
    } catch {
      /* best effort — OS tmp sweep covers the rest */
    }
  }
});

// M17 (reviewer fix) — the failure path of the same script. It runs in one
// transaction, but files live outside it, and a bare ROLLBACK throws when no
// transaction is open and hides the real error. A failed run must leave the
// database exactly as it was, take its images back out, and print the error
// that actually happened.
test('a failed sample run leaves nothing behind — no rows, no marker, no image — and reports the real error', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-sample-fail-'));
  const dbPath = path.join(sandbox, 'fail.db');
  const filesDir = path.join(sandbox, 'uploads', 'patient-files');
  const sampleJs = path.join(backendDir, 'src', 'db', 'sampleData.js');
  try {
    // A migrated, otherwise empty database — the server's own first-boot order.
    const boot = runBootChild(writeBootChild(sandbox), dbPath);
    assert.equal(boot.status, 0, `boot child failed: ${boot.stderr || ''}`);

    // Sabotage: the chart code the SECOND demo patient will get (1000 + id).
    // The first patient's whole section — two written images included — has
    // run by the time the UNIQUE index fires on that UPDATE.
    const sdb = new DatabaseSync(dbPath);
    try {
      sdb.prepare("INSERT INTO patients (code, name) VALUES ('1003', 'برخورد عمدی')").run();
    } finally {
      sdb.close();
    }

    const res = spawnSync(process.execPath, [sampleJs], {
      cwd: backendDir,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, DB_PATH: dbPath, DENTCLINIC_DATA_DIR: sandbox },
    });
    assert.equal(res.status, 1, `exit code — stderr: ${res.stderr || ''}`);
    assert.match(res.stderr, /UNIQUE/, 'the error that actually happened');
    assert.doesNotMatch(res.stderr, /rollback/i, 'nothing about a failed rollback — the transaction did open');

    const after = new DatabaseSync(dbPath);
    try {
      assert.equal(after.prepare('SELECT COUNT(*) AS c FROM patients').get().c, 1, 'only the sabotage row');
      assert.equal(after.prepare('SELECT COUNT(*) AS c FROM encounters').get().c, 0);
      assert.equal(after.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1, 'only the first-boot admin');
      assert.equal(after.prepare('SELECT 1 FROM _migrations WHERE name = ?').get('__sample_data__'), undefined, 'no marker — a later run is not skipped');
    } finally {
      after.close();
    }
    const left = fs.existsSync(filesDir) ? fs.readdirSync(filesDir).filter((f) => /^sample_.*\.png$/.test(f)) : [];
    assert.deepEqual(left, [], 'the images written before the failure are gone');
    assert.equal(fs.existsSync(realDbPath), false);
  } finally {
    try {
      fs.rmSync(sandbox, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});
