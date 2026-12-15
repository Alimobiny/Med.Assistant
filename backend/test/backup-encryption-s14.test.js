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

// S14 / Backup-C — mandatory backup encryption (fail-closed export).
//
//   B01 no key      -> 503 Persian configuration error; zero archive bytes in
//                      the response; no temp leftovers.
//   B02 bad key     -> generic 500 (the thrown config error is routed through
//                      the global handler); still zero archive bytes.
//   B03 good key    -> DCENC1 envelope, decrypt round-trip, wrong key fails,
//                      no plaintext tar structure at the head.
//   B04 restore     -> DCENC1 without/with wrong key -> 400 Persian error,
//                      live DB fingerprint identical.
//   B05 round-trip  -> export → mutate → restore brings the archived state
//                      back on this file's isolated sandbox DB.
//   B06 corrupted   -> flipped ciphertext byte -> 400 rejection, DB unchanged.
//   B09 regression  -> legacy v1 and v2 RAW archives still preview/restore
//                      (the documented explicit plaintext path — unchanged
//                      auto-detection by magic bytes).
//   B10 leftovers   -> no .dcbak/.db temp artifacts survive the error paths.
//
// Everything runs inside this process's own sandbox (boot()'s throwaway DB +
// the runner's DENTCLINIC_DATA_DIR); the real DB/backups are never touched.

const GOOD_KEY = crypto.randomBytes(32).toString('hex');
const WRONG_KEY = crypto.randomBytes(32).toString('hex');
const USTAR = Buffer.from('ustar', 'ascii');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Same resolution as src/utils/dataDir.js: the runner sandbox (or the repo's
// backend/data when run bare) — the shared tmp dir routes/backup.js uses.
const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const tmpDir = path.join(dataDir, 'tmp');

let t;
let c; // admin client

before(async () => {
  t = await boot(); // no key configured yet — B01/B02 need the unset/bad states
  const admin = t.makeUser('s14_admin', 'admin');
  c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);
});

after(async () => {
  await t.stop();
});

async function exportBytes(client = c) {
  const res = await client.api('GET', '/api/backup/export');
  return { res, body: Buffer.from(await res.arrayBuffer()) };
}

async function upload(buffer) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer);
  assert.equal(up.status, 200, `staging failed: ${await up.text()}`);
  return uploadId;
}

// Read a JSON body exactly once (an eagerly-evaluated assert message that
// awaits .text() would otherwise consume it before .json() runs).
async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return { raw: await res.text().catch(() => '') };
  }
}

async function readAt(file, length, position) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, position);
    return buf;
  } finally {
    await fh.close();
  }
}

// Per-table row counts — coarse, but paired with sentinel-row checks below it
// proves a REJECTED restore changed nothing anywhere.
function fingerprint() {
  const names = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .sort();
  return names.map((n) => `${n}:${t.db.prepare(`SELECT COUNT(*) AS n FROM "${n}"`).get().n}`).join(',');
}

// Temp artifacts the export/restore paths create. The routes' finally blocks
// remove them asynchronously AFTER the response is flushed, so callers wait a
// beat before judging leftovers (Windows file-lock timing).
const TEMP_ARTIFACTS = /\.(dcbak(\.enc)?|db|db\.gz)$/;
function tmpArtifacts() {
  try {
    return fs.readdirSync(tmpDir).filter((n) => TEMP_ARTIFACTS.test(n)).sort();
  } catch {
    return [];
  }
}
const settle = () => new Promise((r) => setTimeout(r, 120));

// --- B01 ---------------------------------------------------------------------

