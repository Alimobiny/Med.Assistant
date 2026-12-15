import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// S03 migration/security QA harness (Agent D, wave 2c) — shared plumbing for
// the seven mandated migration scenarios (S1..S7), all executed on COPIES
// inside the sandbox temp dirs. This module NEVER imports anything from
// ../src/ at module load: the app's db singleton reads DB_PATH at import
// time, so any src import must happen after the caller has arranged the
// environment (same rule as helpers.js:26-31). Everything here operates on
// explicitly-passed file paths under os.tmpdir()/DENTCLINIC_DATA_DIR.
//
// What lives here:
//   * buildLegacyDb()      — a faithful PRE-S03 database (migrations 001..028
//                            executed with the runner's exact per-file
//                            transaction pattern, plus realistic stored
//                            grants/users a clinic would have today);
//   * snapshotGrants()     — the before/after evidence format (NO secrets:
//                            password_hash is never selected);
//   * diffGrants()/canOf() — grant diffing + an offline mirror of
//                            permissions.js can() semantics (absent row =
//                            deny), so parents can assert without importing
//                            the app;
//   * writeBootChild()/runBootChild() — a child process that boots ONLY
//                            src/db/index.js + src/db/seed.js (migration +
//                            boot seed, no HTTP listener) against a chosen
//                            DB_PATH, optionally with fs.readFileSync
//                            shadowed to append a failing statement to one
//                            migration file IN MEMORY ONLY (S5 fault
//                            injection — the repo file is never touched).

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const backendDir = path.join(__dirname, '..');
export const migrationsDir = path.join(backendDir, 'src', 'db', 'migrations');
// The repo's REAL production database — never opened, never written; the
// guard test only reasons about paths so it can prove it was never in play.
export const realDbPath = path.join(backendDir, 'data', 'dentclinic.db');

export function tmpRoot(prefix = 's03-mig-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function migrationFiles() {
  return fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
}

// Pre-S03 set: everything lexicographically before the S03 migrations.
export function legacyFiles() {
  return migrationFiles().filter((f) => f < '029_');
}

export function s03Files() {
  return migrationFiles().filter((f) => f >= '029_');
}

export function clinicalMigrationFile() {
  return s03Files().find((f) => f.startsWith('029_')) || null;
}

export function auditMigrationFile() {
  return s03Files().find((f) => f.startsWith('030_')) || null;
}

export function migrationSql(file) {
  return fs.readFileSync(path.join(migrationsDir, file), 'utf8');
}

// Replicates backend/src/db/index.js:33-56 runMigrations() for an explicit
// file list: same ledger table, same per-file BEGIN/INSERT-ledger/COMMIT with
// ROLLBACK on failure. Used to build legacy (001..028) databases the real
// runner will then "upgrade" by applying 029+030 on a later boot.
export function applyMigrationsManually(handle, files) {
  handle.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  for (const file of files) {
    const sql = migrationSql(file);
    handle.exec('BEGIN');
    try {
      handle.exec(sql);
      handle.prepare('INSERT INTO _migrations (name) VALUES (?)').run(file);
      handle.exec('COMMIT');
    } catch (err) {
      handle.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
}

// The DEFAULT_MATRIX as it was BEFORE S03 (wave-1 evidence, permissions.js
// pre-2a: identical to today's matrix minus doctor's `clinical` key). Encoded
// here — not read from src — because the legacy database must not contain any
// S03-shaped rows before the upgrade under test.
export const LEGACY_MATRIX = {
  admin: { dashboard: 'full', patients: 'full', appointments: 'full', finance: 'full', insurance: 'full', services: 'full', inventory: 'full', staff: 'full', users: 'full', reports: 'full' },
  doctor: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'view', insurance: 'view', services: 'view', inventory: 'view', staff: 'view', users: 'none', reports: 'view' },
  hygienist: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'none', insurance: 'none', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'view' },
  assistant: { dashboard: 'full', patients: 'view', appointments: 'view', finance: 'none', insurance: 'none', services: 'none', inventory: 'edit', staff: 'none', users: 'none', reports: 'none' },
  reception: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'edit', insurance: 'edit', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'view' },
  accountant: { dashboard: 'full', patients: 'view', appointments: 'view', finance: 'full', insurance: 'edit', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'full' },
  inventory_manager: { dashboard: 'full', patients: 'none', appointments: 'none', finance: 'none', insurance: 'none', services: 'view', inventory: 'full', staff: 'none', users: 'none', reports: 'view' },
  office_manager: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'edit', insurance: 'edit', services: 'edit', inventory: 'edit', staff: 'view', users: 'none', reports: 'view' },
};

