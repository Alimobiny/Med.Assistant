import crypto from 'node:crypto';
import db from '../db/index.js';
import { JWT_SECRET } from './secret.js';
import { signJwt } from './jwt.js';

// The clinic keeps this open all day, so sessions are long and "sliding": every
// refresh (which the frontend does proactively while a tab is open, and lazily
// on any 401) rotates the refresh token with a fresh full lifetime. As long as
// the app is used at least once within AUTH_REFRESH_DAYS, staff never re-login.
// Security isn't weakened by the long access token: role/status/token_version
// are re-read from the DB on every request, so a deactivation or password reset
// still cuts access instantly.
const ACCESS_TTL_SEC = (Number(process.env.AUTH_ACCESS_MINUTES) || 30) * 60; // default 30 min
const REFRESH_TTL_MS = (Number(process.env.AUTH_REFRESH_DAYS) || 30) * 24 * 60 * 60 * 1000; // default 30 days
// Cookies must be non-secure on plain-http localhost or the browser drops them.
// Set COOKIE_SECURE=1 when serving over HTTPS.
const SECURE = process.env.COOKIE_SECURE === '1';
const httpBase = { httpOnly: true, sameSite: 'strict', secure: SECURE };

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function issueAccessToken(user) {
  return signJwt({ sub: user.id, role: user.role, tv: user.token_version }, JWT_SECRET, ACCESS_TTL_SEC);
}

function createRefreshToken(userId) {
  const token = crypto.randomBytes(48).toString('base64url');
  db.prepare('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    sha256(token),
    Date.now() + REFRESH_TTL_MS
  );
  return token;
}

export function findValidRefresh(token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(sha256(token));
  if (!row || row.revoked_at || row.expires_at < Date.now()) return null;
  return row;
}

export function revokeRefresh(token) {
  if (!token) return;
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(Date.now(), sha256(token));
}

export function revokeAllForUser(userId) {
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(Date.now(), userId);
}

// Issue a fresh access token + a rotated refresh token + a CSRF token.
export function setAuthCookies(res, user) {
  const access = issueAccessToken(user);
  const refresh = createRefreshToken(user.id);
  const csrf = crypto.randomBytes(24).toString('base64url');
  res.cookie('dc_at', access, { ...httpBase, path: '/', maxAge: ACCESS_TTL_SEC * 1000 });
  res.cookie('dc_rt', refresh, { ...httpBase, path: '/api/auth', maxAge: REFRESH_TTL_MS });
  // Readable by JS on purpose: the SPA echoes it back in the X-CSRF-Token header
  // (double-submit). SameSite=strict keeps cross-site pages from ever seeing it.
  res.cookie('dc_csrf', csrf, { httpOnly: false, sameSite: 'strict', secure: SECURE, path: '/', maxAge: REFRESH_TTL_MS });
}

export function clearAuthCookies(res) {
  res.clearCookie('dc_at', { path: '/' });
  res.clearCookie('dc_rt', { path: '/api/auth' });
  res.clearCookie('dc_csrf', { path: '/' });
}

export function pruneRefreshTokens() {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)').run(Date.now(), dayAgo);
}
