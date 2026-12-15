-- 035: «برنامه‌های پیگیری/چکاپ دوره‌ای» — the standing INTENT side of
-- recurring checkups. A plan says: this patient should be checked every N
-- days. Doctrine (the same split 025 established between requests and tasks):
-- materialized work lives ONLY in follow_up_tasks — the single source of
-- due-work truth — so a plan never edits, completes or cancels a task, and a
-- task's own lifecycle (execute / physician review / cancel) never writes
-- back to the plan beyond last_generated_due. Creating a plan materializes
-- its FIRST task immediately; the next one appears (via POST /run or the
-- notifier scheduler) only when no open task remains, due =
-- max(last_generated_due + interval_days, today) — no bulk pre-generation of
-- future rows and no backfill of missed slots (the same rule recurring tasks
-- follow). Deactivating a plan stops generation and keeps existing tasks
-- untouched; rows are never deleted (append-only audit spirit).
--
-- Patient reference is CASCADE, deliberately unlike 025's RESTRICT: a plan
-- without its patient is meaningless intent, and any plan created through
-- the API already owns at least one follow_up_tasks row — which is RESTRICT
-- and refuses the patient delete first, so the clinic's delete fail-safe
-- (routes/patients.js) never silently loses checkup history.

CREATE TABLE IF NOT EXISTS followup_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) <= 300),
  interval_days INTEGER NOT NULL CHECK (interval_days >= 1 AND interval_days <= 3650),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  -- ISO local date of the due date most recently materialized into
  -- follow_up_tasks. NULL only on rows bootstrapped by hand: the API creates
  -- the first task WITH the plan, and the scheduler never generates for a
  -- never-generated plan (its first task is not the scheduler's to make).
  last_generated_due TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_followup_plans_patient_active ON followup_plans(patient_id, active);

-- Exact plan linkage for generated tasks: open-task and next-due queries
-- match on plan_id, never on task titles (a retitled plan must not orphan its
-- own history). ON DELETE SET NULL keeps a task readable as plain follow-up
-- work even if its plan row were ever removed by hand.
ALTER TABLE follow_up_tasks ADD COLUMN plan_id INTEGER REFERENCES followup_plans(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_follow_up_tasks_plan ON follow_up_tasks(plan_id);