export const BUILT_IN_ROLES = Object.keys(LEGACY_MATRIX);

// A custom role exactly as createRole() would have shaped it (permissions.js
// key format role_<8hex>) plus one runtime grant an admin could have made.
export const CUSTOM_ROLE_KEY = 'role_5e3a91c2';

// Build a realistic pre-S03 clinic database at `dbPath`:
//   * migrations 001..028 through the runner's own transaction pattern;
//   * users (so the child boot's seed.js neither creates a random-password
//     admin nor re-seeds any role — every built-in already has rows);
//   * stored grants = LEGACY_MATRIX for the 8 built-ins + drift an admin
//     could have made at runtime (reception patients raised to full) + the
//     custom role. `withoutDoctor: true` produces the S3 heterogeneous
//     variant: the doctor role and its grants/users are absent entirely.
export function buildLegacyDb(dbPath, { withoutDoctor = false } = {}) {
  const handle = new DatabaseSync(dbPath);
  handle.exec('PRAGMA journal_mode = WAL');
  handle.exec('PRAGMA busy_timeout = 8000');
  applyMigrationsManually(handle, legacyFiles());

  const mkUser = handle.prepare(
    "INSERT INTO users (name, username, password_hash, role, status) VALUES (?, ?, 'fixture-not-a-secret', ?, 'active')"
  );
  mkUser.run('ادمین قدیمی', 'legacy_admin', 'admin');
  if (!withoutDoctor) mkUser.run('پزشک قدیمی', 'legacy_doctor', 'doctor');
  mkUser.run('پذیرش قدیمی', 'legacy_reception', 'reception');
  mkUser.run('کاربر نقش سفارشی', 'legacy_custom', CUSTOM_ROLE_KEY);

  const upsert = handle.prepare(
    'INSERT INTO role_permissions (role, module, access) VALUES (?, ?, ?) ON CONFLICT(role, module) DO UPDATE SET access = excluded.access'
  );
  for (const [role, modules] of Object.entries(LEGACY_MATRIX)) {
    if (withoutDoctor && role === 'doctor') continue;
    for (const [module, access] of Object.entries(modules)) upsert.run(role, module, access);
  }
  // Runtime drift above the old defaults (proves the upgrade respects stored
  // grants, not DEFAULT_MATRIX):
  upsert.run('reception', 'patients', 'full');
  // Custom role: created via createRole (dashboard) + a patients:edit grant.
  handle.prepare('INSERT INTO roles (key, label, protected, sort) VALUES (?, ?, 0, 90)').run(CUSTOM_ROLE_KEY, 'منشی ویژهٔ آزمون S03');
  upsert.run(CUSTOM_ROLE_KEY, 'dashboard', 'full');
  upsert.run(CUSTOM_ROLE_KEY, 'patients', 'edit');
  if (withoutDoctor) {
    handle.prepare('DELETE FROM role_permissions WHERE role = ?').run('doctor');
    handle.prepare('DELETE FROM roles WHERE key = ?').run('doctor');
  }
  return handle;
}

// Checkpoint the WAL into the main file and close — the resulting .db is a
// complete, self-contained image (needed before copyFileSync/gzip of the file
// and before child processes boot it).
export function seal(handle) {
  handle.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  handle.close();
}

// --- evidence snapshots (no secrets: password_hash is never selected) ------
export function snapshotGrants(dbSource) {
  const own = typeof dbSource === 'string';
  const handle = own ? new DatabaseSync(dbSource) : dbSource;
  try {
    return {
      grants: handle.prepare('SELECT role, module, access FROM role_permissions ORDER BY role, module').all(),
      roles: handle.prepare('SELECT key, label, protected, sort FROM roles ORDER BY key').all(),
      users: handle.prepare('SELECT id, username, role, status FROM users ORDER BY id').all(),
      ledger: handle.prepare('SELECT name FROM _migrations ORDER BY name').all().map((r) => r.name),
    };
  } finally {
    if (own) handle.close();
  }
}

const RANK = { none: 0, view: 1, edit: 2, full: 3 };

// Offline mirror of permissions.js can() (permissions.js:127-131): an absent
// or unknown row is a denial — assertions use EFFECTIVE access, so row shape
// (absent vs explicit 'none') stays an implementation detail where it is one.
export function canOf(snapshot, role, module, level = 'view') {
  const row = snapshot.grants.find((g) => g.role === role && g.module === module);
  const access = row?.access;
  if (!access || !(access in RANK)) return false;
  return RANK[access] >= RANK[level];
}

