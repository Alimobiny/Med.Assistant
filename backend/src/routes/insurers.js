import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { currentJalaliYear, jalaliYearOfIso, isoToJalaliDisplay } from '../utils/jalaali.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

const PRESETS = {
  '#1b7f9e': { bg: '#e8f3f6', icon: 'health_and_safety' },
  '#2c8a52': { bg: '#eef7f1', icon: 'medical_services' },
  '#7a5cbf': { bg: '#f1ecfa', icon: 'verified_user' },
  '#c2671f': { bg: '#fdf0e6', icon: 'shield' },
  '#3a7bd5': { bg: '#e9eff8', icon: 'account_balance' },
  '#cc3d34': { bg: '#fdeceb', icon: 'emergency' },
};

// Insurance the insurer has committed to cover for this patient in the current
// Persian year (sum of insurance_covered on non-cancelled plans dated this year).
function usedCeilingThisYear(patientId) {
  const cy = currentJalaliYear();
  const rows = db
    .prepare(`SELECT insurance_covered AS c, planned_date AS d FROM treatment_plans WHERE patient_id = ? AND status != 'cancelled'`)
    .all(patientId);
  return rows.filter((r) => r.d && jalaliYearOfIso(r.d) === cy).reduce((s, r) => s + r.c, 0);
}

function insurerYearCoverage(insurerId) {
  const cy = currentJalaliYear();
  const rows = db
    .prepare(
      `SELECT tp.insurance_covered AS c, tp.planned_date AS d FROM treatment_plans tp
       JOIN patients p ON p.id = tp.patient_id
       WHERE p.insurer_id = ? AND tp.status != 'cancelled'`
    )
    .all(insurerId);
  return rows.filter((r) => r.d && jalaliYearOfIso(r.d) === cy).reduce((s, r) => s + r.c, 0);
}

