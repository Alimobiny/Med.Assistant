import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { getBackupKey } from '../../utils/backupCrypto.js';
import { dataDir } from '../../utils/dataDir.js';
import { dbPath } from '../../db/index.js';
import { tempPath, rmQuiet } from '../../routes/backupPipeline.js';

// Scheduled automatic ENCRYPTED backups — the notifier-scheduler pattern
// (modules/notifier/scheduler.js) applied to the existing backup pipeline.
// Runs INSIDE the backend process on an unref'd interval, so backups happen
// whether or not any page is open; app.js boots it with one import+init line.
//
// Every 15 minutes one cheap, pure check: is it the configured local hour
// (DC_AUTO_BACKUP_HOUR) AND does data/auto-backups hold no archive dated
// today? Only then does a run start — and a run re-reads the folder for the
// guard, so a restart between ticks can never double-backup a day.
//
// A run is the /api/backup/export pipeline verbatim, on a timer: temp paths
// minted like the route's (tempPath), the heavy half (VACUUM INTO → gzip →
// tar → DCENC1 encrypt) inside the SAME worker thread the export route uses
// (routes/backupExportWorker.mjs — its workerData contract is exactly ours),
// then the finished .dcbak is MOVED into data/auto-backups/ and every temp is
// rmQuiet'd (the export route's finally contract). Fail-closed like Backup-C:
// with no BACKUP_ENCRYPTION_KEY nothing runs at all (one console.warn per
// day, never a crash, never a plaintext archive).
//
// DC_AUTO_BACKUP_DISABLED=1 creates NO timer at all (the disabled-mode
// contract of the notifier scheduler); manual export/restore routes are
// untouched either way.
//
// The folder IS the ledger — no table mirrors it. A row would only re-describe
// filenames that the .dcbak files already carry (the files are the backup
// format itself, and the restore path consumes files, not rows), and it would
// drift the first time anyone copies a folder by hand. The admin status
// endpoint (GET /api/backup/auto) therefore reads the folder directly;
// `lastRunAt` is the newest file's mtime, which survives restarts — an
// in-memory stamp would not.
//
// Restore collision (documented choice, not wired): the freeze leaves the
// restore path untouched, so no module flag marks "restore in flight". The
// honest bound: a collision needs an admin restoring exactly inside the
// configured hour's 15-minute tick. If it happens anyway, the restore's live
// copy is ONE BEGIN IMMEDIATE transaction and VACUUM INTO reads a consistent
// WAL snapshot — so this side archives either the full pre-restore or the
// full post-restore database, never a half-copied one, or the busy_timeout
// fails the vacuum stage and the run retries the next day. The only mixed
// outcome is the uploads walk racing the post-commit file swap — the exact
// exposure a manual export during a restore already has today.
//
// Logging doctrine (S14 neighborliness): one line per run and one per failure,
// size/duration/stage names only — never patient data, paths beyond the
// folder name, or key material.

const CHECK_INTERVAL_MS = 15 * 60 * 1000;

const AUTO_BACKUP_DIR_NAME = 'auto-backups';
// dentclinic-YYYY-MM-DD-HHmm.dcbak — the date part doubles as the day key the
// once-per-day guard matches on; zero-padded, so plain lexicographic order of
// matching names IS chronological order (that is what rotation relies on).
const AUTO_NAME_RE = /^dentclinic-(\d{4}-\d{2}-\d{2})-\d{4}\.dcbak$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function autoBackupsDir() {
  return path.join(dataDir, AUTO_BACKUP_DIR_NAME);
}

export function isAutoBackupName(name) {
  return AUTO_NAME_RE.test(name);
}

