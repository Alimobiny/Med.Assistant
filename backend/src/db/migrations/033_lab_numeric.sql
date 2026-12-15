-- 033: شاخص‌های عددی نتایج آزمایش + kind جدید دفترچهٔ دستیار.
--
-- Part 1 — lab_results grows OPTIONAL numeric metadata for trending and
-- display: the measured number (value_num), its unit, and the reference
-- range as printed by the lab (ref_low/ref_high). Doctrine (blueprint §5,
-- the same rule 025 wrote above is_abnormal): these are METADATA ONLY —
-- software NEVER computes or infers abnormality from them. A value outside
-- [ref_low, ref_high] sets no flag, colors no row and triggers no alert;
-- is_abnormal stays the clinician's own manual decision, unchanged. All
-- four columns are optional (NULL / '' defaults) so text-only results —
-- the imaging/narrative kind this module has always had — keep working
-- with zero payload changes.

ALTER TABLE lab_results ADD COLUMN value_num REAL;
ALTER TABLE lab_results ADD COLUMN unit TEXT NOT NULL DEFAULT '';
ALTER TABLE lab_results ADD COLUMN ref_low REAL;
ALTER TABLE lab_results ADD COLUMN ref_high REAL;

-- Part 2 — the assistant ledger learns a fourth kind: 'lab_review' (the
-- assistant surface that supports the physician DURING result review). A
-- CHECK constraint cannot be ALTERed in SQLite, so assistant_log is rebuilt
-- by the documented procedure: create the new table with the 4-value CHECK
-- and the exact 032 columns, copy the rows, drop the old table, rename.
-- This is safe here because db/index.js runs every migration inside ONE
-- transaction and with foreign keys OFF — a failure mid-file rolls the whole
-- rebuild back, and no FK ever dangles.
--
-- Append-only doctrine is PRESERVED: the rebuild is schema-only. Rows are
-- copied verbatim with INSERT SELECT * in id order — ids, timestamps and
-- every recorded field untouched; nothing is UPDATEd, filtered or
-- renumbered — and the three 032 indexes come back byte-for-byte. Nothing
-- UPDATEs or DELETEs from this table at runtime; restore keeps merging it
-- append-only like the other ledgers (routes/backup.js APPEND_ONLY family).
CREATE TABLE assistant_log_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  provider_host TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  error_kind TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  input_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Column order above matches 032 exactly, so SELECT * copies positionally;
-- ORDER BY id keeps the ledger's physical order identical to the original.
INSERT INTO assistant_log_new SELECT * FROM assistant_log ORDER BY id;

DROP TABLE assistant_log;
ALTER TABLE assistant_log_new RENAME TO assistant_log;

CREATE INDEX IF NOT EXISTS idx_assistant_log_user ON assistant_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_kind ON assistant_log(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_patient ON assistant_log(patient_id, created_at);
