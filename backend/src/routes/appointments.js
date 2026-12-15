import { Router } from 'express';
import db from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { isoToJalaliDisplay, todayIso } from '../utils/jalaali.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
import { logActivity } from '../utils/activity.js';

const router = Router();

function serialize(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    date: row.appt_date,
    dateDisplay: isoToJalaliDisplay(row.appt_date),
    time: row.appt_time,
    treatment: row.treatment,
    doctor: row.doctor,
    doctorId: row.doctor_id || null,
    status: row.status,
  };
}

// Resolve a doctorId to { id, name }; falls back to free-text `doctor`.
function resolveDoctor(b) {
  if (b.doctorId) {
    const d = db.prepare('SELECT id, name FROM staff WHERE id = ? AND is_doctor = 1').get(b.doctorId);
    if (d) return { id: d.id, name: d.name };
  }
  return { id: null, name: (b.doctor || '').trim() };
}

const SELECT = `
  SELECT a.*, p.name AS patient_name
  FROM appointments a JOIN patients p ON p.id = a.patient_id
`;

router.get('/', requireModule('appointments', 'view'), (req, res) => {
  const { date, from, to } = req.query;
  let rows;
  if (date) {
    rows = db.prepare(`${SELECT} WHERE a.appt_date = ? ORDER BY a.appt_time`).all(date);
  } else if (from && to) {
    rows = db.prepare(`${SELECT} WHERE a.appt_date BETWEEN ? AND ? ORDER BY a.appt_date, a.appt_time`).all(from, to);
  } else {
    rows = db.prepare(`${SELECT} WHERE a.appt_date >= ? ORDER BY a.appt_date, a.appt_time LIMIT 200`).all(todayIso());
  }
  res.json(rows.map(serialize));
});

router.post('/', requireModule('appointments', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.time || !String(b.time).trim()) return res.status(400).json({ error: 'ساعت نوبت را وارد کنید.' });
  if (!b.patientId) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
  const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(b.patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const dateIso = ISO_DATE_RE.test(b.date) ? b.date : todayIso();
  const doc = resolveDoctor(b);
  const clash = db
    .prepare(`SELECT id FROM appointments WHERE appt_date = ? AND appt_time = ? AND doctor = ? AND doctor <> '' AND status = 'scheduled'`)
    .get(dateIso, b.time.trim(), doc.name);
  if (clash) return res.status(409).json({ error: 'این ساعت برای این پزشک قبلاً رزرو شده است.' });

  const info = db
    .prepare(`INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor, doctor_id) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(b.patientId, dateIso, b.time.trim(), b.treatment || 'معاینه', doc.name, doc.id);

  logActivity(req, `نوبت «${patient.name}» را ثبت کرد`, 'event');
  const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(info.lastInsertRowid);
  res.status(201).json(serialize(row));
});

router.put('/:id', requireModule('appointments', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM appointments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'نوبت یافت نشد.' });
  const b = req.body || {};

  const patientId = b.patientId || row.patient_id;
  const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const dateIso = ISO_DATE_RE.test(b.date) ? b.date : row.appt_date;
  const time = b.time !== undefined ? String(b.time).trim() || row.appt_time : row.appt_time;
  const treatment = b.treatment !== undefined ? String(b.treatment).trim() || 'معاینه' : row.treatment;
  // Only recompute the doctor when the caller sends doctor fields.
  const doc = b.doctorId !== undefined || b.doctor !== undefined ? resolveDoctor(b) : { id: row.doctor_id, name: row.doctor };

  const clash = db
    .prepare(`SELECT id FROM appointments WHERE appt_date = ? AND appt_time = ? AND doctor = ? AND doctor <> '' AND status = 'scheduled' AND id <> ?`)
    .get(dateIso, time, doc.name, row.id);
  if (clash) return res.status(409).json({ error: 'این ساعت برای این پزشک قبلاً رزرو شده است.' });

  db.prepare(
    `UPDATE appointments SET patient_id=?, appt_date=?, appt_time=?, treatment=?, doctor=?, doctor_id=? WHERE id=?`
  ).run(patientId, dateIso, time, treatment, doc.name, doc.id, row.id);

  const updated = db.prepare(`${SELECT} WHERE a.id = ?`).get(row.id);
  res.json(serialize(updated));
});

router.patch('/:id/status', requireModule('appointments', 'edit'), (req, res) => {
  const { status } = req.body || {};
  if (!['scheduled', 'done', 'cancelled', 'no_show'].includes(status)) return res.status(400).json({ error: 'وضعیت نامعتبر است.' });
  db.prepare('UPDATE appointments SET status = ? WHERE id = ?').run(status, req.params.id);
  const row = db.prepare(`${SELECT} WHERE a.id = ?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  res.json(serialize(row));
});

router.delete('/:id', requireModule('appointments', 'full'), (req, res) => {
  // AUDIT-01 (S13): a missing id used to answer {ok:true} — a false success.
  // ok is only honest after a real delete, and the delete leaves its trail.
  const row = db
    .prepare(`${SELECT} WHERE a.id = ?`)
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: 'نوبت یافت نشد.' });
  db.prepare('DELETE FROM appointments WHERE id = ?').run(row.id);
  logActivity(req, `نوبت «${row.patient_name}» (${row.appt_date} ${row.appt_time}) را حذف کرد`, 'delete');
  res.json({ ok: true });
});

export default router;
