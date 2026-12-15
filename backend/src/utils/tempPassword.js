// SEC-002: one-time temporary passwords — never stored or re-readable.
//
// Contract:
//  - issueTempPassword() generates a strong random secret, stores ONLY its
//    bcrypt hash in users.password_hash, flags the account must_change_password
//    with a 72h expiry, bumps token_version and revokes all sessions.
//  - The plaintext is returned ONCE to the caller (the admin UI toast) and is
//    never written to any column, log, backup-select, or export. After that
//    response, no API can recover it — a lost temp password means reset again.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import db from '../db/index.js';
import { revokeAllForUser } from './authTokens.js';

// 72h grace: long enough for a shift handover, short enough that a forgotten
// temp password on a sticky note stops working on its own.
export const TEMP_PASSWORD_TTL_MS = 72 * 3600 * 1000;

// 12 bytes -> 24 hex chars. crypto.randomBytes (not Math.random) so the secret
// is unpredictable; hex avoids ambiguous unicode in Persian UIs.
export function generateTempPassword() {
  return crypto.randomBytes(12).toString('hex');
}

export function tempPasswordExpired(row) {
  if (!row || !row.must_change_password) return false;
  if (!row.temp_password_expires_at) return false;
  return Number(row.temp_password_expires_at) < Date.now();
}

// Shared issuer used by user-create, password-reset and staff-login creation.
// Returns { tempPassword } — the ONLY copy of the plaintext in the system.
export function issueTempPassword(userId) {
  const tempPassword = generateTempPassword();
  const passwordHash = bcrypt.hashSync(tempPassword, 10);
  db.prepare(
    `UPDATE users
     SET password_hash = ?, must_change_password = 1,
         temp_password_expires_at = ?, token_version = token_version + 1
     WHERE id = ?`
  ).run(passwordHash, Date.now() + TEMP_PASSWORD_TTL_MS, userId);
  revokeAllForUser(userId);
  return { tempPassword };
}

// Called on every successful change-password: clears the forced-reset flag so
// the account returns to normal standing.
export function clearForcedReset(userId) {
  db.prepare(
    'UPDATE users SET must_change_password = 0, temp_password_expires_at = NULL WHERE id = ?'
  ).run(userId);
}
