import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import db, { dbPath } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../utils/activity.js';
import { getBackupKey } from '../utils/backupCrypto.js';
import { dataDir } from '../utils/dataDir.js';
import {
  tempPath,
  rmQuiet,
  archiveClientMessage,
  extractV2,
} from './backupPipeline.js';
// Scheduled-backup status reads the folder ledger + resolved config from the
// scheduler module (auto-backups own no table — the .dcbak files ARE the store).
import { autoBackupConfig, listAutoBackups } from '../modules/autobackup/scheduler.js';

const tmpDir = path.join(dataDir, 'tmp');

const router = Router();

// A backup contains ALL clinic data — every patient record plus password
// hashes — so both taking and restoring one are limited to the admin super-role.
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'فقط مدیر مطب می‌تواند نسخهٔ پشتیبان بگیرد یا بازگرداند.' });
    }
    next();
  });
}

fs.mkdirSync(tmpDir, { recursive: true });
// Sweep leftovers from an export/restore that died mid-flight. These are
// clinic-sized files, so left alone they would quietly fill the disk. Safe at
// import time: nothing can be in flight before the server is listening. A
// locked entry (Windows EPERM while a concurrent process still holds it —
// e.g. parallel test files importing this module) is skipped, not fatal: the
// next boot sweeps it again once its holder is gone.
for (const name of fs.readdirSync(tmpDir)) {
  try {
    fs.rmSync(path.join(tmpDir, name), { force: true, recursive: true });
  } catch { /* transiently held — next sweep will take it */ }
}

// --- chunked upload of the restore archive -----------------------------------
//
// The whole point of a restore is uploading a file the size of the entire
// clinic. A single multipart POST of that file has to cross the reverse proxy /
// CDN in front of the app in one request — and those enforce a per-request body
// limit (ArvanCloud's is small enough that a few-MB X-ray can already 413). So
// instead the browser sends the archive in ~1 MB pieces, each its own tiny POST
// that clears any such limit, and the server appends them into ONE staged file
// under tmp/. `preview` and `restore` then operate on that already-uploaded
// file by id, so the archive crosses the network exactly once.
const CHUNK_UPLOAD_LIMIT = 8 * 1024 * 1024; // max bytes accepted in one chunk request
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB assembled ceiling
const UPLOAD_TTL_MS = 2 * 60 * 60 * 1000; // abandoned staged uploads are swept after this
const UPLOAD_ID_RE = /^[a-f0-9]{16,64}$/;

// Map an upload id (client-generated hex) to its staged file. The regex is the
// only thing standing between a crafted id and path traversal, so it is strict:
// hex only, no separators, so the join can never escape tmpDir.
function stagedPath(uploadId) {
  const id = String(uploadId || '');
  if (!UPLOAD_ID_RE.test(id)) {
    const e = new Error('شناسهٔ آپلود نامعتبر است.');
    e.status = 400;
    throw e;
  }
  return path.join(tmpDir, `chunk-${id}.part`);
}

// Periodically drop staged uploads nobody finished (tab closed mid-upload).
setInterval(() => {
  const now = Date.now();
  let names;
  try {
    names = fs.readdirSync(tmpDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith('chunk-')) continue;
    const p = path.join(tmpDir, name);
    try {
      if (now - fs.statSync(p).mtimeMs > UPLOAD_TTL_MS) fs.rmSync(p, { force: true });
    } catch { /* raced with a finishing restore — ignore */ }
  }
}, 30 * 60 * 1000).unref();

// S04 (Path B): security-policy snapshot for the restore telemetry above.
// S05: adds role-membership visibility — `users.role` IS point-in-time data
// (an old backup legitimately brings back who was a doctor then), but the
// response must say so, because a restored doctor membership silently
// re-enables clinical:edit for that user on their next request.
function policyState() {
  return {
    clinicalGrantRows: db
      .prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE module IN ('clinical', 'clinical_override')")
      .get().n,
    auditEvents: db.prepare('SELECT COUNT(*) AS n FROM clinical_audit_events').get().n,
    doctorRoleUsers: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'doctor'").get().n,
  };
}

// tempPath/rmQuiet/tableNames/columnsOf, the export build pipeline AND the
// whole restore staging pipeline (decrypt/detect/v1-parse/extract/summarize)
// live in ./backupPipeline.js — shared with the worker threads
// (backupExportWorker.mjs / backupRestoreWorker.mjs), which is where the
// heavy halves actually execute now.

