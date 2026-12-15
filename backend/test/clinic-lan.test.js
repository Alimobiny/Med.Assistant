import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
// Pure path logic (path/url only, no db) — safe to import statically; the
// sandboxed DENTCLINIC_DATA_DIR the runner set is exactly where the module
// (and the route under test) resolves the config file.
import { dataDir } from '../src/utils/dataDir.js';

// «حالت مطب (Wi-Fi)» (M11 WS2, modules/clinic-lan) — the admin toggle behind
// clinic-LAN mode. What this file pins:
//   * the M11.2 read/write split: GET is the clinic's NETWORK STATUS — any
//     role with patients view may read it (doctor GET 200, urls included when
//     LAN-active — the printed access-code sheet needs exactly that), a role
//     WITHOUT patients (inventory_manager, which keeps services view) gets
//     403, anonymous stays 401; PUT remains admin-only (doctor PUT 403);
//   * PUT writes <dataDir>/clinic-lan.json {enabled, port} (mode 0600 where
//     the OS reports it) and answers with the fresh GET payload — one shape;
//   * GET never 500s: missing file → saved:null; corrupt JSON → saved:null;
//   * effective truth: lanActive only when this process is REALLY LAN-bound
//     (HOST unset/0.0.0.0) AND the file says enabled AND the env kill-switch
//     is off; urls (http://<ipv4>:<port>/portal) appear ONLY then;
//   * DC_CLINIC_LAN_DISABLED='1' kills the mode even with the file enabled
//     (and pendingRestart stays false — a restart would change nothing);
//   * pendingRestart in both directions: enabled-but-not-live, and live with
//     a saved port ≠ the port this process runs on;
//   * PUT validation: enabled must be boolean, port an int 1..65535, junk →
//     400 in Persian and NOTHING written; the default chain when port is
//     omitted: saved port → DC_CLINIC_LAN_PORT → 8800.
//
// Boot pattern: HOST='0.0.0.0' and PORT are set via process.env BEFORE boot()
// — the route reads them per request, but the spec-shaped scenario (a process
// that actually runs LAN-bound) is set up from the start, the sms.test.js
// dynamic-import discipline is kept for everything db-adjacent.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ADMIN_ONLY = 'فقط مدیر مطب می‌تواند تنظیمات حالت مطب را ببیند یا تغییر دهد.';
const NO_ACCESS = 'دسترسی لازم برای این بخش را ندارید.'; // requireModule's 403
const BAD_PORT = 'پورت باید عددی صحیح بین ۱ تا ۶۵۵۳۵ باشد.';
const URL_RE = /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/portal$/;

const configFile = () => path.join(dataDir, 'clinic-lan.json');

let t;
let adminClient;
let doctorClient;
let inventoryClient;

// Env snapshots so the file's scenarios can never leak into other files in
// the same sandboxed run (each FILE is its own process; hygiene still wins).
const SAVED_ENV = {};
for (const name of ['HOST', 'PORT', 'DC_CLINIC_LAN_DISABLED', 'DC_CLINIC_LAN_PORT']) {
  SAVED_ENV[name] = process.env[name];
}

