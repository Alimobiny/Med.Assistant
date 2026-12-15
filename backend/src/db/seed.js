import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from './index.js';
import { DEFAULT_MATRIX } from '../permissions.js';
import { dataDir } from '../utils/dataDir.js';

// Same resolution as db/index.js, so the credential lands next to the database
// it belongs to (test sandbox included — the runner points both at one
// throwaway dir).
const dbFile = process.env.DB_PATH || path.join(dataDir, 'dentclinic.db');

const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

if (userCount === 0) {
  // SEC-01 (S14): the first-boot admin password comes from a CSPRNG (never
  // Math.random) and is NEVER written to stdout — docker logs and the desktop
  // shell's backend.log both persist stdout, which made the old print a
  // lasting copy of a live credential. Delivery is a one-time 0600 file next
  // to the database; the console output below only POINTS at the file and
  // never contains the secret itself.
  const firstPassword = crypto.randomBytes(12).toString('base64url'); // 16 url-safe chars
  const passwordHash = bcrypt.hashSync(firstPassword, 10);
  db.prepare(
    `INSERT INTO users (name, username, password_hash, role, level_label, status, color_id)
     VALUES (?, ?, ?, 'admin', 'دسترسی کامل به همه ماژول‌ها', 'active', 0)`
  ).run('مدیر مطب', 'admin', passwordHash);

  const credPath = path.join(path.dirname(dbFile), 'initial-admin-credential.txt');
  fs.writeFileSync(credPath, `${firstPassword}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(credPath, 0o600); // best effort — POSIX-accurate where supported
  } catch {
    /* Windows: mode on create is the best available; the file sits in the
       app's own data directory either way */
  }

  console.log('----------------------------------------------------------');
  console.log(' [SECURITY] یک حساب مدیر با رمز عبور تصادفی ساخته شد.');
  console.log(' رمز اولیهٔ مدیر در فایل initial-admin-credential.txt ذخیره شد؛ پس از ورود آن را حذف/تغییر دهید');
  console.log(` مسیر فایل: ${credPath}`);
  console.log('----------------------------------------------------------');
}

// Seed default permissions for any built-in role that doesn't have them yet.
// Runs idempotently each boot so newly added built-in roles get their defaults
// even on an already-populated database.
const insertPerm = db.prepare('INSERT OR IGNORE INTO role_permissions (role, module, access) VALUES (?, ?, ?)');
for (const [role, modules] of Object.entries(DEFAULT_MATRIX)) {
  const has = db.prepare('SELECT COUNT(*) AS n FROM role_permissions WHERE role = ?').get(role).n;
  if (has === 0) {
    for (const [module, access] of Object.entries(modules)) insertPerm.run(role, module, access);
  }
}
