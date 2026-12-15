-- Multi-patient clinical workstation (2026-10-16): one screen where a
-- clinician follows SEVERAL patients at once — per-patient attention counts,
-- a personal watchlist of «my» patients, and follow-up tasks that separate
-- EXECUTION (nurse/assistant performs and records) from REVIEW (the
-- physician's decision), carry an explicit assignee, an optional time-of-day
-- and an optional recurrence.
--
-- Additive only: every new column carries a default (or is nullable) so all
-- pre-migration rows stay valid, and every existing query keeps working.
--
-- follow_up_tasks extensions:
--   assigned_to     — the user responsible for EXECUTING the task (null = not
--                     assigned yet). Distinct from created_by (who wrote it).
--   done_by         — who recorded the execution (null until completed).
--   due_time        — 'HH:MM' time-of-day for the due moment, next to the
--                     existing due_date. Tasks are no longer bound to a
--                     morning round or any fixed shift.
--   repeat_minutes  — recurrence interval in minutes (null = one-off). The
--                     next occurrence is spawned ONLY at completion time
--                     (due = completion + interval): exactly one new row per
--                     completion, never a bulk generation of future rows and
--                     never a backfill of missed occurrences.
--   review_required — 1 when the physician's review/decision is a separate
--                     required step (e.g. nurse records the measurement,
--                     doctor reads it and decides).
--   review_status   — 'pending' while the review is outstanding, 'done' once
--                     the physician recorded the decision. Null whenever
--                     review_required = 0: execution alone completes the task.
--   reviewed_by / reviewed_at / review_note — the decision audit trail.
--
-- patients.location — free-text bed/room label (e.g. «ICU — تخت ۳»). Purely
--   informational; shown only when set, never inferred.
--
-- patient_watchlist — which patients each user follows on their workstation
--   board. Users also appear on the board implicitly when tasks are assigned
--   to them or unreviewed results sit on requests they own; the watchlist is
--   the explicit, user-controlled part of «بیماران تحت مسئولیت».

ALTER TABLE patients ADD COLUMN location TEXT NOT NULL DEFAULT '';

ALTER TABLE follow_up_tasks ADD COLUMN assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE follow_up_tasks ADD COLUMN done_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE follow_up_tasks ADD COLUMN due_time TEXT NOT NULL DEFAULT '';
ALTER TABLE follow_up_tasks ADD COLUMN repeat_minutes INTEGER CHECK (repeat_minutes IS NULL OR repeat_minutes >= 1);
ALTER TABLE follow_up_tasks ADD COLUMN review_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE follow_up_tasks ADD COLUMN review_status TEXT CHECK (review_status IS NULL OR review_status IN ('pending', 'done'));
ALTER TABLE follow_up_tasks ADD COLUMN reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE follow_up_tasks ADD COLUMN reviewed_at TEXT;
ALTER TABLE follow_up_tasks ADD COLUMN review_note TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS patient_watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, patient_id)
);

CREATE INDEX IF NOT EXISTS idx_follow_up_tasks_assigned ON follow_up_tasks(assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_follow_up_tasks_review ON follow_up_tasks(review_status);
CREATE INDEX IF NOT EXISTS idx_patient_watchlist_user ON patient_watchlist(user_id);
