import db, { tx } from '../../db/index.js';

// Data-access layer for the tasks module (routes never touch the DB directly —
// the established Mimosa-safe contract of this repo). Everything here is the
// personal workspace of routes.js («میز کار»): personal_tasks and the versioned
// personal_templates tree — no clinic tables, no patient rows, and every
// statement stays owner-scoped by user_id (a foreign id answers 404, never a
// row).

export function getTask(id, userId) {
  return db.prepare('SELECT * FROM personal_tasks WHERE id = ? AND user_id = ?').get(id, userId);
}

// ?status=open|done|all (default open; the route whitelists req.query.status
// before calling). Ordering: unfinished first, then high priority, then
// earliest due date (no due date last), newest on ties. doneFilter is
// interpolated rather than bound because its value is only ever '' /
// ' AND done = 0' / ' AND done = 1', derived solely from that whitelisted
// status — never client text.
export function listTasks(status, userId) {
  const doneFilter = status === 'all' ? '' : ` AND done = ${status === 'open' ? 0 : 1}`;
  return db
    .prepare(
      `SELECT * FROM personal_tasks WHERE user_id = ?${doneFilter}
       ORDER BY done ASC,
                CASE priority WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END DESC,
                due_date IS NULL ASC,
                due_date ASC,
                id DESC`
    )
    .all(userId);
}

export function insertTask(userId, title, notes, dueDate, priority) {
  return db
    .prepare('INSERT INTO personal_tasks (user_id, title, notes, due_date, priority) VALUES (?, ?, ?, ?, ?)')
    .run(userId, title, notes, dueDate, priority);
}

export function updateTask(id, title, notes, dueDate, priority) {
  db.prepare(
    `UPDATE personal_tasks SET title = ?, notes = ?, due_date = ?, priority = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(title, notes, dueDate, priority, id);
}

// Toggle: completing stamps completed_at, reopening clears it.
export function reopenTask(id) {
  db.prepare(`UPDATE personal_tasks SET done = 0, completed_at = NULL, updated_at = datetime('now') WHERE id = ?`).run(id);
}

export function completeTask(id) {
  db.prepare(`UPDATE personal_tasks SET done = 1, completed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(id);
}

export function deleteTask(id) {
  db.prepare('DELETE FROM personal_tasks WHERE id = ?').run(id);
}

// --- templates -----------------------------------------------------------------

const TEMPLATE_SELECT = `
  SELECT t.id, t.current_version, t.pinned, t.updated_at,
         v.title, v.body, v.tags, v.created_at AS version_created_at
  FROM personal_templates t
  JOIN personal_template_versions v ON v.template_id = t.id AND v.version = t.current_version
`;

export function templateRow(id, userId) {
  return db.prepare(`${TEMPLATE_SELECT} WHERE t.id = ? AND t.user_id = ?`).get(id, userId);
}

// Pinned first, then most recently updated.
export function listTemplates(userId) {
  return db
    .prepare(`${TEMPLATE_SELECT} WHERE t.user_id = ? ORDER BY t.pinned DESC, t.updated_at DESC, t.id DESC`)
    .all(userId);
}

// Template row + its version 1 must land together.
export function createTemplate(userId, title, body, tags) {
  return tx(() => {
    const info = db.prepare('INSERT INTO personal_templates (user_id) VALUES (?)').run(userId);
    db.prepare('INSERT INTO personal_template_versions (template_id, version, title, body, tags) VALUES (?, 1, ?, ?, ?)').run(
      info.lastInsertRowid,
      title,
      body,
      tags
    );
    return info.lastInsertRowid;
  });
}

export function templateFullRow(id, userId) {
  return db.prepare('SELECT * FROM personal_templates WHERE id = ? AND user_id = ?').get(id, userId);
}

export function templateVersionRow(templateId, version) {
  return db.prepare('SELECT * FROM personal_template_versions WHERE template_id = ? AND version = ?').get(templateId, version);
}

// The next immutable version + the pointer bump are ONE unit: the new content
// lands as version n+1 and current_version/pinned move in the same transaction.
export function saveTemplateVersion(id, nextVersion, { title, body, tags, pinned }) {
  tx(() => {
    db.prepare('INSERT INTO personal_template_versions (template_id, version, title, body, tags) VALUES (?, ?, ?, ?, ?)').run(
      id,
      nextVersion,
      title,
      body,
      tags
    );
    db.prepare(`UPDATE personal_templates SET current_version = ?, pinned = ?, updated_at = datetime('now') WHERE id = ?`).run(
      nextVersion,
      pinned,
      id
    );
  });
}

export function templateIdRef(id, userId) {
  return db.prepare('SELECT id FROM personal_templates WHERE id = ? AND user_id = ?').get(id, userId);
}

// Full history, newest version first (read-only on the frontend).
export function listTemplateVersions(templateId) {
  return db.prepare('SELECT * FROM personal_template_versions WHERE template_id = ? ORDER BY version DESC').all(templateId);
}

export function templatePinRow(id, userId) {
  return db.prepare('SELECT id, pinned FROM personal_templates WHERE id = ? AND user_id = ?').get(id, userId);
}

export function setTemplatePinned(id, pinned) {
  db.prepare('UPDATE personal_templates SET pinned = ? WHERE id = ?').run(pinned, id);
}

// The versions cascade away with the template row.
export function deleteTemplate(id) {
  db.prepare('DELETE FROM personal_templates WHERE id = ?').run(id);
}
