-- Lab/imaging follow-up (مرحلهٔ ۲ سند معماری) — service requests, their
-- results, and follow-up tasks. The core safety rule of the blueprint (§2D):
-- an abnormal result is not "done" until someone has SEEN it and recorded a
-- next step — so results carry review fields and close only through a review
-- action, and every date that can slip (expected result date, task due date)
-- is queryable for the overdue queues.
--
-- Patient references follow the encounters/history fail-safe: RESTRICT — a
-- patient with requests/tasks is refused for deletion (409 in the route).

CREATE TABLE IF NOT EXISTS service_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  encounter_id INTEGER REFERENCES encounters(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'lab' CHECK (category IN ('lab', 'imaging', 'other')),
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'sample_given', 'pending_result', 'result_ready', 'closed')),
  ordered_date TEXT NOT NULL,
  expected_date TEXT,
  -- §2D of the blueprint: every pending item needs a named owner of the
  -- follow-up. Defaults to the creator; can be handed to another user.
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lab_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
  value_text TEXT NOT NULL,
  -- Manual flag recorded by the clinician — never inferred from the reference
  -- range by software (blueprint §5: no autonomous clinical decisions).
  is_abnormal INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'external' CHECK (source IN ('internal', 'external')),
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_action TEXT CHECK (review_action IN ('action_needed', 'repeat', 'followup', 'refer', 'no_action')),
  review_note TEXT NOT NULL DEFAULT '',
  followup_date TEXT,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS follow_up_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  request_id INTEGER REFERENCES service_requests(id) ON DELETE SET NULL,
  result_id INTEGER REFERENCES lab_results(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  due_date TEXT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent_work')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  done_at TEXT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_service_requests_patient ON service_requests(patient_id);
CREATE INDEX IF NOT EXISTS idx_service_requests_status ON service_requests(status);
CREATE INDEX IF NOT EXISTS idx_lab_results_request ON lab_results(request_id);
CREATE INDEX IF NOT EXISTS idx_lab_results_review ON lab_results(reviewed_at);
CREATE INDEX IF NOT EXISTS idx_follow_up_tasks_due ON follow_up_tasks(status, due_date);
