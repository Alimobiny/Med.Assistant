#!/usr/bin/env node
// Migration soak harness — RULES.md backlog #6: «soak مهاجرت روی DB سینتتیک
// درشت (سقف زمان boot)». Answers ONE question with numbers: how long does
// upgrading a LARGE old-schema database take at boot, per migration — the
// measurement the schema-snapshot pipeline proposal depends on.
//
// Operator tool. Run manually from the repo backend directory:
//
//   node scripts/soak-migration.mjs --help
//   node scripts/soak-migration.mjs --scale small      (smoke, < ~20 s)
//   node scripts/soak-migration.mjs --scale default    (the real soak)
//   node scripts/soak-migration.mjs --scale large      (documented, slow)
//
// Hard rules baked in:
//  - STANDALONE: ships its own migration runner with the exact semantics of
//    runMigrations() in src/db/index.js (sorted filenames, per-file
//    BEGIN/COMMIT atomicity, the _migrations ledger, same connection PRAGMAs,
//    foreign keys OFF during migration — never imports src/db/index.js, which
//    would open/migrate the default-path database at import time).
//  - Never touches the real database: DB_PATH / DENTCLINIC_DATA_DIR are
//    ignored; every phase builds its own throwaway DB under os.tmpdir().
//  - Not part of `npm test` (no *.test.* name, never imported by app code);
//    `node --test` default discovery cannot pick it up.
//  - Writes/refreshes exactly one doc: docs/db/soak-migration-report.md
//    (prepending this run's row to the recorded-runs table).
//  - Exit code 0 = boot-migration budget met, 1 = budget exceeded (or
//    failure), 2 = usage error. CI can adopt the default-scale budget as-is.
//
// Phases (each timed separately):
//   [A] fresh empty DB #1 → ALL migrations            (fresh-install baseline)
//   [B] fresh empty DB #2 → migrations 001..boundary   (the "old version")
//   [C] bulk synthetic injection into DB #2 at that old-schema state
//   [D] REMAINING migrations (boundary+1..end) on the LOADED DB #2
//       ← this total IS the boot-migration time of an old large install
//   [E] integrity probes (PRAGMA foreign_key_check, ledger completeness,
//       034/038 post-conditions) — setup-verification, NOT part of the budget
//
// Injection notes (documented decisions):
//  - PRAGMA foreign_keys stays OFF during injection (it is OFF for the whole
//    harness, exactly like the production migration runner). The generated
//    rows still reference only ids that exist, so PRAGMA foreign_key_check
//    comes back clean — verified in phase E.
//  - Deterministic PRNG (mulberry32, --seed) so runs are reproducible.
//  - Rows are deliberately shaped to exercise the rebuild-heavy migrations:
//      * patients: every 20th patient REUSES an earlier patient's code, so
//        034's dedupe repair (patients_code_repair_034) has real duplicate
//        groups to renumber before the UNIQUE index;
//      * assistant_log: seeded with rows so 033's verbatim table rebuild
//        copies a realistic ledger;
//      * service_requests: ~70% titles that map through the local analyte
//        dictionary (modules/lab-followup/analytes.js match lists) + ~30%
//        composite/unmapped titles, so the table 038 indexes looks like a
//        real queue (038 itself backfills nothing — verified in phase E).
//  - No ANALYZE after injection: 017 already built sqlite_stat1 when the
//    tables were young, and the repair/index plans the soak times are
//    full-scan/index-build regardless of stale stats. A synthetic DB is also
//    less fragmented than a years-old clinic file — real-world times can be
//    somewhat higher; the 3x-median budget headroom covers that.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', 'src', 'db', 'migrations');
const reportPath = path.join(__dirname, '..', '..', 'docs', 'db', 'soak-migration-report.md');

// ---------------------------------------------------------------------------
// Boot budget — see docs/db/soak-migration-report.md for the full rationale.
// Calibrated 2026-11-04 on the dev machine (CPU-only): boot-upgrade phase
// (033..038) over three default-scale runs measured 1176 / 1174 / 1278 ms →
// median 1176 ms; budget = 3x median (3528) rounded up to 4000 ms. Enforced
// by exit code on EVERY scale (small passes with huge margin; large — 4x
// patients, where 034's quadratic repair alone takes ~16 s — is documented
// to exceed it; run large expecting exit 1 unless re-calibrated).
const BOOT_BUDGET_MS = 4000;
const BUDGET_RATIONALE =
  '3 × median(1176/1174/1278 ms over 3 default-scale runs, 2026-11-04, dev machine CPU-only) = 3528, rounded up to 4000';

// Boundary default: schema-032 is the last migration before the three the
// backlog names (033/034/038), so an install at 032 upgrading to head runs
// exactly them at boot.
const DEFAULT_BOUNDARY = 32;

const SCALES = {
  small: {
    doc: 'smoke — completes < ~20 s; proves the harness, no timing claims',
    patients: 300, encounters: 1200, serviceRequests: 4000,
    labResults: 10000, transactions: 5000, assistantLog: 800,
  },
  default: {
    doc: 'the real soak — calibrated 2026-11-04: the suggested backlog sizes (5k/30k/120k/300k + 100k service_requests, 20k assistant_log) already fit the time budget with huge margin; whole-run wall clock measured ~10 s (injection-dominated), far under the ~4 min ceiling — room to grow the preset as lab_results grows',
    patients: 5000, encounters: 30000, serviceRequests: 100000,
    labResults: 300000, transactions: 120000, assistantLog: 20000,
  },
  large: {
    doc: 'documents the sizing (4x default) — allowed to be slow; expect the 034 repair to dominate and the run to take minutes; likely exceeds the default-scale budget (exit 1 by design)',
    patients: 20000, encounters: 120000, serviceRequests: 400000,
    labResults: 1200000, transactions: 480000, assistantLog: 80000,
  },
};

