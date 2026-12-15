-- Reliable reminders for timed clinical actions (2026-10-16). The
-- workstation mission left the queues UI-only: nothing told the clinician a
-- task had come due unless they happened to have the board open. This
-- migration adds the persistence those reminders need — and NOTHING else: the
-- task/result rows themselves are untouched, so a notification can never be
-- mistaken for clinical state.
--
-- notification_events is a ledger, not a workflow: one row per (kind, item,
-- recipient, due occurrence) that has been judged notify-worthy. The UNIQUE
-- constraint IS the duplicate guard — the scheduler re-scans on every tick
-- and INSERT OR IGNOREs, so a refresh, a page change or a restart can never
-- re-notify the same occurrence.
--
--   kind:
--     task_due          — a follow-up task's due moment has arrived
--     task_due_soon     — the due moment approaches (only for users who set
--                         a lead window in their own notification settings;
--                         never on by default)
--     result_unreviewed — a lab/imaging result was recorded and no physician
--                         review exists yet (blueprint §2D)
--
--   due_key identifies the OCCASION, not the row: for tasks it is
--   `due_date + 'T' + due_time`, so a recurring task's spawned next
--   occurrence is a new occasion, and postponing a task creates a new one
--   while the old occasion's event is superseded (never re-fired).
--
--   status lifecycle — deliberately NOT task state:
--     pending    — judged due, waiting for the desktop agent to pick it up
--     delivered  — the OS showed the toast (agent confirmed)
--     failed     — the OS/agent could not show it (reason kept); the item is
--                 NOT silently swallowed: the in-app center surfaces it
--     superseded — the item changed (task edited/cancelled/completed, result
--                 reviewed) before delivery; nothing to tell anymore
--   seen_at is separate from all of the above: the user LOOKED at the item in
--   the in-app center. Seeing, dismissing, acknowledging and completing stay
--   distinct — closing a toast or opening the board never marks work done,
--   and completing work never depends on notifications.
--
-- user_notification_settings: the per-user «نزدیک سررسید» lead window in
-- minutes (null = off, the default). Lead-time reminding is opt-in per the
-- mission: no one gets pre-due pings unless they asked for them.

CREATE TABLE IF NOT EXISTS notification_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('task_due', 'task_due_soon', 'result_unreviewed')),
  ref_table TEXT NOT NULL CHECK (ref_table IN ('follow_up_tasks', 'lab_results')),
  ref_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  due_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'superseded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT,
  clicked_at TEXT,
  seen_at TEXT,
  failed_reason TEXT NOT NULL DEFAULT '',
  UNIQUE (kind, ref_table, ref_id, user_id, due_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_events_pending ON notification_events(status, kind);
CREATE INDEX IF NOT EXISTS idx_notification_events_user ON notification_events(user_id, status);

CREATE TABLE IF NOT EXISTS user_notification_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  due_soon_minutes INTEGER CHECK (due_soon_minutes IS NULL OR (due_soon_minutes >= 1 AND due_soon_minutes <= 43200)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