// --- export ------------------------------------------------------------------
//
// Layout of the tar INSIDE a .dcbak (the payload the DCENC1 envelope wraps):
//   manifest.json      — tiny, first so a reader can identify the file cheaply
//   dentclinic.db.gz   — the whole database, gzipped
//   uploads/**         — every X-ray/photo/avatar, STORED RAW
//
// The database is gzipped because it is text and numbers (it compresses by
// ~80%). The uploads are not: PNG/JPEG/WebP/PDF are already compressed, so
// deflating them again costs CPU proportional to the clinic's entire image
// library and saves essentially nothing.
//
// Nothing is ever base64-encoded and no part of the archive is assembled in
// memory — the previous format built one giant JSON string and hard-failed
// (RangeError: Invalid string length) once uploads passed ~380 MB, which is
// only 50-150 X-rays.
//
// When BACKUP_ENCRYPTION_KEY is set (SEC-005) the tar is first staged to a
// temp file and the response is that tar wrapped whole in the DCENC1
// AES-256-GCM envelope (see utils/backupCrypto.js) — the tar inside is
// unchanged, so the manifest still says formatVersion 2 and an unencrypted
// export from the same code restores identically.
//
// Backup-C (S14): export is FAIL-CLOSED. There is no plaintext path anymore —
// an archive carrying every patient record and password hash must never cross
// the wire unencrypted. A MISSING key answers 503 (a Persian configuration
// error) before a single byte of archive is built; a MALFORMED key throws in
// getBackupKey() and is forwarded to the global error handler (generic 500,
// never a partial response). Restore/preview keep the documented format
// auto-detection: DCENC1 magic → decrypt, legacy v1/v2 raw stays the explicit
// supported path for archives that predate encryption.
//
// Event-loop rule: the heavy build (VACUUM INTO, gzip, tar, scrypt+AES-GCM)
// runs in a Worker thread (backupExportWorker.mjs / backupPipeline.js) — the
// main thread does NO vacuum/compress/encrypt work on this path anymore, so
// an export never freezes the app for its other users. Everything else
// (validation, key resolution, response contract, audit row, temp cleanup)
// stays here, byte-for-byte identical.

// A worker that hangs (disk stall, pathological archive size) must not hold
// the request open forever. Generous default: an export of a real clinic's
// multi-GB image library is legitimately slow.
function exportWorkerTimeoutMs() {
  const raw = Number(process.env.DC_BACKUP_WORKER_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000;
}

function runExportWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backupExportWorker.mjs', import.meta.url), { workerData: payload });
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (e) => done(reject, e);
    const timer = setTimeout(() => {
      // Terminate, then answer the route's ordinary generic-500 — the client
      // sees the same failure it always saw on an internal export error.
      worker.terminate().catch(() => {});
      fail(new Error('backup export worker timed out'));
    }, exportWorkerTimeoutMs());

    worker.on('message', (m) => {
      if (m && m.ok) done(resolve, m);
      // kind is a short stage name only — raw messages stay in the worker's
      // stderr (S14: internal detail never travels toward the client).
      else fail(new Error(`backup export worker failed (${m?.kind || 'unknown'})`));
    });
    worker.on('error', fail); // worker failed to boot / uncaught inside the thread
    worker.on('messageerror', fail);
    worker.on('exit', (code) => {
      if (!settled) {
        fail(new Error(code === 0 ? 'backup export worker exited without reporting' : `backup export worker exited with code ${code}`));
      }
    });
  });
}

