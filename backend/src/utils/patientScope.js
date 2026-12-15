import db from '../db/index.js';

// «دامنهٔ خواندن بالینی» — S04 (مسیر A). This is the app's own established
// definition of «بیمار تحت مسئولیت» (the workstation board, modules/workstation/
// queries.js), extended with one deliberate difference: for READS the work
// sources are timeless — a responsibility that existed still counts after the
// work is done, so a clinician can re-read what they recorded last month.
// One principle, five honest sources; nothing is inferred beyond work the
// user actually did for (or explicitly chose) the patient:
//   1. the user's explicit watchlist rows (patient_watchlist),
//   2. follow-up tasks assigned to them (any status),
//   3. service requests they own (any status — owner defaults to the creator),
//   4. encounters they documented (encounters.created_by),
//   5. the structured medical history they recorded (updated_by).
// No role bypasses the scope, admin included: clinical reading follows the
// patient relationship, not the org chart, and anyone can add a patient to
// their own watchlist via the workstation API when their work requires it.
// (Consequence, owner-reviewable: staff who document intake for many patients
// — e.g. front desk recording histories — gain read scope for exactly those
// patients, never the whole clinic.)

const SCOPE_SOURCES = `
  w.patient_id IS NOT NULL
  OR p.id IN (SELECT patient_id FROM follow_up_tasks WHERE assigned_to = @userId)
  OR p.id IN (SELECT patient_id FROM service_requests WHERE owner_id = @userId)
  OR p.id IN (SELECT patient_id FROM encounters WHERE created_by = @userId)
  OR p.id IN (SELECT patient_id FROM patient_medical_history WHERE updated_by = @userId)
`;

// All patient ids in the user's read scope, ordered for stable list filtering.
export function scopePatientIds(userId) {
  return db
    .prepare(
      `SELECT DISTINCT p.id FROM patients p
       LEFT JOIN patient_watchlist w ON w.patient_id = p.id AND w.user_id = @userId
       WHERE ${SCOPE_SOURCES}
       ORDER BY p.id`
    )
    .all({ userId })
    .map((r) => r.id);
}

// Whether one patient is in the user's read scope — the per-record gate for
// detail/deep-link endpoints. Number(patientId) keeps string params honest.
export function inPatientScope(userId, patientId) {
  const id = Number(patientId);
  if (!Number.isInteger(id) || id <= 0) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM patients p
       LEFT JOIN patient_watchlist w ON w.patient_id = p.id AND w.user_id = @userId
       WHERE p.id = @patientId AND (${SCOPE_SOURCES})`
    )
    .get({ userId, patientId: id });
}

// Whether the patient OWNING a given treatment plan is in the user's read
// scope — the deep-link gate for per-plan endpoints (S05 Path A). Same five
// sources, applied to the owning patient; no new scope relation. A missing
// plan is simply out of scope (no existence signal, like inPatientScope).
export function planOwnerInScope(userId, planId) {
  const id = Number(planId);
  if (!Number.isInteger(id) || id <= 0) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM patients p
       JOIN treatment_plans tp ON tp.patient_id = p.id
       LEFT JOIN patient_watchlist w ON w.patient_id = p.id AND w.user_id = @userId
       WHERE tp.id = @planId AND (${SCOPE_SOURCES})`
    )
    .get({ userId, planId: id });
}

// S13 (OD-S11-01, گزینهٔ C): the WRITE side of the same relation. Sensitive
// writes/deletes on the clinical data of an EXISTING patient must pass
// inPatientScope — a module grant (patients:edit/full) alone is not enough,
// and no role (admin included) bypasses the relation. The gate itself stays
// inPatientScope/planOwnerInScope (no new sources, no admin bypass); what is
// shared here is the uniform Persian denial. Routes call the predicate inline
// AFTER their own 400/404 input guards (validation semantics unchanged) and
// answer a denial through writeScopeDenied() so the message never drifts.
export const WRITE_SCOPE_DENIED = 'شما اجازهٔ ثبت یا ویرایش اطلاعات بالینی این بیمار را ندارید.';

export function writeScopeDenied(res) {
  return res.status(403).json({ error: WRITE_SCOPE_DENIED });
}
