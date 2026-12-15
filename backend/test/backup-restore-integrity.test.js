import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { writeBuffer, writeEnd } from '../src/utils/tar.js';
import { boot } from './helpers.js';

// E1 restore-integrity regressions, end to end through the real HTTP endpoints:
//
//   1. Forward-version guard — a backup whose manifest carries a NEWER format
//      version than this app supports must be refused by BOTH /preview and
//      /restore (preview is advisory; restore is independently reachable), with
//      a Persian error, before any live data is touched. The guard is one-way:
//      older backups (v1 archives with version 1) and version-less manifests
//      stay restorable exactly as before.
//   2. Phase-2 form of the old foreign_keys/rollback pins: the table copy now
//      runs INSIDE the restore worker on a private connection, so the
//      singleton's PRAGMA foreign_keys can never be left off (the pragma is
//      never toggled there at all) and no `bak` alias can ever attach to it.
//      What still needs proving end-to-end: an apply-phase failure inside the
//      worker (injected deterministically — a snapshot whose role_permissions
//      row violates the LIVE schema's CHECK constraint; staging only counts,
//      so it sails through) rolls the whole restore back, answers the route's
//      generic "data unchanged" 500 TRUTHFULLY, and leaves the singleton
//      untouched mid-flight and after.
//
// One technique worth explaining: the successful restores below wipe the REAL
// dev upload roots (the code under test hardcodes them), so before() snaps-
// hots those roots and after() puts them back — same pattern as
// backup-v1-traversal.test.js. (The Phase-1 fault-injection technique —
// shadowing db.exec on the singleton — died with the main-thread copy it
// intercepted; the CHECK-violation archive is its HTTP-level successor.)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
// Same resolution as src/utils/dataDir.js: the test runner sandbox
// (scripts/run-tests.mjs) redirects the writable data root per run.
const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(backendDir, 'data');
const avatarsDir = path.join(dataDir, 'uploads', 'avatars');
const patientFilesDir = path.join(dataDir, 'uploads', 'patient-files');
const tmpDir = path.join(dataDir, 'tmp');

const FMT = 'dentclinic-backup';
const MARKER = 'e1-guard-marker.txt';
// Word that must appear in the guard's Persian rejection so the restore route
// classifies it as a client-input 400 (its `known` regex), not a server 500.
const GUARD_MSG = /جدیدتر.*پشتیبان|پشتیبان.*جدیدتر/;

let t;
let c;
let preserved; // OS-temp snapshot of whatever the upload roots held before us

before(async () => {
  preserved = fs.mkdtempSync(path.join(os.tmpdir(), 'e1ri-preserve-'));
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(preserved, `${i}-${name}`));
    }
  }
  // A sentinel file proving a REJECTED restore never even staged into the
  // live roots. (Successful restores later legitimately wipe it.)
  fs.writeFileSync(path.join(avatarsDir, MARKER), 'e1-guard-marker-content');

  t = await boot();
  const admin = t.makeUser('e1admin', 'admin');
  c = t.client();
  const res = await c.login(admin.username, admin.password);
  assert.equal(res.status, 200);
});

after(async () => {
  await t.stop();
  // Put the upload roots back exactly as they were, even on mid-run failure.
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(preserved)) {
      if (name.startsWith(`${i}-`)) fs.copyFileSync(path.join(preserved, name), path.join(dir, name.slice(2)));
    }
  }
  fs.rmSync(preserved, { recursive: true, force: true });
});

// A minimal but valid v2 tar whose manifest is fully caller-controlled — the
// only variable in the guard tests is the version field.
async function v2Archive(manifest) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e1ri-v2-'));
  try {
    const miniDb = path.join(root, 'mini.db');
    const h = new DatabaseSync(miniDb);
    h.exec("CREATE TABLE patients (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL)");
    h.prepare("INSERT INTO patients (code, name) VALUES ('BK-1', 'بیمار داخل بکاپ')").run();
    h.close();

    const tarPath = path.join(root, 'archive.dcbak');
    const stream = fs.createWriteStream(tarPath);
    await writeBuffer(stream, 'manifest.json', Buffer.from(JSON.stringify(manifest)));
    await writeBuffer(stream, 'dentclinic.db.gz', zlib.gzipSync(fs.readFileSync(miniDb)));
    await writeEnd(stream);
    await new Promise((resolve, reject) => stream.end((err) => (err ? reject(err) : resolve())));
    return fs.readFileSync(tarPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// A v1 backup is one gzipped JSON blob: { format, version, tables, files }.
function v1Archive(version, tables = {}) {
  const obj = { format: FMT, tables, files: {} };
  if (version !== undefined) obj.version = version;
  return zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
}

async function upload(buffer) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer);
  assert.equal(up.status, 200, 'chunked upload of the crafted archive succeeds');
  return uploadId;
}

