-- 032: AI assistant module (M1 "assistant core", 2026-10-31 owner milestone).
--
-- Registers the new `assistant` module for EXISTING installs using the exact
-- 029 pattern:
--   * doctor -> 'edit' (the only role that may call the assistant endpoints;
--     'edit' here means "use the assistant" — the module performs no clinic
--     writes of its own, so there is no higher irreversible action to gate),
--   * every other stored role (admin included) -> 'none' — fail-closed. The
--     assistant is a clinical-decision-support surface, so it follows the S03
--     doctrine: admin is NOT seeded, an explicit runtime grant is required.
--
-- Fresh installs: role_permissions is empty when migrations run (seed.js runs
-- afterwards and plants the updated DEFAULT_MATRIX), so the INSERT selects
-- nothing. Re-running is a no-op (ON CONFLICT DO NOTHING) and never clobbers
-- runtime grants.
INSERT INTO role_permissions (role, module, access)
SELECT DISTINCT role, 'assistant',
       CASE WHEN role = 'doctor' THEN 'edit' ELSE 'none' END
FROM role_permissions
WHERE true
ON CONFLICT(role, module) DO NOTHING;

-- Append-only usage ledger, mirroring the 030/031 bar for auditable events:
-- every outbound LLM call is recorded — WHO, WHICH capability, for WHICH
-- patient (nullable), with WHICH model/provider/prompt-version, and whether
-- it succeeded. Deliberately NO prompt/response bodies here (the no-secrets-
-- and-no-PHI-in-logs doctrine, S14): only lengths. The provider is recorded
-- as a HOST (never the API key, never the full URL with credentials).
--
-- Nothing UPDATEs or DELETEs from this table; restore merges it append-only
-- like the other ledgers (routes/backup.js APPEND_ONLY family).
CREATE TABLE IF NOT EXISTS assistant_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('hp_draft', 'checklist_gaps', 'knowledge_ask')),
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

CREATE INDEX IF NOT EXISTS idx_assistant_log_user ON assistant_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_kind ON assistant_log(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_patient ON assistant_log(patient_id, created_at);
