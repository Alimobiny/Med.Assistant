import { Router } from 'express';
import db, { tx } from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { logActivity } from '../../utils/activity.js';
import { inPatientScope, planOwnerInScope, writeScopeDenied } from '../../utils/patientScope.js';
import { usedCeilingThisYear } from './serialize.js';

const router = Router();

// --- treatment plans ---
function materialsCostFor(planId) {
  return db
    .prepare(`SELECT COALESCE(SUM(qty * unit_cost), 0) AS total FROM treatment_materials WHERE treatment_plan_id = ?`)
    .get(planId).total;
}

function doctorNameById(id) {
  if (!id) return null;
  const r = db.prepare('SELECT name FROM staff WHERE id = ?').get(id);
  return r ? r.name : null;
}

// Accepts a doctorId, validates it is a real doctor, returns its id or null.
function resolveDoctorId(doctorId) {
  if (doctorId === undefined || doctorId === null || doctorId === '') return null;
  const d = db.prepare('SELECT id FROM staff WHERE id = ? AND is_doctor = 1').get(doctorId);
  return d ? d.id : null;
}

function serializePlan(row) {
  const patientOwed = row.cost - row.discount - row.insurance_covered;
  return {
    id: row.id,
    serviceId: row.service_id,
    tooth: row.tooth,
    treatment: row.treatment,
    cost: row.cost,
    discount: row.discount,
    insuranceCovered: row.insurance_covered,
    patientOwed: Math.max(0, patientOwed),
    materialCost: materialsCostFor(row.id),
    status: row.status,
    doctorId: row.doctor_id || null,
    doctorName: doctorNameById(row.doctor_id),
    plannedDate: row.planned_date ? isoToJalaliDisplay(row.planned_date) : '—',
    // Raw ISO alongside the Jalali display string, for the edit form's date picker.
    plannedDateIso: row.planned_date || null,
    doneDate: row.done_date ? isoToJalaliDisplay(row.done_date) : null,
  };
}

