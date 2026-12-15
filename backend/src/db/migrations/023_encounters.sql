-- Clinical encounters (ویزیت بالینی) — the E10.1 vertical slice.
-- A visit record documents ONE clinical session: what the patient came for,
-- what was found, what was concluded, what was done and what to follow up.
-- It is deliberately independent from scheduling (appointments) and billing
-- (treatment_plans): an encounter can exist without either, and deleting an
-- appointment only drops the optional link (SET NULL), never the record.
--
-- Deletion policy: unlike the older per-patient clinical tables (history,
-- tooth records, treatment plans — all ON DELETE CASCADE), clinical visit
-- history is RESTRICTed. Deleting a patient who has encounters must fail
-- loudly (routes/patients.js answers 409 in Persian) instead of silently
-- wiping the visit record — the documented fail-safe for this table.

CREATE TABLE IF NOT EXISTS encounters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  encounter_date TEXT NOT NULL,
  encounter_time TEXT NOT NULL DEFAULT '',
  chief_complaint TEXT NOT NULL DEFAULT '',
  clinical_note TEXT NOT NULL DEFAULT '',
  assessment TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  doctor_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'completed')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_encounters_patient ON encounters(patient_id);
CREATE INDEX IF NOT EXISTS idx_encounters_date ON encounters(encounter_date);