class UsageError extends Error {}

// ---------------------------------------------------------------------------
// Migration runner — mirrors runMigrations() in src/db/index.js byte-for-byte
// in semantics (ledger DDL, sorted .sql files, skip-applied, per-file
// BEGIN/COMMIT with rollback + the same error message shape). `upTo` is the
// soak addition: apply only files whose leading number is <= upTo.
function runMigrations(db, upTo = Infinity) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))"
  );
  const applied = new Set(db.prepare('SELECT name FROM _migrations').all().map((r) => r.name));
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const insertApplied = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
  const timings = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const num = parseInt(file, 10);
    if (Number.isFinite(num) && num > upTo) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const t0 = process.hrtime.bigint();
    db.exec('BEGIN');
    try {
      db.exec(sql);
      insertApplied.run(file);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
    timings.push({ file, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
  }
  return timings;
}

// Same connection PRAGMAs src/db/index.js sets BEFORE runMigrations() — the
// harness must boot the temp DBs the way the app boots the real one, or the
// timings would measure a differently-tuned SQLite. FKs stay OFF (the
// production runner migrates before `PRAGMA foreign_keys = ON`).
function openTempDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 8000');
  db.exec('PRAGMA cache_size = -64000');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA mmap_size = 268435456');
  return db;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — reproducible runs from --seed.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const toFa = (n) => String(n).replace(/\d/g, (d) => FA_DIGITS[+d]);

// Date pools (shared, precomputed — no per-row Date formatting):
// spread over ~4 years of clinic history ending today.
function buildDatePools(rng) {
  const DAY = 86400000;
  const now = Date.now();
  const fmt = (ts) => new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
  const stamps = Array.from({ length: 512 }, () => fmt(now - Math.floor(rng() * 1500) * DAY - Math.floor(rng() * DAY)));
  const days = stamps.map((s) => s.slice(0, 10));
  return { stamps, days };
}

// Titles that map through the analyte dictionary (exact match-list members of
// modules/lab-followup/analytes.js) vs composite/unmapped ones (must stay
// analyte_key='' — 038 doctrine). Mixed on purpose, like a real queue.
const LAB_TITLES_MAPPED = [
  'قند خون ناشتا', 'FBS', 'Fasting Glucose', 'هموگلوبین A1c', 'HbA1c',
  'هموگلوبین', 'Hemoglobin', 'لکوسیت', 'WBC', 'پلاکت', 'PLT', 'هماتوکریت',
  'کراتینین', 'Creatinine', 'اوره', 'BUN', 'اسید اوریک', 'کلسترول', 'LDL',
  'HDL', 'تری‌گلیسیرید', 'Triglycerides', 'ALT', 'AST', 'فسفاتاز قلیایی',
  'بیلی‌روبین توتال', 'TSH',
];
const LAB_TITLES_UNMAPPED = ['CBC و CRP', 'کشت خون', 'آزمایش ویزیت الف', 'پانل کبدی کامل', 'میکروب‌شناسی ادرار'];

const CHIEF_COMPLAINTS = ['درد دندان', 'معاینه دوره‌ای', 'التهاب لثه', 'درخواست ترمیم', 'عصب‌کشی', 'جرم‌گیری', 'کنترل پس از جراحی'];
const TXN_DESCRIPTIONS = ['دریافت هزینهٔ ترمیم', 'قسط درمان', 'دریافت هزینهٔ عصب‌کشی', 'پرداخت بیمه', 'تسویهٔ حساب', 'دریافت هزینهٔ جرم‌گیری'];
const IMAGING_FINDINGS = ['بدون ضایعهٔ خاص', 'ضایعهٔ پیری‌آپیکال دندان ۳۶', 'تحلیل استخوان خفیف', 'پرکردگی مناسب'];
const NUMERIC_VALUES = ['92', '105', '11.2', '8.5', '135', '180', '5.6', '14.8', '250', '4.2', '78', '203'];
const JOBS = ['مهندس', 'معلم', 'خانه‌دار', 'کارمند', 'پزشک', 'آزاد', 'دانشجو', ''];
const NOTES = ['', '', '', '', 'بیمار دیابت دارد', 'حساسیت دارویی: پنی‌سیلین'];

// Batched multi-row INSERT: one transaction per table, fixed-shape multi-row
// statements — no per-row roundtrips. Rows are generated per batch (flat
// memory even at 1.2M rows).
function insertGenerated(db, table, columns, total, batchSize, rowFn) {
  if (total <= 0) return 0;
  const rowPh = `(${columns.map(() => '?').join(',')})`;
  const prefix = `INSERT INTO ${table} (${columns.join(',')}) VALUES `;
  db.exec('BEGIN');
  try {
    for (let start = 0; start < total; start += batchSize) {
      const n = Math.min(batchSize, total - start);
      const stmt = db.prepare(prefix + Array(n).fill(rowPh).join(','));
      const args = new Array(n * columns.length);
      let k = 0;
      for (let j = 0; j < n; j++) {
        const row = rowFn(start + j);
        for (let v of row) args[k++] = v;
      }
      stmt.run(...args);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function injectSynthetic(db, sizes, rng, log) {
  const { stamps, days } = buildDatePools(rng);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const day = () => days[Math.floor(rng() * days.length)];
  const stamp = () => stamps[Math.floor(rng() * stamps.length)];
  const existing = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  );
  const inserted = {};
  const skipNote = (t) => log(`  (skip ${t}: table absent at this boundary)`);

  // --- minimal supporting rows (FK targets) ---
  if (existing.has('users')) {
    const roles = ['admin', 'doctor', 'doctor', 'reception', 'assistant', 'doctor'];
    insertGenerated(db, 'users', ['name', 'username', 'password_hash', 'role', 'status'], roles.length, 64, (i) => [
      `کاربر سینتتیک ${toFa(i + 1)}`, `soak_user_${i + 1}`, 'not-a-real-hash', roles[i], 'active',
    ]);
    inserted.users = roles.length;
  }
  if (existing.has('insurers')) {
    const names = ['بیمه ایران', 'بیمه آسیا', 'بیمه دانا', 'بیمه پاسارگاد', 'بیمه سامان', 'بیمه تامین اجتماعی'];
    insertGenerated(db, 'insurers', ['name'], names.length, 64, (i) => [names[i]]);
    inserted.insurers = names.length;
  }
  if (existing.has('services')) {
    const services = ['معاینه و تشخیص', 'ترمیم کامپوزیت', 'ترمیم آمالگام', 'عصب‌کشی', 'جرم‌گیری', 'کشیدن دندان', 'روکش', 'ایمپلت', 'بلیچینگ', 'درمان لثه', 'گریدینگ', 'پرکردگی موقت'];
    insertGenerated(db, 'services', ['name', 'price'], services.length, 64, (i) => [services[i], 200000 + i * 150000]);
    inserted.services = services.length;
  }

  // --- patients (big table #1) — with deliberate duplicate chart codes so
  // 034's repair pass has real work: every 20th patient reuses the code of
  // the patient 7 rows before it (the "merge leftover" shape 034 documents).
  if (existing.has('patients')) {
    const n = sizes.patients;
    insertGenerated(db, 'patients',
      ['code', 'name', 'national_id', 'birth_date', 'sex', 'phone', 'address', 'job', 'insurer_id', 'referrer', 'note', 'created_at', 'updated_at'],
      n, 500, (i) => {
        const code = i >= 20 && i % 20 === 13 ? String(1001 + i - 7) : String(1001 + i);
        return [
          code,
          `بیمار سینتتیک ${toFa(i + 1)}`,
          rng() < 0.08 ? null : '00' + String(10000000 + Math.floor(rng() * 89999999)),
          `${1350 + Math.floor(rng() * 45)}-${String(1 + Math.floor(rng() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rng() * 28)).padStart(2, '0')}`,
          rng() < 0.5 ? 'زن' : 'مرد',
          '091' + String(10000000 + Math.floor(rng() * 89999999)),
          `تهران، خیابان سینتتیک ${toFa(1 + (i % 90))}، پلاک ${toFa(1 + (i % 120))}`,
          pick(JOBS),
          rng() < 0.1 ? null : 1 + Math.floor(rng() * 6),
          rng() < 0.6 ? '' : `معرف سینتتیک ${toFa(1 + (i % 40))}`,
          pick(NOTES),
          stamp(), stamp(),
        ];
      });
    inserted.patients = n;
  } else skipNote('patients');

  const P = sizes.patients;

  // --- encounters (big table #2) ---
  if (existing.has('encounters')) {
    const n = sizes.encounters;
    insertGenerated(db, 'encounters',
      ['patient_id', 'encounter_date', 'encounter_time', 'chief_complaint', 'clinical_note', 'assessment', 'plan', 'follow_up', 'doctor_id', 'status', 'created_by', 'created_at', 'updated_at'],
      n, 500, () => [
        1 + Math.floor(rng() * P), day(), `${String(8 + Math.floor(rng() * 10)).padStart(2, '0')}:30`,
        pick(CHIEF_COMPLAINTS), 'شرح حال سینتتیک برای تست soak مهاجرت', 'ارزیابی سینتتیک', 'برنامهٔ درمان سینتتیک',
        rng() < 0.4 ? 'پیگیری در ۳ ماه' : '', 2 + Math.floor(rng() * 3),
        rng() < 0.9 ? 'completed' : 'draft', 2, stamp(), stamp(),
      ]);
    inserted.encounters = n;
  } else skipNote('encounters');

  // --- service_requests + lab_results (the backlog's growth table) ---
  // Every request belongs to a real patient; 70% of titles map through the
  // analyte dictionary, 30% are composite/unmapped (the exact mix 038's
  // doctrine describes: mapped titles would group, unmapped keep grouping by
  // their own title — and 038 backfills NONE of them).
  if (existing.has('service_requests')) {
    const n = sizes.serviceRequests;
    const E = inserted.encounters || 0; // 0 => no valid encounter ids exist
    insertGenerated(db, 'service_requests',
      ['patient_id', 'encounter_id', 'category', 'title', 'note', 'status', 'ordered_date', 'expected_date', 'owner_id', 'created_by', 'created_at', 'updated_at'],
      n, 500, () => {
        const r = rng();
        const title = r < 0.7 ? pick(LAB_TITLES_MAPPED) : pick(LAB_TITLES_UNMAPPED);
        const cat = r < 0.85 ? 'lab' : r < 0.95 ? 'imaging' : 'other';
        const status = r < 0.55 ? 'closed' : r < 0.8 ? 'result_ready' : r < 0.9 ? 'pending_result' : 'ordered';
        return [
          1 + Math.floor(rng() * P), rng() < 0.6 || E === 0 ? null : 1 + Math.floor(rng() * E),
          cat, title, '', status, day(), day(), 2 + Math.floor(rng() * 3), 2, stamp(), stamp(),
        ];
      });
    inserted.service_requests = n;
  } else skipNote('service_requests');

  if (existing.has('lab_results')) {
    const n = sizes.labResults;
    const R = sizes.serviceRequests;
    const reviewActions = ['no_action', 'no_action', 'followup', 'repeat', 'action_needed', 'refer'];
    insertGenerated(db, 'lab_results',
      ['request_id', 'value_text', 'is_abnormal', 'source', 'received_at', 'reviewed_by', 'reviewed_at', 'review_action', 'review_note', 'followup_date', 'closed_at'],
      n, 400, () => {
        const cat = rng();
        const reviewed = cat < 0.6;
        return [
          1 + Math.floor(rng() * R),
          cat < 0.9 ? pick(NUMERIC_VALUES) : pick(IMAGING_FINDINGS),
          rng() < 0.07 ? 1 : 0,
          rng() < 0.9 ? 'external' : 'internal',
          stamp(),
          reviewed ? 2 + Math.floor(rng() * 3) : null,
          reviewed ? stamp() : null,
          reviewed ? pick(reviewActions) : null,
          '', reviewed && rng() < 0.2 ? day() : null, reviewed ? stamp() : null,
        ];
      });
    inserted.lab_results = n;
  } else skipNote('lab_results');

  // --- transactions (big table #3) ---
  if (existing.has('transactions')) {
    const n = sizes.transactions;
    insertGenerated(db, 'transactions',
      ['patient_id', 'description', 'method', 'amount', 'type', 'txn_date', 'created_at'],
      n, 500, () => [
        rng() < 0.05 ? null : 1 + Math.floor(rng() * P),
        pick(TXN_DESCRIPTIONS), rng() < 0.6 ? 'نقدی' : 'کارت',
        (50 + Math.floor(rng() * 795)) * 10000,
        rng() < 0.85 ? 'in' : 'out', day(), stamp(),
      ]);
    inserted.transactions = n;
  } else skipNote('transactions');

  // --- assistant_log: seeded so 033's verbatim rebuild copies a realistic
  // ledger (this is the table 033 actually rebuilds; lab_results only gets
  // ADD COLUMN there).
  if (existing.has('assistant_log')) {
    const n = sizes.assistantLog;
    const kinds = ['hp_draft', 'checklist_gaps', 'knowledge_ask'];
    insertGenerated(db, 'assistant_log',
      ['kind', 'user_id', 'patient_id', 'prompt_version', 'model', 'provider_host', 'status', 'error_kind', 'duration_ms', 'input_chars', 'output_chars', 'created_at'],
      n, 500, () => {
        const ok = rng() >= 0.05;
        return [
          kinds[Math.floor(rng() * 3)], 2 + Math.floor(rng() * 3),
          rng() < 0.05 ? null : 1 + Math.floor(rng() * P),
          'soak-v1', 'synthetic-model', 'soak.invalid',
          ok ? 'ok' : 'error', ok ? null : 'synthetic',
          100 + Math.floor(rng() * 7900), 500 + Math.floor(rng() * 7500), 200 + Math.floor(rng() * 3800), stamp(),
        ];
      });
    inserted.assistant_log = n;
  } else skipNote('assistant_log');

  return inserted;
}

// ---------------------------------------------------------------------------
function fmtMs(ms) {
  return ms >= 100 ? Math.round(ms).toString() : ms.toFixed(1);
}

function tablePrint(rows) {
  const header = ['migration', 'fresh(ms)', 'loaded(ms)'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(r));
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// ---------------------------------------------------------------------------
async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  if (cfg.help) {
    printHelp();
    return 0;
  }
  const sizes = SCALES[cfg.scale];
  const budgetMs = cfg.budgetMs ?? BOOT_BUDGET_MS;
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const boundaryFile = files.find((f) => parseInt(f, 10) === cfg.boundary);
  if (!boundaryFile) throw new UsageError(`--boundary ${cfg.boundary}: no migration file with that number`);
  const remaining = files.filter((f) => parseInt(f, 10) > cfg.boundary);
  if (remaining.length === 0) console.warn('[warn] boundary is the last migration — phase [D] will be empty.');

  console.log('DentClinic migration soak');
  console.log(`  migrations dir : ${migrationsDir} (${files.length} files)`);
  console.log(`  boundary       : ${boundaryFile}  (old schema = 001..${String(cfg.boundary).padStart(3, '0')}; boot upgrade runs ${remaining.length} files)`);
  console.log(`  scale          : ${cfg.scale} — ${SCALES[cfg.scale].doc}`);
  console.log(`  seed           : ${cfg.seed}`);
  console.log(`  budget         : ${budgetMs} ms  (${cfg.budgetMs != null ? 'overridden' : BUDGET_RATIONALE})`);
  console.log('');

  const rng = mulberry32(cfg.seed);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-soak-'));
  const notes = [];
  const log = (m) => notes.push(m);

  // [A] fresh-install baseline
  const dbAPath = path.join(tmpRoot, 'fresh.db');
  const dbA = openTempDb(dbAPath);
  const tA = process.hrtime.bigint();
  const freshTimings = runMigrations(dbA, Infinity);
  const freshTotalMs = Number(process.hrtime.bigint() - tA) / 1e6;
  dbA.close();
  console.log(`[A] fresh empty DB, all ${files.length} migrations ............ ${fmtMs(freshTotalMs)} ms`);
  if (freshTimings.length !== files.length) throw new Error(`fresh run applied ${freshTimings.length}/${files.length} migrations`);

  // [B] old-schema build
  const dbBPath = path.join(tmpRoot, 'loaded.db');
  const dbB = openTempDb(dbBPath);
  const tB = process.hrtime.bigint();
  const oldTimings = runMigrations(dbB, cfg.boundary);
  const oldTotalMs = Number(process.hrtime.bigint() - tB) / 1e6;
  console.log(`[B] old-schema build (001..${String(cfg.boundary).padStart(3, '0')}, empty) ... ${fmtMs(oldTotalMs)} ms (${oldTimings.length} files)`);

  // [C] synthetic injection at the old-schema state
  const tC = process.hrtime.bigint();
  const inserted = injectSynthetic(dbB, sizes, rng, log);
  const injectMs = Number(process.hrtime.bigint() - tC) / 1e6;
  const totalRows = Object.values(inserted).reduce((a, b) => a + b, 0);
  console.log(`[C] synthetic injection ................................ ${fmtMs(injectMs)} ms (${totalRows} rows)`);
  for (const [t, n] of Object.entries(inserted)) console.log(`      ${t.padEnd(18)} ${n}`);
  for (const n of notes) console.log(n);

  // [D] the boot upgrade on the LOADED DB — the number the whole harness exists for
  const tD = process.hrtime.bigint();
  const loadedTimings = runMigrations(dbB, Infinity);
  const loadedTotalMs = Number(process.hrtime.bigint() - tD) / 1e6;
  console.log(`[D] BOOT UPGRADE on loaded DB (${remaining.length} files) ........ ${fmtMs(loadedTotalMs)} ms`);
  const withinBudget = loadedTotalMs <= budgetMs;
  console.log(`      budget verdict: ${fmtMs(loadedTotalMs)} / ${budgetMs} ms → ${withinBudget ? 'PASS' : 'OVER BUDGET'}`);
  if (loadedTimings.length !== remaining.length) throw new Error(`loaded run applied ${loadedTimings.length}/${remaining.length} remaining migrations`);

  // [E] integrity probes (setup verification — not part of the budget)
  const tE = process.hrtime.bigint();
  const fkViolations = dbB.prepare('PRAGMA foreign_key_check').all().length;
  const dupGroups = dbB.prepare('SELECT COUNT(*) c FROM (SELECT code FROM patients GROUP BY code HAVING COUNT(*) > 1)').get().c;
  const repairedCodes = dbB.prepare("SELECT COUNT(*) c FROM patients WHERE code LIKE '%-%'").get().c;
  const analyteBackfilled = dbB.prepare("SELECT COUNT(*) c FROM service_requests WHERE analyte_key <> ''").get().c;
  const ledgerCount = dbB.prepare('SELECT COUNT(*) c FROM _migrations').get().c;
  const integrityMs = Number(process.hrtime.bigint() - tE) / 1e6;
  console.log(`[E] integrity probes ................................... ${fmtMs(integrityMs)} ms`);
  console.log(`      foreign_key_check violations: ${fkViolations} (expect 0)`);
  console.log(`      duplicate patient codes after 034: ${dupGroups} (expect 0); codes renumbered by the repair: ${repairedCodes}`);
  console.log(`      service_requests with non-'' analyte_key after 038: ${analyteBackfilled} (expect 0 — no backfill by doctrine)`);
  console.log(`      _migrations rows: ${ledgerCount}/${files.length}`);
  dbB.close();

  // Per-migration table: fresh (phase A) vs loaded (phase D). Files applied in
  // [B] have no loaded timing by definition — an old install already had them.
  const freshMap = new Map(freshTimings.map((t) => [t.file, t.ms]));
  const loadedMap = new Map(loadedTimings.map((t) => [t.file, t.ms]));
  const rows = files.map((f) => [f, freshMap.has(f) ? fmtMs(freshMap.get(f)) : '—', loadedMap.has(f) ? fmtMs(loadedMap.get(f)) : '—']);
  console.log('');
  console.log('per-migration (fresh = empty DB, loaded = synthetic old install):');
  tablePrint(rows);
  const dominant = loadedTimings.reduce((a, b) => (b.ms > a.ms ? b : a), { file: '—', ms: 0 });
  console.log('');
  console.log(`totals: fresh(all ${files.length}) = ${fmtMs(freshTotalMs)} ms | boot upgrade(${remaining.length} files) = ${fmtMs(loadedTotalMs)} ms | dominant on loaded: ${dominant.file} (${fmtMs(dominant.ms)} ms, ${(100 * dominant.ms / Math.max(loadedTotalMs, 0.001)).toFixed(0)}% of upgrade)`);

  const ok = fkViolations === 0 && dupGroups === 0 && ledgerCount === files.length;
  console.log('');
  console.log(`verdict: ${ok ? 'harness OK' : 'INTEGRITY PROBE FAILED'}; budget ${withinBudget ? 'PASS' : 'OVER'} → exit ${ok && withinBudget ? 0 : 1}`);

  if (cfg.writeReport) {
    const run = {
      date: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
      scale: cfg.scale, boundary: boundaryFile, inserted, totalFiles: files.length,
      injectMs: Math.round(injectMs), loadedTotalMs: Math.round(loadedTotalMs),
      freshTotalMs: Math.round(freshTotalMs), dominant: dominant.file, dominantMs: Math.round(dominant.ms),
      budgetMs, withinBudget,
      perFile: loadedTimings.map((t) => ({ file: t.file, ms: Math.round(t.ms) })),
    };
    const wrote = writeReport(run);
    console.log(`report refreshed: ${wrote}`);
  }

  if (cfg.keep) console.log(`temp dir kept: ${tmpRoot}`);
  else { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* OS sweep */ } }

  return ok && withinBudget ? 0 : 1;
}

function parseArgs(argv) {
  const cfg = { scale: 'default', boundary: DEFAULT_BOUNDARY, budgetMs: null, keep: false, writeReport: true, seed: 20261104, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--scale': {
        const v = argv[++i];
        if (!SCALES[v]) throw new UsageError(`--scale must be one of: ${Object.keys(SCALES).join(', ')}`);
        cfg.scale = v; break;
      }
      case '--boundary': {
        const v = parseInt(argv[++i], 10);
        if (!Number.isFinite(v) || v < 1) throw new UsageError('--boundary must be a migration number (e.g. 32)');
        cfg.boundary = v; break;
      }
      case '--budget-ms': {
        const v = parseInt(argv[++i], 10);
        if (!Number.isFinite(v) || v <= 0) throw new UsageError('--budget-ms must be a positive integer');
        cfg.budgetMs = v; break;
      }
      case '--seed': {
        const v = Number(argv[++i]);
        if (!Number.isFinite(v) || v < 0) throw new UsageError('--seed must be a non-negative number');
        cfg.seed = v >>> 0; break;
      }
      case '--keep': cfg.keep = true; break;
      case '--no-report': cfg.writeReport = false; break;
      case '--help': case '-h': cfg.help = true; break;
      default: throw new UsageError(`unknown argument: ${a} (see --help)`);
    }
  }
  return cfg;
}

