-- 038: کلید آنالیت canonical برای گروه‌بندی روند نتایج (research pass
-- 2026-11-02، پیشنهاد ۳) — stop lab-trend fragmentation.
--
-- service_requests grows analyte_key: the CANONICAL key of the local analyte
-- dictionary (modules/lab-followup/analytes.js — LOINC in spirit, local and
-- pragmatic; no external code list is imported or fetched). The column is a
-- GROUPING KEY ONLY, computed SERVER-SIDE from the request's title on every
-- create/update (routes.js) — the client never supplies it:
--   * display ALWAYS stays the request's own title (the API and every queue
--     keep showing exactly what the clinician typed);
--   * trendSeriesForPatient groups by (analyte_key || 't:' + TRIM(title)) —
--     so «قند خون ناشتا» / «FBS» / «Fasting Glucose» become ONE line, while
--   * '' (unmapped) keeps grouping by the trimmed title, byte-identical with
--     the pre-038 v1 behavior — a composite or unrecognized title («CBC و
--     CRP», «کشت خون») is never forced into a dictionary entry.
--
-- Existing rows are deliberately NOT backfilled: their titles keep grouping
-- by title as today, and the write path fills analyte_key from now on (a
-- later, explicit backfill is an owner decision, not a schema side effect).

ALTER TABLE service_requests ADD COLUMN analyte_key TEXT NOT NULL DEFAULT '';

-- Patient-scoped trend reads (and any future per-analyte follow-up queries)
-- resolve a patient's rows through this covering pair.
CREATE INDEX IF NOT EXISTS idx_service_requests_patient_analyte ON service_requests(patient_id, analyte_key);
