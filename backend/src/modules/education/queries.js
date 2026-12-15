import db from '../../db/index.js';

// «آموزش بیمار» (M16/D6) — all SQL. The SNAPSHOT doctrine lives in the
// migration header (051): shares copy title/body/sources AT SHARE TIME; the
// live knowledge item may evolve freely afterwards — patients only ever see
// the version that was deliberately sent.

export function patientRef(patientId) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(patientId) || null;
}

// The sharer may share their OWN personal items or clinic-scope items —
// never another user's personal item (checked by the caller via this row).
export function sharableItem(itemId) {
  return (
    db
      .prepare(
        `SELECT i.id, i.user_id, i.scope, v.title, v.type, v.body
         FROM knowledge_items i
         JOIN knowledge_item_versions v ON v.item_id = i.id AND v.version = i.current_version
         WHERE i.id = ? AND i.archived = 0`
      )
      .get(itemId) || null
  );
}

// Sources linked to the CURRENT version — snapshotted to {title, link, year}.
export function sourcesForItem(itemId) {
  return db
    .prepare(
      `SELECT s.title, s.link, s.year
       FROM knowledge_item_versions v
       JOIN knowledge_version_sources vs ON vs.version_id = v.id
       JOIN knowledge_sources s ON s.id = vs.source_id
       WHERE v.item_id = ? AND v.version = (SELECT current_version FROM knowledge_items WHERE id = ?)
       ORDER BY s.id`
    )
    .all(itemId, itemId)
    .map((s) => ({ title: s.title, link: s.link || '', year: s.year || '' }));
}

export function sharesForPatient(patientId) {
  return db
    .prepare(
      `SELECT e.*, p.name AS patient_name, u.name AS shared_by_name
       FROM patient_education_shares e
       JOIN patients p ON p.id = e.patient_id
       LEFT JOIN users u ON u.id = e.shared_by
       WHERE e.patient_id = ? ORDER BY e.shared_at DESC, e.id DESC`
    )
    .all(patientId);
}

// The patient-side list — WHERE carries the patient id itself (404 semantics
// for anyone else's rows, never a 403 existence oracle).
export function sharesForPortal(patientId) {
  return db
    .prepare('SELECT * FROM patient_education_shares WHERE patient_id = ? ORDER BY shared_at DESC, id DESC LIMIT 100')
    .all(patientId);
}

export function insertShare({ patientId, itemId, sharedBy, title, content, sourcesJson }) {
  const r = db
    .prepare(
      `INSERT INTO patient_education_shares (patient_id, knowledge_item_id, shared_by, title, content, sources_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(patientId, itemId, sharedBy, title, content, sourcesJson);
  return db.prepare('SELECT * FROM patient_education_shares WHERE id = ?').get(Number(r.lastInsertRowid));
}

// For the patient-delete guard (routes/patients/deleteGuard.js): what the
// clinic shared with a patient is part of the care record.
export function educationShareCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM patient_education_shares WHERE patient_id = ?').get(patientId).n;
}
