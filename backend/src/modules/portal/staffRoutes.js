import { Router } from 'express';
import path from 'node:path';
import db from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { scopePatientIds, inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import {
  patientRef,
  messagesForPatient, markPatientMessagesReadByStaff, insertMessage, conversationList,
  requestRow, requestById, listRequestsForStaff,
  findAppointmentClash, acceptRequestWithAppointment, declineRequestWithMessage,
  vitalsForStaff,
  patientUploadsDir, uploadsForStaff, uploadById,
  serializeMessage, serializeConversation, serializeRequest, serializeVital, serializeUpload,
} from './queries.js';

// «پرتال بیمار» — the STAFF side (mounted at /api/portal-staff): the portal
// inbox (patient conversations), the appointment-request queue, and the
// patient-recorded vitals (DISPLAY-ONLY — see the module header).
//
// Guards mirror the other clinical surfaces: reads need patients:view and are
// bounded by the caller's patient read scope; writes need patients:edit AND
// inPatientScope (S13 — no role bypasses the relation, admin included), with
// the shared uniform denial. The doctor resolution and the double-booking
// check of the accept path mirror routes/appointments.js verbatim so a portal
// appointment and a desk appointment can never collide silently.

const router = Router();

// S04 read-scope denial — the same text every clinical read surface answers.
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

const MESSAGE_MAX = 2000;
const REASON_MIN = 2;
const REASON_MAX = 300;
const REQUEST_STATUSES = ['pending', 'accepted', 'declined'];
// The same clock format routes/appointments.js and the follow-up module use.
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// Real calendar date or 400 (the repo's shared rule).
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDate(value, label) {
  const s = String(value ?? '').trim();
  const m = s.match(ISO_DATE_RE);
  if (!m) return { ok: false, error: `${label} باید به قالب YYYY-MM-DD باشد.` };
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: `${label} معتبر نیست.` };
  }
  return { ok: true, value: s };
}

// The routes/appointments.js resolution, mirrored (routes never import from
// routes): a doctorId must name a treating staff member; otherwise the
// free-text doctor name is used as-is.
function resolveDoctor(b) {
  if (b.doctorId) {
    const d = db.prepare('SELECT id, name FROM staff WHERE id = ? AND is_doctor = 1').get(b.doctorId);
    if (d) return { id: d.id, name: d.name };
  }
  return { id: null, name: (b.doctor || '').trim() };
}

// --- conversations ------------------------------------------------------------

// The portal inbox: one row per in-scope patient with any message, newest
// conversation first, with an unread (patient→staff) counter.
router.get('/messages', requireModule('patients', 'view'), (req, res) => {
  res.json(conversationList(scopePatientIds(req.user.id)).map(serializeConversation));
});

router.get('/messages/:patientId', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(403).json({ error: SCOPE_DENIED });
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  // Opening the thread marks the patient's messages as seen by staff (the
  // flags in the returned rows are already fresh).
  markPatientMessagesReadByStaff(patientId);
  res.json(messagesForPatient(patientId).map(serializeMessage));
});

router.post('/messages/:patientId', requireModule('patients', 'edit'), (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return writeScopeDenied(res);
  const patient = patientRef(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patientId)) return writeScopeDenied(res);

  const body = String(req.body?.body ?? '').trim();
  if (!body) return res.status(400).json({ error: 'متن پیام را بنویسید.' });
  if (body.length > MESSAGE_MAX) return res.status(400).json({ error: 'متن پیام طولانی است.' });

  const row = insertMessage({ patientId, sender: 'staff', staffUserId: req.user.id, body });
  res.status(201).json(serializeMessage(row));
});

// --- appointment requests ---------------------------------------------------------