const fkOn = () => t.db.prepare('PRAGMA foreign_keys').get().foreign_keys === 1;
const attachedNames = () => t.db.prepare('PRAGMA database_list').all().map((r) => r.name);
const patientCount = () => t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;

test('preview rejects a backup carrying a newer format version', async () => {
  const before = patientCount();
  const uploadId = await upload(await v2Archive({ format: FMT, version: 3, createdAt: new Date().toISOString(), files: { count: 0 } }));

  const res = await c.api('POST', '/api/backup/preview', { uploadId });
  const body = await res.json();
  assert.equal(res.status, 400, `newer-version backup must be rejected: ${JSON.stringify(body)}`);
  assert.match(body.error, GUARD_MSG, 'a clear Persian "newer version" error');
  assert.equal(body.summary, undefined, 'no summary for a rejected archive');
  assert.equal(patientCount(), before, 'live patients untouched by the rejection');

  // The rejected archive is dropped from staging (existing documented behavior)
  // — it can never be restored by a later call with the same id.
  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  assert.equal(restore.status, 400);
  assert.match((await restore.json()).error, /یافت نشد/);
});

test('restore rejects a newer-version backup even when preview was bypassed', async () => {
  const sentinel = t.makePatient('بیمار نگهبان');
  const before = { patients: patientCount(), users: t.db.prepare('SELECT COUNT(*) AS n FROM users').get().n };

  const uploadId = await upload(await v2Archive({ format: FMT, version: 99, createdAt: new Date().toISOString(), files: { count: 0 } }));
  const res = await c.api('POST', '/api/backup/restore', { uploadId }); // no preview first
  const body = await res.json();
  assert.equal(res.status, 400, `restore must refuse the newer archive itself: ${JSON.stringify(body)}`);
  assert.match(body.error, GUARD_MSG);

  // No live state changed: the sentinel row is intact, counts are unchanged,
  // the uploads marker file is still there, and the connection never even
  // entered the restore path (FK pragma untouched, nothing attached).
  const row = t.db.prepare('SELECT code, name FROM patients WHERE id = ?').get(sentinel);
  assert.ok(row, 'sentinel patient still exists');
  assert.equal(row.name, 'بیمار نگهبان');
  assert.equal(patientCount(), before.patients);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before.users);
  assert.equal(fs.readFileSync(path.join(avatarsDir, MARKER), 'utf8'), 'e1-guard-marker-content');
  assert.ok(fkOn(), 'foreign_keys still on — the guard fired before the restore path');
  assert.ok(!attachedNames().includes('bak'), 'nothing was attached');
});

test('missing or non-numeric versions stay accepted at preview (one-way guard)', async () => {
  for (const version of [undefined, '2']) {
    const manifest = { format: FMT, createdAt: new Date().toISOString(), files: { count: 0 } };
    if (version !== undefined) manifest.version = version;
    const uploadId = await upload(await v2Archive(manifest));
    const res = await c.api('POST', '/api/backup/preview', { uploadId });
    assert.equal(res.status, 200, `version=${String(version)} must not be rejected`);
    const body = await res.json();
    assert.equal(body.summary.patients, 1, 'preview counts the archive database');
  }
});

