import db from '../../db/index.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';

// Data-access layer for the problem list (فهرست مسائل). Every SQL statement
// lives here with bound parameters — routes validate and orchestrate only
// (the established module contract of this repo).

// سیر بیماری columns ride along on every read: how many visits are chained
// to the problem (COUNT over the real links — an unlinked problem reads 0,
// never 1) and when the latest of them happened. LEFT JOIN + GROUP BY keeps
// one row per problem; the patient side is NOT joined because every caller
// already knows the patient.
const SELECT = `
  SELECT p.*, COUNT(ep.encounter_id) AS encounter_count, MAX(e.encounter_date) AS last_encounter_date
  FROM patient_problems p
  LEFT JOIN encounter_problems ep ON ep.problem_id = p.id
  LEFT JOIN encounters e ON e.id = ep.encounter_id
`;

// The list endpoint's Persian status label — the ONLY status semantics in the
// module (nothing derives or constrains transitions; that is the clinician's
// judgement, per the migration 037 doctrine).
export const STATUS_LABELS = {
  active: 'فعال',
  controlled: 'کنترل‌شده',
  resolved: 'برطرف‌شده',
  inactive: 'غیرفعال',
};

export function serializeProblem(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    title: row.title,
    status: row.status,
    statusDisplay: STATUS_LABELS[row.status] || row.status,
    onsetDate: row.onset_date || null,
    onsetDateDisplay: row.onset_date ? isoToJalaliDisplay(row.onset_date) : null,
    note: row.note,
    encounterCount: row.encounter_count ?? 0,
    lastEncounterDate: row.last_encounter_date ? isoToJalaliDisplay(row.last_encounter_date) : null,
    updatedAt: utcStamp(row.updated_at),
  };
}

export function problemRow(id) {
  return db.prepare('SELECT * FROM patient_problems WHERE id = ?').get(id);
}

export function problemById(id) {
  return db.prepare(`${SELECT} WHERE p.id = ? GROUP BY p.id`).get(id);
}

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function encounterRef(id) {
  return db.prepare('SELECT id, patient_id FROM encounters WHERE id = ?').get(id);
}

// List with optional filters; every filter value is bound, never spliced into
// the SQL text (only the fixed WHERE fragments are composed). Newest problem
// first — the clinician's latest assertion is the top of the list.
export function listProblems({ patientId, status } = {}) {
  const where = [];
  const params = [];
  if (patientId) {
    where.push('p.patient_id = ?');
    params.push(patientId);
  }
  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} GROUP BY p.id ORDER BY p.created_at DESC, p.id DESC LIMIT 500`;
  return db.prepare(sql).all(...params);
}

export function insertProblem(v, createdBy) {
  const info = db
    .prepare(
      `INSERT INTO patient_problems (patient_id, title, status, onset_date, note, created_by)
       VALUES (@patientId, @title, @status, @onsetDate, @note, @createdBy)`
    )
    .run({ createdBy, ...v });
  return Number(info.lastInsertRowid);
}

// Defense in depth (the updateEncounter precedent): patient_id is deliberately
// absent from the SET list — this statement can no longer move a problem onto
// a different patient even if a future caller bypasses the route-layer guard.
export function updateProblem(id, v) {
  db.prepare(
    `UPDATE patient_problems SET title=@title, status=@status, onset_date=@onsetDate, note=@note,
       updated_at=datetime('now') WHERE id=@id`
  ).run({ ...v, id });
}

// --- visit ↔ problem links (سیر بیماری) ------------------------------------

// ON CONFLICT DO NOTHING keeps the link idempotent (re-asserting the same
// step of the course never duplicates it); changes tells the caller whether
// THIS call inserted (1) or the link already existed (0).
export function linkEncounter(encounterId, problemId, linkedBy) {
  const info = db
    .prepare(
      `INSERT INTO encounter_problems (encounter_id, problem_id, linked_by)
       VALUES (?, ?, ?) ON CONFLICT (encounter_id, problem_id) DO NOTHING`
    )
    .run(encounterId, problemId, linkedBy ?? null);
  return info.changes;
}

// One link with the problem's patient (for the scope gate) and title (for the
// audit line) — absent link is undefined, the unlink route's 404.
export function linkRow(encounterId, problemId) {
  return db
    .prepare(
      `SELECT ep.encounter_id, ep.problem_id, ep.linked_at, p.patient_id, p.title AS problem_title
       FROM encounter_problems ep JOIN patient_problems p ON p.id = ep.problem_id
       WHERE ep.encounter_id = ? AND ep.problem_id = ?`
    )
    .get(encounterId, problemId);
}

export function deleteLink(encounterId, problemId) {
  const info = db.prepare('DELETE FROM encounter_problems WHERE encounter_id = ? AND problem_id = ?').run(encounterId, problemId);
  return info.changes;
}

// The visit UI's minimal v1 payload: which problems this visit is chained to.
export function problemIdsForEncounter(encounterId) {
  return db.prepare('SELECT problem_id FROM encounter_problems WHERE encounter_id = ? ORDER BY problem_id').all(encounterId).map((r) => r.problem_id);
}

// For the patient-delete guard (routes/patients/deleteGuard.js): the problem
// list is clinical record — it must never be silently destroyed with the
// patient (its FK cascades).
export function problemCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM patient_problems WHERE patient_id = ?').get(patientId).n;
}
