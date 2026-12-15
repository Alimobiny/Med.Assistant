-- Problem list (فهرست مسائل) — research pass 2026-11-02, recommendation #1.
-- A «مسئله» is a clinician-stated clinical problem (a diagnosis, a symptom or
-- a state) that anchors the disease COURSE: visits link to problems through
-- encounter_problems, so سیر بیماری is reconstructible per problem — which
-- visits addressed it and when it last moved.
--
-- Doctrine (POMR, Weed; problem-list semantics as reviewed through the
-- NIST/Cimino critiques; ICPC-3's episode-of-care model): the SOFTWARE never
-- creates or infers a problem — only a clinician asserts one, in their own
-- words (title ≤ 300, free text, no coded dictionary in v1). Nothing here
-- computes status either: active/controlled/resolved/inactive is the
-- clinician's judgement and transitions are free, exactly like is_abnormal in
-- 025/033 — no range check, no derived flag, no suggestion.
--
-- Append-only spirit: the API layer REFUSES deleting a problem (modules/
-- problems/routes.js answers 400 in Persian) — a finished problem is set
-- resolved/inactive, never erased. Patient references follow the OLDER
-- per-patient clinical tables (history, tooth records, treatment plans — all
-- ON DELETE CASCADE, the contrast migration 023 drew): the guarded
-- patient-delete flow owns removing them, unlike the RESTRICTed encounters
-- chapter. The link table CASCADEs on both ends — deleting a visit or a
-- problem removes the LINK, never the anchored records themselves.

CREATE TABLE IF NOT EXISTS patient_problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'controlled', 'resolved', 'inactive')),
  onset_date TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_patient_problems_patient ON patient_problems(patient_id, status);

-- The visit↔problem link (سیر بیماری). Idempotent by primary key: the link
-- route inserts with ON CONFLICT DO NOTHING, so repeating the same assertion
-- never duplicates a step of the course.
CREATE TABLE IF NOT EXISTS encounter_problems (
  encounter_id INTEGER NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  problem_id INTEGER NOT NULL REFERENCES patient_problems(id) ON DELETE CASCADE,
  linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (encounter_id, problem_id)
);
