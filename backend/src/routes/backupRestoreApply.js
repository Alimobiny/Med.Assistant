import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from '../utils/dataDir.js';
import { FILE_ROOTS, tableNames, columnsOf } from './backupPipeline.js';
import { ROLE_LABELS_MARKER } from '../modules/clinic-profile/roleLabels.js';

// Same formula as db/index.js (dbPath) but computed here so this module never
// imports db/index.js — it must stay importable inside a Worker thread without
// opening the main-thread singleton connection.
export const LOCAL_DB_PATH = process.env.DB_PATH || path.join(dataDir, 'dentclinic.db');

// The FINAL half of a restore (Phase 2): the live-database table copy and the
// upload swap, moved off the main event loop into the restore worker. Same
// doctrine as backupPipeline.js: NOTHING here may import db/index.js — it runs
// inside a Worker whose point is to never touch the main thread's singleton
// connection. Instead each apply opens its OWN private, short-lived
// DatabaseSync to the LIVE database file. WAL mode (set at boot, it is a file
// property) makes that safe: the app's singleton keeps serving readers the
// whole time, SQLite's single-writer rule serializes writers, and the
// busy_timeout below waits out an in-flight main-thread write instead of
// failing. This is the same cross-connection pattern the EXPORT worker already
// uses for its VACUUM INTO read — applied to writes.
//
// The copy rules are the ORIGINAL ones from routes/backup.js, moved verbatim:
//   * only tables present in BOTH the backup and the live schema, only their
//     shared columns — an older backup restores into a newer schema without
//     rolling back the migration state (`_migrations` never crosses);
//   * role_permissions: the running instance's clinical/clinical_override
//     grants are its own security decisions — never deleted, never replaced,
//     the archive's copies discarded and COUNTED;
//   * clinical_audit_events / activity_log / grant_audit_events /
//     assistant_log are append-only: live rows are never deleted, the backup's
//     rows merge in by id, collisions reported — a restore can never purge an
//     audit trail.
//
// Pre-existing failure window, unchanged by the move (documented, not fixed
// here): if the table copy commits but swapUploads then throws, the route
// answers its generic failure message while the DATABASE half did land. The
// staging-first ordering keeps the inverse (files but no records) impossible.