test('B01: without a key, export answers 503 with zero archive bytes and leaves no temp files', async () => {
  delete process.env.BACKUP_ENCRYPTION_KEY;
  const before = tmpArtifacts();

  const { res, body } = await exportBytes();
  assert.equal(res.status, 503, `missing key must fail closed, got body: ${body.toString('utf8').slice(0, 200)}`);
  const parsed = JSON.parse(body.toString('utf8'));
  assert.equal(typeof parsed.error, 'string');
  assert.match(parsed.error, /BACKUP_ENCRYPTION_KEY/, 'the error names the missing configuration');
  assert.match(parsed.error, /[\u0600-\u06FF]/, 'the error is Persian');

  // Zero tar/gzip magic anywhere in the response: no gzip header at byte 0,
  // no ustar at the tar offset (257), and the body is a tiny JSON document.
  assert.ok(body[0] !== 0x1f && body[1] !== 0x8b, 'response is not a gzip stream');
  assert.ok(body.length < 1024, 'no archive payload attached');
  assert.equal(Buffer.from(body).indexOf(USTAR), -1, 'no tar structure in the body');

  await settle();
  assert.deepEqual(tmpArtifacts(), before, 'no temp leftovers from the refused export');
});

// --- B02 ---------------------------------------------------------------------

test('B02: a malformed key yields the generic 500 (via the global handler), never a raw archive', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = 'this-is-not-hex';
  const before = tmpArtifacts();

  const { res, body } = await exportBytes();
  assert.equal(res.status, 500, `malformed key is a server fault: ${body.toString('utf8').slice(0, 200)}`);
  const parsed = JSON.parse(body.toString('utf8'));
  assert.equal(parsed.error, 'خطای داخلی سرور', 'generic message — not the thrown config text');
  assert.match(parsed.ref, /^[0-9a-f]{8}$/, 'a short correlation id is present');
  assert.ok(body.length < 1024, 'no archive payload attached');
  assert.ok(body.indexOf(USTAR) === -1 && !(body[0] === 0x1f && body[1] === 0x8b), 'no tar/gzip bytes');

  await settle();
  assert.deepEqual(tmpArtifacts(), before, 'no temp leftovers');
});

// --- B03 ---------------------------------------------------------------------

test('B03: with a valid key the export is DCENC1 — round-trips with the right key, rejects the wrong one, leaks no plaintext tar', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;

  const { res, body } = await exportBytes();
  assert.equal(res.status, 200);
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'magic header present');
  // No plaintext tar structure may leak: ustar sits at offset 257 of a plain
  // tar, so its absence from the first KB shows the payload is ciphertext.
  assert.ok(body.subarray(0, 1024).indexOf(USTAR) === -1, 'no plaintext tar structure visible');

  const arch = path.join(t.tmp, `s14-${crypto.randomBytes(4).toString('hex')}.dcbak`);
  fs.writeFileSync(arch, body);
  const { isEncryptedArchive, decryptToFile, BAD_KEY_ERROR } = await import('../src/utils/backupCrypto.js');
  assert.equal(await isEncryptedArchive(arch), true, 'recognized as an encrypted archive');

  // Right key: decrypts back to a real tar.
  const plain = path.join(t.tmp, `s14-${crypto.randomBytes(4).toString('hex')}.tar`);
  await decryptToFile(arch, plain);
  assert.equal((await readAt(plain, 5, 257)).toString('ascii'), 'ustar', 'decrypted payload is a real tar');

  // Wrong key: rejected with the Persian BAD_KEY_ERROR and no partial output.
  process.env.BACKUP_ENCRYPTION_KEY = WRONG_KEY;
  const badOut = path.join(t.tmp, `s14-${crypto.randomBytes(4).toString('hex')}.tar`);
  await assert.rejects(() => decryptToFile(arch, badOut), (e) => e.message === BAD_KEY_ERROR);
  assert.equal(fs.existsSync(badOut), false, 'no partial plaintext left behind');
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
});

// --- B04 ---------------------------------------------------------------------

