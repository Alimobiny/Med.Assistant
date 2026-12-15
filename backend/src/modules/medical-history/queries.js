import db from '../../db/index.js';

// Data-access layer for the medical-history module (the routes layer never
// touches the database directly — same contract as modules/encounters).

export function patientRef(id) {
  return db.prepare('SELECT id FROM patients WHERE id = ?').get(id);
}

export function patientNameRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function historyRowFor(patientId) {
  return db.prepare('SELECT * FROM patient_medical_history WHERE patient_id = ?').get(patientId);
}

export function upsertHistory(patientId, schemaVersion, dataJson, updatedBy) {
  db.prepare(
    `INSERT INTO patient_medical_history (patient_id, schema_version, data, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(patient_id) DO UPDATE SET
       schema_version = excluded.schema_version,
       data = excluded.data,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`
  ).run(patientId, schemaVersion, dataJson, updatedBy);
  return historyRowFor(patientId);
}

// Used by the patient-delete route's fail-safe check (routes/patients.js):
// recorded baseline history must never be silently destroyed with the patient.
export function historyCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM patient_medical_history WHERE patient_id = ?').get(patientId).n;
}
