import fs from 'node:fs';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';

// AES-256-GCM envelope for .dcbak archives (SEC-005).
//
// Layout of an encrypted archive (total overhead 51 bytes; ciphertext is the
// same length as the plaintext tar):
//
//   DCENC1\n   7 bytes   ASCII magic
//   salt       16 bytes  random per archive
//   iv         12 bytes  random per archive
//   ciphertext ...       the tar, streamed through aes-256-gcm
//   tag        16 bytes  GCM auth tag, at the very END of the file
//
// The environment key never encrypts directly: scrypt(envKey, salt, 32)
// derives a per-archive key, so two backups taken with the same configured key
// share no key material, and every archive gets a fresh IV.
//
// Nothing is ever buffered whole: the archive ceiling is 8 GB and holding it
// in memory is exactly what killed the v1 format. All I/O is chunked streams.

const MAGIC = Buffer.from('DCENC1\n', 'ascii');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES; // 35
const CHUNK = 1024 * 1024;

// ~16 MB of scrypt memory — a fraction of a second on server hardware, far out
// of reach of cheap GPU brute force.
const SCRYPT = { N: 16384, r: 8, p: 1 };

export const NO_KEY_ERROR = 'این نسخهٔ پشتیبان رمزنگاری شده است؛ متغیر BACKUP_ENCRYPTION_KEY روی سرور تنظیم نشده است.';
export const BAD_KEY_ERROR = 'کلید رمزنگاری بکاپ نامعتبر است.';

/**
 * The archive master key: BACKUP_ENCRYPTION_KEY, exactly 64 hex chars (32
 * bytes).
 *
 * Backup-C (S14) — missing and malformed are deliberately different:
 *   * UNSET/empty → null. The decrypt paths turn that into NO_KEY_ERROR (a
 *     400-grade Persian message) and the export route answers 503 — absent
 *     must stay distinguishable from invalid.
 *   * MALFORMED → THROW. A typo'd key used to degrade to a warning and a
 *     plaintext archive; now it is a hard failure so the misconfiguration is
 *     fixed at the source, never routed around.
 */
export function getBackupKey() {
  const raw = process.env.BACKUP_ENCRYPTION_KEY;
  if (raw === undefined || raw === '') return null;
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error('کلید رمزنگاری بکاپ (BACKUP_ENCRYPTION_KEY) نامعتبر است — باید دقیقاً ۶۴ کاراکتر هگز (۳۲ بایت) باشد.');
  }
  return Buffer.from(raw, 'hex');
}

function deriveKey(envKey, salt) {
  return crypto.scryptSync(envKey, salt, 32, SCRYPT);
}

/**
 * Encrypt sourcePath into the DCENC1 envelope at outPath. Resolves only after
 * the auth tag has been appended and fully flushed to disk.
 */
export async function encryptToFile(sourcePath, outPath) {
  const envKey = getBackupKey();
  if (!envKey) throw new Error('BACKUP_ENCRYPTION_KEY تنظیم نشده است؛ رمزنگاری بکاپ ممکن نیست.');

  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(envKey, salt), iv);

  const out = fs.createWriteStream(outPath);
  try {
    await new Promise((resolve, reject) => {
      const src = fs.createReadStream(sourcePath);
      let settled = false;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        src.destroy();
        cipher.destroy();
        out.destroy();
        reject(e);
      };
      src.on('error', fail);
      cipher.on('error', fail);
      out.on('error', fail);
      // Success is 'close', not 'finish': the file descriptor must actually be
      // released before the caller streams or renames the file.
      out.on('close', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      // 35 bytes — far below the write buffer's high-water mark, no drain wait.
      out.write(Buffer.concat([MAGIC, salt, iv]));

      src.pipe(cipher);
      // { end: false }: the 16-byte tag is appended AFTER the ciphertext, so
      // the output file must stay open when the cipher runs dry.
      cipher.pipe(out, { end: false });
      cipher.on('end', () => {
        try {
          out.end(cipher.getAuthTag());
        } catch (e) {
          fail(e);
        }
      });
    });
  } catch (e) {
    out.destroy();
    await finished(out).catch(() => {});
    // Never leave a partial "encrypted" archive behind — it would look exactly
    // like a real one until the day someone tries to restore it.
    await fs.promises.rm(outPath, { force: true }).catch(() => {});
    throw e;
  }
}