test('B04: restoring a DCENC1 archive without or with the wrong key -> 400 Persian error, live DB untouched', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
  t.makePatient('بیمار نگهبان B04');

  const { res, body } = await exportBytes();
  assert.equal(res.status, 200);
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n');
  // The export's logActivity audit row lands right AFTER the response is
  // flushed (it runs in the handler's continuation), so wait a beat before
  // fingerprinting — otherwise that legit row looks like restore damage.
  await settle();
  const fp = fingerprint();

  // Missing key on the restore side.
  delete process.env.BACKUP_ENCRYPTION_KEY;
  let id = await upload(body);
  let restore = await c.api('POST', '/api/backup/restore', { uploadId: id });
  let rb = await jsonOf(restore);
  assert.equal(restore.status, 400, `missing key must be a client-side 400, not a 500: ${JSON.stringify(rb)}`);
  let msg = rb.error;
  assert.match(msg, /BACKUP_ENCRYPTION_KEY روی سرور تنظیم نشده است/);
  assert.match(msg, /[\u0600-\u06FF]/, 'Persian operational message');
  assert.equal(fingerprint(), fp, 'live DB fingerprint identical');

  // Wrong key on the restore side.
  process.env.BACKUP_ENCRYPTION_KEY = WRONG_KEY;
  id = await upload(body);
  restore = await c.api('POST', '/api/backup/restore', { uploadId: id });
  rb = await jsonOf(restore);
  assert.equal(restore.status, 400, `wrong key is a 400: ${JSON.stringify(rb)}`);
  msg = rb.error;
  assert.match(msg, /کلید رمزنگاری بکاپ نامعتبر است/);
  assert.equal(fingerprint(), fp, 'live DB fingerprint identical');

  // Preview answers the same 400 for an encrypted upload it cannot open.
  id = await upload(body);
  const preview = await c.api('POST', '/api/backup/preview', { uploadId: id });
  const pb = await jsonOf(preview);
  assert.equal(preview.status, 400, `preview without the key: ${JSON.stringify(pb)}`);
  assert.match(pb.error, /کلید رمزنگاری بکاپ نامعتبر است/);
  assert.equal(fingerprint(), fp, 'live DB fingerprint identical');
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
});

// --- B05 ---------------------------------------------------------------------

test('B05: full round-trip on the sandbox DB — export, mutate, restore, archived state returns', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
  const keeper = t.makePatient('بیمار بادوام S14');
  const { body } = await exportBytes();
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n');

  // Mutate the live DB after the archive was taken.
  const doomed = t.makePatient('بیمار ناپدید S14');
  t.db.prepare('DELETE FROM patients WHERE id = ?').run(keeper);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(keeper).n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(doomed).n, 1);

  const uploadId = await upload(body);
  const preview = await c.api('POST', '/api/backup/preview', { uploadId });
  assert.equal(preview.status, 200, `preview decrypts and validates: ${await preview.text()}`);

  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  const rb = await restore.json();
  assert.equal(restore.status, 200, `encrypted restore must succeed: ${JSON.stringify(rb).slice(0, 200)}`);
  assert.equal(rb.ok, true);

  // The archived state is back: keeper exists again, post-archive row is gone.
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(keeper).n, 1, 'archived patient restored');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(doomed).n, 0, 'post-archive patient wiped by the restore');
});

// --- B06 ---------------------------------------------------------------------

test('B06: a corrupted DCENC1 ciphertext is rejected with 400 and changes nothing', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
  t.makePatient('بیمار نگهبان B06');

  const { body } = await exportBytes();
  await settle(); // let the export's own audit row land before fingerprinting (see B04)
  const fp = fingerprint();
  // Flip one byte squarely inside the ciphertext (well past the 35-byte
  // header, clear of the 16-byte tail tag).
  const corrupted = Buffer.from(body);
  const mid = Math.floor(corrupted.length / 2);
  corrupted[mid] ^= 0xff;

  const uploadId = await upload(corrupted);
  const restore = await c.api('POST', '/api/backup/restore', { uploadId: uploadId });
  const rb = await jsonOf(restore);
  assert.equal(restore.status, 400, `tampered archive must be refused: ${JSON.stringify(rb)}`);
  const msg = rb.error;
  assert.ok(/کلید رمزنگاری بکاپ نامعتبر است|خراب/.test(msg), `a Persian key/corruption error, got: ${msg}`);
  assert.equal(fingerprint(), fp, 'live DB untouched by the rejected restore');
});

// --- B09 ---------------------------------------------------------------------

