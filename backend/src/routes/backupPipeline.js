import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { finished, pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { writeBuffer, writeFile, writeEnd, readTar } from '../utils/tar.js';
import { encryptToFile, decryptToFile, isEncryptedArchive } from '../utils/backupCrypto.js';
import { dataDir } from '../utils/dataDir.js';

// The pure-file half of BOTH backup directions, shared verbatim between the
// HTTP route (constants/roots) and the worker threads (backupExportWorker.mjs
// for the build pipeline, backupRestoreWorker.mjs for the staging pipeline).
//
// NOTHING in this module may import db/index.js: it runs inside Workers whose
// entire point is to NOT touch the main thread's singleton connection — every
// DatabaseSync opened here is a private, short-lived one on a snapshot file.

const uploadsDir = path.join(dataDir, 'uploads');
export const tmpDir = path.join(dataDir, 'tmp');

export function tempPath(suffix) {
  return path.join(tmpDir, `${crypto.randomBytes(8).toString('hex')}${suffix}`);
}

export async function rmQuiet(target) {
  await fs.promises.rm(target, { force: true, recursive: true }).catch(() => {});
}

// Tables we own. SQLite internals and the migration ledger are never dumped or
// restored — the running instance keeps its own schema/migration state so a
// restore can't downgrade the schema. (Kept here, next to the staging code,
// because the SAME rule governs which snapshot tables the restore copy may
// touch — tableNames() is what enforces it, on both threads.)
const EXCLUDED_TABLES = new Set(['_migrations']);

export function tableNames(handle) {
  return handle
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .filter((n) => !EXCLUDED_TABLES.has(n));
}

export function columnsOf(handle, table) {
  return handle.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
}

// The upload roots a restore is ever allowed to write into (and the ones an
// export ever reads from). A backup file that names anything else
// (path traversal) is ignored.
const FILE_ROOTS = {
  avatars: path.join(uploadsDir, 'avatars'),
  'patient-files': path.join(uploadsDir, 'patient-files'),
  // M15 (2026-11-12): 'patient-uploads' (M13 patient-submitted files) joins
  // the encrypted backup by OWNER APPROVAL. Migration 048 deliberately kept
  // it out («re-sendable reference material, not official records») — the
  // owner has now approved inclusion; 048 itself stands unchanged as the
  // historical record and THIS entry is the documented reversal.
  // Restore semantics = point-in-time swap exactly like patient-files:
  // swapUploads (backupRestoreApply.js) wipes every live file in EVERY
  // registered root and then renames the staged ones in — so restoring a
  // PRE-M15 archive (which stages nothing for this root) empties the folder.
  // That is the consistent point-in-time contract, not a bug: an old archive
  // restores the whole clinic to that moment. Pinned in
  // test/backup-patient-uploads.test.js.
  // فارسی: بارگذاری‌های بیمار با تأیید مالک (M15) وارد بکاپ رمزنگاری‌شده
  // شد؛ بازگردانی مثل patient-files «رفت و برگشت به لحظهٔ بکاپ» است —
  // آرشیو پیش از M15 این پوشه را خالی می‌کند و این همان قرارداد
  // point-in-time است، نه نقص.
  'patient-uploads': path.join(uploadsDir, 'patient-uploads'),
};

const BACKUP_FORMAT = 'dentclinic-backup';
const BACKUP_VERSION = 2;
const DB_ENTRY = 'dentclinic.db.gz';
const MANIFEST_ENTRY = 'manifest.json';

// Every file under the upload roots, as { entry, absolutePath }.
export function listUploadFiles() {
  const out = [];
  for (const [key, dir] of Object.entries(FILE_ROOTS)) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (!fs.statSync(full).isFile()) continue;
      out.push({ entry: `uploads/${key}/${name}`, full });
    }
  }
  return out;
}

// Tag each failure with the pipeline stage it died in, so the worker can
// report a SHORT error class across postMessage instead of a raw message
// (S14 doctrine: internal detail never travels toward the client).
async function stage(name, fn) {
  try {
    return await fn();
  } catch (e) {
    e.stage = name;
    throw e;
  }
}

