// Owner-run LOCAL admin recovery — one-shot, offline, no web surface.
//
// Purpose: the owner lost the admin credentials of the ACTIVE clinic database
// (the one the app reaches via DENTCLINIC_DATA_DIR, exactly like
// src/db/index.js resolves it: DB_PATH override, else <dataDir>/dentclinic.db).
// Run manually from the repo backend directory:
//
//   node scripts/admin-recovery.mjs            → inspection + plan only, NO writes
//   node scripts/admin-recovery.mjs --confirm  → performs the reset (interactive
//                                                y/N when a console is attached)
//
// Hard rules baked in:
//  - Never imported by the app, never executed at startup, exposes no HTTP
//    endpoint, creates no backdoor account, and changes no security policy
//    (SEC-002 flow stays as-is; this is the owner's local equivalent of
//    issueTempPassword + clearForcedReset with an owner-chosen secret).
//  - Touches EXACTLY ONE account — the single existing role='admin' row — and
//    nothing else: no medical data, roles, permissions, files, migrations, or
//    other users. Refuses (zero writes) if the admin is ambiguous or the
//    target username is already taken by someone else.
//  - The two literals below are the owner-mandated recovery values ("1"/"1"):
//    deliberately trivial, one-time, personal-and-local-only credentials. They
//    are the opposite of a secret — nothing sensitive is embedded in source;
//    the bcrypt hash is computed at runtime and written only to the DB.
//
// Structure: `runAdminRecovery` is the testable in-process core (returns a
// structured result, never exits); the CLI guard below is a thin wrapper that
// resolves the active database path, prints, and maps results to exit codes.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { dataDir } from '../src/utils/dataDir.js';

const RECOVERY_USERNAME = '1';
const RECOVERY_PASSWORD = '1';
const REQUIRED_COLUMNS = [
  'username',
  'password_hash',
  'role',
  'status',
  'token_version',
  'must_change_password',
  'temp_password_expires_at',
];

// Resolve the database exactly like src/db/index.js does, so recovery always
// targets the same file the running app would use.
export function activeDbPath() {
  return process.env.DB_PATH || path.join(dataDir, 'dentclinic.db');
}

export const RECOVERY_NOTICE = [
  'ورود:  نام کاربری = 1        رمز عبور = 1',
  'این «1 / 1» فقط برای استفادهٔ شخصی و محلیِ مالک است.',
  'بلافاصله پس از ورود، از بخش «تنظیمات» یک رمز عبور امن انتخاب کنید',
  'و نام کاربری را در صورت تمایل تغییر دهید؛ این ابزار دوباره اجرا نشود.',
  'مسیر کاملاً محلی: بدون endpoint وب، بدون حساب پشتی، بدون تغییر SEC-002.',
];