// A minimal v2 RAW tar (no envelope) around a caller-supplied mini database.
async function v2RawArchive() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's14-v2-'));
  try {
    const miniDb = path.join(root, 'mini.db');
    const h = new DatabaseSync(miniDb);
    h.exec("CREATE TABLE patients (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL)");
    h.prepare("INSERT INTO patients (code, name) VALUES ('S14-BK', 'بیمار داخل بکاپ خام')").run();
    h.close();

    const tarPath = path.join(root, 'raw.dcbak');
    const stream = fs.createWriteStream(tarPath);
    await writeBuffer(
      stream,
      'manifest.json',
      Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 2, createdAt: new Date().toISOString(), files: { count: 0 } }))
    );
    await writeBuffer(stream, 'dentclinic.db.gz', zlib.gzipSync(fs.readFileSync(miniDb)));
    await writeEnd(stream);
    await new Promise((resolve, reject) => stream.end((err) => (err ? reject(err) : resolve())));
    return fs.readFileSync(tarPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// A v1 RAW backup: one gzipped JSON blob.
function v1RawArchive() {
  return zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        format: 'dentclinic-backup',
        version: 1,
        tables: { patients: [{ id: 1, code: 'S14-V1', name: 'بیمار داخل بکاپ قدیمی' }] },
        files: {},
      })
    )
  );
}

test('B09 regression: legacy v1 and v2 RAW archives still preview and restore (explicit documented path)', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY; // a configured key must NOT force decryption of raw archives

  const v1 = v1RawArchive();
  let id = await upload(v1);
  let preview = await c.api('POST', '/api/backup/preview', { uploadId: id });
  let pb = await jsonOf(preview);
  assert.equal(preview.status, 200, `v1 raw preview: ${JSON.stringify(pb)}`);
  assert.equal(pb.summary.patients, 1, 'v1 preview counts archived patients');
  let restore = await c.api('POST', '/api/backup/restore', { uploadId: id });
  let rb = await jsonOf(restore);
  assert.equal(restore.status, 200, `v1 raw restore: ${JSON.stringify(rb)}`);
  assert.equal(rb.ok, true);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM patients WHERE code = 'S14-V1'").get().n, 1, 'v1 row really restored');

  const v2 = await v2RawArchive();
  id = await upload(v2);
  preview = await c.api('POST', '/api/backup/preview', { uploadId: id });
  pb = await jsonOf(preview);
  assert.equal(preview.status, 200, `v2 raw preview: ${JSON.stringify(pb)}`);
  assert.equal(pb.summary.patients, 1, 'v2 preview counts archived patients');
  restore = await c.api('POST', '/api/backup/restore', { uploadId: id });
  rb = await jsonOf(restore);
  assert.equal(restore.status, 200, `v2 raw restore: ${JSON.stringify(rb)}`);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM patients WHERE code = 'S14-BK'").get().n, 1, 'v2 row really restored');
});

// --- B10 ---------------------------------------------------------------------

test('B10: after the error paths, no .dcbak/.db temp artifacts linger in tmp', async () => {
  // Re-walk the error paths once more, then judge the shared tmp dir.
  process.env.BACKUP_ENCRYPTION_KEY = 'still-not-hex';
  await exportBytes(); // 500
  delete process.env.BACKUP_ENCRYPTION_KEY;
  await exportBytes(); // 503

  process.env.BACKUP_ENCRYPTION_KEY = WRONG_KEY;
  const { body } = await exportBytes(); // fine — encrypted with GOOD_KEY, restored with WRONG_KEY below
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
  const { body: good } = await exportBytes();
  process.env.BACKUP_ENCRYPTION_KEY = WRONG_KEY;
  const id = await upload(good);
  const restore = await c.api('POST', '/api/backup/restore', { uploadId: id });
  assert.equal(restore.status, 400);
  void body;

  await settle();
  const leftovers = tmpArtifacts();
  assert.deepEqual(leftovers, [], `temp artifacts survived the error paths: ${leftovers.join(', ')}`);
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
});
