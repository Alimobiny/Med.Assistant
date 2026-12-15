import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../utils/dataDir.js';
// Dependency-free constants (no cycle: this module is the one everything imports).
import { ROLE_LABELS_MARKER, DENTAL_ERA_ROLE_LABELS } from '../modules/clinic-profile/roleLabels.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, 'migrations');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// Exported so the backup export worker can open its own short-lived connection
// to the same file (a DatabaseSync handle cannot cross threads — see
// routes/backupExportWorker.mjs).
export const dbPath = process.env.DB_PATH || path.join(dataDir, 'dentclinic.db');
const db = new DatabaseSync(dbPath);

// Performance/robustness PRAGMAs. node:sqlite is synchronous, so every one of
// these buys latency back for EVERY user, not just the one making the request.
db.exec('PRAGMA journal_mode = WAL');
// WAL already guarantees crash-consistency; FULL (the default) additionally
// fsyncs on every single commit — that is a disk flush per tooth-chart click and
// per activity-log row. NORMAL only fsyncs at checkpoints. This is the standard,
// durable-under-WAL setting: a power cut can lose the last few commits but can
// never corrupt the database.
db.exec('PRAGMA synchronous = NORMAL');
// Without this, any concurrent writer throws SQLITE_BUSY instantly (surfacing as
// a 500). Wait for the lock instead.
db.exec('PRAGMA busy_timeout = 8000');
// Negative = KiB rather than pages. 64 MB holds the hot set (patients,
// transactions, treatment plans) in memory once the clinic's data grows.
db.exec('PRAGMA cache_size = -64000');
// Keep GROUP BY / ORDER BY spills off the disk.
db.exec('PRAGMA temp_store = MEMORY');
// Memory-mapped reads: 256 MB, avoids a read() syscall per page.
db.exec('PRAGMA mmap_size = 268435456');

function runMigrations() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
  const applied = new Set(db.prepare('SELECT name FROM _migrations').all().map((r) => r.name));

  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const insertApplied = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    // Each migration applies atomically: a failure mid-file rolls the whole
    // file back (including its _migrations row), so a crash can never leave a
    // half-applied schema that the next start would then skip as "done".
    db.exec('BEGIN');
    try {
      db.exec(sql);
      insertApplied.run(file);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
}

// Migrations run with foreign-key enforcement OFF (SQLite's default) so that
// table-rebuild migrations (e.g. dropping a CHECK constraint) are safe; runtime
// queries below then enforce foreign keys.
runMigrations();

// S04 (Path B): boot-time floor for the clinical capability policy — the exact
// statement of migration 029, kept idempotent. It only ADDS missing rows
// (doctor -> clinical:edit; every stored role without a clinical row -> an
// explicit 'none') and never modifies an existing row, so the owner's runtime
// grants always survive a restart. Running it here — at import time, before
// anything can serve a request — guarantees the minimal security policy is in
// place even for a database file swapped in by hand under a ledger that claims
// 029 is already applied.
export function assertClinicalGrantPolicy() {
  db.exec(`
    INSERT INTO role_permissions (role, module, access)
    SELECT DISTINCT role, 'clinical',
           CASE WHEN role = 'doctor' THEN 'edit' ELSE 'none' END
    FROM role_permissions
    WHERE true
    ON CONFLICT(role, module) DO NOTHING
  `);
}
assertClinicalGrantPolicy();

