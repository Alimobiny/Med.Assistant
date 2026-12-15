import db from '../db/index.js';
import { can } from '../permissions.js';
import { verifyJwt } from '../utils/jwt.js';
import { JWT_SECRET } from '../utils/secret.js';

// Resolve the caller from the access-token cookie. Beyond verifying the JWT we
// re-check the DB every request so that role changes, deactivation and password
// resets (token_version bump) take effect immediately — no stale access.
//
// SEC-002: also enforces the forced-reset state. A user flagged
// must_change_password (fresh temp password) may only use the self-service
// auth endpoints (me / change-password / logout) until they pick their own
// password; every other API (and /uploads) answers 428 so the UI can redirect
// them to Settings. An expired temp password answers 403 and must be reset by
// an admin — the account itself stays active, only the temp secret stops working.

// Endpoints a forced-reset user may still call (by original URL prefix).
const SELF_SERVICE_PREFIXES = [
  '/api/auth/me',
  '/api/auth/change-password',
  '/api/auth/logout',
  '/api/auth/refresh',
];

function isSelfService(req) {
  const url = req.originalUrl || req.url || '';
  return SELF_SERVICE_PREFIXES.some((p) => url.startsWith(p));
}

function enforceResetState(req, res, user) {
  if (!user) return true;
  if (user.tempExpired) {
    res.status(403).json({ error: 'رمز موقت منقضی شده است؛ از مدیر بخواهید رمز شما را بازنشانی کند.', tempExpired: true });
    return false;
  }
  if (user.mustChange && !isSelfService(req)) {
    res.status(428).json({ error: 'پیش از ادامه باید رمز عبور خود را تغییر دهید.', mustChangePassword: true });
    return false;
  }
  return true;
}
function authenticate(req) {
  const token = req.cookies?.dc_at;
  if (!token) return null;
  let payload;
  try {
    payload = verifyJwt(token, JWT_SECRET);
  } catch {
    return null;
  }
  const row = db.prepare('SELECT id, name, username, role, status, token_version, must_change_password, temp_password_expires_at FROM users WHERE id = ?').get(payload.sub);
  if (!row || row.status !== 'active') return null;
  if (row.token_version !== payload.tv) return null;
  const mustChange = !!row.must_change_password;
  const expired = mustChange && row.temp_password_expires_at != null && Number(row.temp_password_expires_at) < Date.now();
  return { id: row.id, name: row.name, username: row.username, role: row.role, mustChange, tempExpired: expired };
}

export function requireAuth(req, res, next) {
  const user = authenticate(req);
  if (!user) return res.status(401).json({ error: 'ورود انجام نشده است.' });
  if (!enforceResetState(req, res, user)) return;
  req.user = user;
  next();
}

export function requireModule(moduleName, level = 'view') {
  return (req, res, next) => {
    const user = authenticate(req);
    if (!user) return res.status(401).json({ error: 'ورود انجام نشده است.' });
    if (!enforceResetState(req, res, user)) return;
    if (!can(user.role, moduleName, level)) {
      return res.status(403).json({ error: 'دسترسی لازم برای این بخش را ندارید.' });
    }
    req.user = user;
    next();
  };
}
