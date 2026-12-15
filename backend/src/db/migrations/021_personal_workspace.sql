-- Phase-1 «میز کار» (Clinical Desk): each user's PERSONAL workspace — a to-do
-- list and a library of reusable text templates (notes they type often). It
-- deliberately holds NO patient data / PHI and is NOT gated by clinic module
-- permissions: every row belongs to exactly one users.id and is only ever
-- visible to that user (the router scopes all queries by req.user.id).
--
-- Templates are versioned immutably: personal_templates carries ownership and
-- which version is current, while the content itself lives in
-- personal_template_versions (never updated in place, so editing a template
-- never destroys its history). Tags are stored as a comma-joined string and
-- split into an array by the API layer.
CREATE TABLE IF NOT EXISTS personal_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  notes TEXT,
  due_date TEXT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high')),
  done INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS personal_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  current_version INTEGER NOT NULL DEFAULT 1,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS personal_template_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES personal_templates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(template_id, version)
);

CREATE INDEX IF NOT EXISTS idx_personal_tasks_user_done ON personal_tasks(user_id, done);
CREATE INDEX IF NOT EXISTS idx_personal_templates_user ON personal_templates(user_id);