function scaleLine(name) {
  const s = SCALES[name];
  return `patients=${s.patients} encounters=${s.encounters} service_requests=${s.serviceRequests} lab_results=${s.labResults} transactions=${s.transactions} assistant_log=${s.assistantLog}\n                       ${s.doc}`;
}

function printHelp() {
  console.log(`DentClinic migration soak harness (RULES.md backlog #6)

Measures how long upgrading a LARGE old-schema database takes at boot, per
migration — with its own runner that replicates src/db/index.js runMigrations
semantics (sorted files, per-file BEGIN/COMMIT, _migrations ledger, same
PRAGMAs, FKs OFF). Never touches the real database; all phases run on
throwaway temp DBs. Refreshes docs/db/soak-migration-report.md.

Usage:
  node scripts/soak-migration.mjs [options]

Options:
  --scale <name>       small | default | large            (default: default)
  --boundary <n>       old schema = migrations 001..n     (default: 32, so the
                       boot upgrade runs exactly 033..038 — the rebuild-heavy
                       files the backlog names)
  --budget-ms <ms>     override the boot budget for this run
  --seed <n>           PRNG seed for reproducible data    (default: 20261104)
  --keep               keep the temp DB dir for inspection
  --no-report          do not refresh docs/db/soak-migration-report.md
  --help               this text

Scales (rows injected at the OLD schema state):
  small    ${scaleLine('small')}
  default  ${scaleLine('default')}
  large    ${scaleLine('large')}

Boot budget: ${BOOT_BUDGET_MS} ms for the boot-upgrade phase at any scale
(${BUDGET_RATIONALE}). Exit code: 0 within budget, 1 over (or on failure),
2 usage error. NOT part of npm test — operator tool only.`);
}