/**
 * Build one complete encrypted .dcbak export into the caller-supplied temp
 * paths: VACUUM INTO → gzip → tar (manifest + db + uploads) → DCENC1 encrypt.
 *
 * This is the code that used to run inline in the /export handler and froze
 * the whole event loop (VACUUM and scrypt are synchronous); it now runs
 * inside a Worker thread where blocking is free. The steps are the ORIGINAL
 * ones, moved verbatim — byte-for-byte archive compatibility is the contract
 * the restore path and the test suite pin down.
 *
 * `dbPath` is the LIVE database file: it is opened with a PRIVATE connection
 * here, never the caller's handle (a DatabaseSync cannot cross threads). WAL
 * mode lets this reader run concurrently with the app's own readers/writers;
 * VACUUM INTO never writes to the source file.
 *
 * The caller owns cleanup of all four temp paths.
 *
 * @returns {{ path: string, bytes: number, stamp: string, fileCount: number }}
 */
export async function buildBackupArchive({ dbPath, vacPath, gzPath, tarPath, encPath }) {
  await stage('vacuum', async () => {
    const handle = new DatabaseSync(dbPath);
    try {
      // Same lock patience as the main connection: a concurrent writer must
      // be waited out, not turned into a spurious failure.
      handle.exec('PRAGMA busy_timeout = 8000');
      // VACUUM INTO writes a consistent, fully-checkpointed, defragmented
      // snapshot without blocking writers for the whole transfer — and it is
      // byte-exact, so unlike the old JSON dump there is no type coercion to
      // lose data to.
      handle.exec(`VACUUM INTO '${vacPath.replace(/'/g, "''")}'`);
    } finally {
      handle.close();
    }
  });

  await stage('gzip', () => pipeline(fs.createReadStream(vacPath), zlib.createGzip({ level: 6 }), fs.createWriteStream(gzPath)));

  const files = listUploadFiles();
  const stamp = new Date().toISOString();
  const manifest = Buffer.from(
    JSON.stringify(
      {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt: stamp,
        db: { entry: DB_ENTRY, bytes: (await fs.promises.stat(gzPath)).size },
        files: { count: files.length },
      },
      null,
      2
    ),
    'utf8'
  );

  const mtime = Date.now() / 1000;
  await stage('tar', async () => {
    // Stage the plain tar to disk first, then wrap it in the DCENC1 envelope.
    // Both temp files (potentially ~2x the archive size) are removed by the
    // route's finally, whatever happens.
    const tar = fs.createWriteStream(tarPath);
    try {
      await writeBuffer(tar, MANIFEST_ENTRY, manifest, mtime);
      await writeFile(tar, DB_ENTRY, gzPath);
      for (const f of files) await writeFile(tar, f.entry, f.full);
      await writeEnd(tar);
      tar.end();
      await finished(tar);
    } catch (e) {
      tar.destroy();
      throw e;
    }
  });

  await stage('encrypt', () => encryptToFile(tarPath, encPath));

  return { path: encPath, bytes: (await fs.promises.stat(encPath)).size, stamp, fileCount: files.length };
}

// ============================================================================
// The pure-file half of RESTORE (preview + POST /restore staging), moved here
// from routes/backup.js so it can run inside backupRestoreWorker.mjs. Same
// doctrine as the export half above: the steps are the ORIGINAL ones, moved
// verbatim — the HTTP contracts (exact Persian error strings, summary shapes)
// are what the test suite pins down.
// ============================================================================

// The error classification the restore/preview routes apply: an error whose
// message matches this fixed Persian vocabulary is a client-input problem
// (400 with the message — every one of these strings is a hardcoded constant,
// none carries internal detail); anything else is a server fault and must
// collapse to the route's generic 500. Shared with the worker so exactly ONE
// regex decides what may cross the postMessage boundary toward the client
// (S14: internal detail never travels toward the client).
const CLIENT_ERROR_RE = /پشتیبان|خراب|ناقص|رمزنگاری|BACKUP_ENCRYPTION_KEY/;

