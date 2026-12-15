import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { isoToJalaliDisplay, todayIso } from '../utils/jalaali.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

const SELECT = `
  SELECT c.*, p.name AS patient_name, i.name AS insurer_name, tp.treatment AS treatment_name
  FROM insurance_claims c
  JOIN patients p ON p.id = c.patient_id
  JOIN insurers i ON i.id = c.insurer_id
  JOIN treatment_plans tp ON tp.id = c.treatment_plan_id
`;

function serialize(row) {
  return {
    id: row.id,
    treatmentPlanId: row.treatment_plan_id,
    treatmentName: row.treatment_name,
    insurerId: row.insurer_id,
    insurerName: row.insurer_name,
    patientId: row.patient_id,
    patientName: row.patient_name,
    amount: row.amount,
    status: row.status,
    submittedDate: row.submitted_date ? isoToJalaliDisplay(row.submitted_date) : null,
    resolvedDate: row.resolved_date ? isoToJalaliDisplay(row.resolved_date) : null,
    note: row.note || '',
  };
}

router.get('/', requireModule('insurance', 'view'), (req, res) => {
  const { insurerId, status } = req.query;
  let sql = SELECT;
  const params = [];
  const clauses = [];
  if (insurerId) { clauses.push('c.insurer_id = ?'); params.push(insurerId); }
  if (status) { clauses.push('c.status = ?'); params.push(status); }
  if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
  sql += ' ORDER BY c.created_at DESC';
  res.json(db.prepare(sql).all(...params).map(serialize));
});

router.post('/', requireModule('insurance', 'edit'), (req, res) => {
  const b = req.body || {};
  const plan = db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(b.treatmentPlanId);
  if (!plan) return res.status(404).json({ error: 'طرح درمان یافت نشد.' });
  const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(plan.patient_id);
  if (!patient?.insurer_id) return res.status(400).json({ error: 'این بیمار بیمه‌ای ثبت‌شده ندارد.' });
  const amount = Number(b.amount) || plan.insurance_covered;
  if (!amount) return res.status(400).json({ error: 'مبلغ مطالبه معتبر نیست.' });

  const info = db
    .prepare(
      `INSERT INTO insurance_claims (treatment_plan_id, insurer_id, patient_id, amount, status, submitted_date, note)
       VALUES (?, ?, ?, ?, 'submitted', ?, ?)`
    )
    .run(plan.id, patient.insurer_id, patient.id, amount, todayIso(), b.note || null);

  logActivity(req, `مطالبه بیمه‌ای برای «${patient.name}» به مبلغ ${amount.toLocaleString('en-US')} تومان ثبت کرد`, 'verified_user');
  res.status(201).json(serialize(db.prepare(`${SELECT} WHERE c.id = ?`).get(info.lastInsertRowid)));
});

router.patch('/:id/status', requireModule('insurance', 'edit'), (req, res) => {
  const { status } = req.body || {};
  if (!['pending', 'submitted', 'approved', 'rejected', 'paid'].includes(status)) {
    return res.status(400).json({ error: 'وضعیت نامعتبر است.' });
  }
  const claim = db.prepare('SELECT * FROM insurance_claims WHERE id = ?').get(req.params.id);
  if (!claim) return res.status(404).json({ error: 'یافت نشد.' });
  const resolvedDate = ['approved', 'rejected', 'paid'].includes(status) ? todayIso() : claim.resolved_date;
  // Record the incoming payment only on the actual transition into "paid" —
  // re-submitting "paid" (a double click, a page re-sync) must not book the
  // same insurance income twice. Status update + transaction are one unit.
  tx(() => {
    db.prepare('UPDATE insurance_claims SET status = ?, resolved_date = ? WHERE id = ?').run(status, resolvedDate, claim.id);
    if (status === 'paid' && claim.status !== 'paid') {
      db.prepare(
        `INSERT INTO transactions (patient_id, treatment_plan_id, description, method, amount, type, txn_date)
         VALUES (?, ?, ?, 'بیمه', ?, 'in', ?)`
      ).run(claim.patient_id, claim.treatment_plan_id, 'دریافتی از بیمه', claim.amount, todayIso());
    }
  });

  res.json(serialize(db.prepare(`${SELECT} WHERE c.id = ?`).get(claim.id)));
});

router.delete('/:id', requireModule('insurance', 'full'), (req, res) => {
  const claim = db.prepare('SELECT * FROM insurance_claims WHERE id = ?').get(req.params.id);
  if (!claim) return res.status(404).json({ error: 'یافت نشد.' });
  // A paid claim already booked an income transaction; deleting it would leave
  // that income orphaned and inflate revenue. Move it off "paid" first (which
  // is itself an auditable correction) before deleting.
  if (claim.status === 'paid') {
    return res.status(400).json({
      error: 'این مطالبه پرداخت‌شده است و حذف آن حساب‌ها را ناهماهنگ می‌کند؛ ابتدا وضعیت آن را تغییر دهید و تراکنش مربوط را در بخش مالی اصلاح کنید.',
    });
  }
  db.prepare('DELETE FROM insurance_claims WHERE id = ?').run(claim.id);
  logActivity(req, `مطالبهٔ بیمه‌ای به مبلغ ${Number(claim.amount).toLocaleString('en-US')} تومان را حذف کرد`, 'verified_user');
  res.json({ ok: true });
});

export default router;