// Local calendar day of `at` — the same wall-clock notion the notifier's
// scanOnce uses (clinic time, not UTC: a 3 AM backup is 3 AM where the
// clinic is, and the filename must agree with the guard).
export function dayKeyOf(at) {
  const d = at instanceof Date ? at : new Date(at);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function autoBackupFileName(at) {
  const d = at instanceof Date ? at : new Date(at);
  return `dentclinic-${dayKeyOf(d)}-${pad2(d.getHours())}${pad2(d.getMinutes())}.dcbak`;
}

// Resolve the three DC_AUTO_BACKUP_* envs per call (the notifier reads its
// env per start; per-call is the honest superset — tests flip envs safely and
// the status endpoint can never go stale against a config change). Reader
// truth: bool on exact '1', ints fall back to the defaults on anything the
// inventory's validator would also reject.
export function autoBackupConfig() {
  const hourRaw = Number(process.env.DC_AUTO_BACKUP_HOUR);
  const keepRaw = Number(process.env.DC_AUTO_BACKUP_KEEP);
  return {
    disabled: process.env.DC_AUTO_BACKUP_DISABLED === '1',
    hour: Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 3,
    keep: Number.isInteger(keepRaw) && keepRaw >= 1 && keepRaw <= 90 ? keepRaw : 7,
  };
}

// --- pure decision (exported for tests) ---------------------------------------
//
// Given the wall clock, the resolved config and the CURRENT folder listing,
// decide whether this tick owes the clinic a backup. Pure: no fs, no clock
// reading, no side effects — the timer wiring below only feeds it.
export function shouldRunAutoBackup({ now, hour, disabled, names }) {
  if (disabled) return false;
  const at = now instanceof Date ? now : new Date(now || Date.now());
  if (at.getHours() !== hour) return false;
  const today = dayKeyOf(at);
  return !names.some((n) => {
    const m = AUTO_NAME_RE.exec(n);
    return m !== null && m[1] === today;
  });
}

// --- rotation (pure plan + folder application) --------------------------------
//
// Pure half: of the names that are OURS (pattern-matched), keep the newest
// `keep` and delete the rest. Foreign names are never touched — the folder
// belongs to the operator too.
export function planRotation(names, keep) {
  const k = Number.isFinite(keep) ? Math.max(1, keep) : 1; // a keep <1 would eat today's backup
  const ours = names.filter(isAutoBackupName).sort(); // zero-padded ⇒ sorted = chronological
  const excess = ours.length > k ? ours.slice(0, ours.length - k) : [];
  return { kept: ours.slice(-k), deleted: excess };
}

export function pruneAutoBackups(dir, keep) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { kept: 0, deleted: 0 }; // no folder yet — nothing to rotate
  }
  const { kept, deleted } = planRotation(names, keep);
  for (const name of deleted) {
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      /* transiently held (Windows EPERM) — the next run prunes it again */
    }
  }
  return { kept: kept.length, deleted: deleted.length };
}

// Folder listing for the admin status endpoint: pattern-matched files only,
// newest first, names/sizes/mtimes only — no PHI exists at this layer.
export function listAutoBackups() {
  const dir = autoBackupsDir();
  try {
    return fs
      .readdirSync(dir)
      .filter(isAutoBackupName)
      .map((name) => {
        const st = fs.statSync(path.join(dir, name));
        return { name, bytes: st.size, at: st.mtime.toISOString() };
      })
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  } catch {
    return []; // folder not created yet — no backup has ever run
  }
}

// --- the export worker, on a timer --------------------------------------------
//
// The heavy pipeline runs in the SAME worker thread the export route uses
// (routes/backupExportWorker.mjs): its workerData contract is exactly the
// paths we mint, it reads BACKUP_ENCRYPTION_KEY from its inherited env (key
// material never crosses a postMessage), and the whole point of the worker
// split — main event loop never touches VACUUM/scrypt — applies at 3 AM just
// as it does mid-clinic-day. This wrapper mirrors the route's runExportWorker
// (timeout doctrine included); it lives here because the route's copy is
// deliberately private and the freeze adds nothing to routes/backup.js
// beyond the status endpoint.
function autoBackupWorkerTimeoutMs() {
  const raw = Number(process.env.DC_BACKUP_WORKER_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10 * 60 * 1000;
}

function runExportWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../../routes/backupExportWorker.mjs', import.meta.url), { workerData: payload });
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (e) => done(reject, e);
    const timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      fail(new Error('auto backup worker timed out'));
    }, autoBackupWorkerTimeoutMs());

    worker.on('message', (m) => {
      // m.ok carries the built archive's stamp/bytes; a failure crosses as a
      // SHORT stage name only (S14) — raw detail stays in the worker's stderr.
      if (m && m.ok) done(resolve, m);
      else fail(new Error(`auto backup worker failed (${m?.kind || 'unknown'})`));
    });
    worker.on('error', fail);
    worker.on('messageerror', fail);
    worker.on('exit', (code) => {
      if (!settled) {
        fail(new Error(code === 0 ? 'auto backup worker exited without reporting' : `auto backup worker exited with code ${code}`));
      }
    });
  });
}

// Single-flight: one run per process at a time. A 15-min tick can never
// legitimately overlap a multi-minute build, but a slow archive plus a
// time-jump (or a manual call from a future debug console) must not stack a
// second VACUUM on the first one's heels.
let running = false;
let lastKeyWarnDay = null; // missing-key warning fires once per LOCAL day

/**
 * One guarded run: due-check → key-check → worker pipeline → move → rotate.
 * Returns { ok: true, name, bytes, ms, kept, deleted } or
 * { ok: false, reason } with reason one of
 * 'disabled' | 'not-due' | 'no-key' | 'bad-key' | 'in-flight' | 'failed'.
 * Never throws — a timer tick must not, and tests call it directly.
 */