export function archiveClientMessage(message) {
  return typeof message === 'string' && CLIENT_ERROR_RE.test(message) ? message : null;
}

function summarize(handle, fileCount) {
  const count = (name) => {
    try {
      return handle.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n;
    } catch {
      return 0; // table absent in an older backup
    }
  };
  return {
    patients: count('patients'),
    appointments: count('appointments'),
    treatments: count('treatment_plans'),
    transactions: count('transactions'),
    inventory: count('inventory_items'),
    services: count('services'),
    insurers: count('insurers'),
    staff: count('staff'),
    users: count('users'),
    files: fileCount,
  };
}

// --- reading an archive ------------------------------------------------------

function isGzip(fd) {
  const head = Buffer.alloc(2);
  fs.readSync(fd, head, 0, 2, 0);
  return head[0] === 0x1f && head[1] === 0x8b;
}

function looksLikeTar(fd) {
  const magic = Buffer.alloc(5);
  fs.readSync(fd, magic, 0, 5, 257);
  return magic.toString('ascii') === 'ustar';
}

function detectFormat(archivePath) {
  const fd = fs.openSync(archivePath, 'r');
  try {
    if (isGzip(fd)) return 'v1'; // legacy gzipped-JSON backup
    if (looksLikeTar(fd)) return 'v2';
    return 'unknown';
  } finally {
    fs.closeSync(fd);
  }
}

// When the staged upload carries the DCENC1 magic, decrypt it to the
// caller-supplied temp plaintext tar so the regular v1/v2 readers can consume
// it unchanged. The staged file itself stays encrypted on disk; only the
// route's temp copy is plain, and the route rmQuits it in its finally. Returns
// null for unencrypted uploads.
async function decryptIfNeeded(archive, plain) {
  if (!(await isEncryptedArchive(archive))) return null;
  await stage('decrypt', () => decryptToFile(archive, plain));
  return plain;
}

// A backup written by a NEWER app may use a manifest/container layout this
// reader cannot interpret safely — the restore copy only touches the tables
// and columns it recognizes, so such a file would restore "successfully"
// while silently dropping everything unknown. Refuse it up front instead. The
// check is deliberately one-way: an OLDER backup (or one whose version is
// missing or not a number — no real writer ever produced that) stays
// restorable exactly as before, because a lower version is the explicitly
// supported direction.
function assertReadableVersion(version, maxSupported) {
  const n = Number(version);
  if (version !== undefined && Number.isFinite(n) && n > maxSupported) {
    throw new Error('این نسخهٔ پشتیبان با نسخهٔ جدیدتری از برنامه ساخته شده است و برنامهٔ فعلی از بازگردانی آن پشتیبانی نمی‌کند؛ هیچ داده‌ای تغییر نکرد.');
  }
}

/**
 * Pull the database (and manifest) out of a v2 archive.
 * `wantFiles` false stops as soon as the database is out, so the preview never
 * reads the gigabytes of images sitting behind it.
 *
 * `dbGzPath`/`dbOutPath` let a Worker caller hand in route-minted temp paths
 * (the export-worker contract: the route owns cleanup even when the worker is
 * terminated mid-stage); direct callers (the traversal tests) omit them and
 * this function mints — and cleans up — its own, exactly as before.
 */