test('a v1 legacy backup (version 1) still restores — the guard is not an equality check', async () => {
  const uploadId = await upload(v1Archive(1));
  const res = await c.api('POST', '/api/backup/restore', { uploadId });
  const body = await res.json();
  assert.equal(res.status, 200, `legacy v1 restore must keep working: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
});

test('a v1 blob claiming a newer version is rejected too', async () => {
  const before = patientCount();
  const uploadId = await upload(v1Archive(3));
  const res = await c.api('POST', '/api/backup/restore', { uploadId });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.match(body.error, GUARD_MSG);
  assert.equal(patientCount(), before, 'live data untouched');
  assert.ok(fkOn());
});

// A valid-looking snapshot whose role_permissions row violates the LIVE
// schema's CHECK constraint (access outside the {none,view,edit,full} enum).
// Staging only counts tables, so it sails through; the apply transaction dies
// mid-flight inside the worker — the deterministic, HTTP-level successor of
// the Phase-1 "INSERT INTO main.* throws" exec-shadow injection.
async function v2ArchiveBadGrant() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e1ri-bad-'));
  try {
    const miniDb = path.join(root, 'mini.db');
    const h = new DatabaseSync(miniDb);
    h.exec("CREATE TABLE patients (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL)");
    h.prepare("INSERT INTO patients (code, name) VALUES ('BK-BAD', 'بیمار تلهٔ گرنت')").run();
    // No constraints of its own — the LIVE table's CHECK is what rejects it.
    h.exec('CREATE TABLE role_permissions (role TEXT, module TEXT, access TEXT)');
    h.prepare("INSERT INTO role_permissions VALUES ('intruder', 'patients', 'x-ray-vision')").run();
    h.close();

    const tarPath = path.join(root, 'archive.dcbak');
    const stream = fs.createWriteStream(tarPath);
    const manifest = { format: FMT, version: 2, createdAt: new Date().toISOString(), files: { count: 0 } };
    await writeBuffer(stream, 'manifest.json', Buffer.from(JSON.stringify(manifest)));
    await writeBuffer(stream, 'dentclinic.db.gz', zlib.gzipSync(fs.readFileSync(miniDb)));
    await writeEnd(stream);
    await new Promise((resolve, reject) => stream.end((err) => (err ? reject(err) : resolve())));
    return fs.readFileSync(tarPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a successful Phase-2 restore leaves the singleton connection untouched', async () => {
  const uploadId = await upload(await v2Archive({ format: FMT, version: 2, createdAt: new Date().toISOString(), files: { count: 0 } }));

  const res = await c.api('POST', '/api/backup/restore', { uploadId });
  const body = await res.json();
  assert.equal(res.status, 200, `restore reports success: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  assert.deepEqual(
    t.db.prepare('SELECT code FROM patients ORDER BY id').all().map((r) => r.code),
    ['BK-1'],
    'the backup row really was restored (visible to the singleton across the WAL)'
  );
  // The structural Phase-2 guarantee the old DETACH-throws test approximated:
  // the copy ran on the worker's private connection, so the singleton's FK
  // pragma was never toggled and nothing was ever attached to it.
  assert.ok(fkOn(), 'the singleton foreign_keys pragma was never touched');
  assert.ok(!attachedNames().includes('bak'), 'nothing was attached to the singleton');
  assert.equal(body.copyOffMainThread, true, 'the Phase-2 marker is on the success path');
});

test('an apply failure inside the worker rolls the whole restore back and never touches the singleton', async () => {
  // Sentinel non-clinical grant: the apply DELETEs these live rows before the
  // poisoned INSERT explodes, so its survival afterwards IS the rollback proof.
  t.db.prepare("INSERT OR REPLACE INTO role_permissions (role, module, access) VALUES ('sentinel-e1', 'patients', 'view')").run();
  const sentinelPatient = t.makePatient('بیمار نگهبانِ بازگردانی');
  const before = { patients: patientCount(), grants: t.db.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n };
  const uploadId = await upload(await v2ArchiveBadGrant());

  let restoreDone = false;
  let polls = 0;
  const inflight = c.api('POST', '/api/backup/restore', { uploadId }).then((res) => {
    restoreDone = true;
    return res;
  });
  // While the worker runs (scrypt staging AND the doomed copy), the singleton
  // must stay pristine: FK enforced, nothing attached — polled mid-flight,
  // not just after the fact. Each iteration MUST yield (setTimeout) or the
  // busy loop would starve the very promise it is waiting for.
  while (!restoreDone) {
    assert.ok(fkOn(), 'mid-restore: the singleton FK pragma stays on (the copy runs elsewhere)');
    assert.ok(!attachedNames().includes('bak'), 'mid-restore: nothing attaches to the singleton');
    polls++;
    await new Promise((r) => setTimeout(r, 10));
  }
  const res = await inflight;

  assert.ok(polls >= 1, `the singleton was inspected ${polls} times while the restore was in flight`);
  // A CHECK violation is not one of the known client-input errors → the route
  // generic 500, whose "data unchanged" message must be TRUE here.
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, 'بازگردانی ناموفق بود؛ داده‌ها بدون تغییر ماندند.');
  assert.equal(patientCount(), before.patients, 'the rolled-back restore changed nothing');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(sentinelPatient).n, 1, 'the sentinel patient survived');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n, before.grants, 'the rolled-back DELETE never happened');
  assert.ok(!attachedNames().includes('bak'), 'DETACH ran normally inside the worker');
  assert.ok(fkOn(), 'foreign_keys was on the whole time — structurally now, not just restored afterwards');
});
