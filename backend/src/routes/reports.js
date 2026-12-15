import { Router } from 'express';
import db from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { can } from '../permissions.js';
import { todayIso } from '../utils/jalaali.js';

const router = Router();

// Revenue and doctor-production figures are financial data: viewing reports is
// not enough, the role must also hold finance:view (same rule as the dashboard).
const requireFinanceView = (req, res, next) => {
  if (!can(req.user.role, 'finance', 'view')) return res.status(403).json({ error: 'دسترسی به اطلاعات مالی ندارید.' });
  next();
};

router.get('/revenue-by-month', requireModule('reports', 'view'), requireFinanceView, (req, res) => {
  const rows = db
    .prepare(
      `SELECT substr(txn_date,1,7) AS month, SUM(CASE WHEN type='in' THEN amount ELSE 0 END) AS income,
              SUM(CASE WHEN type='out' THEN amount ELSE 0 END) AS outgo
       FROM transactions GROUP BY month ORDER BY month DESC LIMIT 6`
    )
    .all();
  res.json(rows.reverse());
});

router.get('/treatment-status', requireModule('reports', 'view'), (req, res) => {
  const rows = db.prepare(`SELECT status, COUNT(*) AS n FROM treatment_plans GROUP BY status`).all();
  res.json(rows);
});

router.get('/top-services', requireModule('reports', 'view'), (req, res) => {
  const rows = db
    .prepare(
      `SELECT treatment AS name, COUNT(*) AS n, SUM(cost) AS total
       FROM treatment_plans WHERE status != 'cancelled' GROUP BY treatment ORDER BY n DESC LIMIT 8`
    )
    .all();
  // Counts are operational; the billed totals are financial.
  const showMoney = can(req.user.role, 'finance', 'view');
  res.json(rows.map((r) => ({ ...r, total: showMoney ? r.total : null })));
});

router.get('/patient-growth', requireModule('reports', 'view'), (req, res) => {
  const rows = db
    .prepare(`SELECT substr(created_at,1,7) AS month, COUNT(*) AS n FROM patients GROUP BY month ORDER BY month DESC LIMIT 6`)
    .all();
  res.json(rows.reverse());
});

router.get('/appointment-status', requireModule('reports', 'view'), (req, res) => {
  const rows = db
    .prepare(`SELECT status, COUNT(*) AS n FROM appointments WHERE appt_date >= date(?, '-30 days') GROUP BY status`)
    .all(todayIso());
  res.json(rows);
});

// Per-doctor production & collected revenue. Optional ISO ?from&?to filter the
// treatment date (planned/done) and the payment date. Production = billed value
// of a doctor's non-cancelled treatments; collected = payments received on those
// treatments (transactions link to treatment_plan_id → its doctor).
const ISO = /^\d{4}-\d{2}-\d{2}$/;
router.get('/doctor-performance', requireModule('reports', 'view'), requireFinanceView, (req, res) => {
  const from = ISO.test(req.query.from) ? req.query.from : null;
  const to = ISO.test(req.query.to) ? req.query.to : null;
  const hasRange = from && to;
  const tpDate = `COALESCE(tp.done_date, tp.planned_date)`;
  const tpRange = hasRange ? `AND ${tpDate} BETWEEN @from AND @to` : '';
  const txRange = hasRange ? `AND t.txn_date BETWEEN @from AND @to` : '';
  // node:sqlite rejects named params absent from the SQL, so only pass them when used.
  const params = hasRange ? { from, to } : {};

  const production = db
    .prepare(
      `SELECT s.id AS doctorId, s.name AS doctorName, s.role AS role,
              COUNT(tp.id) AS treatments,
              COALESCE(SUM(tp.cost), 0) AS gross,
              COALESCE(SUM(tp.discount), 0) AS discount,
              COALESCE(SUM(tp.insurance_covered), 0) AS insurance,
              COALESCE(SUM(tp.cost - tp.discount - tp.insurance_covered), 0) AS patientOwed
       FROM staff s
       LEFT JOIN treatment_plans tp ON tp.doctor_id = s.id AND tp.status != 'cancelled' ${tpRange}
       WHERE s.is_doctor = 1
       GROUP BY s.id ORDER BY gross DESC, s.name`
    )
    .all(params);

  // Credit collected payments to the transaction's own doctor if set, else the
  // linked treatment's doctor.
  const collectedRows = db
    .prepare(
      `SELECT COALESCE(t.doctor_id, tp.doctor_id) AS doctorId, COALESCE(SUM(t.amount), 0) AS collected
       FROM transactions t LEFT JOIN treatment_plans tp ON tp.id = t.treatment_plan_id
       WHERE t.type = 'in' AND COALESCE(t.doctor_id, tp.doctor_id) IS NOT NULL ${txRange}
       GROUP BY COALESCE(t.doctor_id, tp.doctor_id)`
    )
    .all(params);
  const collectedBy = Object.fromEntries(collectedRows.map((r) => [r.doctorId, r.collected]));

  const doctors = production.map((d) => ({ ...d, collected: collectedBy[d.doctorId] || 0 }));

  // Treatments with no doctor assigned (so totals reconcile with finance).
  const unassigned = db
    .prepare(
      `SELECT COUNT(id) AS treatments, COALESCE(SUM(cost),0) AS gross, COALESCE(SUM(discount),0) AS discount,
              COALESCE(SUM(insurance_covered),0) AS insurance, COALESCE(SUM(cost-discount-insurance_covered),0) AS patientOwed
       FROM treatment_plans tp WHERE doctor_id IS NULL AND status != 'cancelled' ${tpRange}`
    )
    .get(params);

  res.json({ doctors, unassigned });
});

export default router;
