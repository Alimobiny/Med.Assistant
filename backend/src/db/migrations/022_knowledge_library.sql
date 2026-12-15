-- Phase-2 «کتابخانهٔ دانش» (Clinical Knowledge Library): each user's PERSONAL
-- library of clinical knowledge — notes, diagnostic charts, checklists,
-- algorithms and flowcharts — plus the scholarly sources they cite. Like the
-- Phase-1 desk this is NOT clinic data: no patient information lives here and
-- no clinic-module permission gates it. Every row belongs to exactly one
-- users.id and the router scopes all queries by req.user.id.
--
-- The item/version split mirrors personal_templates: knowledge_items carries
-- ownership and mutable status (pinned / archived) and which version is
-- current, while knowledge_item_versions holds the immutable content
-- snapshots (never updated in place, so editing never destroys history).
-- `content` is a JSON array of typed workflow sections (validated by the API
-- layer) stored as plain TEXT so future section kinds — e.g. real flowchart
-- nodes — can be added without a schema change; `type` distinguishes the
-- item's clinical form (note / chart / checklist / algorithm / flowchart).
--
-- Sources are a small personal reference library (book, article, guideline,
-- …). A version's citations are part of its snapshot via
-- knowledge_version_sources; the link does NOT cascade on the source side so
-- a referenced source can never be silently deleted out from under history
-- (the API refuses with 409 instead).
CREATE TABLE IF NOT EXISTS knowledge_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  current_version INTEGER NOT NULL DEFAULT 1,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_item_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES knowledge_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('note','chart','checklist','algorithm','flowchart')),
  category TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '',
  last_reviewed_at TEXT,
  change_note TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(item_id, version)
);

CREATE TABLE IF NOT EXISTS knowledge_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'other' CHECK(kind IN ('book','article','journal','guideline','website','other')),
  title TEXT NOT NULL,
  author_org TEXT NOT NULL DEFAULT '',
  year TEXT,
  link TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  edition TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT '',
  identifier TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_version_sources (
  version_id INTEGER NOT NULL REFERENCES knowledge_item_versions(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES knowledge_sources(id) ON DELETE RESTRICT,
  UNIQUE(version_id, source_id)
);

CREATE INDEX IF NOT EXISTS idx_knowledge_items_user ON knowledge_items(user_id, archived);
CREATE INDEX IF NOT EXISTS idx_knowledge_versions_item ON knowledge_item_versions(item_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_sources_user ON knowledge_sources(user_id);