// Assistant floor (2026-11-05) — closes the gap the migration-policy pass
// found in docs/db/MIGRATION_POLICY.md: a restore of a pre-032 backup brings
// role_permissions from an archive that predates the assistant module, so the
// live assistant rows (the doctor's 'edit' floor AND any owner runtime grant
// the ledger recorded) are deleted with every other non-clinical module's
// rows — and nothing re-seeded them (the clinical floor above covers only
// clinical/clinical_override). This floor re-runs 032's exact idempotent
// seed at boot: it only ADDS missing rows (doctor -> 'edit', every other
// stored role -> 'none', fail-closed for admin exactly as 032 decided — an
// owner's lapsed runtime grant is re-made deliberately via the permission
// UI, never resurrected here) and never modifies an existing row, so a
// restart can never clobber live grants — same contract as the clinical
// floor above.
export function assertAssistantGrantPolicy() {
  db.exec(`
    INSERT INTO role_permissions (role, module, access)
    SELECT DISTINCT role, 'assistant',
           CASE WHEN role = 'doctor' THEN 'edit' ELSE 'none' END
    FROM role_permissions
    WHERE true
    ON CONFLICT(role, module) DO NOTHING
  `);
}
assertAssistantGrantPolicy();

// M17 clinic-profile floor — migration 052's role relabel for the case the
// migration-policy matrix names (§3, REPAIR row): a restore of a pre-052
// archive brings `roles` back from before the relabel, so the two dental-era
// default labels would return (the restore drops the marker below, see
// backupRestoreApply.js). Same condition as 052: only a label that is STILL
// the untouched dental default is relabelled — a label the owner changed is
// theirs and is never touched.
//
// ONE-SHOT, not every boot: the pass is recorded in clinic_settings. Run on
// every start it would also rewrite a label the owner later chose on purpose —
// a dental clinic that turned the profile back and renamed the role again saw
// it revert at the next start. A normal boot reads the marker and writes
// nothing; the change is announced when it does happen.
export function assertClinicProfileFloor() {
  if (db.prepare('SELECT 1 FROM clinic_settings WHERE name = ?').get(ROLE_LABELS_MARKER)) return;
  for (const [key, dentalDefault, label] of DENTAL_ERA_ROLE_LABELS) {
    const row = db.prepare('SELECT label FROM roles WHERE key = ?').get(key);
    if (!row || row.label !== dentalDefault) continue;
    db.prepare('UPDATE roles SET label = ? WHERE key = ?').run(label, key);
    console.log(`[M17 clinic-profile] role label «${key}»: «${dentalDefault}» → «${label}»`);
  }
  db.prepare('INSERT OR IGNORE INTO clinic_settings (name, value) VALUES (?, ?)').run(ROLE_LABELS_MARKER, 'done');
}
assertClinicProfileFloor();

// S05 (Path B): the ledger claims a migration ran — prove the schema object it
// owns actually exists. A database file swapped in by hand (or a tampered
// archive) can carry a `_migrations` row for 029/030/031 while the policy
// tables are gone; serving requests in that state would mean authorization and
// audit silently running on missing tables (the S04 floor only ever ADDS rows,
// so it cannot catch this). Fail closed at boot, naming the inconsistency.
const CRITICAL_TABLES = {
  '029_clinical_authorization.sql': 'role_permissions',
  '030_clinical_audit_events.sql': 'clinical_audit_events',
  '031_grant_audit_events.sql': 'grant_audit_events',
  // M1 assistant core (032): the LLM usage ledger is policy infrastructure —
  // a DB tampered to drop it must fail closed at boot, like the ledgers above.
  '032_assistant.sql': 'assistant_log',
};

export function verifyBootIntegrityOn(handle) {
  const applied = new Set(handle.prepare('SELECT name FROM _migrations').all().map((r) => r.name));
  const existing = new Set(
    handle.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  );
  const missing = [];
  for (const [migration, table] of Object.entries(CRITICAL_TABLES)) {
    if (applied.has(migration) && !existing.has(table)) missing.push(`${table} (${migration})`);
  }
  if (applied.has('029_clinical_authorization.sql') && existing.has('role_permissions')) {
    const cols = new Set(handle.prepare('PRAGMA table_info(role_permissions)').all().map((c) => c.name));
    if (!cols.has('module') || !cols.has('access')) missing.push('role_permissions (ستون‌های module/access)');
  }
  if (missing.length > 0) {
    throw new Error(
      `ناسازگاری امنیتی دیتابیس در startup: جدول/ستون‌های حیاتی سیاست وجود ندارند (${missing.join('، ')}). ` +
        'احتمالاً فایل دیتابیس با نسخه‌ای ناسازگار جایگزین شده است؛ برای رفع، از بکاپ معتبر روی کپی استفاده کنید. اجرا متوقف شد.'
    );
  }
}
export function verifyBootIntegrity() {
  verifyBootIntegrityOn(db);
}
verifyBootIntegrity();