function restoreEnv() {
  for (const [name, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

before(async () => {
  // A stray operator env must not leak into the assertions.
  delete process.env.DC_CLINIC_LAN_DISABLED;
  delete process.env.DC_CLINIC_LAN_PORT;
  // The "actually LAN-bound process" scenario: bind-all host + a fixed port.
  process.env.HOST = '0.0.0.0';
  process.env.PORT = '8800';
  try {
    fs.rmSync(configFile(), { force: true });
  } catch { /* nothing saved yet */ }

  t = await boot();
  const admin = t.makeUser('lan_adm', 'admin');
  const doctor = t.makeUser('lan_doc', 'doctor');
  // The no-patients persona for the M11.2 read split: inventory_manager keeps
  // services view but has patients 'none' in DEFAULT_MATRIX — the exact
  // boundary the GET gate is supposed to draw.
  const inventoryManager = t.makeUser('lan_inv', 'inventory_manager');
  adminClient = t.client();
  assert.equal((await adminClient.login(admin.username, admin.password)).status, 200);
  doctorClient = t.client();
  assert.equal((await doctorClient.login(doctor.username, doctor.password)).status, 200);
  inventoryClient = t.client();
  assert.equal((await inventoryClient.login(inventoryManager.username, inventoryManager.password)).status, 200);
});

after(async () => {
  try {
    fs.rmSync(configFile(), { force: true });
  } catch { /* best effort */ }
  restoreEnv();
  await t.stop();
});

const getLan = async (client) => {
  const res = await client.api('GET', '/api/clinic-lan');
  return { status: res.status, body: await res.json() };
};
const putLan = async (client, body) => {
  const res = await client.api('PUT', '/api/clinic-lan', body);
  return { status: res.status, body: await res.json() };
};

test('M11.2 read/write split: anonymous 401; doctor (patients view) GET 200 with urls when LAN-active; no-patients role 403 on GET; PUT stays admin-only', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/clinic-lan')).status, 401);
  // A cookie-less PUT is stopped one layer earlier by the app-level CSRF
  // middleware (no dc_csrf cookie to echo) — 403 CSRF, still never 200.
  assert.equal((await anon.api('PUT', '/api/clinic-lan', { enabled: true })).status, 403);

  // The doctor's read (the bug this pins: a DOCTOR issues access codes and
  // PortalCodePrint.jsx fetches GET / for the portal QR — an admin-only GET
  // used to 403 there and degrade the printed sheet to its misleading hint).
  // Enabled file + the before() LAN-bound env → the doctor sees urls too.
  fs.rmSync(configFile(), { force: true });
  const put = await putLan(adminClient, { enabled: true, port: 8800 });
  assert.equal(put.status, 200, 'the admin sets the state up');
  const docGet = await getLan(doctorClient);
  assert.equal(docGet.status, 200);
  assert.equal(docGet.body.effective.lanActive, true);
  assert.ok(docGet.body.urls.length > 0, 'the doctor gets the same LAN urls as the admin');
  for (const url of docGet.body.urls) assert.match(url, URL_RE);
  assert.deepEqual(docGet.body, await getLan(adminClient).then((r) => r.body), 'doctor and admin read the identical payload');

  // A role WITHOUT patients (services view only) may not even read the status.
  const invGet = await getLan(inventoryClient);
  assert.equal(invGet.status, 403);
  assert.equal(invGet.body.error, NO_ACCESS);

  // The write surface is untouched: doctor PUT → the admin-only 403.
  const docPut = await putLan(doctorClient, { enabled: true });
  assert.equal(docPut.status, 403);
  assert.equal(docPut.body.error, ADMIN_ONLY);
  const invPut = await putLan(inventoryClient, { enabled: true });
  assert.equal(invPut.status, 403);
  assert.equal(invPut.body.error, ADMIN_ONLY);
});

test('no config file: saved null, not LAN-active, no urls, no restart pending — and never a 500', async () => {
  fs.rmSync(configFile(), { force: true });
  const { status, body } = await getLan(adminClient);
  assert.equal(status, 200);
  assert.equal(body.saved, null);
  assert.equal(body.effective.lanActive, false);
  assert.equal(body.effective.host, '0.0.0.0');
  assert.equal(body.effective.port, 8800);
  assert.deepEqual(body.urls, []);
  assert.equal(body.disabledByEnv, false);
  assert.equal(body.pendingRestart, false);
});

test('PUT writes clinic-lan.json (content + 0600 where the OS reports it) and answers the GET payload; urls appear once LAN-active', async () => {
  fs.rmSync(configFile(), { force: true });
  const { status, body } = await putLan(adminClient, { enabled: true, port: 8800 });
  assert.equal(status, 200);

  // The file: exactly {enabled, port} — mode 0600 on POSIX (Windows never
  // reports create-mode through stat; the write's mode option is still
  // applied — the keyEscrow.test.cjs portability doctrine).
  const raw = fs.readFileSync(configFile(), 'utf8');
  assert.deepEqual(JSON.parse(raw), { enabled: true, port: 8800 });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(configFile()).mode & 0o777, 0o600);
  }

  // The payload (same shape as GET): saved round-trips, the process IS
  // LAN-bound (HOST=0.0.0.0), so urls enumerate the machine's IPv4 LAN
  // addresses pointing at /portal.
  assert.deepEqual(body.saved, { enabled: true, port: 8800 });
  assert.equal(body.effective.lanActive, true);
  assert.equal(body.effective.host, '0.0.0.0');
  assert.equal(body.effective.port, 8800);
  assert.equal(body.disabledByEnv, false);
  assert.equal(body.pendingRestart, false, 'saved state == running state');
  assert.ok(body.urls.length > 0, 'a LAN-bound process has at least one non-internal IPv4 address');
  for (const url of body.urls) assert.match(url, URL_RE);

  // GET after PUT sees exactly the same state (the round-trip).
  const again = await getLan(adminClient);
  assert.deepEqual(again.body, body);
});

test('PUT validation: junk is 400 in Persian and writes NOTHING', async () => {
  fs.rmSync(configFile(), { force: true });
  const badPayloads = [
    { port: 8800 }, // enabled missing
    { enabled: 'true', port: 8800 }, // enabled not a boolean
    { enabled: true, port: 0 },
    { enabled: true, port: 70000 },
    { enabled: true, port: 'abc' },
    { enabled: true, port: true }, // Number(true)===1 — must not sneak through
    { enabled: true, port: 8800.5 },
  ];
  for (const payload of badPayloads) {
    const { status, body } = await putLan(adminClient, payload);
    assert.equal(status, 400, `400 for ${JSON.stringify(payload)}`);
    assert.ok(/[\u0600-\u06FF]/.test(body.error), 'the error is Persian');
  }
  assert.equal(fs.existsSync(configFile()), false, 'no rejected payload ever reached the file');
  // The bad-port message is the specific Persian text (spot-pinned once).
  assert.equal((await putLan(adminClient, { enabled: true, port: 0 })).body.error, BAD_PORT);
});

