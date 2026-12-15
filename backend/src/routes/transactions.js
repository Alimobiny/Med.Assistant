import { Router } from 'express';
import db from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { isoToJalaliDisplay, todayIso } from '../utils/jalaali.js';
import { logActivity } from '../utils/activity.js';

const router = Router();

function resolveDoctorId(id) {
  if (!id) return null;
  const d = db.prepare('SELECT id FROM staff WHERE id = ? AND is_doctor = 1').get(id);
  return d ? d.id : null;
}

function serialize(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name || null,
    treatmentPlanId: row.treatment_plan_id,
    treatmentName: row.treatment_name || null,
    // doctorId = the transaction's explicit doctor (for editing); doctorName =
    // the effective one shown in finance/reports (explicit, else the linked plan's).
    doctorId: row.doctor_id || null,
    doctorName: row.doctor_name || null,
    description: row.description,
    method: row.method,
    amount: row.amount,
    type: row.type,
    date: row.txn_date,
    dateDisplay: isoToJalaliDisplay(row.txn_date),
  };
}

// Validate patient + optional linked treatment plan; returns { patientId, patientName, treatmentPlanId } or throws { status, error }.
function resolvePatientPlan(b) {
  let patientName = null;
  const patientId = b.patientId || null;
  if (patientId) {
    const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(patientId);
    if (!patient) throw { status: 404, error: 'بیمار یافت نشد.' };
    patientName = patient.name;
  }
  let treatmentPlanId = null;
  if (b.treatmentPlanId) {
    const plan = db.prepare('SELECT id FROM treatment_plans WHERE id = ? AND patient_id = ?').get(b.treatmentPlanId, patientId);
    if (!plan) throw { status: 404, error: 'طرح درمان مرتبط با این بیمار یافت نشد.' };
    treatmentPlanId = plan.id;
  }
  return { patientId, patientName, treatmentPlanId };
}

// The effective doctor name is resolved here in SQL (explicit doctor, else the
// linked plan's) rather than with a lookup per row — that was one extra query
// for each of the up-to-500 rows this endpoint returns.
const SELECT = `
  SELECT t.*, p.name AS patient_name, tp.treatment AS treatment_name, tp.doctor_id AS plan_doctor_id,
         COALESCE(sd.name, spd.name) AS doctor_name
  FROM transactions t
  LEFT JOIN patients p ON p.id = t.patient_id
  LEFT JOIN treatment_plans tp ON tp.id = t.treatment_plan_id
  LEFT JOIN staff sd ON sd.id = t.doctor_id
  LEFT JOIN staff spd ON spd.id = tp.doctor_id
`;

router.get('/', requireModule('finance', 'view'), (req, res) => {
  const { patientId } = req.query;
  const rows = patientId
    ? db.prepare(`${SELECT} WHERE t.patient_id = ? ORDER BY t.txn_date DESC, t.id DESC`).all(patientId)
    : db.prepare(`${SELECT} ORDER BY t.txn_date DESC, t.id DESC LIMIT 500`).all();
  res.json(rows.map(serialize));
});

router.post('/', requireModule('finance', 'edit'), (req, res) => {
  const b = req.body || {};
  const amount = Number(b.amount);
  if (!amount || amount <= 0) return res.status(400).json({ error: 'مبلغ معتبر وارد کنید.' });
  const type = b.type === 'out' ? 'out' : 'in';

  let resolved;
  try { resolved = resolvePatientPlan(b); } catch (e) { return res.status(e.status || 400).json({ error: e.error }); }
  const { patientId, patientName, treatmentPlanId } = resolved;

  const info = db
    .prepare(
      `INSERT INTO transactions (patient_id, treatment_plan_id, doctor_id, description, method, amount, type, txn_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(patientId, treatmentPlanId, resolveDoctorId(b.doctorId), b.description || (type === 'in' ? 'پرداخت' : 'برداشت'), b.method || 'نقدی', amount, type, todayIso());

  logActivity(
    req,
    patientName ? `پرداخت ${amount.toLocaleString('en-US')} تومانی برای «${patientName}» ثبت کرد` : `تراکنش ${amount.toLocaleString('en-US')} تومانی ثبت کرد`,
    'payments'
  );

  const row = db.prepare(`${SELECT} WHERE t.id = ?`).get(info.lastInsertRowid);
  res.status(201).json(serialize(row));
});

router.put('/:id', requireModule('finance', 'edit'), (req, res) => {
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'تراکنش یافت نشد.' });
  const b = req.body || {};
  const amount = b.amount !== undefined ? Number(b.amount) : existing.amount;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'مبلغ معتبر وارد کنید.' });
  const type = b.type === 'out' ? 'out' : b.type === 'in' ? 'in' : existing.type;

  // Re-validate patient + plan against the (possibly changed) patient.
  let resolved;
  try {
    resolved = resolvePatientPlan({
      patientId: b.patientId !== undefined ? b.patientId : existing.patient_id,
      treatmentPlanId: b.treatmentPlanId !== undefined ? b.treatmentPlanId : existing.treatment_plan_id,
    });
  } catch (e) { return res.status(e.status || 400).json({ error: e.error }); }

  db.prepare(
    `UPDATE transactions SET patient_id=@patientId, treatment_plan_id=@treatmentPlanId, doctor_id=@doctorId,
       description=@description, method=@method, amount=@amount, type=@type WHERE id=@id`
  ).run({
    id: existing.id,
    patientId: resolved.patientId,
    treatmentPlanId: resolved.treatmentPlanId,
    doctorId: b.doctorId !== undefined ? resolveDoctorId(b.doctorId) : existing.doctor_id,
    description: b.description !== undefined ? b.description || existing.description : existing.description,
    method: b.method || existing.method,
    amount,
    type,
  });

  logActivity(req, `یک تراکنش مالی را ویرایش کرد`, 'edit');
  const row = db.prepare(`${SELECT} WHERE t.id = ?`).get(existing.id);
  res.json(serialize(row));
});

router.delete('/:id', requireModule('finance', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  db.prepare('DELETE FROM transactions WHERE id = ?').run(row.id);
  // Deleting a payment is the one irreversible financial act here — it must
  // leave a trail of who removed what.
  logActivity(
    req,
    `تراکنش ${row.type === 'in' ? 'دریافتی' : 'پرداختی'} ${Number(row.amount).toLocaleString('en-US')} تومان (${row.description || 'بدون شرح'}) را حذف کرد`,
    'delete'
  );
  res.json({ ok: true });
});

export default router;
