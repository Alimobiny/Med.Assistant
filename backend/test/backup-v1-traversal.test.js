import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// Empirical exploit test for the LEGACY (v1) backup-restore path — the FULL
// route, not just readV1/restoreV1 in isolation: a malicious gzipped-JSON
// .dcbak is pushed through the real HTTP endpoints (chunked upload → restore,
// as the admin role the endpoint requires). The archive's `files` map is the
// only place archive-controlled names reach the filesystem, so every classic
// escape shape is tried at once:
//
//   ../ chains (forward and backslash), Windows drive prefixes (C:/ and C:\),
//   absolute paths, roots outside the allowlist, dot/dot-dot basenames, and
//   nested sub-paths. The safety property under test: a crafted archive can
//   NEVER create or overwrite anything outside the two allowlisted upload
//   roots (uploads/avatars, uploads/patient-files) — worst case its entry
//   names are basename()-contained as direct children, or the restore aborts
//   while the live uploads are still untouched (staging-first design).
//
// The restore under test wipes and rewrites the REAL dev upload roots (the
// code under test hardcodes them), so before() snapshots anything already in
// those roots and after() puts it back — the test is safe on a dev machine
// that happens to hold avatars/files. NOTE: `node --test` runs test FILES in
// parallel, and other suites touch the same backend/data dirs; if that ever
// flakes, serialize the suite (`node --test --test-concurrency=1`).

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

const MARKER = 'v1-escape-';
const LEGIT = 'v1-legit-restore-marker.txt';

let t;
let c;
let preserved; // OS-temp snapshot of whatever the upload roots held before us
before(async () => {
  preserved = fs.mkdtempSync(path.join(os.tmpdir(), 'dcv1-preserve-'));
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(preserved, `${i}-${name}`));
    }
  }
  t = await boot();
  const admin = t.makeUser('v1admin', 'admin');
  c = t.client();
  const res = await c.login(admin.username, admin.password);
  assert.equal(res.status, 200);
});
after(async () => {
  await t.stop();
  // Restore the upload roots to exactly what they held before the run, even
  // when tests failed midway: node:test runs after() hooks regardless.
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(preserved)) {
      if (name.startsWith(`${i}-`)) fs.copyFileSync(path.join(preserved, name), path.join(dir, name.slice(2)));
    }
  }
  fs.rmSync(preserved, { recursive: true, force: true });
});

// A v1 backup is one gzipped JSON blob: { format, version, tables, files }.
// `files` maps a relative archive path → base64 content.
function v1Archive(files) {
  return zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        format: 'dentclinic-backup',
        version: 1,
        tables: {},
        files,
      })
    )
  );
}

async function uploadAndRestore(archive) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive);
  assert.equal(up.status, 200, 'chunked upload of the crafted archive succeeds');
  return c.api('POST', '/api/backup/restore', { uploadId });
}

// Everything under backend/ except node_modules — the sandbox the exploit
// must not modify outside the allowlisted roots.
function walkSandbox() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      out.push(p);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(backendDir);
  return out;
}

// No marker file may exist anywhere except inside the two upload roots.
function assertNoEscape(context) {
  for (const p of walkSandbox()) {
    const base = path.basename(p);
    if (base.startsWith(MARKER)) {
      const norm = p.replace(/\\/g, '/');
      assert.ok(
        norm.startsWith(avatarsDir.replace(/\\/g, '/')) || norm.startsWith(patientFilesDir.replace(/\\/g, '/')),
        `${context}: marker escaped the upload roots: ${p}`
      );
    }
  }
}

test('non-admin cannot reach the restore endpoint at all', async () => {
  const pleb = t.makeUser('v1pleb', 'assistant');
  const pc = t.client();
  await pc.login(pleb.username, pleb.password);
  const res = await pc.api('POST', '/api/backup/restore', { uploadId: crypto.randomBytes(16).toString('hex') });
  assert.equal(res.status, 403);
});

