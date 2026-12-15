import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import {
  referralsForPatient, referralById, patientRef, insertReferral, updateReferralStatus,
} from './queries.js';

// «ارجاع و پیگیری بیرونی» (M16/E10.2) — the outbound referral ledger: what
// was sent to an outside center (lab, imaging, specialist), whether it came
// back, and what came back. Complements lab-followup (which runs the clinic's
// OWN lab workflow) and the printed referral letter (which this tracks).
//
// Clinical surface → the prescriptions/encounters gating model: patients
// module (view to read, edit to write) PLUS inPatientScope on every
// operation; the /:id path resolves the owning patient INSIDE the scope
// check so a missing id denies exactly like an out-of-scope one.
//
// Doctrine: a returned referral is REFERENCE material, not an official
// record — the returned note never auto-writes into the chart; recording the
// formal result stays a deliberate act through the proper routes
// (lab-followup / patient files). Software tracks; the clinician records.

const router = Router();

const KIND_LABELS = { lab: 'آزمایش', imaging: 'تصویربرداری', specialist: 'متخصص', other: 'سایر' };
const DEST_MAX = 120;
const NOTE_MAX = 500;
const RETURNED_MIN = 2;
const STATUSES = new Set(['sent', 'returned', 'cancelled']);

function serialize(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name || null,
    kind: row.kind,
    kindLabel: KIND_LABELS[row.kind] || row.kind,
    destination: row.destination || '',
    note: row.note || '',
    sentDate: row.sent_date,
    sentDateDisplay: isoToJalaliDisplay(row.sent_date),
    status: row.status,
    statusLabel: row.status === 'sent' ? 'ارسال‌شده' : row.status === 'returned' ? 'بازگشته' : 'لغوشده',
    returnedNote: row.returned_note || '',
    createdAt: utcStamp(row.created_at),
    updatedAt: utcStamp(row.updated_at),
  };
}

router.get('/', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: 'دسترسی به پروندهٔ این بیمار را ندارید.' });
  const status = req.query.status && STATUSES.has(req.query.status) ? req.query.status : null;
  res.json({ referrals: referralsForPatient(patientId, status).map(serialize) });
});

router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const patientId = Number(b.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  const patient = patientRef(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patientId)) return writeScopeDenied(res);

  const kind = KIND_LABELS[b.kind] ? b.kind : null;
  if (!kind) return res.status(400).json({ error: 'نوع ارجاع نامعتبر است (آزمایش، تصویربرداری، متخصص، سایر).' });
  const destination = String(b.destination || '').trim();
  if (!destination) return res.status(400).json({ error: 'مقصد ارجاع را بنویسید.' });
  if (destination.length > DEST_MAX) return res.status(400).json({ error: 'مقصد بیش از حد طولانی است.' });
  const note = String(b.note || '').trim().slice(0, NOTE_MAX);
  const sentDate = String(b.sentDate || '').trim() || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sentDate)) return res.status(400).json({ error: 'تاریخ ارسال نامعتبر است.' });

  const row = insertReferral({ patientId, kind, destination, note, sentDate, handledBy: req.user.id });
  logActivity(req, `ارجاع ${KIND_LABELS[kind]} برای «${patient.name}» به «${destination}» ثبت شد`, 'send');
  res.status(201).json(serialize(row));
});

// sent → returned (returnedNote REQUIRED — the whole point of tracking is
// what came back) or sent → cancelled. No reopen; a wrong record stays in
// history and a fresh referral records the new attempt (the one-way
// lifecycle discipline).
router.patch('/:id/status', requireModule('patients', 'edit'), (req, res) => {
  const row = referralById(Number(req.params.id));
  if (!row || !inPatientScope(req.user.id, row.patient_id)) return res.status(404).json({ error: 'ارجاع یافت نشد.' });
  const status = req.body?.status;
  if (!['returned', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'اقدام نامعتبر است — «returned» یا «cancelled».' });
  }
  if (row.status !== 'sent') return res.status(409).json({ error: 'این ارجاع قبلاً تعیین تکلیف شده است.' });
  const returnedNote = String(req.body?.returnedNote || '').trim();
  if (status === 'returned' && returnedNote.length < RETURNED_MIN) {
    return res.status(400).json({ error: 'نتیجهٔ بازگشتی را بنویسید (خلاصه کوتاه کافی است).' });
  }
  const updated = updateReferralStatus(row.id, status, returnedNote.slice(0, NOTE_MAX));
  logActivity(req, `ارجاع «${row.destination}» برای «${row.patient_name}»: ${status === 'returned' ? 'بازگشت' : 'لغو'}`, 'assignment_return');
  res.json(serialize(updated));
});

export default router;
