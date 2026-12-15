import { Router } from 'express';
import db from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { can } from '../permissions.js';
import { isoToJalaliDisplay, todayIso } from '../utils/jalaali.js';

const router = Router();

const EXPIRY_SOON_DAYS = 60;

// Inventory items that need attention: low on stock, expired, or expiring within
// EXPIRY_SOON_DAYS. Returned sorted most-urgent-first with per-item detail so the
// dashboard can show *why* each one is flagged (expiry date + remaining qty).
function buildInventoryAlerts(today) {
  const soonCutoff = new Date(new Date(today).getTime() + EXPIRY_SOON_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const rows = db
    .prepare(
      `SELECT id, name, category, qty, unit, low_at, expiry_date
         FROM inventory_items
        WHERE qty <= low_at
           OR (expiry_date IS NOT NULL AND expiry_date <= ?)`
    )
    .all(soonCutoff);

  const alerts = rows.map((r) => {
    const expired = !!r.expiry_date && r.expiry_date < today;
    const expSoon = !!r.expiry_date && !expired && r.expiry_date <= soonCutoff;
    const daysLeft = r.expiry_date
      ? Math.round((new Date(r.expiry_date) - new Date(today)) / 86400000)
      : null;
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      qty: r.qty,
      unit: r.unit,
      lowAt: r.low_at,
      low: r.qty <= r.low_at,
      expiry: r.expiry_date ? isoToJalaliDisplay(r.expiry_date) : null,
      expiryIso: r.expiry_date || null,
      expired,
      expSoon,
      daysLeft,
    };
  });

  const rank = (a) => (a.expired ? 0 : a.expSoon ? 1 : 2);
  alerts.sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.expiryIso && b.expiryIso && a.expiryIso !== b.expiryIso) return a.expiryIso < b.expiryIso ? -1 : 1;
    return a.qty - b.qty;
  });
  return alerts;
}

router.get('/summary', requireAuth, (req, res) => {
  const today = todayIso();
  const monthStart = today.slice(0, 7) + '-01';

  const appointmentsToday = db.prepare(`SELECT COUNT(*) AS n FROM appointments WHERE appt_date = ? AND status = 'scheduled'`).get(today).n;
  const patientsTotal = db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  const lowStockCount = db.prepare('SELECT COUNT(*) AS n FROM inventory_items WHERE qty <= low_at').get().n;

  // Financial figures leave the server only for roles that may view finance —
  // the frontend hiding the tiles is presentation, not authorization.
  const canFinance = can(req.user.role, 'finance', 'view');
  let revenueToday = null;
  let revenueMonth = null;
  let outstandingBalance = null;
  let insuranceOutstanding = null;
  let materialCostMonth = null;
  if (canFinance) {
    revenueToday = db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE type='in' AND txn_date = ?`).get(today).n;
    revenueMonth = db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE type='in' AND txn_date >= ?`).get(monthStart).n;

    const plan = db
      .prepare(
        `SELECT COALESCE(SUM(cost),0) AS gross, COALESCE(SUM(discount),0) AS discount, COALESCE(SUM(insurance_covered),0) AS insuranceCovered
         FROM treatment_plans WHERE status != 'cancelled'`
      )
      .get();
    const patientPaid = db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE type='in' AND method != 'بیمه'`).get().n;
    const refunded = db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE type='out'`).get().n;
    const insurancePaid = db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE type='in' AND method='بیمه'`).get().n;

    outstandingBalance = Math.max(0, plan.gross - plan.discount - plan.insuranceCovered - (patientPaid - refunded));
    insuranceOutstanding = Math.max(0, plan.insuranceCovered - insurancePaid);

    materialCostMonth = db
      .prepare(
        `SELECT COALESCE(SUM(m.qty * m.unit_cost),0) AS n FROM treatment_materials m
         JOIN treatment_plans tp ON tp.id = m.treatment_plan_id WHERE tp.planned_date >= ?`
      )
      .get(monthStart).n;
  }

  const pendingTreatments = db.prepare(`SELECT COUNT(*) AS n FROM treatment_plans WHERE status IN ('proposed','in_progress')`).get().n;

  // Only compute/expose inventory detail for users who may view the inventory.
  const inventoryAlerts = can(req.user.role, 'inventory', 'view') ? buildInventoryAlerts(today) : [];

  res.json({
    appointmentsToday,
    patientsTotal,
    lowStockCount,
    revenueToday,
    revenueMonth,
    outstandingBalance,
    insuranceOutstanding,
    materialCostMonth,
    pendingTreatments,
    inventoryAlerts,
    today,
  });
});

export default router;