router.get('/export', requireAdmin, async (req, res, next) => {
  const vacPath = tempPath('.db');
  const gzPath = tempPath('.db.gz');
  const tarPath = tempPath('.dcbak'); // only written when encrypting
  const encPath = tempPath('.dcbak.enc'); // only written when encrypting

  let key;
  try {
    key = getBackupKey();
  } catch (e) {
    // Malformed key: a server-side configuration fault, not the client's —
    // hand it to the global handler (generic Persian 500). Nothing has been
    // written yet, so there is no partial archive to clean up either.
    return next(e);
  }
  if (!key) {
    return res.status(503).json({
      error: 'کلید رمزنگاری بکاپ روی سرور تنظیم نشده است؛ خروجیِ رمزنگاری‌نشده مجاز نیست. متغیر BACKUP_ENCRYPTION_KEY (۶۴ کاراکتر هگز) را پیکربندی کنید.',
    });
  }

  try {
    // The whole pipeline — VACUUM INTO (on the live file, via the worker's own
    // connection), gzip, tar, encrypt — executes in the worker thread. The
    // worker reports the manifest stamp so the filename keeps dating the
    // archive, exactly as when this ran inline.
    const { stamp } = await runExportWorker({ dbPath, vacPath, gzPath, tarPath, encPath });

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="dentclinic-backup-${stamp.slice(0, 10)}.dcbak"`);
    res.setHeader('Cache-Control', 'no-store');

    await pipeline(fs.createReadStream(encPath), res); // pipeline ends res

    logActivity(req, 'نسخهٔ پشتیبان کامل تهیه کرد', 'cloud_download');
  } catch (e) {
    console.error('backup export failed:', e);
    // Headers may already be on the wire; destroying is the only honest signal
    // left, and it makes the client's download fail loudly instead of saving a
    // truncated archive that looks fine until the day it is needed.
    if (res.headersSent) res.destroy(e);
    else res.status(500).json({ error: 'تهیهٔ نسخهٔ پشتیبان ناموفق بود.' });
  } finally {
    await rmQuiet(vacPath);
    await rmQuiet(gzPath);
    await rmQuiet(tarPath);
    await rmQuiet(encPath);
  }
});

// --- restore/preview worker ----------------------------------------------------
//
// Event-loop rule, restore half (Phase 2): the ENTIRE restore runs in the
// Worker thread — DCENC1 decrypt (scrypt is synchronous!), format detection,
// the v1 readFileSync/gunzipSync/JSON.parse, the v2 tar walk + gunzip + upload
// staging, the snapshot summarize/patients check (backupRestoreWorker.mjs /
// stageRestoreSnapshot in backupPipeline.js), AND the final live-database
// table copy + upload swap (backupRestoreApply.js, on the worker's own
// private connection to the live file — the cross-connection pattern the
// export worker's VACUUM INTO established; WAL keeps the singleton serving
// readers meanwhile). The main thread does NO decrypt/parse/extract/copy work
// on these paths anymore: a restore no longer freezes the app for anyone.

// Same doctrine as the export worker's timeout. A restore stages a file the
// size of the entire clinic AND re-inserts its whole database, so the default
// is equally generous; the timer now covers the entire worker run (staging +
// table copy + upload swap — Phase 2).
function restoreWorkerTimeoutMs() {
  const raw = Number(process.env.DC_RESTORE_WORKER_TIMEOUT_MS ?? process.env.DC_BACKUP_WORKER_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000;
}

function runRestoreWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backupRestoreWorker.mjs', import.meta.url), { workerData: payload });
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (e) => done(reject, e);
    const timer = setTimeout(() => {
      // Terminate, then answer the route's ordinary error — the client sees
      // the same failure classes it always saw. Every temp path the worker
      // could touch was minted HERE, so the route's finally still cleans up
      // even after a hard kill.
      worker.terminate().catch(() => {});
      fail(new Error('backup restore staging worker timed out'));
    }, restoreWorkerTimeoutMs());

    worker.on('message', (m) => {
      if (m && m.ok) done(resolve, m);
      // m.message is set only for the fixed 400-grade Persian archive errors
      // (the worker filters through archiveClientMessage); anything else is a
      // short stage name, and raw detail stays in the worker's stderr (S14).
      else if (m && m.message) done(reject, new Error(m.message));
      else fail(new Error(`backup restore staging worker failed (${m?.kind || 'unknown'})`));
    });
    worker.on('error', fail); // worker failed to boot / uncaught inside the thread
    worker.on('messageerror', fail);
    worker.on('exit', (code) => {
      if (!settled) {
        fail(new Error(code === 0 ? 'backup restore staging worker exited without reporting' : `backup restore staging worker exited with code ${code}`));
      }
    });
  });
}

// Phase-2 marker, UI-facing: the whole restore (staging + table copy + upload
// swap) runs in the worker thread, so the response says so positively. The
// Phase-1 form of this note — a loud warning about the main-thread copy and
// the DC_RESTORE_MAIN_THREAD acknowledgment env — died with the freeze it
// described.
function copyOffMainThreadNote() {
  return { copyOffMainThread: true };
}

// Append one chunk to the staged archive. The client sends chunks strictly in
// order and awaits each, so the server only ever appends at the current end —
// `offset` lets it verify that and, on a mismatch (a retried/lost chunk), tell
// the client exactly how many bytes it already has so the upload can resume
// instead of restarting from zero.
router.post('/upload', requireAdmin, express.raw({ type: () => true, limit: CHUNK_UPLOAD_LIMIT }), (req, res) => {
  let target;
  try {
    target = stagedPath(req.query.uploadId);
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.message });
  }
  const offset = Number(req.query.offset);
  if (!Number.isInteger(offset) || offset < 0) return res.status(400).json({ error: 'offset نامعتبر است.' });

  const chunk = req.body;
  if (!Buffer.isBuffer(chunk) || chunk.length === 0) return res.status(400).json({ error: 'محتوای بخش خالی است.' });

  let current = 0;
  try {
    current = fs.statSync(target).size;
  } catch {
    current = 0;
  }

  try {
    if (offset === 0) {
      // First chunk (or a full restart) — truncate any stale partial with this id.
      if (current + chunk.length > MAX_ARCHIVE_BYTES) return res.status(413).json({ error: 'فایل پشتیبان بیش از حد مجاز بزرگ است.' });
      fs.writeFileSync(target, chunk);
      return res.json({ received: chunk.length });
    }
    if (offset !== current) return res.status(409).json({ error: 'ترتیب بخش‌ها هم‌خوان نیست.', received: current });
    if (current + chunk.length > MAX_ARCHIVE_BYTES) return res.status(413).json({ error: 'فایل پشتیبان بیش از حد مجاز بزرگ است.' });
    fs.appendFileSync(target, chunk);
    res.json({ received: current + chunk.length });
  } catch (e) {
    console.error('backup chunk append failed:', e);
    res.status(500).json({ error: 'ذخیرهٔ بخش آپلود ناموفق بود.' });
  }
});

// Discard a staged upload (the admin cancelled, or the file was rejected).
router.post('/upload/abort', requireAdmin, async (req, res) => {
  try {
    await rmQuiet(stagedPath(req.body?.uploadId));
  } catch { /* invalid id — nothing to remove */ }
  res.json({ ok: true });
});

// --- preview: validate + summarize the staged upload, change nothing ---------
// Operates on the already-uploaded archive (by id); nothing is re-uploaded here.
// The whole read side — decrypt (when DCENC1), format detection, v1 parse or
// v2 extract + counting — runs in the staging worker; this handler only
// composes the response. On success the archive is intentionally KEPT (still
// encrypted on disk when it arrived encrypted) for the restore step to reuse.
router.post('/preview', requireAdmin, async (req, res) => {
  let archive;
  try {
    archive = stagedPath(req.body?.uploadId);
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.message });
  }
  if (!fs.existsSync(archive)) return res.status(400).json({ error: 'فایل آپلودشده یافت نشد؛ لطفاً دوباره تلاش کنید.' });

  // Route-minted temps (the export-worker cleanup contract): the plaintext
  // tar for this request only, plus the archive-db extract temps the worker
  // fills in. All are removed in the finally, whatever happens — even when
  // the worker is terminated by the timeout.
  const plain = tempPath('.dcbak');
  const dbGz = tempPath('.db.gz');
  const dbOut = tempPath('.db');

  try {
    const staged = await runRestoreWorker({ archive, plain, staging: null, wantFiles: false, requirePatients: false, dbGz, dbOut });
    // Counts come from the actual database in the archive (the worker opened
    // the extract with its own private connection), not from the manifest —
    // the preview is what the admin decides to overwrite the clinic on, so
    // it must not take the file's word for anything.
    res.json({ summary: { createdAt: staged.createdAt, ...staged.summary } });
  } catch (e) {
    // A malformed/corrupt archive is worthless — drop it so it can't be restored
    // by a later call and so it doesn't linger on disk. The status stays this
    // route's historical always-400; the message is the fixed Persian archive
    // error when there is one, and a generic one for worker-infrastructure
    // faults (timeout/boot), so no internal detail travels (S14).
    await rmQuiet(archive);
    res.status(400).json({ error: archiveClientMessage(e?.message) || 'فایل پشتیبان قابل خواندن نیست.' });
  } finally {
    await rmQuiet(plain);
    await rmQuiet(dbGz);
    await rmQuiet(dbOut);
  }
});

// --- restore: destructive — replace ALL current data with the backup ---------
// Reuses the archive already uploaded (and validated) by the preview step.
//
// Phase 2: the whole pipeline — decrypt, v1 parse / v2 extract + summarize +
// the patients sanity check, the live-db table copy, the upload swap — runs
// inside the worker (backupRestoreWorker.mjs → backupPipeline.js +
// backupRestoreApply.js). THIS handler only resolves the upload, brackets the
// run with the policy telemetry, and composes the response; zero clinic-sized
// work ever touches the main event loop.
router.post('/restore', requireAdmin, async (req, res) => {
  let archive;
  try {
    archive = stagedPath(req.body?.uploadId);
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.message });
  }
  if (!fs.existsSync(archive)) return res.status(400).json({ error: 'فایل آپلودشده یافت نشد؛ لطفاً دوباره تلاش کنید.' });

  // Files are unpacked to a staging area first (inside the worker). The
  // old code wiped both upload roots and THEN wrote — so a failure halfway
  // through destroyed the clinic's images with nothing to put back.
  const staging = tempPath('-staging');
  const plain = tempPath('.dcbak');
  const dbGz = tempPath('.db.gz');
  const snapshotPath = tempPath('.db');

  // S04 (Path B) telemetry: the restore response must state, explicitly,
  // that the clinical grant policy and the audit ledger were preserved —
  // so an old-archive restore can never silently change authorization.
  // S05 adds: discarded clinical grant rows from the archive, audit-merge
  // collision counts, and doctor-membership before/after (users.role is
  // point-in-time data — the response says when a restore changed it).
  // Captured before the worker starts: staging never touches live policy
  // state, so this brackets the mutation exactly as the old after-staging
  // capture did.
  const policyBefore = policyState();

  try {
    // Encrypted uploads are decrypted inside the worker (a missing/wrong
    // BACKUP_ENCRYPTION_KEY comes back as a 400-grade Persian error);
    // everything downstream consumes the plaintext exactly like an
    // unencrypted one. liveDbPath is what makes the worker apply the copy.
    const staged = await runRestoreWorker({
      archive, plain, staging, wantFiles: true, requirePatients: true, dbGz, dbOut: snapshotPath,
      liveDbPath: dbPath,
    });

    if (staged.format === 'v1') {
      logActivity(req, 'نسخهٔ پشتیبان (نسخهٔ قدیمی) را بازگرداند', 'restore');
      return res.json({ ok: true, summary: staged.summary, ...copyOffMainThreadNote() });
    }

    const merge = staged.merge;
    const policyAfter = policyState();

    logActivity(req, 'نسخهٔ پشتیبان را بازگرداند (سیاست مجوز بالینی و تاریخچهٔ ممیزی حفظ شد)', 'restore');
    res.json({
      ok: true,
      summary: staged.summary,
      policy: {
        clinicalGrantRowsPreserved: policyAfter.clinicalGrantRows,
        clinicalGrantRowsDiscarded: merge.clinicalGrantRowsDiscarded,
        auditEventsBefore: policyBefore.auditEvents,
        auditEventsAfter: policyAfter.auditEvents,
        auditMergeConflicts: merge.mergeConflicts,
        doctorRoleUsersBefore: policyBefore.doctorRoleUsers,
        doctorRoleUsersAfter: policyAfter.doctorRoleUsers,
      },
      ...copyOffMainThreadNote(),
    });
  } catch (e) {
    console.error('backup restore failed:', e);
    // The key/ciphertext errors must classify as client input problems (400),
    // not server faults — archiveClientMessage is the same fixed-vocabulary
    // filter the worker already applied, so an error keeps its class on both
    // sides of the thread boundary.
    const known = archiveClientMessage(e.message);
    res.status(known ? 400 : 500).json({ error: known || 'بازگردانی ناموفق بود؛ داده‌ها بدون تغییر ماندند.' });
  } finally {
    await rmQuiet(archive);
    await rmQuiet(staging);
    await rmQuiet(plain);
    await rmQuiet(dbGz);
    await rmQuiet(snapshotPath);
  }
});

// The table copy itself (restoreFromDb / restoreV1Tables) and swapUploads now
// live in backupRestoreApply.js and execute inside the restore worker on a
// private connection to the live database — see that file's header for the
// append-only / grant-preservation rules, unchanged since they were written.

// --- scheduled automatic backups: status ---------------------------------------
//
// One admin GET for what the in-process scheduler (modules/autobackup,
// booted from app.js) is configured to do and what it has already produced.
// Reads the FOLDER (the ledger — no table mirrors it; a row would only
// re-describe filenames the .dcbak files already carry and drift the first
// time someone copies the folder by hand), so lastRunAt is the newest file's
// mtime: it survives restarts, which an in-memory stamp never would.
// No PHI at this layer — names, sizes and times only.
router.get('/auto', requireAdmin, (req, res) => {
  const cfg = autoBackupConfig();
  const files = listAutoBackups();
  res.json({
    enabled: !cfg.disabled,
    hour: cfg.hour,
    keep: cfg.keep,
    lastRunAt: files.length ? files[0].at : null,
    files,
  });
});

// Exposed for the traversal/exploit regression tests (test/backup-traversal.test.js):
// the extraction path is the one place archive-controlled names reach the
// filesystem, so it must stay covered by an empirical exploit test.
export { extractV2 };

export default router;
