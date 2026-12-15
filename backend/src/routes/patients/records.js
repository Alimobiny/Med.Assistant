import { Router } from 'express';
import db from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { jalaliToIso, todayIso } from '../../utils/jalaali.js';
import { logActivity } from '../../utils/activity.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';

const router = Router();

// --- medical record sub-resources ---
const MED_TABLES = { conditions: 'patient_conditions', allergies: 'patient_allergies', medications: 'patient_medications' };
const MED_LABELS = { conditions: 'بیماری زمینه‌ای', allergies: 'حساسیت دارویی', medications: 'داروی مصرفی' };

for (const [key, table] of Object.entries(MED_TABLES)) {
  router.post(`/:id/${key}`, requireModule('patients', 'edit'), (req, res) => {
    const { value } = req.body || {};
    if (!value || !String(value).trim()) return res.status(400).json({ error: 'مقدار الزامی است.' });
    const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(req.params.id);
    if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
    // S13 (OD-S11-01): a module grant alone must not write clinical data of an
    // existing patient — the caller needs a real relation with the patient.
    if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
    db.prepare(`INSERT INTO ${table} (patient_id, value) VALUES (?, ?)`).run(req.params.id, value.trim());
    logActivity(req, `${MED_LABELS[key]} «${value.trim()}» را به پروندهٔ پزشکی «${patient.name}» افزود`, 'medical_information');
    res.status(201).json(db.prepare(`SELECT id, value FROM ${table} WHERE patient_id = ? ORDER BY id`).all(req.params.id));
  });

  router.delete(`/:id/${key}/:recordId`, requireModule('patients', 'edit'), (req, res) => {
    // AUDIT-01: pre-check instead of the old silent {ok:true} no-op — an
    // unknown record id answers 404, {ok:true} only after a real delete. The
    // join also proves the record belongs to THIS patient and carries the
    // labels the audit line below needs.
    const row = db
      .prepare(
        `SELECT v.value, p.name AS patient_name FROM ${table} v JOIN patients p ON p.id = v.patient_id WHERE v.id = ? AND v.patient_id = ?`
      )
      .get(req.params.recordId, req.params.id);
    if (!row) return res.status(404).json({ error: 'رکورد یافت نشد.' });
    // S13 (OD-S11-01): destructive writes follow the same relation as reads.
    if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
    db.prepare(`DELETE FROM ${table} WHERE id = ? AND patient_id = ?`).run(req.params.recordId, req.params.id);
    logActivity(req, `${MED_LABELS[key]} «${row.value}» را از پروندهٔ پزشکی «${row.patient_name}» حذف کرد`, 'medical_information');
    res.json({ ok: true });
  });
}

router.post('/:id/history', requireModule('patients', 'edit'), (req, res) => {
  const { title, date } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'عنوان سابقه الزامی است.' });
  const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  // S13 (OD-S11-01): the write scope, after the input/existence guards.
  if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
  const eventIso = date ? jalaliToIso(date) || todayIso() : todayIso();
  db.prepare('INSERT INTO patient_history (patient_id, title, event_date) VALUES (?, ?, ?)').run(req.params.id, title.trim(), eventIso);
  logActivity(req, `سابقه درمان «${title.trim()}» را به پروندهٔ پزشکی «${patient.name}» افزود`, 'medical_information');
  res.status(201).json(
    db.prepare('SELECT id, title, event_date AS eventDate FROM patient_history WHERE patient_id = ? ORDER BY created_at DESC').all(req.params.id)
  );
});

export default router;
