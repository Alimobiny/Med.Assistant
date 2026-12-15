CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL,
  module TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'none' CHECK (access IN ('none','view','full')),
  PRIMARY KEY (role, module)
);

ALTER TABLE staff ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