/**
 * True when filePath starts with the DCENC1 magic (i.e. it is an encrypted
 * archive rather than a plain tar / legacy gzip blob).
 */
export async function isEncryptedArchive(filePath) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await fh.read(head, 0, MAGIC.length, 0);
    return bytesRead === MAGIC.length && head.equals(MAGIC);
  } finally {
    await fh.close();
  }
}

// Read exactly buf.length bytes starting at `position`; a short read means the
// file was truncated (half-finished upload, full disk) and must not be parsed.
async function readExact(fh, buf, position) {
  let off = 0;
  while (off < buf.length) {
    const r = await fh.read(buf, off, buf.length - off, position + off);
    if (r.bytesRead === 0) throw new Error('فایل پشتیبان ناقص است.');
    off += r.bytesRead;
  }
}

/**
 * Decrypt a DCENC1 envelope at inputPath into a plain tar at outPath. Reads the
 * header and the tail tag, streams the ciphertext in chunks, and resolves ONLY
 * after decipher.final() has verified the GCM tag — a wrong key or a corrupted
 * archive rejects with BAD_KEY_ERROR and leaves no output file behind.
 */
export async function decryptToFile(inputPath, outPath) {
  const envKey = getBackupKey();
  if (!envKey) throw new Error(NO_KEY_ERROR);

  const { size } = await fs.promises.stat(inputPath);
  if (size < HEADER_BYTES + TAG_BYTES) throw new Error('فایل پشتیبان رمزنگاری‌شده ناقص است.');

  const fh = await fs.promises.open(inputPath, 'r');
  const out = fs.createWriteStream(outPath);
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    await readExact(fh, header, 0);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('فایل رمزنگاری‌شده معتبر نیست (امضای DCENC1 یافت نشد).');
    }
    const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
    const iv = header.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES);

    // The GCM tag sits at the very END of the file. Reading it from the tail
    // FIRST lets it be registered on the decipher up front, so verification
    // happens automatically at final() below.
    const tag = Buffer.alloc(TAG_BYTES);
    await readExact(fh, tag, size - TAG_BYTES);

    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(envKey, salt), iv);
    decipher.setAuthTag(tag);

    const chunk = Buffer.alloc(CHUNK);
    let pos = HEADER_BYTES;
    let left = size - HEADER_BYTES - TAG_BYTES;
    while (left > 0) {
      const want = Math.min(chunk.length, left);
      const r = await fh.read(chunk, 0, want, pos);
      if (r.bytesRead === 0) throw new Error('فایل پشتیبان ناقص است.');
      pos += r.bytesRead;
      left -= r.bytesRead;
      const piece = decipher.update(chunk.subarray(0, r.bytesRead));
      if (piece.length > 0 && !out.write(piece)) await once(out, 'drain');
    }

    let tail;
    try {
      tail = decipher.final(); // throws on ANY tag mismatch
    } catch {
      // GCM makes a wrong key and a corrupted archive indistinguishable —
      // either way the configured BACKUP_ENCRYPTION_KEY can't open this file.
      throw new Error(BAD_KEY_ERROR);
    }
    if (tail.length > 0) out.write(tail);

    await new Promise((resolve, reject) => {
      out.on('error', reject);
      out.end(resolve);
    });
  } catch (e) {
    out.destroy();
    await finished(out).catch(() => {});
    await fs.promises.rm(outPath, { force: true }).catch(() => {});
    throw e;
  } finally {
    await fh.close();
  }
}
