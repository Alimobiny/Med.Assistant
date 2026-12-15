import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import db from '../db/index.js';
import { permissionsFor, roleLabel } from '../permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { setAuthCookies, clearAuthCookies, findValidRefresh, revokeRefresh, revokeAllForUser } from '../utils/authTokens.js';
import { clearForcedReset, tempPasswordExpired } from '../utils/tempPassword.js';
import { dataDir } from '../utils/dataDir.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const avatarsDir = path.join(dataDir, 'uploads', 'avatars');
fs.mkdirSync(avatarsDir, { recursive: true });

const ALLOWED_MIME = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME[file.mimetype]) return cb(new Error('فرمت تصویر باید PNG، JPEG یا WebP باشد.'));
    cb(null, true);
  },
});

const router = Router();

// --- brute-force throttle for login (in-memory) ---
// Two dimensions: per username (8 tries — protects one account from a targeted
// guess) and per client IP (40 tries — stops password spraying across many
// usernames, which the per-username limit alone never trips). Expired entries
// are swept on each attempt so unauthenticated requests can't grow the maps
// without bound.
const MAX_ATTEMPTS = 8;
const MAX_IP_ATTEMPTS = 40;
const WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map();
const ipAttempts = new Map();

function sweep(map) {
  const now = Date.now();
  for (const [k, e] of map) if (e.resetAt < now) map.delete(k);
}

function isRateLimited(key, ip) {
  sweep(attempts);
  sweep(ipAttempts);
  const e = attempts.get(key);
  if (e && e.count >= MAX_ATTEMPTS) return true;
  const ie = ipAttempts.get(ip);
  return !!ie && ie.count >= MAX_IP_ATTEMPTS;
}

function bump(map, key, now) {
  const e = map.get(key);
  if (!e || e.resetAt < now) map.set(key, { count: 1, resetAt: now + WINDOW_MS });
  else e.count += 1;
}

function bumpAttempt(key, ip) {
  const now = Date.now();
  bump(attempts, key, now);
  bump(ipAttempts, ip, now);
}

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    roleLabel: roleLabel(row.role),
    levelLabel: row.level_label,
    status: row.status,
    colorId: row.color_id,
    avatarUrl: row.avatar_path ? `/uploads/avatars/${row.avatar_path}` : null,
    permissions: permissionsFor(row.role),
    // SEC-002: the frontend needs this to force a redirect to Settings before
    // any other work. It reveals only the flag — never the secret itself.
    mustChangePassword: !!row.must_change_password,
  };
}

router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'نام کاربری و رمز عبور الزامی است.' });
  const key = String(username).trim().toLowerCase();
  const ip = req.ip || 'unknown';
  if (isRateLimited(key, ip)) return res.status(429).json({ error: 'تلاش‌های ناموفق زیاد بود؛ چند دقیقه بعد دوباره تلاش کنید.' });

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
  if (!row || row.status !== 'active' || !bcrypt.compareSync(password, row.password_hash)) {
    bumpAttempt(key, ip);
    return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
  }
  // SEC-002: a temp secret past its TTL stops working even though the account
  // stays active — an admin must issue a fresh one.
  if (tempPasswordExpired(row)) {
    bumpAttempt(key, ip);
    return res.status(403).json({ error: 'رمز موقت منقضی شده است؛ از مدیر بخواهید رمز شما را بازنشانی کند.', tempExpired: true });
  }
  attempts.delete(key);
  setAuthCookies(res, row);
  db.prepare(`INSERT INTO activity_log (user_id, action, icon) VALUES (?, ?, 'login')`).run(row.id, `${row.name} وارد سیستم شد`);
  res.json({ user: publicUser(row) });
});

