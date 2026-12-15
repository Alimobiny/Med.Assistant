import { Router } from 'express';
import db from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

function timeAgo(createdAt) {
  const then = new Date(createdAt.replace(' ', 'T') + 'Z').getTime();
  const diffMin = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (diffMin < 1) return 'هم‌اکنون';
  if (diffMin < 60) return `${diffMin.toLocaleString('en-US')} دقیقه پیش`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour.toLocaleString('en-US')} ساعت پیش`;
  const diffDay = Math.round(diffHour / 24);
  return `${diffDay.toLocaleString('en-US')} روز پیش`;
}

router.get('/', requireAuth, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 200);
  // The clinic manager sees every activity; everyone else sees only their own.
  const isAdmin = req.user?.role === 'admin';
  const base = `SELECT l.id, l.action, l.icon, l.created_at, u.name AS user_name, u.color_id
       FROM activity_log l LEFT JOIN users u ON u.id = l.user_id`;
  const rows = isAdmin
    ? db.prepare(`${base} ORDER BY l.id DESC LIMIT ?`).all(limit)
    : db.prepare(`${base} WHERE l.user_id = ? ORDER BY l.id DESC LIMIT ?`).all(req.user.id, limit);
  res.json(
    rows.map((r) => ({
      id: r.id,
      user: r.user_name || 'سیستم',
      action: r.action,
      icon: r.icon,
      colorId: r.color_id || 0,
      time: timeAgo(r.created_at),
    }))
  );
});

export default router;
