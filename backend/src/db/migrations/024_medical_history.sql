-- General medical history (شرح حال پزشکی) — the E11 vertical: one structured,
-- checkbox-first history record per patient, stored as a schema-versioned JSON
-- document and validated server-side (modules/medical-history/schema.js).
--
-- Base (standing) history is deliberately SEPARATE from per-visit notes:
-- encounters carry each visit's complaint/note/assessment/plan, this table
-- carries the patient's baseline history that visits refer back to.
--
-- Deletion policy follows the encounters fail-safe (migration 023): RESTRICT —
-- deleting a patient who has a recorded history must fail loudly (the
-- patient-delete route answers 409) instead of silently destroying it.

CREATE TABLE IF NOT EXISTS patient_medical_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL UNIQUE REFERENCES patients(id) ON DELETE RESTRICT,
  schema_version INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