function serialize(row) {
  const patientCount = db.prepare('SELECT COUNT(*) AS n FROM patients WHERE insurer_id = ?').get(row.id).n;
  const yearCoverage = insurerYearCoverage(row.id);
  const claimsPaid = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM insurance_claims WHERE insurer_id = ? AND status = 'paid'`)
    .get(row.id).total;
  const totalCommitted = db
    .prepare(
      `SELECT COALESCE(SUM(tp.insurance_covered), 0) AS total FROM treatment_plans tp
       JOIN patients p ON p.id = tp.patient_id
       WHERE p.insurer_id = ? AND tp.status != 'cancelled'`
    )
    .get(row.id).total;
  const pendingClaimsCount = db
    .prepare(`SELECT COUNT(*) AS n FROM insurance_claims WHERE insurer_id = ? AND status IN ('pending','submitted','approved')`)
    .get(row.id).n;
  // Total annual ceiling capacity across this insurer's patients.
  const ceilingCapacity = row.annual_ceiling > 0 ? row.annual_ceiling * patientCount : 0;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    color: row.color,
    bg: row.bg,
    icon: row.icon,
    coveragePercent: row.coverage_percent,
    annualCeiling: row.annual_ceiling,
    phone: row.phone || '',
    contractNo: row.contract_no || '',
    note: row.note || '',
    active: !!row.active,
    patients: patientCount,
    yearCoverage,
    ceilingCapacity,
    ceilingUsedPercent: ceilingCapacity > 0 ? Math.min(100, Math.round((yearCoverage / ceilingCapacity) * 100)) : 0,
    pending: Math.max(0, totalCommitted - claimsPaid),
    pendingClaimsCount,
  };
}

function shareForCoverage(price, coveragePercent) {
  return Math.max(0, Math.round(price * (1 - coveragePercent / 100)));
}

router.get('/', requireModule('insurance', 'view'), (req, res) => {
  res.json(db.prepare('SELECT * FROM insurers ORDER BY type, id').all().map(serialize));
});

// Rich detail for one insurer: its patients (with per-patient annual ceiling usage)
// and every claim raised against it.
router.get('/:id/detail', requireModule('insurance', 'view'), (req, res) => {
  const row = db.prepare('SELECT * FROM insurers WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });

  const patients = db.prepare('SELECT * FROM patients WHERE insurer_id = ? ORDER BY name').all(row.id).map((p) => {
    const used = usedCeilingThisYear(p.id);
    return {
      id: p.id,
      name: p.name,
      code: p.code,
      insuranceNumber: p.insurance_number || '—',
      insuranceExpiry: p.insurance_expiry ? isoToJalaliDisplay(p.insurance_expiry) : '—',
      expired: p.insurance_expiry ? p.insurance_expiry < new Date().toISOString().slice(0, 10) : false,
      usedCeiling: used,
      remainingCeiling: row.annual_ceiling > 0 ? Math.max(0, row.annual_ceiling - used) : null,
    };
  });

  const claims = db
    .prepare(
      `SELECT c.*, p.name AS patient_name, tp.treatment AS treatment_name
       FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN treatment_plans tp ON tp.id = c.treatment_plan_id
       WHERE c.insurer_id = ? ORDER BY c.created_at DESC`
    )
    .all(row.id)
    .map((c) => ({
      id: c.id,
      patientName: c.patient_name,
      treatmentName: c.treatment_name,
      amount: c.amount,
      status: c.status,
      submittedDate: c.submitted_date ? isoToJalaliDisplay(c.submitted_date) : null,
    }));

  res.json({ insurer: serialize(row), patients, claims });
});

router.post('/', requireModule('insurance', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام بیمه را وارد کنید.' });
  const name = b.name.trim();
  if (db.prepare('SELECT 1 FROM insurers WHERE name = ?').get(name)) return res.status(409).json({ error: 'این بیمه قبلاً تعریف شده است.' });
  const meta = PRESETS[b.preset] || PRESETS['#1b7f9e'];
  const coveragePercent = Math.min(100, Math.max(0, Number(b.coveragePercent) || 0)) || 70;
  const type = b.type === 'basic' ? 'basic' : 'supplementary';
  const annualCeiling = Math.max(0, Number(b.annualCeiling) || 0);

  // Insurer + one share row per service, atomically — a partial share list
  // silently means 0% coverage for the missing services.
  const info = tx(() => {
    const r = db
      .prepare(
        `INSERT INTO insurers (name, type, color, bg, icon, coverage_percent, annual_ceiling, phone, contract_no, note, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(name, type, b.preset || '#1b7f9e', meta.bg, meta.icon, coveragePercent, annualCeiling, b.phone || null, b.contractNo || null, b.note || null);

    const services = db.prepare('SELECT id, price FROM services').all();
    const insertShare = db.prepare('INSERT INTO service_shares (service_id, insurer_id, amount) VALUES (?, ?, ?)');
    services.forEach((s) => insertShare.run(s.id, r.lastInsertRowid, shareForCoverage(s.price, coveragePercent)));
    return r;
  });

  logActivity(req, `بیمه «${name}» (${type === 'basic' ? 'پایه' : 'تکمیلی'}) را به فهرست بیمه‌ها افزود`, 'verified_user');
  res.status(201).json(serialize(db.prepare('SELECT * FROM insurers WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/:id', requireModule('insurance', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM insurers WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام بیمه را وارد کنید.' });
  const name = b.name.trim();
  if (name !== row.name && db.prepare('SELECT 1 FROM insurers WHERE name = ? AND id != ?').get(name, row.id)) {
    return res.status(409).json({ error: 'این بیمه قبلاً تعریف شده است.' });
  }
  const meta = PRESETS[b.preset] || PRESETS[row.color] || PRESETS['#1b7f9e'];
  const coveragePercent = b.coveragePercent !== undefined ? Math.min(100, Math.max(0, Number(b.coveragePercent) || 0)) : row.coverage_percent;
  const type = b.type === 'basic' || b.type === 'supplementary' ? b.type : row.type;
  const annualCeiling = b.annualCeiling !== undefined ? Math.max(0, Number(b.annualCeiling) || 0) : row.annual_ceiling;

  db.prepare(
    `UPDATE insurers SET name=?, type=?, color=?, bg=?, icon=?, coverage_percent=?, annual_ceiling=?, phone=?, contract_no=?, note=? WHERE id=?`
  ).run(
    name,
    type,
    b.preset || row.color,
    meta.bg,
    meta.icon,
    coveragePercent,
    annualCeiling,
    b.phone !== undefined ? b.phone || null : row.phone,
    b.contractNo !== undefined ? b.contractNo || null : row.contract_no,
    b.note !== undefined ? b.note || null : row.note,
    row.id
  );

  if (b.reapplyToServices) {
    const services = db.prepare('SELECT id, price FROM services').all();
    const upsertShare = db.prepare(
      `INSERT INTO service_shares (service_id, insurer_id, amount) VALUES (?, ?, ?)
       ON CONFLICT(service_id, insurer_id) DO UPDATE SET amount = excluded.amount`
    );
    services.forEach((s) => upsertShare.run(s.id, row.id, shareForCoverage(s.price, coveragePercent)));
  }

  logActivity(req, `اطلاعات بیمه «${name}» را ویرایش کرد`, 'edit');
  res.json(serialize(db.prepare('SELECT * FROM insurers WHERE id = ?').get(row.id)));
});

router.patch('/:id/active', requireModule('insurance', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM insurers WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const active = req.body?.active ? 1 : 0;
  db.prepare('UPDATE insurers SET active = ? WHERE id = ?').run(active, row.id);
  logActivity(req, `بیمه «${row.name}» را ${active ? 'فعال' : 'غیرفعال'} کرد`, 'verified_user');
  res.json(serialize(db.prepare('SELECT * FROM insurers WHERE id = ?').get(row.id)));
});

router.delete('/:id', requireModule('insurance', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM insurers WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  // insurance_claims cascade on insurer delete: removing an insurer with claims
  // would silently erase its whole claims history while the booked income
  // transactions stay — reconciliation would be permanently wrong. Deactivate
  // instead of deleting once real data references it.
  const claims = db.prepare('SELECT COUNT(*) AS n FROM insurance_claims WHERE insurer_id = ?').get(row.id).n;
  if (claims > 0) {
    return res.status(400).json({
      error: `این بیمه ${claims.toLocaleString('en-US')} مطالبهٔ ثبت‌شده دارد و حذف آن سابقهٔ مالی را از بین می‌برد؛ به‌جای حذف، آن را غیرفعال کنید.`,
    });
  }
  const patients = db.prepare('SELECT COUNT(*) AS n FROM patients WHERE insurer_id = ?').get(row.id).n;
  if (patients > 0) {
    return res.status(400).json({
      error: `${patients.toLocaleString('en-US')} بیمار تحت پوشش این بیمه هستند؛ ابتدا بیمهٔ آن‌ها را تغییر دهید یا بیمه را غیرفعال کنید.`,
    });
  }
  db.prepare('DELETE FROM insurers WHERE id = ?').run(row.id);
  logActivity(req, `بیمه «${row.name}» را حذف کرد`, 'verified_user');
  res.json({ ok: true });
});

export default router;
