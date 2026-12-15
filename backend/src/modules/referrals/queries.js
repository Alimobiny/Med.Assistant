import db from '../../db/index.js';

// «ارجاع و پیگیری بیرونی» (M16/E10.2) — all SQL. Clinical documents: every
// read/write is patient-bounded; the routes layer adds the scope gates.

const BASE = `
  SELECT r.*, p.name AS patient_name
  FROM referrals r JOIN patients p ON p.id = r.patient_id
`;

export function referralsForPatient(patientId, status = null) {
  if (status) {
    return db.prepare(`${BASE} WHERE r.patient_id = ? AND r.status = ? ORDER BY r.id DESC`).all(patientId, status);
  }
  return db.prepare(`${BASE} WHERE r.patient_id = ? ORDER BY r.id DESC`).all(patientId);
}

export function referralById(id) {
  return db.prepare(`${BASE} WHERE r.id = ?`).get(id) || null;
}

export function patientRef(patientId) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(patientId) || null;
}

export function insertReferral({ patientId, kind, destination, note, sentDate, handledBy }) {
  const r = db
    .prepare(
      `INSERT INTO referrals (patient_id, kind, destination, note, sent_date, handled_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(patientId, kind, destination, note, sentDate, handledBy);
  return referralById(Number(r.lastInsertRowid));
}

export function updateReferralStatus(id, status, returnedNote) {
  db.prepare(
    "UPDATE referrals SET status = ?, returned_note = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(status, returnedNote, id);
  return referralById(id);
}

// For the patient-delete guard (routes/patients/deleteGuard.js): the
// referral ledger is clinical record (its FK cascades).
export function referralCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM referrals WHERE patient_id = ?').get(patientId).n;
}
