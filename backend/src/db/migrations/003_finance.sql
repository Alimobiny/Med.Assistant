-- Discounts, insurance coverage snapshot, material usage, insurance claims,
-- and linking payments back to the treatment they settle.

ALTER TABLE treatment_plans ADD COLUMN discount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE treatment_plans ADD COLUMN insurance_covered INTEGER NOT NULL DEFAULT 0;

ALTER TABLE transactions ADD COLUMN treatment_plan_id INTEGER REFERENCES treatment_plans(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS treatment_materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  treatment_plan_id INTEGER NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  qty INTEGER NOT NULL,
  unit_cost INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS insurance_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  treatment_plan_id INTEGER NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
  insurer_id INTEGER NOT NULL REFERENCES insurers(id) ON DELETE CASCADE,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','approved','rejected','paid')),
  submitted_date TEXT,
  resolved_date TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_treatment_materials_plan ON treatment_materials(treatment_plan_id);
CREATE INDEX IF NOT EXISTS idx_insurance_claims_insurer ON insurance_claims(insurer_id);
CREATE INDEX IF NOT EXISTS idx_insurance_claims_patient ON insurance_claims(patient_id);