// S05 (Path A): treatment plans are clinical per-patient content (tooth,
// treatment, doctor) — same patient read-scope bound as the tooth chart.
router.get('/:id/treatment-plans', requireModule('patients', 'view'), (req, res) => {
  if (!inPatientScope(req.user.id, req.params.id)) {
    return res.status(403).json({ error: 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.' });
  }
  const rows = db.prepare('SELECT * FROM treatment_plans WHERE patient_id = ? ORDER BY created_at DESC').all(req.params.id);
  res.json(rows.map(serializePlan));
});

function computeInsuranceCovered(b, patientId) {
  if (b.insuranceCovered !== undefined && b.insuranceCovered !== null && b.insuranceCovered !== '') {
    return Math.max(0, Number(b.insuranceCovered) || 0);
  }
  if (!b.serviceId) return 0;
  const service = db.prepare('SELECT * FROM services WHERE id = ?').get(b.serviceId);
  const patient = db.prepare('SELECT insurer_id, insurance_ceiling FROM patients WHERE id = ?').get(patientId);
  if (!service || !patient?.insurer_id) return 0;
  const insurer = db.prepare('SELECT annual_ceiling, active FROM insurers WHERE id = ?').get(patient.insurer_id);
  if (!insurer || !insurer.active) return 0; // inactive insurer covers nothing
  const shareRow = db.prepare('SELECT amount FROM service_shares WHERE service_id = ? AND insurer_id = ?').get(service.id, patient.insurer_id);
  const patientShare = shareRow ? shareRow.amount : service.price;
  let covered = Math.max(0, service.price - patientShare);
  // Cap by the patient's remaining annual ceiling (per-patient override, else the
  // insurer default; 0 = unlimited).
  const effectiveCeiling = patient.insurance_ceiling != null ? patient.insurance_ceiling : insurer.annual_ceiling;
  if (effectiveCeiling > 0) {
    const remaining = Math.max(0, effectiveCeiling - usedCeilingThisYear(patientId));
    covered = Math.min(covered, remaining);
  }
  return covered;
}

router.post('/:id/treatment-plans', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.treatment || !String(b.treatment).trim()) return res.status(400).json({ error: 'عنوان درمان را وارد کنید.' });
  const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  // S13 (OD-S11-01): the write scope, after the input/existence guards.
  if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
  const cost = Number(b.cost) || 0;
  const status = ['proposed', 'in_progress', 'done', 'cancelled'].includes(b.status) ? b.status : 'proposed';
  const insuranceCovered = Math.min(cost, computeInsuranceCovered(b, req.params.id));
  const discount = Math.max(0, Math.min(Number(b.discount) || 0, cost - insuranceCovered));

  // Optional explicit date (ISO, from the form's Jalali picker) — lets past
  // treatments be recorded on the day they actually happened.
  const plannedDate = /^\d{4}-\d{2}-\d{2}$/.test(b.plannedDate || '') ? b.plannedDate : todayIso();

  const info = db
    .prepare(
      `INSERT INTO treatment_plans (patient_id, service_id, tooth, treatment, cost, discount, insurance_covered, status, doctor_id, planned_date, done_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.params.id,
      b.serviceId || null,
      b.tooth && String(b.tooth).trim() ? String(b.tooth).trim() : '—',
      b.treatment.trim(),
      cost,
      discount,
      insuranceCovered,
      status,
      resolveDoctorId(b.doctorId),
      plannedDate,
      status === 'done' ? plannedDate : null
    );

  logActivity(req, `درمان «${b.treatment.trim()}» را به طرح درمان «${patient.name}» افزود`, 'clinical_notes');
  res.status(201).json(serializePlan(db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/treatment-plans/:planId', requireModule('patients', 'edit'), (req, res) => {
  const plan = db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(req.params.planId);
  if (!plan) return res.status(404).json({ error: 'یافت نشد.' });
  // S13 (OD-S11-01): a plan deep link must not bypass the per-patient write
  // scope — same bound as the materials READ above.
  if (!planOwnerInScope(req.user.id, plan.id)) return writeScopeDenied(res);
  const b = req.body || {};
  const cost = b.cost !== undefined ? Math.max(0, Number(b.cost) || 0) : plan.cost;
  // Insurance share can never exceed the treatment's own cost — without this cap
  // an edit could push patientOwed negative and silently erase real debt.
  const insuranceCovered = Math.min(
    cost,
    b.insuranceCovered !== undefined ? Math.max(0, Number(b.insuranceCovered) || 0) : plan.insurance_covered
  );
  const discount = Math.max(0, Math.min(b.discount !== undefined ? Number(b.discount) || 0 : plan.discount, cost - insuranceCovered));

  const doctorId = b.doctorId !== undefined ? resolveDoctorId(b.doctorId) : plan.doctor_id;
  const status = ['proposed', 'in_progress', 'done', 'cancelled'].includes(b.status) ? b.status : plan.status;
  // Same rule as the cycle endpoint: stamp done_date on entering "done", keep it otherwise.
  const doneDate = status === 'done' ? plan.done_date || todayIso() : plan.done_date;
  // A wrongly recorded treatment date is as much a data-entry mistake as a wrong
  // cost — accept a corrected ISO date from the edit form.
  const plannedDate = /^\d{4}-\d{2}-\d{2}$/.test(b.plannedDate || '') ? b.plannedDate : plan.planned_date;

  db.prepare(
    `UPDATE treatment_plans SET tooth=@tooth, treatment=@treatment, cost=@cost, discount=@discount, insurance_covered=@insuranceCovered, doctor_id=@doctorId, status=@status, done_date=@doneDate, planned_date=@plannedDate WHERE id=@id`
  ).run({
    id: plan.id,
    tooth: b.tooth !== undefined ? String(b.tooth).trim() || '—' : plan.tooth,
    treatment: b.treatment !== undefined ? String(b.treatment).trim() || plan.treatment : plan.treatment,
    cost,
    discount,
    insuranceCovered,
    doctorId,
    status,
    doneDate,
    plannedDate,
  });

  const title = b.treatment !== undefined ? String(b.treatment).trim() || plan.treatment : plan.treatment;
  const moneyChanged = cost !== plan.cost || discount !== plan.discount || insuranceCovered !== plan.insurance_covered;
  logActivity(
    req,
    moneyChanged
      ? `درمان «${title}» را ویرایش کرد (هزینه ${cost.toLocaleString('en-US')}، تخفیف ${discount.toLocaleString('en-US')}، سهم بیمه ${insuranceCovered.toLocaleString('en-US')} تومان)`
      : `درمان «${title}» را ویرایش کرد`,
    'clinical_notes'
  );
  res.json(serializePlan(db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(plan.id)));
});

router.patch('/treatment-plans/:planId/cycle', requireModule('patients', 'edit'), (req, res) => {
  const order = ['proposed', 'in_progress', 'done', 'cancelled'];
  const plan = db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(req.params.planId);
  if (!plan) return res.status(404).json({ error: 'یافت نشد.' });
  // S13 (OD-S11-01): the status cycle is a clinical write like any other.
  if (!planOwnerInScope(req.user.id, plan.id)) return writeScopeDenied(res);
  const nextStatus = order[(order.indexOf(plan.status) + 1) % order.length];
  const doneDate = nextStatus === 'done' ? plan.done_date || todayIso() : plan.done_date;
  db.prepare('UPDATE treatment_plans SET status = ?, done_date = ? WHERE id = ?').run(nextStatus, doneDate, plan.id);
  // AUDIT-01: the cycle change used to leave no trail — same logActivity
  // pattern as the PUT above (treatment title only, no extra PHI).
  logActivity(req, `وضعیت درمان «${plan.treatment}» را به «${nextStatus}» تغییر داد`, 'clinical_notes');
  res.json(serializePlan(db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(plan.id)));
});

router.delete('/treatment-plans/:planId', requireModule('patients', 'full'), (req, res) => {
  // AUDIT-01 + S13: pre-check the plan (404 for unknown ids instead of the old
  // silent {ok:true} no-op), then bound the destructive write by the owning
  // patient's scope. The join carries the labels the audit line needs.
  const plan = db
    .prepare(
      `SELECT tp.*, p.name AS patient_name
       FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id WHERE tp.id = ?`
    )
    .get(req.params.planId);
  if (!plan) return res.status(404).json({ error: 'طرح درمان یافت نشد.' });
  if (!planOwnerInScope(req.user.id, plan.id)) return writeScopeDenied(res);
  const materials = db.prepare('SELECT * FROM treatment_materials WHERE treatment_plan_id = ?').all(req.params.planId);
  // Restoring consumed stock and deleting the plan (which cascades its materials)
  // must be atomic, or a failure could return stock without removing the plan.
  tx(() => {
    const restoreQty = db.prepare('UPDATE inventory_items SET qty = qty + ? WHERE id = ?');
    for (const m of materials) restoreQty.run(m.qty, m.inventory_item_id);
    db.prepare('DELETE FROM treatment_plans WHERE id = ?').run(req.params.planId);
  });
  // AUDIT-01: the plan delete used to leave no trail.
  logActivity(req, `طرح درمان «${plan.treatment}» را از پروندهٔ «${plan.patient_name}» حذف کرد`, 'delete');
  res.json({ ok: true });
});

// --- materials consumed for a treatment ---
// S05 (Path A): a deep link by plan id must not bypass the per-patient bound —
// the plan's owning patient is resolved inside the scope check (a missing plan
// denies the same way, leaking no existence signal).
router.get('/treatment-plans/:planId/materials', requireModule('patients', 'view'), (req, res) => {
  if (!planOwnerInScope(req.user.id, req.params.planId)) {
    return res.status(403).json({ error: 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.' });
  }
  const rows = db
    .prepare(
      `SELECT m.id, m.qty, m.unit_cost AS unitCost, m.inventory_item_id AS inventoryItemId, i.name, i.unit
       FROM treatment_materials m JOIN inventory_items i ON i.id = m.inventory_item_id
       WHERE m.treatment_plan_id = ? ORDER BY m.created_at`
    )
    .all(req.params.planId);
  res.json(rows);
});

router.post('/treatment-plans/:planId/materials', requireModule('patients', 'edit'), (req, res) => {
  const plan = db.prepare('SELECT * FROM treatment_plans WHERE id = ?').get(req.params.planId);
  if (!plan) return res.status(404).json({ error: 'طرح درمان یافت نشد.' });
  // S13 (OD-S11-01): consuming stock through a plan deep link is a clinical
  // write on the plan's patient — checked before the stock probe so an
  // unrelated editor cannot even learn the inventory level this way.
  if (!planOwnerInScope(req.user.id, plan.id)) return writeScopeDenied(res);
  const qty = Number(req.body?.qty);
  if (!qty || qty <= 0) return res.status(400).json({ error: 'تعداد معتبر وارد کنید.' });
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(req.body?.inventoryItemId);
  if (!item) return res.status(404).json({ error: 'کالا یافت نشد.' });
  if (item.qty < qty) return res.status(400).json({ error: `موجودی «${item.name}» کافی نیست (موجودی: ${item.qty} ${item.unit}).` });

  // Deduct stock, log the movement, and record the material as one atomic unit so
  // stock can never drop without a matching movement + material row.
  const info = tx(() => {
    db.prepare('UPDATE inventory_items SET qty = qty - ? WHERE id = ?').run(qty, item.id);
    db.prepare('INSERT INTO inventory_movements (item_id, qty, type, reason, patient_id) VALUES (?, ?, ?, ?, ?)').run(
      item.id,
      qty,
      'out',
      `مصرف در درمان «${plan.treatment}»`,
      plan.patient_id
    );
    return db
      .prepare('INSERT INTO treatment_materials (treatment_plan_id, inventory_item_id, qty, unit_cost) VALUES (?, ?, ?, ?)')
      .run(plan.id, item.id, qty, item.price);
  });

  logActivity(req, `${qty} ${item.unit} «${item.name}» برای درمان «${plan.treatment}» مصرف کرد`, 'inventory_2');
  res.status(201).json(
    db
      .prepare(
        `SELECT m.id, m.qty, m.unit_cost AS unitCost, m.inventory_item_id AS inventoryItemId, i.name, i.unit
         FROM treatment_materials m JOIN inventory_items i ON i.id = m.inventory_item_id WHERE m.id = ?`
      )
      .get(info.lastInsertRowid)
  );
});

router.delete('/treatment-plans/:planId/materials/:materialId', requireModule('patients', 'edit'), (req, res) => {
  // The join resolves the plan's patient for the scope gate and the item
  // labels for the audit line; a material of ANOTHER plan under this path
  // still finds no row and answers 404.
  const material = db
    .prepare(
      `SELECT m.*, tp.patient_id AS patient_id, tp.treatment AS plan_treatment, i.name AS item_name, i.unit AS item_unit
       FROM treatment_materials m
       JOIN treatment_plans tp ON tp.id = m.treatment_plan_id
       JOIN inventory_items i ON i.id = m.inventory_item_id
       WHERE m.id = ? AND m.treatment_plan_id = ?`
    )
    .get(req.params.materialId, req.params.planId);
  if (!material) return res.status(404).json({ error: 'کالای مصرفی یافت نشد.' });
  // S13 (OD-S11-01): returning stock + dropping the row is a clinical write on
  // the plan's patient.
  if (!inPatientScope(req.user.id, material.patient_id)) return writeScopeDenied(res);
  // Return the stock and drop the material together.
  tx(() => {
    db.prepare('UPDATE inventory_items SET qty = qty + ? WHERE id = ?').run(material.qty, material.inventory_item_id);
    db.prepare('DELETE FROM treatment_materials WHERE id = ?').run(material.id);
  });
  // AUDIT-01: the material delete used to leave no trail — same text pattern
  // as the consumption log above (qty/unit/item/treatment only).
  logActivity(req, `${material.qty} ${material.item_unit} «${material.item_name}» مصرف‌شده در درمان «${material.plan_treatment}» را حذف کرد`, 'inventory_2');
  res.json({ ok: true });
});

export default router;
