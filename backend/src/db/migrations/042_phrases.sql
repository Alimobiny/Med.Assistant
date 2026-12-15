-- 042: ADDITIVE — «عبارات پرکاربرد»: quick reusable text snippets (title ≤120,
-- body ≤2000) for clinical text fields, one personal set per users.id. Same
-- personal-workspace doctrine as 021: deliberately NO patient data / PHI and
-- NOT gated by clinic module permissions — every row belongs to exactly one
-- users.id and is only ever visible to that user (the router scopes all
-- queries by req.user.id; a foreign id answers 404).
--
-- Why a new table instead of reusing personal_templates (021): templates are a
-- versioned immutable two-table model (pointer + versions, tags/pin, 20KB
-- bodies) surfaced wholesale in the desk's «قالب‌های من» tab — a phrase kind
-- would need a kind column on BOTH tables (an ALTER migration anyway) plus
-- desk list filtering, and phrase edits would pile up meaningless version
-- history. A quick phrase is plain mutable CRUD, so it gets its own tiny
-- owner-scoped table.
--
-- Restore behavior with an older backup: the table is not in that backup, so
-- it is never a copy target — live phrase rows survive untouched (the
-- ADDITIVE row of the policy matrix).
CREATE TABLE IF NOT EXISTS phrases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_phrases_user ON phrases(user_id);
