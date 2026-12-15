import db from '../../db/index.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';

// Data-access layer for the inpatient module (بستری و تحویل شیفت، migration
// 045). Every SQL statement lives here with bound parameters — routes validate
// and orchestrate only (the established module contract, rule 3 of RULES.md).

// The Persian labels — the only status/shift semantics the module adds.
// The status lifecycle is deliberately ONE-WAY in v1: active → discharged via
// POST /:id/discharge. There is no reactivate path: a wrongly discharged
// admission stays in history and a new admission records the fresh episode —
// reopening would rewrite the clinical timeline (documented in routes.js).
export const STATUS_LABELS = {
  active: 'بستری',
  discharged: 'ترخیص‌شده',
};

export const SHIFT_LABELS = {
  morning: 'صبح',
  evening: 'عصر',
  night: 'شب',
};

// admitted_at / discharged_at are clinic-local plain dates ('YYYY-MM-DD') —
// displayed Jalali as-is, never shifted. created_at/updated_at and the
// handover created_at are UTC datetime('now') stamps rendered through the
// shared utcStamp util (zone-correct for display).
export function serializeAdmission(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name ?? undefined,
    patientCode: row.patient_code ?? undefined,
    ward: row.ward || '',
    reason: row.reason,
    admittingDoctorId: row.admitting_doctor_id || null,
    admittingDoctorName: row.admitting_doctor_name ?? null,
    admittedAt: row.admitted_at,
    admittedAtDisplay: isoToJalaliDisplay(row.admitted_at),
    status: row.status,
    statusDisplay: STATUS_LABELS[row.status] || row.status,
    dischargedAt: row.discharged_at || null,
    dischargedAtDisplay: row.discharged_at ? isoToJalaliDisplay(row.discharged_at) : null,
    dischargeSummary: row.discharge_summary || '',
    handoverCount: row.handover_count ?? 0,
    handoverLastAt: row.handover_last_at ? utcStamp(row.handover_last_at) : null,
    createdAt: utcStamp(row.created_at),
    updatedAt: utcStamp(row.updated_at),
  };
}

export function serializeHandover(row) {
  return {
    id: row.id,
    admissionId: row.admission_id,
    shift: row.shift,
    shiftDisplay: SHIFT_LABELS[row.shift] || row.shift,
    note: row.note,
    authorId: row.author_id || null,
    authorName: row.author_name ?? null,
    createdAt: utcStamp(row.created_at),
  };
}

// Row WITH the joined labels (create/list responses). The handover aggregate
// rides along when the SELECT included it (listAdmissions); single-row fetches
// read the count through handoverStatsFor so the shape never lies.
export function admissionById(id) {
  const row = db
    .prepare(
      `SELECT a.*, p.name AS patient_name, p.code AS patient_code, u.name AS admitting_doctor_name
       FROM inpatient_admissions a
       JOIN patients p ON p.id = a.patient_id
       LEFT JOIN users u ON u.id = a.admitting_doctor_id
       WHERE a.id = ?`
    )
    .get(id);
  return row ? { ...row, ...handoverStatsFor(row.id) } : null;
}

// Raw row — every /:id endpoint's scope anchor (the owning patient_id).
export function admissionRow(id) {
  return db.prepare('SELECT * FROM inpatient_admissions WHERE id = ?').get(id);
}

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

// The admitting doctor is a real doctor USER (role = 'doctor') — the FK on
// 045 points at users, so the validation set is users, not the staff roster
// (treatment-plans validates staff because its doctor_id column holds staff
// ids; this module's column does not).
export function doctorUserRef(id) {
  return db.prepare("SELECT id, name FROM users WHERE id = ? AND role = 'doctor'").get(id);
}

// Latest-handover aggregate for one admission — { handover_count,
// handover_last_at } (or zeroed when nothing was ever handed over).
export function handoverStatsFor(admissionId) {
  const r = db
    .prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last_at FROM shift_handovers WHERE admission_id = ?')
    .get(admissionId);
  return { handover_count: r.n, handover_last_at: r.last_at ?? null };
}