export async function runAutoBackupOnce({ now } = {}) {
  const cfg = autoBackupConfig();
  if (cfg.disabled) return { ok: false, reason: 'disabled' };

  const at = now instanceof Date ? now : new Date(now || Date.now());
  const dir = autoBackupsDir();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    /* first ever run — the folder does not exist yet */
  }

  if (!shouldRunAutoBackup({ now: at, hour: cfg.hour, disabled: cfg.disabled, names })) {
    return { ok: false, reason: 'not-due' };
  }

  // Fail-closed, Backup-C doctrine: no key → no archive at all. Missing and
  // malformed stay distinguishable; neither ever crashes the tick.
  let key;
  try {
    key = getBackupKey();
  } catch {
    console.error('[autobackup] BACKUP_ENCRYPTION_KEY is malformed — run skipped');
    return { ok: false, reason: 'bad-key' };
  }
  if (!key) {
    const day = dayKeyOf(at);
    if (lastKeyWarnDay !== day) {
      lastKeyWarnDay = day;
      console.warn('[autobackup] BACKUP_ENCRYPTION_KEY is not set — today’s scheduled backup is skipped');
    }
    return { ok: false, reason: 'no-key' };
  }

  if (running) return { ok: false, reason: 'in-flight' };
  running = true;

  // Minted like the export route's four — the caller (this module) owns the
  // finally cleanup below, whatever the worker does or fails to do.
  const vacPath = tempPath('.db');
  const gzPath = tempPath('.db.gz');
  const tarPath = tempPath('.dcbak');
  const encPath = tempPath('.dcbak.enc');
  const started = Date.now();

  try {
    const { bytes } = await runExportWorker({ dbPath, vacPath, gzPath, tarPath, encPath });

    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, autoBackupFileName(at));
    // Windows rename refuses an existing target. The once-per-day guard makes
    // a genuine same-name collision impossible; dropping a stale target (an
    // operator's old copy) is the honest fallback.
    await rmQuiet(dest);
    await fs.promises.rename(encPath, dest);

    const pruned = pruneAutoBackups(dir, cfg.keep);
    const ms = Date.now() - started;
    // Size/duration only — no PHI, no paths beyond the filename.
    console.log(`[autobackup] wrote ${autoBackupFileName(at)} — ${(bytes / 1048576).toFixed(1)} MiB in ${(ms / 1000).toFixed(1)}s, kept ${pruned.kept}`);
    return { ok: true, name: autoBackupFileName(at), bytes, ms, kept: pruned.kept, deleted: pruned.deleted };
  } catch (e) {
    // Short stage/errno text only; the worker already printed its own detail.
    console.error(`[autobackup] run failed: ${e?.message || e}`);
    return { ok: false, reason: 'failed' };
  } finally {
    running = false;
    // The export route's finally contract, verbatim: every minted temp goes
    // away even after a hard worker kill. The moved enc path is already gone;
    // rmQuiet(force) makes that a no-op.
    await rmQuiet(vacPath);
    await rmQuiet(gzPath);
    await rmQuiet(tarPath);
    await rmQuiet(encPath);
  }
}

// --- interval scheduler (notifier wiring pattern) ------------------------------
//
// At most ONE interval scheduler per process: a second start() returns the
// SAME handle instead of stacking a duplicate timer; stop() releases the slot.
// The timer is unref'd, so it never keeps the process alive on its own, and
// DC_AUTO_BACKUP_DISABLED=1 creates no timer at all.
let runningScheduler = null;

export function startAutoBackupScheduler(opts = {}) {
  if (process.env.DC_AUTO_BACKUP_DISABLED === '1') {
    return { started: false, stopped: true, stop() {} };
  }
  if (runningScheduler) return runningScheduler;
  const intervalMs = Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : CHECK_INTERVAL_MS;
  const nowFn = opts.now || (() => new Date());

  const tick = () => {
    // The guard chain (disabled/key/due/single-flight) lives inside the run;
    // this catch only makes sure a rejected promise can never kill the timer.
    Promise.resolve(runAutoBackupOnce({ now: nowFn() })).catch((err) => {
      console.error(`[autobackup] tick failed: ${err?.message || err}`);
    });
  };
  tick(); // boot check: an app opened DURING the backup hour starts immediately

  const timer = setInterval(tick, intervalMs);
  timer.unref();
  const handle = {
    started: true,
    stopped: false,
    intervalMs,
    stop() {
      clearInterval(timer);
      handle.stopped = true;
      if (runningScheduler === handle) runningScheduler = null;
    },
  };
  runningScheduler = handle;
  return handle;
}
