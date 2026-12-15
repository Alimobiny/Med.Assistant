import db from '../db/index.js';

const insertStmt = db.prepare(`INSERT INTO activity_log (user_id, action, icon) VALUES (?, ?, ?)`);

export function logActivity(req, action, icon = 'info') {
  const userId = req.user?.id || null;
  insertStmt.run(userId, action, icon);
}
