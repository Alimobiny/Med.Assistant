-- 034: patients.code becomes UNIQUE at the storage layer.
--
-- The chart code is GENERATED as 1000+MAX(id)+1 (routes/patients.js), which
-- was unique only by single-writer accident: a restore/merge that combines
-- two databases — or any second writer racing the MAX(id) read — could store
-- the same code twice, silently, because nothing ever checked. Doctrine:
-- the code is the clinic-facing chart identifier patients and staff read out
-- loud; duplicates must be impossible in the schema, not by convention.

-- Part 1 — defensive repair of existing rows BEFORE the index. Within each
-- duplicate-code group the row with the LOWEST id keeps the code (it is the
-- original; later same-code rows are merge leftovers) and every later row
-- gets '-2', '-3', … appended in id order. The mapping is materialized into
-- a throwaway table first so the renumber reads the PRE-repair codes, never
-- its own output. This is a one-time repair, not a policy: freshly generated
-- codes are pure digits, so a suffixed code can only exist from an earlier
-- merge — and if pathological data still collides after the pass, the index
-- below fails and this whole migration rolls back atomically (db/index.js
-- runs every file in one transaction) instead of proceeding with duplicates.
-- Never silent.
CREATE TABLE patients_code_repair_034 AS
SELECT p.id AS id,
       p.code || '-' || (SELECT COUNT(*) FROM patients p2 WHERE p2.code = p.code AND p2.id <= p.id) AS code
FROM patients p
WHERE p.id <> (SELECT MIN(id) FROM patients p3 WHERE p3.code = p.code);

UPDATE patients
SET code = (SELECT code FROM patients_code_repair_034 r WHERE r.id = patients.id)
WHERE id IN (SELECT id FROM patients_code_repair_034);

DROP TABLE patients_code_repair_034;

-- Part 2 — the uniqueness itself. IF NOT EXISTS keeps the file idempotent for
-- re-runs and hand-recovery. (The generation path in routes/patients.js moves
-- the MAX(id) read inside the insert transaction, so this index can never
-- fire mid-flight from the API.)
CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_code ON patients(code);
