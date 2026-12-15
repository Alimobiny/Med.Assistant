import db from '../../db/index.js';

// Data-access layer for the assistant module (routes never touch the DB
// directly — the established Mimosa-safe contract of this repo). Everything
// here is read-only over the clinical tables (the reads feed the identity-free
// summary of checklist-gaps) plus the append-only assistant_log ledger (032) —
// no endpoint ever writes a clinical table (that doctrine lives in routes.js).

// The 032 LLM usage ledger row — append-only, never any PHI (only kind, model,
// host, durations and lengths). The routes layer's logAssistant massages the
// values before they get here; a failed ledger write fails the request
// (fail-closed, the grant-governance pattern).
export function insertAssistantLog(
  kind, userId, patientId, promptVersion, model, providerHost,
  status, errorKind, durationMs, inputChars, outputChars
) {
  db.prepare(
    `INSERT INTO assistant_log
     (kind, user_id, patient_id, prompt_version, model, provider_host, status, error_kind, duration_ms, input_chars, output_chars)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    kind, userId, patientId, promptVersion, model, providerHost,
    status, errorKind, durationMs, inputChars, outputChars
  );
}

// Shared existence/name gate of the three patient-facing endpoints (404 before
// the scope check) — same shape as the sibling modules' patientRef.
export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

// Only birth_date and sex ever leave the patients table for the assistant: the
// identity-free summary's age/sex line («... ساله (تقریبی)»).
export function patientDemographics(id) {
  return db.prepare('SELECT birth_date, sex FROM patients WHERE id = ?').get(id);
}

// `table` is NOT client input — the caller (patientClinicalSummary in routes)
// iterates a fixed three-table whitelist (patient_conditions /
// patient_allergies / patient_medications); the template is carried over
// verbatim from the original inline prepare, interpolation and all.
export function listHistoryValues(table, patientId) {
  return db.prepare(`SELECT value FROM ${table} WHERE patient_id = ? ORDER BY id`).all(patientId);
}

// The structured-history row (its `data` JSON); the route compacts and
// truncates it for the prompt.
export function medicalHistoryRow(patientId) {
  return db.prepare('SELECT data FROM patient_medical_history WHERE patient_id = ?').get(patientId);
}

// آخرین ۵ ویزیت — همان فیلدهایی که خود پزشک دیده.
export function listRecentEncounters(patientId) {
  return db
    .prepare(
      `SELECT encounter_date, chief_complaint, assessment, plan, follow_up
       FROM encounters WHERE patient_id = ? ORDER BY encounter_date DESC, id DESC LIMIT 5`
    )
    .all(patientId);
}
