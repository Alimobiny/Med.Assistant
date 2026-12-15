-- Performance indexes.
--
-- The clinic stores a growing pile of treatments, payments, X-rays and activity
-- rows, and node:sqlite is synchronous — every unindexed scan blocks the whole
-- API for every user, not just the one who made the request. Before this
-- migration, opening ONE patient's file triggered ~10 full table scans
-- (transactions x3, patient_files, conditions, allergies, medications, history,
-- treatment_plans x2, appointments).
--
-- Every foreign key and every hot filter column gets an index here. These are
-- covered/composite where a query filters on more than one column.

-- --- patient detail view: the worst offender ---
-- patientSummary() runs three separate SUMs over transactions filtered by
-- (patient_id, type, method) — this composite serves all three.
CREATE INDEX IF NOT EXISTS idx_txns_patient ON transactions(patient_id, type, method);
CREATE INDEX IF NOT EXISTS idx_txns_plan ON transactions(treatment_plan_id);
CREATE INDEX IF NOT EXISTS idx_txns_doctor ON transactions(doctor_id);

-- The X-ray/photo table: the fastest-growing one in the whole schema.
CREATE INDEX IF NOT EXISTS idx_patient_files_patient ON patient_files(patient_id);

-- The four medical-history side tables, each scanned once per patient view and
-- once more per patient delete (ON DELETE CASCADE).
CREATE INDEX IF NOT EXISTS idx_patient_conditions_patient ON patient_conditions(patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_allergies_patient ON patient_allergies(patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_medications_patient ON patient_medications(patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_history_patient ON patient_history(patient_id);

-- --- treatment plans ---
-- The ceiling/balance aggregates filter by (patient_id, status).
CREATE INDEX IF NOT EXISTS idx_plans_patient_status ON treatment_plans(patient_id, status);
CREATE INDEX IF NOT EXISTS idx_plans_doctor ON treatment_plans(doctor_id);
CREATE INDEX IF NOT EXISTS idx_plans_planned_date ON treatment_plans(planned_date);
CREATE INDEX IF NOT EXISTS idx_plans_service ON treatment_plans(service_id);

-- --- appointments ---
CREATE INDEX IF NOT EXISTS idx_appts_patient ON appointments(patient_id);
CREATE INDEX IF NOT EXISTS idx_appts_doctor ON appointments(doctor_id);

-- --- inventory ---
CREATE INDEX IF NOT EXISTS idx_inv_moves_item ON inventory_movements(item_id);
CREATE INDEX IF NOT EXISTS idx_inv_moves_patient ON inventory_movements(patient_id);

-- --- insurance ---
CREATE INDEX IF NOT EXISTS idx_patients_insurer ON patients(insurer_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON insurance_claims(status);
CREATE INDEX IF NOT EXISTS idx_claims_plan ON insurance_claims(treatment_plan_id);

-- --- activity log: grows forever, read on every dashboard load ---
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_log(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at);

-- --- staff ---
CREATE INDEX IF NOT EXISTS idx_staff_user ON staff(user_id);
CREATE INDEX IF NOT EXISTS idx_staff_doctor ON staff(is_doctor);

-- Build the sqlite_stat1 table so the query planner actually chooses the indexes
-- above instead of guessing from row-count heuristics.
ANALYZE;
