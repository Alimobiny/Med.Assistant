import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { isoToJalaliDisplay, jalaliToIso, isValidJalaliDate, todayIso } from '../utils/jalaali.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

const EXPIRY_SOON_DAYS = 60;

function isExpSoon(expiryDate) {
  if (!expiryDate) return false;
  const days = (new Date(expiryDate) - new Date(todayIso())) / 86400000;
  // Already-expired stock is "expired", not also "expiring soon" — without the
  // lower bound the same item was counted in both summary buckets.
  return days >= 0 && days <= EXPIRY_SOON_DAYS;
}

function serialize(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    brand: row.brand || '—',
    supplier: row.supplier || '—',
    lot: row.lot || '—',
    expiry: row.expiry_date ? isoToJalaliDisplay(row.expiry_date) : null,
    expiryIso: row.expiry_date || null,
    qty: row.qty,
    unit: row.unit,
    price: row.price,
    value: row.qty * row.price,
    lowAt: row.low_at,
    low: row.qty <= row.low_at,
    expSoon: isExpSoon(row.expiry_date),
    expired: row.expiry_date ? row.expiry_date < todayIso() : false,
  };
}

router.get('/', requireModule('inventory', 'view'), (req, res) => {
  const { category } = req.query;
  const rows = category
    ? db.prepare('SELECT * FROM inventory_items WHERE category = ? ORDER BY name').all(category)
    : db.prepare('SELECT * FROM inventory_items ORDER BY category, name').all();
  res.json(rows.map(serialize));
});

router.get('/summary', requireModule('inventory', 'view'), (req, res) => {
  const rows = db.prepare('SELECT * FROM inventory_items').all();
  const summary = {
    totalItems: rows.length,
    totalValue: rows.reduce((sum, r) => sum + r.qty * r.price, 0),
    lowStockCount: rows.filter((r) => r.qty <= r.low_at).length,
    expiringSoonCount: rows.filter((r) => isExpSoon(r.expiry_date)).length,
    expiredCount: rows.filter((r) => r.expiry_date && r.expiry_date < todayIso()).length,
  };
  const byCategory = {};
  for (const r of rows) {
    byCategory[r.category] = byCategory[r.category] || { count: 0, value: 0 };
    byCategory[r.category].count += 1;
    byCategory[r.category].value += r.qty * r.price;
  }
  res.json({ ...summary, byCategory });
});

router.get('/:id/movements', requireModule('inventory', 'view'), (req, res) => {
  const rows = db
    .prepare(
      `SELECT m.id, m.qty, m.type, m.reason, m.created_at AS createdAt, p.name AS patientName
       FROM inventory_movements m LEFT JOIN patients p ON p.id = m.patient_id
       WHERE m.item_id = ? ORDER BY m.created_at DESC LIMIT 100`
    )
    .all(req.params.id);
  res.json(rows.map((r) => ({ ...r, dateDisplay: isoToJalaliDisplay(r.createdAt.slice(0, 10)) })));
});