// Rotating refresh: validate the refresh cookie, revoke it, and issue a brand
// new access + refresh + csrf set. A reused/old token no longer validates.
router.post('/refresh', (req, res) => {
  const token = req.cookies?.dc_rt;
  const stored = findValidRefresh(token);
  if (!stored) {
    clearAuthCookies(res);
    return res.status(401).json({ error: 'نشست منقضی شده است.' });
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(stored.user_id);
  if (!row || row.status !== 'active') {
    revokeRefresh(token);
    clearAuthCookies(res);
    return res.status(401).json({ error: 'نشست نامعتبر است.' });
  }
  // SEC-002: do not silently extend a session whose temp secret has expired —
  // force a fresh admin reset instead.
  if (tempPasswordExpired(row)) {
    revokeRefresh(token);
    clearAuthCookies(res);
    return res.status(403).json({ error: 'رمز موقت منقضی شده است؛ از مدیر بخواهید رمز شما را بازنشانی کند.', tempExpired: true });
  }
  revokeRefresh(token);
  setAuthCookies(res, row);
  res.json({ user: publicUser(row) });
});

router.post('/logout', (req, res) => {
  revokeRefresh(req.cookies?.dc_rt);
  clearAuthCookies(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!row) return res.status(401).json({ error: 'ورود انجام نشده است.' });
  res.json({ user: publicUser(row) });
});

router.put('/profile', requireAuth, (req, res) => {
  const { name } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'نام الزامی است.' });
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name.trim(), req.user.id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(row) });
});

router.put('/username', requireAuth, (req, res) => {
  const trimmed = String(req.body?.username || '').trim();
  if (!trimmed) return res.status(400).json({ error: 'نام کاربری الزامی است.' });
  if (trimmed.length < 3) return res.status(400).json({ error: 'نام کاربری باید حداقل ۳ کاراکتر باشد.' });
  if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return res.status(400).json({ error: 'نام کاربری فقط می‌تواند شامل حروف انگلیسی، عدد، نقطه، خط تیره و زیرخط باشد.' });
  }
  if (db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(trimmed, req.user.id)) {
    return res.status(409).json({ error: 'این نام کاربری قبلاً استفاده شده است.' });
  }
  // The username is not part of the JWT (which carries only id/role/token
  // version), so changing it does not invalidate the current session.
  db.prepare('UPDATE users SET username = ? WHERE id = ?').run(trimmed, req.user.id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(row) });
});

router.post('/avatar', requireAuth, (req, res) => {
  upload.single('avatar')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'تصویری ارسال نشده است.' });

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const ext = ALLOWED_MIME[req.file.mimetype];
    const filename = `${row.id}-${crypto.randomBytes(6).toString('hex')}${ext}`;

    if (row.avatar_path) {
      fs.rm(path.join(avatarsDir, row.avatar_path), { force: true }, () => {});
    }

    fs.writeFileSync(path.join(avatarsDir, filename), req.file.buffer);
    db.prepare('UPDATE users SET avatar_path = ? WHERE id = ?').run(filename, row.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
    res.json({ user: publicUser(updated) });
  });
});

router.delete('/avatar', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (row.avatar_path) {
    fs.rm(path.join(avatarsDir, row.avatar_path), { force: true }, () => {});
    db.prepare('UPDATE users SET avatar_path = NULL WHERE id = ?').run(row.id);
  }
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  res.json({ user: publicUser(updated) });
});

router.post('/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'رمز عبور جدید باید حداقل ۶ کاراکتر باشد.' });
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!row || !bcrypt.compareSync(currentPassword || '', row.password_hash)) {
    return res.status(401).json({ error: 'رمز عبور فعلی اشتباه است.' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  // Bump token_version + revoke refresh tokens → every other active session is
  // logged out immediately. Re-issue cookies so the current session continues.
  // SEC-002: the user has now chosen their own secret → leave forced-reset
  // state (must_change_password / expiry) instead of clearing a plaintext copy.
  db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(hash, row.id);
  clearForcedReset(row.id);
  revokeAllForUser(row.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  setAuthCookies(res, updated);
  res.json({ ok: true });
});

export default router;