// ---------------------------------------------------------------------------
// Report writer — regenerates docs/db/soak-migration-report.md: static prose
// (stable) + the recorded-runs table (newest run prepended, capped at 12).
const RUNS_START = '<!-- SOAK:RUNS:START -->';
const RUNS_END = '<!-- SOAK:RUNS:END -->';

function reportStatic() {
  return `# گزارش Soak مهاجرت — Med.App

ابزار: \`backend/scripts/soak-migration.mjs\` — اجرای بند ۶ بک‌لاگ RULES.md («soak مهاجرت روی DB سینتتیک درشت؛ سقف زمان boot») و مبنای عددیِ تخمین‌هایی که بند ۵ (کامنت زمان روی migrationهای بازسازنده) از آن‌ها می‌گیرد. این سند با هر اجرای ابزار رفرش می‌شود (جدول «اجراها» فقط اضافه می‌شود).

## ابزار چه می‌کند

پاسخ به یک پرسش، با عدد: **ارتقای یک دیتابیس بزرگِ اسکیمای قدیمی در boot چقدر طول می‌کشد، به تفکیک هر migration؟** — اندازه‌گیری‌ای که تصمیم «pipeline اسکیماسنپ‌شات» به آن وابسته است.

1. **Runner مستقل**: دقیقاً همان Semantics های \`runMigrations\` در \`src/db/index.js\` — فایل‌های \`.sql\` مرتب‌شده، تراکنش per-file با BEGIN/COMMIT و rollback در شکست، لجر \`_migrations\`، همان PRAGMAهای اتصال (WAL، synchronous=NORMAL، busy_timeout، cache_size، temp_store، mmap). هرگز \`src/db/index.js\` را import نمی‌کند (که در import-time روی مسیر پیش‌فرض مهاجرت می‌زند) و به DB_PATH/DENTCLINIC_DATA_DIR واقعی دست نمی‌زند؛ همهٔ فازها روی DB موقت در \`os.tmpdir()\`.
2. **مرز (boundary)**: ابتدا migrationهای \`001..boundary\` (پیش‌فرض \`032\`) اعمال می‌شود = «نسخهٔ قدیمی». سپس دادهٔ سینتتیک تزریق می‌شود، سپس بقیهٔ migrationها با زمان‌گیری per-file اجرا می‌شود — این مجموعه همان زمان boot ارتقاست.
3. **تزریق داده**: INSERTهای چندردیفی دسته‌ای داخل تراکنش (بدون رفت‌وبرگشت per-row)، با PRNG قطعی (seed پیش‌فرض 20261104). \`PRAGMA foreign_keys\` در کل ابزار خاموش است — همان‌طور که runner تولیدی (\`src/db/index.js\`) هم مهاجرت را پیش از فعال‌سازی FK اجرا می‌کند و همین حالت برای تزریق هم ساده‌تر است؛ با این حال ردیف‌ها فقط به idهای موجود ارجاع می‌دهند و \`PRAGMA foreign_key_check\` در پایان صفر نقض برمی‌گرداند. جدول‌ها: patients/encounters/service_requests/lab_results/transactions بزرگ؛ users/insurers/services حداقلی برای FK. نام‌های فارسی واقعی («بیمار سینتتیک ۱»). داده عامدانه شکل داده شده تا migrationهای بازسازنده را به کار بیندازد:
   - هر بیمار بیستمیم کد بیمارِ ۷ ردیف قبل را تکرار می‌کند → تعمیر dedupe مهاجرت 034 گروه تکراری واقعی دارد؛
   - \`assistant_log\` پر می‌شود تا rebuild verbatim مهاجرت 033 دفتری واقعی را کپی کند؛
   - ~۷۰٪ عنوان‌های service_requests عضو match-list واژه‌نامهٔ آنالیت (\`modules/lab-followup/analytes.js\`) و ~۳۰٪ مرکب/نامطابق‌اند («CBC و CRP»، «کشت خون») — ترکیبی که دکترین 038 توصیف می‌کند (038 هیچ backfillی نمی‌زند؛ پس از اجرا همهٔ analyte_keyها باید '' باشند).
4. **فازها**: [A] DB خالی → همهٔ migrationها (baseline نصب تازه)؛ [B] ساخت اسکیمای قدیمی؛ [C] تزریق؛ [D] ارتقای boot روی DB بارگذاری‌شده؛ [E] کاوش سلامت (foreign_key_check، کامل بودن لجر، پس‌شرط‌های 034/038) — خارج از بودجه.

## نحوهٔ اجرا

\`\`\`bash
node scripts/soak-migration.mjs --help
node scripts/soak-migration.mjs --scale small     # دود، زیر ~۲۰ ثانیه
node scripts/soak-migration.mjs --scale default   # soak واقعی
node scripts/soak-migration.mjs --scale large     # مستندسازی سایز، کُند
\`\`\`

گزینه‌ها: \`--boundary <n>\` (پیش‌فرض 32)، \`--budget-ms\`، \`--seed\`، \`--keep\`، \`--no-report\`. این ابزار ابزار اپراتور است و هرگز در \`npm test\` اجرا نمی‌شود.

## مقیاس‌ها و کالیبراسیون

| مقیاس | بیمار | ویزیت | درخواست | نتیجهٔ لب | تراکنش | assistant_log | یادداشت |
|---|---|---|---|---|---|---|---|
| small | 300 | 1,200 | 4,000 | 10,000 | 5,000 | 800 | دود؛ کل اجرا < ~۱ ثانیه (اندازه‌گیری‌شده: ~۰٫۶s) |
| default | 5,000 | 30,000 | 100,000 | 300,000 | 120,000 | 20,000 | soak واقعی؛ کالیبره 2026-11-04 روی ماشین توسعه (فقط CPU): کل اجرای اندازه‌گیری‌شده ~۱۰ ثانیه (عمدتاً تزریق ۵۷۵k ردیف) — خیلی زیر سقف ~۴ دقیقه |
| large | 20,000 | 120,000 | 400,000 | 1,200,000 | 480,000 | 80,000 | ۴× default؛ کُند؛ تعمیر 034 غالب می‌شود (مربع تعداد بیماران) و از بودجهٔ default بیرون می‌زند (exit 1 مستند) |

مبانی کالیبراسیون default: نقاط شروع پیشنهادی بک‌لاگ (۵k/۳۰k/۱۲۰k/۳۰۰k) دست‌نخورده نگه داشته شد چون کل اجرا فقط ~۱۰ ثانیه طول کشید — یعنی حاشیهٔ بزرگ برای بزرگ‌کردن preset آینده وجود دارد؛ lab_results نقطهٔ غالب رشد است (بند ۶ RULES.md) و service_requests = lab_results ÷ ۳ (میانگین ~۳ نتیجه به ازای هر درخواست) انتخاب شد تا ساختن ایندکس 038 روی صفِ واقعی‌اندازه اندازه‌گیری شود.

## سقف زمان boot (بودجه)

**${BOOT_BUDGET_MS} میلی‌ثانیه** برای فاز [D] (ارتقای migrationهای عقب‌مانده روی DB بارگذاری‌شده) در هر مقیاسی؛ نقض = exit code 1. مبنا: ${BUDGET_RATIONALE}. CI می‌تواند همین عدد را با \`--scale default\` اتخاذ کند؛ \`--budget-ms\` برای بازکالیبراسیون محلی است. حاشیهٔ ۳× عمداً محافظه‌کار است چون DB سینتتیک از فایل چندسالهٔ کلینیک کم‌قطعه‌تر است و ماشین هدف می‌تواند کندتر باشد.

## اجراهای ثبت‌شده

| تاریخ | مقیاس | مرز | ردیف‌های تزریقی | تزریق (ms) | boot ارتقا (ms) | fresh کامل (ms) | غالب | بودجه |
|---|---|---|---|---|---|---|---|---|
`;
}

