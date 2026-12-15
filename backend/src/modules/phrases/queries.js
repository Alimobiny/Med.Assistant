import db from '../../db/index.js';

// Data-access layer for the phrases module (RULES.md #3: SQL lives here, routes
// never touch the DB directly). «عبارات پرکاربرد» are the signed-in user's
// personal quick snippets — no clinic tables, no patient rows, and every
// statement stays owner-scoped by user_id (a foreign id answers 404, never a
// row — same contract as the desk and the personal knowledge library).

export function getPhrase(id, userId) {
  return db.prepare('SELECT * FROM phrases WHERE id = ? AND user_id = ?').get(id, userId);
}

// Most recently updated first (a freshly edited phrase floats to the top of
// the picker; no pin/usage tracking by design — the set is meant to stay tiny).
export function listPhrases(userId) {
  return db
    .prepare('SELECT * FROM phrases WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
    .all(userId);
}

export function insertPhrase(userId, title, body) {
  return db.prepare('INSERT INTO phrases (user_id, title, body) VALUES (?, ?, ?)').run(userId, title, body);
}

export function updatePhrase(id, title, body) {
  db.prepare(`UPDATE phrases SET title = ?, body = ?, updated_at = datetime('now') WHERE id = ?`).run(title, body, id);
}

export function deletePhrase(id) {
  db.prepare('DELETE FROM phrases WHERE id = ?').run(id);
}
