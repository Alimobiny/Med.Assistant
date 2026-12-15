import { Router } from 'express';
import db from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { isoToJalaliDisplay } from '../utils/jalaali.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

// Direct messages from the clinic admin to staff. Sending and reviewing sent
// messages are admin-only (like backup); reading one's own inbox is for any
// logged-in user, since that is how a staff member receives them.
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'فقط مدیر مطب می‌تواند پیام ارسال کند.' });
    next();
  });
}

// created_at/read_at are 'YYYY-MM-DD HH:MM:SS'; expose the date (Jalali) + time.
function shape(row) {
  const stamp = (s) => {
    if (!s) return null;
    const date = String(s).slice(0, 10);
    return { at: s, date: isoToJalaliDisplay(date), time: String(s).slice(11, 16) };
  };
  return {
    id: row.id,
    body: row.body,
    fromUserId: row.from_user_id,
    fromName: row.from_name || null,
    toUserId: row.to_user_id,
    toName: row.to_name || null,
    staffId: row.staff_id,
    created: stamp(row.created_at),
    read: stamp(row.read_at),
    isRead: !!row.read_at,
  };
}

// --- admin: send a message to a staff member (by staff id) ---
router.post('/', requireAdmin, (req, res) => {
  const body = String(req.body?.body || '').trim();
  const staffId = req.body?.staffId;
  if (!body) return res.status(400).json({ error: 'متن پیام را وارد کنید.' });
  if (body.length > 2000) return res.status(400).json({ error: 'متن پیام طولانی است.' });

  const staff = db.prepare('SELECT id, name, user_id FROM staff WHERE id = ?').get(staffId);
  if (!staff) return res.status(404).json({ error: 'کارمند یافت نشد.' });
  if (!staff.user_id) return res.status(400).json({ error: 'این کارمند حساب کاربری ندارد؛ ابتدا برایش «دسترسی ورود» بسازید.' });

  const info = db
    .prepare('INSERT INTO staff_messages (from_user_id, to_user_id, staff_id, body) VALUES (?, ?, ?, ?)')
    .run(req.user.id, staff.user_id, staff.id, body);

  logActivity(req, `به «${staff.name}» پیام فرستاد`, 'send');
  const row = db.prepare(SELECT_ONE).get(info.lastInsertRowid);
  res.status(201).json(shape(row));
});

const SELECT_BASE = `
  SELECT m.*, uf.name AS from_name, ut.name AS to_name
  FROM staff_messages m
  LEFT JOIN users uf ON uf.id = m.from_user_id
  LEFT JOIN users ut ON ut.id = m.to_user_id
`;
const SELECT_ONE = `${SELECT_BASE} WHERE m.id = ?`;

// --- admin: every message sent to a given staff member (the conversation) ---
router.get('/staff/:staffId', requireAdmin, (req, res) => {
  const rows = db.prepare(`${SELECT_BASE} WHERE m.staff_id = ? ORDER BY m.created_at ASC, m.id ASC`).all(req.params.staffId);
  res.json(rows.map(shape));
});

// --- admin: all sent messages, newest first (history overview) ---
router.get('/sent', requireAdmin, (req, res) => {
  const rows = db.prepare(`${SELECT_BASE} WHERE m.from_user_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200`).all(req.user.id);
  res.json(rows.map(shape));
});

// --- recipient: my inbox ---
router.get('/inbox', requireAuth, (req, res) => {
  const rows = db.prepare(`${SELECT_BASE} WHERE m.to_user_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 100`).all(req.user.id);
  res.json(rows.map(shape));
});

// --- recipient: unread count (drives the topbar bell) ---
router.get('/unread-count', requireAuth, (req, res) => {
  const unread = db.prepare('SELECT COUNT(*) AS n FROM staff_messages WHERE to_user_id = ? AND read_at IS NULL').get(req.user.id).n;
  // Also count messages from the last 24h (read or not). The bell stays visible
  // for that window, so a staff member who just glances at a message doesn't lose
  // it the instant it's marked read — they can still re-open it for a day.
  const recent = db
    .prepare("SELECT COUNT(*) AS n FROM staff_messages WHERE to_user_id = ? AND created_at >= datetime('now', '-24 hours')")
    .get(req.user.id).n;
  res.json({ count: unread, recent });
});

// --- recipient: mark all my unread as read (opening the notifications) ---
router.post('/read-all', requireAuth, (req, res) => {
  db.prepare(`UPDATE staff_messages SET read_at = datetime('now') WHERE to_user_id = ? AND read_at IS NULL`).run(req.user.id);
  res.json({ ok: true });
});

export default router;