async function extractV2(archivePath, { wantFiles, filesDest, dbGzPath, dbOutPath }) {
  const dbGz = dbGzPath ?? tempPath('.db.gz');
  const dbPath = dbOutPath ?? tempPath('.db');
  let manifest = null;
  let fileCount = 0;
  let gotDb = false;

  try {
    await readTar(archivePath, async (entry, io) => {
      if (entry.name === MANIFEST_ENTRY) {
        try {
          manifest = JSON.parse((await io.read()).toString('utf8'));
        } catch {
          throw new Error('محتوای فایل پشتیبان قابل خواندن نیست.');
        }
        return;
      }
      if (entry.name === DB_ENTRY) {
        await io.extractTo(dbGz);
        gotDb = true;
        return;
      }
      if (!wantFiles || !entry.name.startsWith('uploads/')) return;

      // uploads/<root>/<name> — reject anything else, and take only the
      // basename so a crafted archive can't traverse out of the upload roots.
      const parts = entry.name.split('/');
      if (parts.length !== 3) return;
      const root = FILE_ROOTS[parts[1]] ? parts[1] : null;
      if (!root) return;
      // path.win32, not path.basename: the ARCHIVE chooses this name, so the
      // restored name must not depend on the server's OS. A crafted
      // '..\x.txt' member became 'x.txt' on Windows but a literal '..\x.txt'
      // on Linux (contained either way, yet one backup restored to different
      // names per platform). Backups always store '/' separators — a '\' in a
      // member name is crafted by definition — and the win32 basename strips
      // both separator kinds on every platform.
      const base = path.win32.basename(parts[2]);
      if (!base || base === '.' || base === '..') return;

      const destDir = path.join(filesDest, root);
      await fs.promises.mkdir(destDir, { recursive: true });
      await io.extractTo(path.join(destDir, base));
      fileCount++;
    });

    if (!manifest || manifest.format !== BACKUP_FORMAT) throw new Error('این فایل یک نسخهٔ پشتیبان دنت‌کلینیک نیست.');
    assertReadableVersion(manifest.version, BACKUP_VERSION);
    if (!gotDb) throw new Error('فایل پشتیبان ناقص است: پایگاه داده در آن نیست.');

    // gzip carries its own CRC32, so a corrupted database fails here rather than
    // being restored as silent garbage.
    try {
      await pipeline(fs.createReadStream(dbGz), zlib.createGunzip(), fs.createWriteStream(dbPath));
    } catch {
      throw new Error('فایل پشتیبان خراب شده است.');
    }

    return { dbPath, manifest, fileCount };
  } catch (e) {
    await rmQuiet(dbPath);
    throw e;
  } finally {
    await rmQuiet(dbGz);
  }
}

// Legacy (v1) backups: one gzipped JSON blob. Kept read-only so archives taken
// before the format change can still be restored — but note these are subject
// to V8's ~512 MB string ceiling, which is exactly why v2 exists.
function readV1(archivePath) {
  let obj;
  try {
    obj = JSON.parse(zlib.gunzipSync(fs.readFileSync(archivePath)).toString('utf8'));
  } catch {
    throw new Error('فایل پشتیبان معتبر نیست یا خراب شده است.');
  }
  if (!obj || obj.format !== BACKUP_FORMAT || typeof obj.tables !== 'object') {
    throw new Error('این فایل یک نسخهٔ پشتیبان دنت‌کلینیک نیست.');
  }
  // v1 containers were only ever written with version 1 — anything claiming a
  // higher one is not an archive this legacy reader was built for.
  assertReadableVersion(obj.version, 1);
  return obj;
}

function summarizeV1(backup) {
  const t = backup.tables || {};
  const count = (name) => (Array.isArray(t[name]) ? t[name].length : 0);
  return {
    patients: count('patients'),
    appointments: count('appointments'),
    treatments: count('treatment_plans'),
    transactions: count('transactions'),
    inventory: count('inventory_items'),
    services: count('services'),
    insurers: count('insurers'),
    staff: count('staff'),
    users: count('users'),
    files: backup.files ? Object.keys(backup.files).length : 0,
  };
}

// The file half of the legacy v1 restore, staged INSIDE the worker: decode
// every archived file into the staging area FIRST — a bad entry or a full disk
// must fail the restore while the live uploads are still untouched (the old
// code wiped both upload roots and then wrote; v2 fixed that defect, v1 keeps
// the same staging-first guarantee).
function stageV1Files(backup, staging) {
  for (const [rel, b64] of Object.entries(backup.files || {})) {
    const slash = rel.indexOf('/');
    if (slash < 0) continue;
    const key = rel.slice(0, slash);
    if (!FILE_ROOTS[key]) continue;
    // Same platform-independent basename as extractV2 above.
    const name = path.win32.basename(rel.slice(slash + 1));
    if (!name || name === '.' || name === '..') continue;
    const dest = path.join(staging, key);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, name), Buffer.from(b64, 'base64'));
  }
}

