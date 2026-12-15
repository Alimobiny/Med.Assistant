-- Turn roles into first-class, extensible "permission profiles" and enrich staff.

-- 1) Roles registry. `protected` roles (admin) cannot be renamed/deleted.
CREATE TABLE IF NOT EXISTS roles (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  protected INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO roles (key, label, protected, sort) VALUES
  ('admin', 'مدیر مطب', 1, 0),
  ('doctor', 'پزشک', 0, 10),
  ('hygienist', 'بهداشتکار', 0, 20),
  ('assistant', 'دستیار دندانپزشک', 0, 30),
  ('reception', 'پذیرش', 0, 40),
  ('accountant', 'حسابدار / مسئول مالی', 0, 50),
  ('inventory_manager', 'انباردار', 0, 60),
  ('office_manager', 'مدیر داخلی', 0, 70);

-- 2) Rebuild `users` to drop the CHECK that pinned role to the original four,
--    so users can be assigned to any (including custom) role. Runs with FK off.
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  level_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  color_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  avatar_path TEXT
);
INSERT INTO users_new (id, name, username, password_hash, role, level_label, status, color_id, created_at, avatar_path)
  SELECT id, name, username, password_hash, role, level_label, status, color_id, created_at, avatar_path FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

-- 3) Richer staff record.
ALTER TABLE staff ADD COLUMN national_id TEXT;
ALTER TABLE staff ADD COLUMN phone TEXT;
ALTER TABLE staff ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'تمام‌وقت';
ALTER TABLE staff ADD COLUMN hire_date TEXT;
ALTER TABLE staff ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE staff ADD COLUMN specialty TEXT;