// node:sqlite binds null/number/bigint/string/Buffer. Booleans and any object
// that slipped into a TEXT column are coerced to a storable form. (v1 rows
// arrive from JSON.parse, so anything can be in there.)
function normalize(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

// A private connection to the LIVE database, ready for the restore copy: lock
// patience identical to the boot pragmas, FK enforcement off for the copy
// (rebuilding tables with interdependent rows), closed by the caller.
function openLive(dbPath) {
  const handle = new DatabaseSync(dbPath);
  handle.exec('PRAGMA busy_timeout = 8000');
  handle.exec('PRAGMA foreign_keys = OFF');
  return handle;
}

// Copy every table from the archived database into the live one, entirely
// inside SQLite: no rows ever pass through JavaScript, so a clinic with a
// million transactions restores in constant memory. Returns the merge
// telemetry the route reports (see the module header for the safety rules).
export function applyV2Restore({ dbPath, snapshotPath }) {
  const APPEND_ONLY = new Set(['clinical_audit_events', 'activity_log', 'grant_audit_events', 'assistant_log']);
  const snapshot = new DatabaseSync(snapshotPath);
  let backupTables;
  const backupCols = new Map();
  let clinicalGrantRowsDiscarded = 0;
  const mergeBefore = {};
  try {
    backupTables = tableNames(snapshot);
    for (const t of backupTables) backupCols.set(t, new Set(columnsOf(snapshot, t)));
    if (backupTables.includes('role_permissions') && backupCols.get('role_permissions').has('module')) {
      clinicalGrantRowsDiscarded = snapshot
        .prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE module IN ('clinical', 'clinical_override')")
        .get().n;
    }
    for (const t of APPEND_ONLY) {
      if (backupTables.includes(t)) mergeBefore[t] = snapshot.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
    }
  } finally {
    snapshot.close();
  }

  const live = openLive(dbPath);
  try {
    const liveTables = new Set(tableNames(live));
    const targets = backupTables.filter((t) => liveTables.has(t));
    const liveBefore = {};
    for (const t of APPEND_ONLY) {
      if (liveTables.has(t)) liveBefore[t] = live.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
    }

    // Both must happen outside a transaction: SQLite refuses ATTACH inside one
    // and silently ignores the foreign_keys pragma inside one. BEGIN IMMEDIATE
    // (not the singleton tx()'s deferred BEGIN) takes the write lock up front
    // so the copy can never fail half-way through on a lock upgrade.
    let attached = false;
    try {
      // Parameter-bound ATTACH: the snapshot path rides as a value, so a path
      // containing quote characters can never alter the SQL itself.
      live.prepare('ATTACH DATABASE ? AS bak').run(snapshotPath);
      attached = true;
      live.exec('BEGIN IMMEDIATE');
      try {
        // DELETE first, INSERT second — restoring the same file twice must
        // leave the clinic identical, never doubled. Append-only stores are
        // skipped: their live rows are never deleted.
        for (const t of targets) {
          if (APPEND_ONLY.has(t)) continue; // append-only: merged below
          if (t === 'role_permissions' && backupCols.get(t).has('module')) {
            live.exec(`DELETE FROM main."${t}" WHERE module NOT IN ('clinical', 'clinical_override')`);
          } else {
            live.exec(`DELETE FROM main."${t}"`);
          }
        }
        for (const t of targets) {
          const cols = columnsOf(live, t).filter((c) => backupCols.get(t).has(c));
          if (cols.length === 0) continue;
          const list = cols.map((c) => `"${c}"`).join(',');
          if (t === 'role_permissions' && backupCols.get(t).has('module')) {
            live.exec(`INSERT INTO main."${t}" (${list}) SELECT ${list} FROM bak."${t}" WHERE module NOT IN ('clinical', 'clinical_override')`);
          } else if (APPEND_ONLY.has(t)) {
            live.exec(`INSERT OR IGNORE INTO main."${t}" (${list}) SELECT ${list} FROM bak."${t}"`);
          } else {
            live.exec(`INSERT INTO main."${t}" (${list}) SELECT ${list} FROM bak."${t}"`);
          }
        }
        // M17: an archive from before migration 052 brings `roles` back with the
        // dental-era labels, while the live `clinic_settings` row that records
        // the relabel as done is not in the archive and survives untouched. Drop
        // the marker so the boot floor relabels the untouched defaults once
        // more — a label the owner made their own is still never touched.
        if (liveTables.has('clinic_settings') && !backupTables.includes('clinic_settings')) {
          live.prepare('DELETE FROM main.clinic_settings WHERE name = ?').run(ROLE_LABELS_MARKER);
        }
        live.exec('COMMIT');
      } catch (err) {
        try {
          live.exec('ROLLBACK');
        } catch { /* already rolled back by the failed statement */ }
        throw err;
      }
    } finally {
      // A failed DETACH is logged, never thrown, so it can neither skip the
      // cleanup nor mask the error already propagating from the copy (same
      // convention as rmQuiet). foreign_keys lives on THIS private connection
      // only — the singleton's enforcement was never touched.
      if (attached) {
        try {
          live.exec('DETACH DATABASE bak');
        } catch (e) {
          console.error('backup restore DETACH failed:', e);
        }
      }
    }

    // Collisions = rows the archive carried that a live row already owns
    // (live wins). Reported so an id clash is never a silent drop.
    const mergeConflicts = {};
    for (const t of Object.keys(mergeBefore)) {
      if (!liveTables.has(t)) continue;
      const after = live.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
      mergeConflicts[t] = Math.max(0, liveBefore[t] + mergeBefore[t] - after);
    }
    return { clinicalGrantRowsDiscarded, mergeConflicts };
  } finally {
    live.close();
  }
}

// The legacy (v1) row copy — the same rules as applyV2Restore (see the module
// header), applied to the tables object the staging half already parsed inside
// the worker. Row-by-row through JavaScript (v1 archives are pre-v2 JSON), so
// this half blocks ITS thread, never the main one.
export function applyV1Restore({ dbPath, backup }) {
  const live = openLive(dbPath);
  try {
    const realTables = new Set(tableNames(live));
    const targets = Object.keys(backup.tables).filter((t) => realTables.has(t));
    // S05 (Path C/B): v1 archives get the same append-only audit treatment —
    // activity_log and the grant ledger are merged, never purged by a restore.
    const APPEND_ONLY_V1 = new Set(['clinical_audit_events', 'activity_log', 'grant_audit_events', 'assistant_log']);

    live.exec('BEGIN IMMEDIATE');
    try {
      for (const t of targets) {
        // S04 (Path B), same rules as applyV2Restore: the clinical capability
        // rows and the audit ledger belong to the running instance, not the
        // archive — v1-era files get the identical protection.
        if (APPEND_ONLY_V1.has(t)) continue;
        if (t === 'role_permissions') {
          live.prepare(`DELETE FROM "${t}" WHERE module NOT IN ('clinical', 'clinical_override')`).run();
        } else {
          live.prepare(`DELETE FROM "${t}"`).run();
        }
      }
      for (const t of targets) {
        const rows = backup.tables[t];
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const cols = new Set(columnsOf(live, t));
        const keys = Object.keys(rows[0]).filter((k) => cols.has(k));
        if (keys.length === 0) continue;
        const verb = APPEND_ONLY_V1.has(t) ? 'INSERT OR IGNORE' : 'INSERT';
        const sql = `${verb} INTO "${t}" (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
        const stmt = live.prepare(sql);
        for (const row of rows) {
          if (t === 'role_permissions' && ['clinical', 'clinical_override'].includes(row.module)) continue;
          stmt.run(...keys.map((k) => normalize(row[k])));
        }
      }
      live.exec('COMMIT');
    } catch (err) {
      try {
        live.exec('ROLLBACK');
      } catch { /* already rolled back by the failed statement */ }
      throw err;
    }
  } finally {
    live.close();
  }
}

// Move the staged uploads over the live ones. Done only after the database
// transaction has committed, so a failure here can't leave the clinic with
// images but no records. Same-thread ordering with the copy is now structural:
// the worker calls this right after the apply commits.
//
// Crash-safe (T-1): atomic per directory — rename the live dir out of the way,
// rename the staged dir in, then best-effort remove the previous generation.
// Never deletes bytes before the replacement is in place, so a crash mid-swap
// always leaves either the old or the new generation intact on disk — never a
// half-wiped directory. The journal (captured before this swap) holds the
// previous generation for rollback if needed.
export function swapUploads(staging) {
  for (const [key, dir] of Object.entries(FILE_ROOTS)) {
    const from = path.join(staging, key);
    const prev = dir + '.prev-' + crypto.randomBytes(8).toString('hex');

    // 1) Move the live directory out of the way (rename, atomic on one volume).
    if (fs.existsSync(dir)) {
      fs.renameSync(dir, prev);
    }

    // 2) Move the staged directory into the live path.
    if (fs.existsSync(from)) {
      fs.renameSync(from, dir);
    } else {
      // Nothing staged for this root: the point-in-time contract means an
      // empty live directory (pre-M15 archive wipes patient-uploads, etc.).
      fs.mkdirSync(dir, { recursive: true });
    }

    // 3) Best-effort cleanup of the previous generation. If the process dies
    //    here, the previous generation survives at `prev` and the journal
    //    (captured before this swap) can restore it on next boot.
    try {
      fs.rmSync(prev, { recursive: true, force: true });
    } catch { /* held briefly — OS sweep or next boot's recovery handles it */ }
  }
}

// ============================================================================
// Crash-safe restore journal (T-1 remediation)
// ============================================================================
// Journal location: <dataDir>/restore-journal/
export const RESTORE_JOURNAL_ROOT = path.join(dataDir, 'restore-journal');
export const RESTORE_JOURNAL_FILE = path.join(RESTORE_JOURNAL_ROOT, 'restore-journal.json');

function writeJournal(obj) {
  fs.mkdirSync(RESTORE_JOURNAL_ROOT, { recursive: true });
  const tmp = path.join(RESTORE_JOURNAL_ROOT, '.journal-tmp-' + crypto.randomBytes(8).toString('hex') + '.json');
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, RESTORE_JOURNAL_FILE);
}

function readJournal() {
  try {
    return JSON.parse(fs.readFileSync(RESTORE_JOURNAL_FILE, 'utf8'));
  } catch {
    return null;
  }
}

// Snapshot the CURRENT live generation (DB + every upload root) into the
// journal. Must run BEFORE applyV2Restore touches the live DB and BEFORE
// swapUploads touches any upload root.
export function captureLiveGeneration() {
  fs.rmSync(RESTORE_JOURNAL_ROOT, { recursive: true, force: true });
  fs.mkdirSync(RESTORE_JOURNAL_ROOT, { recursive: true });

  const dbJournalDir = path.join(RESTORE_JOURNAL_ROOT, 'db');
  fs.mkdirSync(dbJournalDir, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const src = LOCAL_DB_PATH + suffix;
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dbJournalDir, path.basename(src)));
  }

  const uploadsJournalDir = path.join(RESTORE_JOURNAL_ROOT, 'uploads');
  fs.mkdirSync(uploadsJournalDir, { recursive: true });
  for (const [key, dir] of Object.entries(FILE_ROOTS)) {
    const keyDir = path.join(uploadsJournalDir, key);
    fs.mkdirSync(keyDir, { recursive: true });
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        const src = path.join(dir, name);
        try {
          if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(keyDir, name));
        } catch { /* raced with a writer — skip file */ }
      }
    }
  }

  writeJournal({
    restoreId: crypto.randomBytes(16).toString('hex'),
    startedAt: new Date().toISOString(),
    state: 'preserving',
    dbPath: LOCAL_DB_PATH,
    snapshotPath: null,
  });
  return true;
}

export function advanceJournal(state, extra = {}) {
  const j = readJournal();
  if (!j) return false;
  writeJournal({ ...j, state, ...extra });
  return true;
}

export function commitGeneration() {
  advanceJournal('committed', { committedAt: new Date().toISOString() });
}

export function failGeneration() {
  advanceJournal('failed', { failedAt: new Date().toISOString() });
}

// Roll back the journaled generation over the live paths. If closeDb is
// supplied it is called first so no connection holds the live DB file.
export function restorePreviousGeneration({ closeDb } = {}) {
  const journal = readJournal();
  if (!journal) return false;
  if (journal.state === 'committed' || journal.state === 'rolled-back') return false;

  if (closeDb) closeDb();

  const journalRoot = RESTORE_JOURNAL_ROOT;

  const dbJournalDir = path.join(journalRoot, 'db');
  if (fs.existsSync(dbJournalDir)) {
    for (const suffix of ['', '-wal', '-shm']) {
      const src = path.join(dbJournalDir, path.basename(LOCAL_DB_PATH) + suffix);
      const dst = LOCAL_DB_PATH + suffix;
      if (fs.existsSync(src)) fs.copyFileSync(src, dst);
      else {
        try { fs.rmSync(dst, { force: true }); } catch {}
      }
    }
  }

  const uploadsJournalDir = path.join(journalRoot, 'uploads');
  if (fs.existsSync(uploadsJournalDir)) {
    for (const [key, dir] of Object.entries(FILE_ROOTS)) {
      const keyJournalDir = path.join(uploadsJournalDir, key);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(keyJournalDir)) {
        for (const name of fs.readdirSync(keyJournalDir)) {
          fs.copyFileSync(path.join(keyJournalDir, name), path.join(dir, name));
        }
      }
    }
  }

  writeJournal({ ...journal, state: 'rolled-back', rolledBackAt: new Date().toISOString() });
  return true;
}

// Startup recovery: detect an incomplete restore and roll it back. Call once
// before the app opens the live database (before importing app.js which
// imports db/index.js). Returns true if a rollback was performed.
export function recoverIncompleteRestore({ closeDb } = {}) {
  return restorePreviousGeneration({ closeDb });
}

export function purgeJournal() {
  try { fs.rmSync(RESTORE_JOURNAL_ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
}
