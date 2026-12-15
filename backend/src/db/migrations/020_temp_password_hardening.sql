-- SEC-002: eliminate plaintext temp_password; one-time display only.
-- Adds a forced-reset flag + expiry, backfills from legacy temp_password rows,
-- then drops the plaintext column so DB/backup/export can never leak it.
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN temp_password_expires_at INTEGER;

-- Legacy rows that still carry a visible temp password become "must change"
-- with a 72h grace window counted from migration time. password_hash is
-- untouched, so the current (hashed) temp password keeps working until changed.
UPDATE users
SET must_change_password = 1,
    temp_password_expires_at = (strftime('%s','now') * 1000 + 72 * 3600 * 1000)
WHERE temp_password IS NOT NULL;

-- Drop the plaintext column. SQLite >= 3.35 supports DROP COLUMN
-- (runtime here is 3.53.1, verified). If this ever runs on an older SQLite it
-- fails atomically inside the migration transaction and the admin sees a clear
-- "Migration 020..." error instead of a half-migrated schema.
ALTER TABLE users DROP COLUMN temp_password;