test('PUT default chain: saved port → DC_CLINIC_LAN_PORT → 8800 (a toggle flip keeps the chosen port)', async () => {
  // Fresh start: no file, no env → the documented default.
  fs.rmSync(configFile(), { force: true });
  let { body } = await putLan(adminClient, { enabled: true });
  assert.equal(body.saved.port, 8800);

  // Env override beats the default when nothing is saved yet.
  fs.rmSync(configFile(), { force: true });
  process.env.DC_CLINIC_LAN_PORT = '9200';
  try {
    ({ body } = await putLan(adminClient, { enabled: true }));
    assert.equal(body.saved.port, 9200);
  } finally {
    delete process.env.DC_CLINIC_LAN_PORT;
  }

  // A saved port wins over env AND survives a disable/enable flip.
  await putLan(adminClient, { enabled: true, port: 9100 });
  process.env.DC_CLINIC_LAN_PORT = '9300';
  try {
    ({ body } = await putLan(adminClient, { enabled: true }));
    assert.equal(body.saved.port, 9100, 'the saved port is remembered across toggles');
    ({ body } = await putLan(adminClient, { enabled: false }));
    assert.deepEqual(body.saved, { enabled: false, port: 9100 }, 'disabling keeps the port for the next enable');
  } finally {
    delete process.env.DC_CLINIC_LAN_PORT;
  }
  // Numeric strings are accepted (form inputs send strings).
  assert.equal((await putLan(adminClient, { enabled: true, port: '9100' })).body.saved.port, 9100);
});

test('corrupt clinic-lan.json: saved null, no crash — GET stays 200', async () => {
  fs.writeFileSync(configFile(), '{ this is not json', { mode: 0o600 });
  const { status, body } = await getLan(adminClient);
  assert.equal(status, 200);
  assert.equal(body.saved, null);
  assert.equal(body.effective.lanActive, false, 'a corrupt file can never read as enabled');
  assert.deepEqual(body.urls, []);
});

test('DC_CLINIC_LAN_DISABLED=1: hard kill-switch — file enabled but lanActive false, no urls, no bogus restart notice', async () => {
  await putLan(adminClient, { enabled: true, port: 8800 }); // file says enabled
  process.env.DC_CLINIC_LAN_DISABLED = '1';
  try {
    const { status, body } = await getLan(adminClient);
    assert.equal(status, 200);
    assert.deepEqual(body.saved, { enabled: true, port: 8800 }, 'the file itself is untouched');
    assert.equal(body.disabledByEnv, true);
    assert.equal(body.effective.lanActive, false, 'kill-switch beats the file even on a LAN-bound process');
    assert.deepEqual(body.urls, []);
    assert.equal(body.pendingRestart, false, 'a restart would change nothing — the env is the blocker');
    // PUT still writes the file under the kill-switch (the toggle stays
    // operable for when the env is lifted); the payload keeps telling the
    // truth about the mode being dead.
    const put = await putLan(adminClient, { enabled: true, port: 8800 });
    assert.equal(put.status, 200);
    assert.equal(put.body.disabledByEnv, true);
    assert.equal(put.body.effective.lanActive, false);
  } finally {
    delete process.env.DC_CLINIC_LAN_DISABLED;
  }
});

test('pendingRestart, direction 1: enabled saved on a different port than this process runs on', async () => {
  await putLan(adminClient, { enabled: true, port: 8800 });
  assert.equal((await getLan(adminClient)).body.pendingRestart, false);

  // The process keeps running on 8800; the saved file now asks for 9000 →
  // live state and saved state disagree: «برای اعمال، اپ را ری‌استارت کنید».
  await putLan(adminClient, { enabled: true, port: 9000 });
  const { body } = await getLan(adminClient);
  assert.equal(body.effective.lanActive, true, 'still LAN-bound on the old port');
  assert.equal(body.effective.port, 8800);
  assert.equal(body.pendingRestart, true);

  // Once disabled is saved, effective follows it (lanActive drops) — saved
  // and running states agree again, no restart notice.
  await putLan(adminClient, { enabled: false, port: 9000 });
  const disabled = await getLan(adminClient);
  assert.equal(disabled.body.effective.lanActive, false);
  assert.equal(disabled.body.pendingRestart, false, 'disabled saved + not live: states agree');
});

test('pendingRestart, direction 2: enabled saved but this process is loopback-bound (the desktop fallback run)', async () => {
  await putLan(adminClient, { enabled: true, port: 8800 });
  // The route reads HOST per request — simulating the desktop shell's normal
  // loopback spawn (HOST=127.0.0.1) without a second boot.
  process.env.HOST = '127.0.0.1';
  try {
    const { body } = await getLan(adminClient);
    assert.equal(body.effective.lanActive, false);
    assert.equal(body.effective.host, '127.0.0.1');
    assert.deepEqual(body.urls, [], 'a loopback process never advertises LAN addresses');
    assert.equal(body.pendingRestart, true, 'enabled saved, not live → restart applies it');
  } finally {
    process.env.HOST = '0.0.0.0';
  }
  // And back on a LAN-bound process the same file is live with no notice.
  const { body } = await getLan(adminClient);
  assert.equal(body.effective.lanActive, true);
  assert.equal(body.pendingRestart, false);
});
