-- Physician visit workflow (2026-10-16): connecting the existing pieces.
-- 1) Encounters gain an exam-findings field — the visit form documents the
--    presenting complaint, the illness narrative (clinical_note), the OBJECTIVE
--    exam findings, the physician's assessment and the plan separately.
-- 2) Follow-up tasks gain an optional encounter link so a reminder created
--    during a visit stays attached to that visit (patient link already exists).

ALTER TABLE encounters ADD COLUMN exam_findings TEXT NOT NULL DEFAULT '';

ALTER TABLE follow_up_tasks ADD COLUMN encounter_id INTEGER REFERENCES encounters(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_follow_up_tasks_encounter ON follow_up_tasks(encounter_id);
