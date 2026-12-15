-- Widen role_permissions.access from {none,view,full} to {none,view,edit,full}
-- so write (create/update) and delete can be granted independently.
ALTER TABLE role_permissions RENAME TO role_permissions_old;

CREATE TABLE role_permissions (
  role TEXT NOT NULL,
  module TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'none' CHECK (access IN ('none','view','edit','full')),
  PRIMARY KEY (role, module)
);

INSERT INTO role_permissions (role, module, access)
  SELECT role, module, access FROM role_permissions_old;

DROP TABLE role_permissions_old;