export function accessOf(snapshot, role, module) {
  return snapshot.grants.find((g) => g.role === role && g.module === module)?.access;
}

export function diffGrants(before, after) {
  const key = (g) => `${g.role}\u0000${g.module}`;
  const a = new Map(before.grants.map((g) => [key(g), g.access]));
  const b = new Map(after.grants.map((g) => [key(g), g.access]));
  const added = [];
  const changed = [];
  const removed = [];
  for (const [k, v] of b) {
    if (!a.has(k)) added.push({ role: k.split('\u0000')[0], module: k.split('\u0000')[1], access: v });
  }
  for (const [k, v] of a) {
    if (!b.has(k)) removed.push({ role: k.split('\u0000')[0], module: k.split('\u0000')[1], access: v });
    else if (b.get(k) !== v) changed.push({ role: k.split('\u0000')[0], module: k.split('\u0000')[1], from: v, to: b.get(k) });
  }
  const byRoleModule = (x, y) => (x.role < y.role ? -1 : x.role > y.role ? 1 : x.module < y.module ? -1 : 1);
  added.sort(byRoleModule);
  changed.sort(byRoleModule);
  removed.sort(byRoleModule);
  return { added, changed, removed };
}

export function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// Replay a grants backup onto a database exactly the way the backup/restore
// path treats role_permissions (backup.js restoreFromDb: DELETE then INSERT —
// restoring the same data twice is identity, and rows absent from the backup,
// like every clinical row, are gone after it).
export function restoreGrantsBackup(handle, backup) {
  handle.exec('BEGIN');
  try {
    handle.exec('DELETE FROM role_permissions');
    const ins = handle.prepare('INSERT INTO role_permissions (role, module, access) VALUES (?, ?, ?)');
    for (const g of backup.grants) ins.run(g.role, g.module, g.access);
    handle.exec('COMMIT');
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
}

// "Forced re-execution" of a migration file's SQL against a database whose
// ledger already contains it — the S4 simulation of the runner re-running the
// same file (idempotency of the SQL itself, independent of the ledger skip).
export function applyMigrationSqlAgain(handle, file) {
  handle.exec('BEGIN');
  try {
    handle.exec(migrationSql(file));
    handle.exec('COMMIT');
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
}

// --- child boot --------------------------------------------------------------
//
// The child boots ONLY db/index.js (runs pending migrations) + seed.js (boot
// seeding) against DB_PATH from its env — the same order as src/server.js:1-2
// and helpers.boot (no HTTP listener). With `failPrefix` ('029_'/'030_'),
// fs.readFileSync is shadowed in the child's memory to append a failing
// statement to that one migration file — the repo file on disk is untouched.
// Exit codes: 0 = boot ok, 7 = migration failure (stderr carries the runner's
// `Migration <file> failed: ...` message).
export function writeBootChild(dir, { failPrefix = null } = {}) {
  const file = path.join(dir, failPrefix ? `child-fail-${failPrefix}.mjs` : 'child-boot.mjs');
  const src =
    "import fs from 'node:fs';\n" +
    "import path from 'node:path';\n" +
    "import { pathToFileURL } from 'node:url';\n" +
    `const backendDir = ${JSON.stringify(backendDir)};\n` +
    (failPrefix
      ? `const PREFIX = ${JSON.stringify(failPrefix)};\n` +
        'const orig = fs.readFileSync;\n' +
        'fs.readFileSync = function (p, ...rest) {\n' +
        '  const name = path.basename(String(p));\n' +
        "  if (name.startsWith(PREFIX)) return orig.call(fs, p, ...rest) + '\\nINSERT INTO __s03_fx_fail VALUES (1);\\n';\n" +
        '  return orig.call(fs, p, ...rest);\n' +
        '};\n'
      : '') +
    'let db = null;\n' +
    'try {\n' +
    "  ({ default: db } = await import(pathToFileURL(path.join(backendDir, 'src', 'db', 'index.js')).href));\n" +
    "  await import(pathToFileURL(path.join(backendDir, 'src', 'db', 'seed.js')).href);\n" +
    '  try { db.close(); } catch {}\n' +
    '  process.exit(0);\n' +
    '} catch (e) {\n' +
    '  try { db && db.close(); } catch {}\n' +
    "  process.stderr.write(String((e && e.message) || e) + '\\n');\n" +
    '  process.exit(7);\n' +
    '}\n';
  fs.writeFileSync(file, src);
  return file;
}

export function runBootChild(scriptPath, dbPath) {
  return spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, DB_PATH: dbPath }, // DENTCLINIC_DATA_DIR propagates the runner sandbox
    encoding: 'utf8',
  });
}