// S05 (Path B): surface — never silently serve — unexpected elevated clinical
// grants at boot. `clinical_override` is never seeded for any role, and
// `clinical` only for doctor; every other elevated row is either the owner's
// deliberate runtime grant or the residue of a swapped/tampered database file.
// Without a grant-provenance ledger the two are indistinguishable, so boot
// logs each row loudly and continues (refusing to start would break legitimate
// restarts — hard-gating is an owner decision, documented in the S05 report).
export function clinicalGrantRowsOn(handle) {
  return handle
    .prepare(
      `SELECT role, module, access FROM role_permissions
       WHERE module IN ('clinical', 'clinical_override') AND access != 'none'
         AND NOT (module = 'clinical' AND role = 'doctor')`
    )
    .all();
}
export function clinicalGrantWarningsOn(handle) {
  return clinicalGrantRowsOn(handle).map((r) => `elevated clinical grant at boot: ${r.role} -> ${r.module}:${r.access}`);
}
export function clinicalGrantWarnings() {
  return clinicalGrantWarningsOn(db);
}
for (const w of clinicalGrantWarnings()) console.warn(`[S05 security] ${w}`);

// S09 (Wave A): the admin-facing detail view of the SAME warning rows — one
// entry per boot warning, labeled with the (d1) ledger cross-check: a grant
// the sanctioned permission_set path wrote leaves a matching grant_audit_events
// row as its latest event; a row inserted by hand (or by a swapped file) has
// none, or ends on a revoke. This only labels — detection and the count stay
// exactly clinicalGrantWarningsOn's (the S06 02 §d1 "unledgered elevated
// grant" recommendation). Honest limit: a forger who also fakes a consistent
// ledger chain passes as ledgered.
export function clinicalGrantWarningDetailsOn(handle) {
  const latestLedger = handle.prepare(
    `SELECT after_access FROM grant_audit_events
     WHERE event_type = 'permission_set' AND subject_role = ? AND module = ?
     ORDER BY id DESC LIMIT 1`
  );
  return clinicalGrantRowsOn(handle).map((r) => {
    const last = latestLedger.get(r.role, r.module);
    return { ...r, ledgered: last?.after_access === r.access };
  });
}
export function clinicalGrantWarningDetails() {
  return clinicalGrantWarningDetailsOn(db);
}

// S05 (Path B): health is more than an open SQLite handle — the migration
// ledger must be current and the policy tables present. Used by /api/health;
// throws the verify error on structural inconsistency.
export function bootIntegrityStatus() {
  verifyBootIntegrity();
  const expected = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).length;
  const applied = db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n;
  return { ok: applied >= expected, applied, expected, grantWarnings: clinicalGrantWarnings().length };
}

db.exec('PRAGMA foreign_keys = ON');

// Run `fn` as a single atomic unit: commit if it returns, roll back and re-throw
// if it throws. Use this to wrap any handler that issues more than one write
// (e.g. adjust stock + record a movement) so a mid-sequence failure can never
// leave inventory/financial data half-updated. node:sqlite is synchronous and
// Node is single-threaded, so these transactions never interleave.
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Clean shutdown (desktop stop path, server.js): checkpoint the WAL fully and
// close the handle so the -wal file cannot outlive the process at the multi-MB
// size it used to reach when the child was hard-killed. Idempotent on purpose:
// the shutdown triggers (stdin EOF and the parent-pid poll) may both fire.
let dbClosed = false;
export function closeDb() {
  if (dbClosed) return;
  dbClosed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* best effort — close() below is what releases the file */
  }
  db.close();
}

export default db;