router.post('/', requireModule('inventory', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام کالا را وارد کنید.' });
  // مرور خلاف‌گر 2026-11-03، یافتهٔ ۴: تاریخ انقضای جلالیِ ناموجود قبلاً
  // بی‌صدا به تاریخِ غلتیده تبدیل می‌شد (jalaliToIso لخت).
  if (b.expiry && !isValidJalaliDate(b.expiry)) return res.status(400).json({ error: 'تاریخ انقضا معتبر نیست.' });
  const info = db
    .prepare(
      `INSERT INTO inventory_items (name, category, brand, supplier, lot, expiry_date, qty, unit, price, low_at)
       VALUES (@name, @category, @brand, @supplier, @lot, @expiry, @qty, @unit, @price, @lowAt)`
    )
    .run({
      name: b.name.trim(),
      category: b.category || 'ملزومات مصرفی عمومی',
      brand: b.brand || null,
      supplier: b.supplier || null,
      lot: b.lot || null,
      expiry: b.expiry ? jalaliToIso(b.expiry) : null,
      qty: Number(b.qty) || 0,
      unit: b.unit || 'عدد',
      price: Number(b.price) || 0,
      lowAt: Number(b.lowAt) || 5,
    });
  logActivity(req, `کالای «${b.name.trim()}» را به انبار افزود`, 'add_box');
  res.status(201).json(serialize(db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/:id', requireModule('inventory', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'کالا یافت نشد.' });
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام کالا را وارد کنید.' });
  if (b.expiry && !isValidJalaliDate(b.expiry)) return res.status(400).json({ error: 'تاریخ انقضا معتبر نیست.' });

  db.prepare(
    `UPDATE inventory_items SET name=@name, category=@category, brand=@brand, supplier=@supplier, lot=@lot,
       expiry_date=@expiry, unit=@unit, price=@price, low_at=@lowAt WHERE id=@id`
  ).run({
    id: row.id,
    name: b.name.trim(),
    category: b.category || row.category,
    brand: b.brand ?? row.brand,
    supplier: b.supplier ?? row.supplier,
    lot: b.lot ?? row.lot,
    expiry: b.expiry !== undefined ? (b.expiry ? jalaliToIso(b.expiry) : null) : row.expiry_date,
    unit: b.unit || row.unit,
    price: b.price !== undefined ? Number(b.price) || 0 : row.price,
    lowAt: b.lowAt !== undefined ? Number(b.lowAt) || 0 : row.low_at,
  });

  logActivity(req, `مشخصات کالای «${b.name.trim()}» را ویرایش کرد`, 'edit');
  res.json(serialize(db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(row.id)));
});

router.post('/:id/movement', requireModule('inventory', 'edit'), (req, res) => {
  const { qty, type, reason, patientId } = req.body || {};
  const n = Number(qty);
  if (!n || n <= 0) return res.status(400).json({ error: 'تعداد را وارد کنید.' });
  if (!['in', 'out'].includes(type)) return res.status(400).json({ error: 'نوع تراکنش نامعتبر است.' });

  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'کالا یافت نشد.' });
  if (type === 'out' && item.qty < n) return res.status(400).json({ error: 'موجودی کافی نیست.' });

  const newQty = type === 'in' ? item.qty + n : item.qty - n;
  // Stock adjustment + its audit movement must land together or not at all.
  tx(() => {
    db.prepare('UPDATE inventory_items SET qty = ? WHERE id = ?').run(newQty, item.id);
    db.prepare('INSERT INTO inventory_movements (item_id, qty, type, reason, patient_id) VALUES (?, ?, ?, ?, ?)').run(
      item.id,
      n,
      type,
      reason || null,
      patientId || null
    );
  });

  const action = type === 'in' ? `ورود ${n.toLocaleString('en-US')} ${item.unit} «${item.name}» به انبار` : `خروج ${n.toLocaleString('en-US')} ${item.unit} «${item.name}» از انبار`;
  logActivity(req, action, type === 'in' ? 'login' : 'logout');

  res.json(serialize(db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(item.id)));
});

router.delete('/:id', requireModule('inventory', 'full'), (req, res) => {
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'یافت نشد.' });
  // treatment_materials references this item with ON DELETE RESTRICT; without
  // this check the FK violation surfaced as an English 500.
  const used = db.prepare('SELECT COUNT(*) AS n FROM treatment_materials WHERE inventory_item_id = ?').get(item.id).n;
  if (used > 0) {
    return res.status(400).json({ error: `«${item.name}» در ${used.toLocaleString('en-US')} درمان مصرف شده و قابل حذف نیست.` });
  }
  db.prepare('DELETE FROM inventory_items WHERE id = ?').run(item.id);
  logActivity(req, `کالای «${item.name}» را از انبار حذف کرد`, 'inventory_2');
  res.json({ ok: true });
});

export default router;
