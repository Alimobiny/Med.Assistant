import db from '../../db/index.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';

// Data-access layer for the encounters module. Every SQL statement lives here
// and every value is bound — the route layer never touches the database
// directly, it only passes already-validated values through these functions.

const SELECT = `
  SELECT e.*, p.name AS patient_name, p.code AS patient_code
  FROM encounters e JOIN patients p ON p.id = e.patient_id
`;

// 'YYYY-MM-DD HH:MM:SS' (UTC) → { at, date (Jalali), time } rendered in the
// LOCAL zone via the shared util — the same timestamp shape the desk and
// knowledge routers expose, now zone-correct for display.
function stamp(s) {
  return utcStamp(s);
}

function doctorNameById(id) {
  if (!id) return null;
  const r = db.prepare('SELECT name FROM staff WHERE id = ? AND is_doctor = 1').get(id);
  return r ? r.name : null;
}

// 036: the vitals column is a route-validated JSON object stored as text
// ('' = none, never NULL — same convention as every optional text column
// here). Reading side: parse defensively; an empty object counts as «nothing
// recorded» exactly like '', so a cleared-but-present '{}' never shows up as a
// phantom measurement. Anything unparseable (a hand-edited DB) also reads as
// none rather than crashing the clinical record.
export function parseVitals(raw) {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && Object.keys(v).length > 0 ? v : null;
  } catch {
    return null;
  }
}

// The minimal row the list endpoint exposes — deliberately without the
// clinical note / assessment / plan text (privacy + payload). The vitals
// object rides along ONLY when the visit actually has one: the patient
// record's «روند علائم حیاتی» block draws its points straight from these
// rows, and visits without measurements stay exactly as small as today.
export function serializeBrief(row) {
  const vitals = parseVitals(row.vitals);
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    patientCode: row.patient_code,
    appointmentId: row.appointment_id || null,
    date: row.encounter_date,
    dateDisplay: isoToJalaliDisplay(row.encounter_date),
    time: row.encounter_time || '',
    chiefComplaint: row.chief_complaint,
    status: row.status,
    updatedAt: stamp(row.updated_at),
    ...(vitals ? { vitals } : {}),
  };
}

export function serializeFull(row) {
  return {
    ...serializeBrief(row),
    vitals: parseVitals(row.vitals),
    clinicalNote: row.clinical_note,
    examFindings: row.exam_findings || '',
    assessment: row.assessment,
    plan: row.plan,
    followUp: row.follow_up,
    doctorId: row.doctor_id || null,
    doctorName: doctorNameById(row.doctor_id),
    createdAt: stamp(row.created_at),
  };
}

export function encounterById(id) {
  return db.prepare(`${SELECT} WHERE e.id = ?`).get(id);
}

export function encounterRow(id) {
  return db.prepare('SELECT * FROM encounters WHERE id = ?').get(id);
}

// Used by the patient-delete route's fail-safe check (routes/patients.js):
// clinical visit history must never be silently destroyed with the patient.
export function encounterCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM encounters WHERE patient_id = ?').get(patientId).n;
}

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function doctorRef(id) {
  return db.prepare('SELECT id FROM staff WHERE id = ? AND is_doctor = 1').get(id);
}

export function appointmentRef(id) {
  return db.prepare('SELECT id, patient_id FROM appointments WHERE id = ?').get(id);
}

// Free-text search term → escaped LIKE pattern (knowledge-router pattern).
function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// List with optional filters; every filter value is bound, never spliced into
// the SQL text (only the fixed WHERE fragments are composed).
// S04 (Path A): `scope` is the caller's in-scope patient ids (utils/
// patientScope.js) or null to disable scoping. An empty array yields no rows.
export function listEncounters({ patientId, status, from, to, q, scope = null } = {}) {
  const where = [];
  const params = [];
  if (scope !== null && scope !== undefined) {
    where.push(scope.length === 0 ? '0' : `e.patient_id IN (${scope.map(() => '?').join(',')})`);
    params.push(...(scope.length === 0 ? [] : scope));
  }
  if (patientId) {
    where.push('e.patient_id = ?');
    params.push(patientId);
  }
  if (status) {
    where.push('e.status = ?');
    params.push(status);
  }
  if (from) {
    where.push('e.encounter_date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('e.encounter_date <= ?');
    params.push(to);
  }
  if (q) {
    where.push("(p.name LIKE ? ESCAPE '\\' OR e.chief_complaint LIKE ? ESCAPE '\\')");
    const like = likePattern(q);
    params.push(like, like);
  }
  const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY e.encounter_date DESC, e.id DESC LIMIT 200`;
  return db.prepare(sql).all(...params);
}

export function insertEncounter(v, createdBy) {
  const info = db
    .prepare(
      `INSERT INTO encounters (patient_id, appointment_id, encounter_date, encounter_time, chief_complaint, clinical_note, exam_findings,
         assessment, plan, follow_up, doctor_id, status, vitals, created_by)
       VALUES (@patientId, @appointmentId, @date, @time, @chiefComplaint, @clinicalNote, @examFindings, @assessment,
         @plan, @followUp, @doctorId, @status, @vitals, @createdBy)`
    )
    .run({
      patientId: v.patientId,
      appointmentId: v.appointmentId,
      date: v.date,
      time: v.time,
      chiefComplaint: v.chiefComplaint,
      clinicalNote: v.clinicalNote,
      examFindings: v.examFindings || '',
      assessment: v.assessment,
      plan: v.plan,
      followUp: v.followUp,
      doctorId: v.doctorId,
      status: v.status,
      // 036: already-validated JSON text from the route layer ('' = none).
      vitals: v.vitals || '',
      createdBy,
    });
  return Number(info.lastInsertRowid);
}

export function updateEncounter(id, v) {
  // S13 (OD-S11-02), defense in depth: patient_id is deliberately absent from
  // the SET list — this statement can no longer move an encounter onto a
  // different patient even if a future caller bypasses the route-layer guard.
  // The patient only ever changes by creating a new encounter row.
  db.prepare(
    `UPDATE encounters SET appointment_id=@appointmentId, encounter_date=@date,
       encounter_time=@time, chief_complaint=@chiefComplaint, clinical_note=@clinicalNote, exam_findings=@examFindings,
       assessment=@assessment, plan=@plan, follow_up=@followUp, doctor_id=@doctorId, status=@status, vitals=@vitals, updated_at=datetime('now')
     WHERE id=@id`
  ).run({
    id,
    appointmentId: v.appointmentId,
    date: v.date,
    time: v.time,
    chiefComplaint: v.chiefComplaint,
    clinicalNote: v.clinicalNote,
    examFindings: v.examFindings || '',
    assessment: v.assessment,
    plan: v.plan,
    followUp: v.followUp,
    doctorId: v.doctorId,
    status: v.status,
    vitals: v.vitals || '',
  });
}