/**
 * Stage a restore/preview from the already-uploaded archive — everything that
 * is pure file work, i.e. everything that used to block the main event loop:
 * DCENC1 decrypt (scrypt!), format detection, the v1 readFileSync/gunzipSync/
 * JSON.parse, the v2 tar walk + gunzip, upload-file staging, and the snapshot
 * summarize/patients check (via a PRIVATE connection to the extracted db —
 * never the live singleton).
 *
 * Runs inside backupRestoreWorker.mjs. The caller (the route) mints every
 * temp path and owns their cleanup, so a terminated worker leaves nothing
 * behind that the route's finally cannot remove.
 *
 * `wantFiles` selects the restore shape (uploads staged into `staging`) over
 * the preview shape (`staging` null, no uploads touched). `requirePatients`
 * is the restore-only sanity check that the snapshot really is a clinic
 * database. `dbGz`/`dbOut` are the route-minted extract temps (see extractV2).
 *
 * @returns {{ format: 'v1'|'v2', createdAt: string|null, summary: object,
 *             snapshotPath?: string, backup?: object }}
 *   v2: snapshotPath is the gunzipped archive database the ROUTE then copies
 *       into the live one (ATTACH + DELETE/INSERT — needs the singleton, so
 *       it cannot run in here).
 *   v1 restore: `backup` carries the parsed legacy tables; the row copy
 *       (restoreV1Tables on the main thread) needs it on the other side of
 *       the postMessage. The base64 `files` map deliberately does NOT cross —
 *       its bytes were already staged to disk above.
 */
export async function stageRestoreSnapshot({ archive, plain, staging, wantFiles, requirePatients, dbGz, dbOut }) {
  const plainTar = await decryptIfNeeded(archive, plain);
  const target = plainTar ?? archive;
  const format = detectFormat(target);

  if (format === 'v1') {
    const backup = await stage('v1', () => readV1(target));
    const out = { format: 'v1', createdAt: backup.createdAt || null, summary: summarizeV1(backup) };
    if (wantFiles) {
      await stage('v1-stage', () => stageV1Files(backup, staging));
      // The whole parsed object shape MINUS the base64 files map (its bytes
      // were already staged to disk above) — restoreV1Tables on the main
      // thread reads backup.tables off it.
      out.backup = { tables: backup.tables };
    }
    return out;
  }

  if (format !== 'v2') throw new Error('این فایل یک نسخهٔ پشتیبان دنت‌کلینیک نیست.');

  return stage('v2', async () => {
    const extracted = await extractV2(target, { wantFiles, filesDest: staging, dbGzPath: dbGz, dbOutPath: dbOut });
    const handle = new DatabaseSync(extracted.dbPath);
    try {
      // The two halves report `files` differently, exactly as they always did:
      // the preview never reads the uploads (wantFiles false), so it quotes
      // the manifest's count; the restore counted the members it actually
      // staged to disk.
      const fileCount = wantFiles ? extracted.fileCount : (extracted.manifest?.files?.count ?? 0);
      const summary = summarize(handle, fileCount);
      if (requirePatients && !tableNames(handle).includes('patients')) {
        throw new Error('این فایل یک نسخهٔ پشتیبان دنت‌کلینیک نیست.');
      }
      return {
        format: 'v2',
        createdAt: extracted.manifest?.createdAt || null,
        summary,
        snapshotPath: extracted.dbPath,
      };
    } finally {
      handle.close();
    }
  });
}

export { BACKUP_FORMAT, BACKUP_VERSION, DB_ENTRY, MANIFEST_ENTRY, FILE_ROOTS, extractV2 };