function writeReport(run) {
  const newRow = `| ${run.date} | ${run.scale} | ${run.boundary.split('_')[0]} | ${Object.entries(run.inserted).map(([t, n]) => `${t}:${n}`).join('، ')} | ${run.injectMs} | **${run.loadedTotalMs}** | ${run.freshTotalMs} | ${run.dominant} (${run.dominantMs}ms) | ${run.withinBudget ? '✅ ' + run.budgetMs : '❌ ' + run.budgetMs} |`;
  let prevRows = [];
  if (fs.existsSync(reportPath)) {
    const old = fs.readFileSync(reportPath, 'utf8');
    const m = old.split(RUNS_START)[1]?.split(RUNS_END)[0];
    if (m) prevRows = m.split('\n').filter((l) => l.trim().startsWith('|'));
  }
  const rows = [newRow, ...prevRows].slice(0, 12); // newest first, cap 12
  const ratio = (run.loadedTotalMs / Math.max(run.freshTotalMs, 1)).toFixed(1);
  const body = reportStatic() + RUNS_START + '\n' + rows.join('\n') + '\n' + RUNS_END + `

## برای پیشنهاد «pipeline اسکیماسنپ‌شات» یعنی چه

مقایسهٔ «نصب تازه از snapshot» در برابر «migrate در boot» فقط بر پایهٔ همین دو عددِ همین ابزار (نه فراتر از آن‌ها):

- **نصب تازه (فاز A)**: کل ${run.totalFiles} migration روی DB خالی ≈ مقدار ستون «fresh کامل» در جدول بالا (${run.freshTotalMs}ms در آخرین اجرای ثبت‌شده).
- **ارتقای boot روی DB بزرگ قدیمی (فاز D)**: مقدار ستون «boot ارتقا» (${run.loadedTotalMs}ms در آخرین اجرای ثبت‌شده؛ آخرین اجرا: مقیاس ${run.scale}، غالب: ${run.dominant}).
- نسبت این دو در آخرین اجرا ≈ ${ratio} برابر است. جمع‌بندی در سایز مقیاس default بر پایهٔ کالیبراسیون سه‌بارهٔ 2026-11-04 (1176/1174/1278ms ارتقا در برابر ~60ms نصب تازه): نسبت بزرگ است (~۲۰×) اما اختلاف مطلق فقط حدود ۱ ثانیه است و غالباً یک migration مشخص آن را می‌بلعد (تعمیر 034 — وابسته به مربع تعداد بیماران، چون هنگام تعمیر هنوز ایندکسی روی patients.code نیست؛ یعنی با رشد بیماران این عدد درجه دوم رشد می‌کند و در مقیاس large غالب می‌شود). پس در سایزِ اندازه‌گیری‌شده، اگر انگیزهٔ snapshot فقط زمان boot باشد، صرفه‌جویی در حد ~۱ ثانیه است؛ ارزش snapshot باید از جای دیگری بیاید (مثلاً یکدستی نصب‌های تازه). برای حکم نهایی در سایزهای بزرگ‌تر، اجرای مقیاس large هم باید به جدول اضافه شود.
`;
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, body, 'utf8');
  return reportPath;
}

// ---------------------------------------------------------------------------
// Entry point (no top-level await: keeps `node --check` — which parses as
// CommonJS — green).
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    if (err instanceof UsageError) {
      console.error(`usage error: ${err.message}\n(see --help)`);
      process.exitCode = 2;
    } else {
      console.error(err?.stack || err);
      process.exitCode = 1;
    }
  }
);
