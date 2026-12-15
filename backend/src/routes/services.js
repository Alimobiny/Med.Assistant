import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

// Every service's insurer shares in ONE query, keyed by service id. Callers that
// serialize a list must build this once and pass it in, instead of firing a
// query per row.
function allShares() {
  const map = new Map();
  for (const s of db
    .prepare(`SELECT s.service_id, i.name AS insurerName, s.amount FROM service_shares s JOIN insurers i ON i.id = s.insurer_id`)
    .all()) {
    if (!map.has(s.service_id)) map.set(s.service_id, {});
    map.get(s.service_id)[s.insurerName] = s.amount;
  }
  return map;
}

function sharesFor(serviceId) {
  const shares = db
    .prepare(`SELECT i.name AS insurerName, s.amount FROM service_shares s JOIN insurers i ON i.id = s.insurer_id WHERE s.service_id = ?`)
    .all(serviceId);
  const shareMap = {};
  shares.forEach((s) => { shareMap[s.insurerName] = s.amount; });
  return shareMap;
}

// `shares` is passed in for list responses; single-row responses look it up.
function serialize(row, shares) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    price: row.price,
    active: !!row.active,
    shares: shares ?? sharesFor(row.id),
  };
}

router.get('/', requireModule('services', 'view'), (req, res) => {
  const rows = req.query.activeOnly
    ? db.prepare('SELECT * FROM services WHERE active = 1 ORDER BY category, name').all()
    : db.prepare('SELECT * FROM services ORDER BY category, name').all();
  const shares = allShares();
  res.json(rows.map((r) => serialize(r, shares.get(r.id) || {})));
});

function upsertShares(serviceId, price, sharesInput) {
  const insurers = db.prepare('SELECT id, name, coverage_percent FROM insurers').all();
  const upsert = db.prepare(
    `INSERT INTO service_shares (service_id, insurer_id, amount) VALUES (?, ?, ?)
     ON CONFLICT(service_id, insurer_id) DO UPDATE SET amount = excluded.amount`
  );
  for (const ins of insurers) {
    const raw = sharesInput?.[ins.name];
    const defaultShare = Math.max(0, Math.round(price * (1 - ins.coverage_percent / 100)));
    const amount = raw === undefined || raw === null || raw === '' || Number.isNaN(Number(raw)) ? defaultShare : Number(raw);
    upsert.run(serviceId, ins.id, amount);
  }
}

router.post('/', requireModule('services', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام خدمت را وارد کنید.' });
  // `!price` used to let NEGATIVE numbers through (they are truthy) — pinned
  // as a characterization in S15, closed here: the price must be a finite
  // positive number (same rule the client-side form already enforces).
  const price = Number(b.price);
  if (!Number.isFinite(price) || price <= 0) {
    return res.status(400).json({ error: 'قیمت باید عددی بزرگ‌تر از صفر باشد.' });
  }

  // Service + its per-insurer shares are one unit: a mid-loop failure must not
  // leave a priced service whose insurer shares reflect nothing or an old price.
  // Category fallback is «عمومی» (M17): the dental-era «ترمیمی» only makes
  // sense for teeth, and a general clinic files most of its work here.
  const info = tx(() => {
    const r = db.prepare('INSERT INTO services (name, category, price) VALUES (?, ?, ?)').run(b.name.trim(), b.category || 'عمومی', price);
    upsertShares(r.lastInsertRowid, price, b.shares);
    return r;
  });
  logActivity(req, `خدمت «${b.name.trim()}» را به فهرست خدمات افزود`, 'request_quote');
  res.status(201).json(serialize(db.prepare('SELECT * FROM services WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/:id', requireModule('services', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام خدمت را وارد کنید.' });
  // Same rule as POST: an EXPLICIT price must be a finite positive number;
  // only an absent/empty price falls back to the stored one. (`Number(0) ||
  // row.price` used to silently keep the old price on a zero/NaN — a hidden
  // error the caller never learned about.)
  let price = row.price;
  if (b.price !== undefined && b.price !== null && b.price !== '') {
    price = Number(b.price);
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: 'قیمت باید عددی بزرگ‌تر از صفر باشد.' });
    }
  }
  tx(() => {
    db.prepare('UPDATE services SET name=?, category=?, price=? WHERE id=?').run(b.name.trim(), b.category || row.category, price, row.id);
    upsertShares(row.id, price, b.shares);
  });
  logActivity(req, `تعرفه خدمت «${b.name.trim()}» را به‌روزرسانی کرد`, 'request_quote');
  res.json(serialize(db.prepare('SELECT * FROM services WHERE id = ?').get(row.id)));
});

router.patch('/:id/active', requireModule('services', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const active = req.body?.active ? 1 : 0;
  db.prepare('UPDATE services SET active = ? WHERE id = ?').run(active, row.id);
  logActivity(req, `خدمت «${row.name}» را ${active ? 'فعال' : 'غیرفعال'} کرد`, 'request_quote');
  res.json(serialize(db.prepare('SELECT * FROM services WHERE id = ?').get(row.id)));
});

router.delete('/:id', requireModule('services', 'full'), (req, res) => {
  // AUDIT-01 (S13): a missing id used to answer {ok:true} — a false success.
  // ok is only honest after a real delete, and the delete leaves its trail.
  const row = db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'خدمت یافت نشد.' });
  db.prepare('DELETE FROM services WHERE id = ?').run(row.id);
  logActivity(req, `خدمت «${row.name}» را حذف کرد`, 'request_quote');
  res.json({ ok: true });
});

export default router;
