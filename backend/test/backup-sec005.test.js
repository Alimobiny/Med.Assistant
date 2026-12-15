import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { boot } from './helpers.js';

// SEC-005 → S14 (Backup-C): .dcbak exports are AES-256-GCM encrypted — and
// with no valid key configured the export is REFUSED fail-closed (503); the
// silent plain-tar fallback is gone. All test files live inside this
// process's own mkdtemp dir.
const GOOD_KEY = crypto.randomBytes(32).toString('hex');
const WRONG_KEY = crypto.randomBytes(32).toString('hex');
const USTAR_MAGIC = Buffer.from('ustar', 'ascii');

let t;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcbak-'));

before(async () => {
  t = await boot({ backupEncryptionKey: GOOD_KEY });
});
after(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  await t.stop();
});

async function adminClient() {
  const u = t.makeUser(`bakadmin_${crypto.randomBytes(3).toString('hex')}`, 'admin');
  const c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
  return c;
}

// Download an export into the test temp dir under a random name.
async function exportArchive() {
  const c = await adminClient();
  const res = await c.api('GET', '/api/backup/export');
  assert.equal(res.status, 200);
  const out = path.join(tmp, `${crypto.randomBytes(6).toString('hex')}.dcbak`);
  await fs.promises.writeFile(out, Readable.fromWeb(res.body));
  return out;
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

test('export produces an encrypted envelope when a key is configured', async () => {
  const { isEncryptedArchive } = await import('../src/utils/backupCrypto.js');
  const out = await exportArchive();
  assert.equal((await readAt(out, 7, 0)).toString('ascii'), 'DCENC1\n', 'magic header present');
  assert.equal(await isEncryptedArchive(out), true);
  // No plaintext tar structure may leak: the ustar magic sits at offset 257 of
  // a plain tar, so its absence from the file's first kilobyte shows the whole
  // payload is ciphertext, not just a prefixed tar.
  const kb = await readAt(out, 1024, 0);
  assert.ok(kb.subarray(0, 512).indexOf(USTAR_MAGIC) === -1, 'no plaintext tar structure visible');
});

test('the configured key decrypts the archive back to a valid tar; a wrong key does not', async () => {
  const { decryptToFile, BAD_KEY_ERROR } = await import('../src/utils/backupCrypto.js');
  const out = await exportArchive();
  const plain = path.join(tmp, `${crypto.randomBytes(6).toString('hex')}.tar`);
  await decryptToFile(out, plain);
  assert.equal((await readAt(plain, 5, 257)).toString('ascii'), 'ustar', 'decrypted payload is a real tar');

  process.env.BACKUP_ENCRYPTION_KEY = WRONG_KEY;
  const badOut = path.join(tmp, `${crypto.randomBytes(6).toString('hex')}.tar`);
  await assert.rejects(() => decryptToFile(out, badOut), (err) => err.message === BAD_KEY_ERROR);
  assert.equal(fs.existsSync(badOut), false, 'no partial plaintext left behind on failure');
  process.env.BACKUP_ENCRYPTION_KEY = GOOD_KEY;
});

test('without a key the export is REFUSED fail-closed — no raw tar, not one plaintext byte (Backup-C)', async () => {
  // S14 reversal of the former pin: the silent raw fallback is gone. A missing
  // key is a configuration error (503); the response must contain no archive
  // bytes at all.
  delete process.env.BACKUP_ENCRYPTION_KEY;
  const c = await adminClient();
  const res = await c.api('GET', '/api/backup/export');
  assert.equal(res.status, 503);
  const bodyText = JSON.stringify(await res.json());
  assert.equal(bodyText.includes('ustar'), false);
  assert.equal(bodyText.length < 400, true, 'an error body, not an archive');
});
