-- Direct messages from the clinic admin to a staff member's login account
-- (reminders / follow-ups). read_at is set the moment the recipient opens their
-- notifications, which is what drives the Telegram-style "seen" double-tick.
CREATE TABLE IF NOT EXISTS staff_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_msg_to ON staff_messages(to_user_id);
CREATE INDEX IF NOT EXISTS idx_msg_from ON staff_messages(from_user_id);
CREATE INDEX IF NOT EXISTS idx_msg_staff ON staff_messages(staff_id);