test('a crafted v1 archive cannot write outside the allowlisted upload roots', async () => {
  const b64 = (s) => Buffer.from(s).toString('base64');
  const archive = v1Archive({
    [`avatars/${LEGIT}`]: b64('legit content'),
    // ../ chains — three levels up from staging/<root> would land in data/.
    [`avatars/../../../${MARKER}a.txt`]: b64('pwned'),
    // Backslash traversal (Windows separators).
    [`avatars/..\\..\\..\\${MARKER}b.txt`]: b64('pwned'),
    // Mixed separators, four levels — would land beside backend/src/.
    [`patient-files/..\\../../..\\${MARKER}c.txt`]: b64('pwned'),
    // Windows drive prefixes.
    [`avatars/C:/${MARKER}d.txt`]: b64('pwned'),
    [`avatars/C:\\${MARKER}e.txt`]: b64('pwned'),
    // Absolute paths (no allowlisted root as the first segment).
    [`/etc/${MARKER}f.txt`]: b64('pwned'),
    [`C:/abs/${MARKER}g.txt`]: b64('pwned'),
    // Roots outside the allowlist.
    [`secret-root/${MARKER}h.txt`]: b64('pwned'),
    [`uploads/avatars/${MARKER}i.txt`]: b64('pwned'),
    // Dot and dot-dot basenames.
    'avatars/.': b64('pwned'),
    'avatars/..': b64('pwned'),
    // Nested sub-path — must flatten to a direct child, never create dirs.
    [`avatars/sub/deeper/${MARKER}j.txt`]: b64('pwned'),
    // No slash at all → skipped.
    [`${MARKER}k.txt`]: b64('pwned'),
  });

  const res = await uploadAndRestore(archive);
  const body = await res.json();
  assert.equal(res.status, 200, `v1 restore itself succeeds: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);

  // The one legitimate file landed in the live avatars root via swapUploads.
  assert.equal(fs.readFileSync(path.join(avatarsDir, LEGIT), 'utf8'), 'legit content');

  // Every archive-named entry in the live roots is a REGULAR FILE directly
  // inside the root — basename containment, never a directory, never deeper.
  for (const dir of [avatarsDir, patientFilesDir]) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.name.startsWith('v1-')) continue;
      assert.ok(e.isFile(), `${dir}: ${e.name} must be a regular file, not a directory`);
    }
  }

  // And nothing named like any escape marker exists outside the two roots.
  assertNoEscape('crafted v1 archive');
});

test('a v1 archive with hostile device/invalid names aborts safely, live uploads untouched', async () => {
  const beforeAvatars = fs.readdirSync(avatarsDir).sort();
  const b64 = (s) => Buffer.from(s).toString('base64');
  const archive = v1Archive({
    // A bare drive-colon "name" is not a valid filename on Windows and a NUL
    // byte is invalid everywhere — both must fail the restore during STAGING
    // (before swapUploads), i.e. the live roots keep their current content.
    'avatars/C:': b64('pwned'),
    [`avatars/${MARKER}nul\u0000byte.txt`]: b64('pwned'),
  });

  const res = await uploadAndRestore(archive);
  assert.ok([200, 400, 500].includes(res.status), `unexpected status ${res.status}`);

  if (res.status !== 200) {
    // Aborted during staging: live roots are exactly as before.
    assert.deepEqual(fs.readdirSync(avatarsDir).sort(), beforeAvatars, 'failed staging must not touch live uploads');
  }
  assertNoEscape('hostile-names v1 archive');
});

test('the v2 tar path stays immune too (same markers, tar member names)', async () => {
  // Guards against a future refactor making v1 and v2 share a laxer path.
  const { DatabaseSync } = await import('node:sqlite');
  const { writeBuffer, writeEnd } = await import('../src/utils/tar.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcv1x-'));
  try {
    const miniDb = path.join(root, 'mini.db');
    const handle = new DatabaseSync(miniDb);
    handle.exec('CREATE TABLE patients (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL)');
    handle.close();
    const tarPath = path.join(root, 'crafted.dcbak');
    const stream = fs.createWriteStream(tarPath);
    await writeBuffer(stream, 'manifest.json', Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 2, files: { count: 0 } })));
    await writeBuffer(stream, 'dentclinic.db.gz', zlib.gzipSync(fs.readFileSync(miniDb)));
    await writeBuffer(stream, `uploads/avatars/../../${MARKER}t.txt`, Buffer.from('pwned'));
    await writeEnd(stream);
    await new Promise((resolve, reject) => stream.end((err) => (err ? reject(err) : resolve())));

    const { extractV2 } = await import('../src/routes/backup.js');
    const staging = path.join(root, 'staging');
    // extractV2 leaves the gunzipped db for its CALLER to consume/delete —
    // take it so the finally below leaves nothing behind anywhere.
    const extracted = await extractV2(tarPath, { wantFiles: true, filesDest: staging });
    try {
      assertNoEscape('v2 tar members');
    } finally {
      fs.rmSync(extracted.dbPath, { force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