router.get('/appointment-requests', requireModule('patients', 'view'), (req, res) => {
  const status = req.query.status === undefined || req.query.status === '' ? 'pending' : String(req.query.status);
  if (!REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت درخواست نامعتبر است.' });
  res.json(listRequestsForStaff({ status, scope: scopePatientIds(req.user.id) }).map(serializeRequest));
});

// Accept = create the REAL appointment through the same rule set the desk
// uses, then link + notify; decline = record the reason and notify. Both run
// atomically (queries.js tx) and leave an activity-log row.
router.patch('/appointment-requests/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = requestRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'درخواست نوبت یافت نشد.' });
  if (row.status !== 'pending') return res.status(409).json({ error: 'این درخواست قبلاً تعیین تکلیف شده است.' });

  const b = req.body || {};
  const action = String(b.action ?? '');
  if (action !== 'accept' && action !== 'decline') {
    return res.status(400).json({ error: 'اقدام نامعتبر است؛ «accept» یا «decline» را بفرستید.' });
  }

  // Input guards first (the patientScope contract), THEN the scope predicate.
  if (action === 'decline') {
    const reason = String(b.reason ?? '').trim();
    if (reason.length < REASON_MIN) return res.status(400).json({ error: 'دلیل رد درخواست نوبت را بنویسید.' });
    if (reason.length > REASON_MAX) return res.status(400).json({ error: `دلیل رد نمی‌تواند بیشتر از ${REASON_MAX} نویسه باشد.` });

    // S13: handling the request writes the patient's clinical data — the
    // caller must be in the request patient's scope.
    if (!inPatientScope(req.user.id, row.patient_id)) return writeScopeDenied(res);
    const patient = patientRef(row.patient_id);

    declineRequestWithMessage(row.id, {
      handledBy: req.user.id,
      patientId: row.patient_id,
      messageBody: `درخواست نوبت شما تأیید نشد. دلیل: ${reason}`,
    });
    logActivity(req, `درخواست نوبت «${patient?.name ?? ''}» رد شد`, 'delete');
    return res.json({ request: serializeRequest(requestById(row.id)) });
  }

  // accept: the appointments.js create contract — required valid date and
  // HH:MM time, doctor resolved the same way, and the SAME double-booking
  // refusal so staff picks another slot.
  if (!String(b.date ?? '').trim()) return res.status(400).json({ error: 'تاریخ نوبت الزامی است.' });
  const date = parseIsoDate(b.date, 'تاریخ نوبت');
  if (!date.ok) return res.status(400).json({ error: date.error });
  const time = String(b.time ?? '').trim();
  if (!time) return res.status(400).json({ error: 'ساعت نوبت را وارد کنید.' });
  if (!TIME_RE.test(time)) return res.status(400).json({ error: 'ساعت نوبت باید به قالب ۲۴ساعته HH:MM باشد.' });
  const doc = resolveDoctor(b);

  if (!inPatientScope(req.user.id, row.patient_id)) return writeScopeDenied(res);
  const patient = patientRef(row.patient_id);

  const clash = findAppointmentClash(date.value, time, doc.name);
  if (clash) return res.status(409).json({ error: 'این ساعت برای این پزشک قبلاً رزرو شده است.' });

  const appointmentId = acceptRequestWithAppointment(row.id, {
    handledBy: req.user.id,
    patientId: row.patient_id,
    dateIso: date.value,
    time,
    doctorName: doc.name,
    doctorId: doc.id,
    messageBody: `نوبت شما ثبت شد: ${isoToJalaliDisplay(date.value)} ساعت ${time}${doc.name ? ` — ${doc.name}` : ''}`,
  });
  logActivity(req, `نوبت «${patient?.name ?? ''}» را ثبت کرد`, 'event');
  res.json({ request: serializeRequest(requestById(row.id)), appointmentId });
});

// --- patient-recorded vitals --------------------------------------------------------

// Display-only for the clinician: the patient's own measurements, never a
// substitute for the encounter record (nothing here writes encounters.vitals).
router.get('/vitals', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(vitalsForStaff(patientId).map((row) => serializeVital(row, { withPatientName: true })));
});

// --- patient uploads (M13) ------------------------------------------------------------

// The staff READ side of the patient's uploaded reference files (M13 doctrine:
// reference material for the doctor — nothing here writes patient_files). The
// same gates as every other clinical read on this router: patients:view and
// the caller's patient read scope.
router.get('/uploads', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(uploadsForStaff(patientId).map((row) => serializeUpload(row, { withPatientName: true })));
});

// SEC-004: stream the bytes through the permission check instead of a static
// URL — a leaked link is worthless without module permission, and access is
// re-evaluated on every request. S05: the file follows the OWNING patient's
// read scope exactly like the patient-files content route — module permission
// alone must not let id-enumeration stream every upload in the clinic.
router.get('/uploads/:id/content', requireModule('patients', 'view'), (req, res) => {
  const row = uploadById(req.params.id);
  if (!row) return res.status(404).json({ error: 'فایل یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  // Filenames are server-generated, but containment keeps a corrupted
  // file_path row from reading outside the uploads dir (files.js pattern).
  const root = path.resolve(patientUploadsDir);
  const abs = path.resolve(root, row.file_path);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    return res.status(404).json({ error: 'فایل یافت نشد.' });
  }
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`);
  res.setHeader('Content-Type', row.mime);
  res.sendFile(abs, { dotfiles: 'deny', cacheControl: false }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'فایل یافت نشد.' });
  });
});

export default router;