export async function runAdminRecovery({ dbPath, confirm = false, stdin = process.stdin } = {}) {
  const refuse = (reason, extra = {}) => ({ ok: false, changed: false, reason, ...extra });

  if (!fs.existsSync(dbPath)) {
    return refuse(`database file not found: ${dbPath} — the active DENTCLINIC_DATA_DIR database must exist before recovery.`);
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 8000');

    // --- inspection (read-only; no writes yet) --------------------------------
    const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (!hasUsers) return refuse(`no users table in ${dbPath} — is this really the clinic database?`);

    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    const missing = REQUIRED_COLUMNS.filter((c) => !columns.has(c));
    if (missing.length > 0) return refuse(`users table lacks required columns (${missing.join(', ')}) — schema too old for this recovery.`);

    const admins = db.prepare("SELECT id, name, username, status, token_version, must_change_password FROM users WHERE role = 'admin'").all();
    if (admins.length === 0) return refuse('no role=admin account exists in this database.');
    if (admins.length > 1) {
      return refuse(`${admins.length} admin accounts exist (${admins.map((a) => `#${a.id}:${a.username}`).join(', ')}) — target is ambiguous.`);
    }
    const admin = admins[0];

    const collision = db.prepare('SELECT id, username FROM users WHERE username = ? AND id != ?').get(RECOVERY_USERNAME, admin.id);
    if (collision) return refuse(`username "${RECOVERY_USERNAME}" already belongs to user #${collision.id} — refusing to create a duplicate.`);

    const openSessions = db.prepare('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL').get(admin.id).n;
    const plan = {
      dbPath,
      admin: {
        id: admin.id,
        name: admin.name,
        username: admin.username,
        status: admin.status,
        tokenVersion: admin.token_version,
        mustChangePassword: admin.must_change_password,
      },
      openRefreshTokens: openSessions,
      newUsername: RECOVERY_USERNAME,
    };

    // --- explicit confirmation -------------------------------------------------
    if (!confirm) return refuse('--confirm flag missing — dry-run only, nothing changed.', { dryRun: true, plan });
    if (stdin && stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin, output: process.stdout });
      const answer = await rl.question(`[admin-recovery] بازنشانی حساب #${admin.id} به username/password = "${RECOVERY_USERNAME}"؟ (y/N) `);
      rl.close();
      if (answer.trim().toLowerCase() !== 'y') return refuse('interactive confirmation not given.');
    }

    // --- one transaction, one account ------------------------------------------
    const now = Date.now();
    let applied;
    db.exec('BEGIN');
    try {
      const hash = bcrypt.hashSync(RECOVERY_PASSWORD, 10);
      const upd = db
        .prepare(
          `UPDATE users
           SET username = ?, password_hash = ?, status = 'active',
               must_change_password = 0, temp_password_expires_at = NULL,
               token_version = token_version + 1
           WHERE id = ? AND role = 'admin'`
        )
        .run(RECOVERY_USERNAME, hash, admin.id);
      if (upd.changes !== 1) throw new Error(`expected to update exactly 1 admin row, changed ${upd.changes}`);
      const rev = db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, admin.id);
      db.exec('COMMIT');
      applied = { updatedRows: upd.changes, revokedTokens: rev.changes };
    } catch (err) {
      db.exec('ROLLBACK');
      return refuse(`transaction failed and was rolled back: ${err.message}`);
    }

    // --- post-verify ------------------------------------------------------------
    const after = db.prepare('SELECT username, status, must_change_password, temp_password_expires_at, token_version, password_hash FROM users WHERE id = ?').get(admin.id);
    const hashOk = bcrypt.compareSync(RECOVERY_PASSWORD, after.password_hash);
    const stillOpen = db.prepare('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL').get(admin.id).n;
    if (after.username !== RECOVERY_USERNAME || !hashOk || after.status !== 'active' || after.must_change_password !== 0 || after.temp_password_expires_at !== null || stillOpen !== 0) {
      return refuse('post-recovery verification mismatch — inspect the database manually.');
    }

    return {
      ok: true,
      changed: true,
      adminId: admin.id,
      oldUsername: admin.username,
      applied,
      tokenVersionAfter: after.token_version,
      notice: RECOVERY_NOTICE,
    };
  } finally {
    db.close();
  }
}

// --- CLI guard ------------------------------------------------------------------
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dbPath = activeDbPath();
  const confirmed = process.argv.includes('--confirm');
  const result = await runAdminRecovery({ dbPath, confirm: confirmed });

  if (result.plan) {
    const p = result.plan;
    console.log('[admin-recovery] هدف / target database :', p.dbPath);
    console.log('[admin-recovery] حساب مدیر / admin account :', `#${p.admin.id} "${p.admin.name}" (username="${p.admin.username}", status=${p.admin.status}, token_version=${p.admin.tokenVersion}, must_change_password=${p.admin.mustChangePassword})`);
    console.log('[admin-recovery] نشست‌های باز / open refresh tokens:', p.openRefreshTokens);
    console.log('[admin-recovery] برنامه / plan:');
    console.log(`  - username → "${RECOVERY_USERNAME}"`);
    console.log(`  - password → "${RECOVERY_PASSWORD}" (bcrypt, cost 10)`);
    console.log('  - status → active, must_change_password → 0, temp_password_expires_at → NULL');
    console.log('  - token_version + 1  و  revoke همهٔ refresh-tokenهای همین کاربر');
    console.log('  - هیچ داده/نقش/مجوز/حساب دیگری تغییر نمی‌کند');
  }

  if (!result.ok) {
    console.error(`\n[admin-recovery] REFUSED — ${result.reason}`);
    console.error('[admin-recovery] هیچ تغییری داده نشد / nothing was changed.');
    process.exit(1);
  }

  console.log('\n[admin-recovery] ✔ بازنشانی انجام و راستی‌آمیزی شد (one transaction, one account):');
  console.log(`  - rows updated: ${result.applied.updatedRows} · refresh tokens revoked: ${result.applied.revokedTokens} · token_version → ${result.tokenVersionAfter}`);
  console.log('');
  console.log('┌─────────────────────────────────────────────────────────────────────┐');
  console.log(`│  ${result.notice[0].padEnd(69)}│`);
  console.log('└─────────────────────────────────────────────────────────────────────┘');
  for (const line of result.notice.slice(1)) console.log('⚠ ', line);
}