// The board list: joined patient name/code + admitting doctor name + the
// latest-handover count/stamp, one row per admission. `status` filters
// (active|discharged|undefined = all); `scope` is the caller's in-scope
// patient ids (utils/patientScope.js) — the encounters-list bound, applied
// here so a board viewer only ever sees admissions of patients they have a
// real relation with. Order: newest admission first.
export function listAdmissions({ status, scope = null } = {}) {
  const where = [];
  const params = [];
  if (status) {
    where.push('a.status = ?');
    params.push(status);
  }
  if (scope !== null && scope !== undefined) {
    where.push(scope.length === 0 ? '0' : `a.patient_id IN (${scope.map(() => '?').join(',')})`);
    params.push(...(scope.length === 0 ? [] : scope));
  }
  return db
    .prepare(
      `SELECT a.*, p.name AS patient_name, p.code AS patient_code, u.name AS admitting_doctor_name,
              h.n AS handover_count, h.last_at AS handover_last_at
       FROM inpatient_admissions a
       JOIN patients p ON p.id = a.patient_id
       LEFT JOIN users u ON u.id = a.admitting_doctor_id
       LEFT JOIN (
         SELECT admission_id, COUNT(*) AS n, MAX(created_at) AS last_at
         FROM shift_handovers GROUP BY admission_id
       ) h ON h.admission_id = a.id
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.admitted_at DESC, a.id DESC`
    )
    .all(...params);
}

// admitted_at is the clinic-local date the route resolved (todayIso or the
// Jalali input converted); the UTC audit stamps are SQLite defaults.
export function insertAdmission(v) {
  const info = db
    .prepare(
      `INSERT INTO inpatient_admissions (patient_id, admitting_doctor_id, ward, reason, status, admitted_at)
       VALUES (@patientId, @admittingDoctorId, @ward, @reason, 'active', @admittedAt)`
    )
    .run({
      patientId: v.patientId,
      admittingDoctorId: v.admittingDoctorId ?? null,
      ward: v.ward || '',
      reason: v.reason,
      admittedAt: v.admittedAt,
    });
  return Number(info.lastInsertRowid);
}

// Append-only: no UPDATE or DELETE exists for this table anywhere — the shift
// trail is the audit (same spirit as clinical_audit_events / activity_log).
export function insertHandover(admissionId, authorId, shift, note) {
  const info = db
    .prepare('INSERT INTO shift_handovers (admission_id, author_id, shift, note) VALUES (?, ?, ?, ?)')
    .run(admissionId, authorId, shift, note);
  return Number(info.lastInsertRowid);
}

export function handoverById(id) {
  return db
    .prepare(
      `SELECT s.*, u.name AS author_name
       FROM shift_handovers s LEFT JOIN users u ON u.id = s.author_id
       WHERE s.id = ?`
    )
    .get(id);
}

// Newest first — the top of the panel is what the incoming shift reads first.
export function listHandovers(admissionId) {
  return db
    .prepare(
      `SELECT s.*, u.name AS author_name
       FROM shift_handovers s LEFT JOIN users u ON u.id = s.author_id
       WHERE s.admission_id = ?
       ORDER BY s.created_at DESC, s.id DESC`
    )
    .all(admissionId);
}

// The one permitted transition after creation: active → discharged. The route
// guards idempotency (already discharged → 409) BEFORE calling this.
export function dischargeAdmission(id, dischargedAt, summary) {
  db.prepare(
    `UPDATE inpatient_admissions
     SET status = 'discharged', discharged_at = ?, discharge_summary = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(dischargedAt, summary, id);
}

// For the patient-delete guard (routes/patients/deleteGuard.js). An
// admission must block the delete on its own merit, and doubly so because
// shift_handovers — the append-only ledger — cascades through it: deleting
// such a patient would destroy handover records that are never meant to go.
export function admissionCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM inpatient_admissions WHERE patient_id = ?').get(patientId).n;
}
