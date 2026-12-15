import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { requirePatient } from './patientRoutes.js';
import {
  patientUploadsDir,
  uploadsForPatient, uploadByIdForPatient, deleteUpload, insertUploadWithMessage,
  portalAppointmentByIdForPatient, cancelAppointmentWithMessage,
  transactionsForPatient, patientBalance,
  serializeUpload, serializePortalTransaction, serializePortalAppointment,
  invoicesForPortalPatient,
} from './queries.js';
import { sharesForPortal } from '../education/queries.js';
import { serializeForPatient } from '../education/routes.js';

// «امکانات تکمیلی پرتال بیمار» (M13) — the patient surface's second router,
// mounted at /api/portal beside patientRoutes.js (which stays under its
// ~400-line budget). Auth is requirePatient VERBATIM (the dc_pat cookie + its
// strict typ:'pat' claim — a staff session is nothing here), and the global
// csrf middleware already enforces the portal's own dc_pat_csrf pair for every
// non-GET /api/portal/* path, so nothing extra is wired. Three features:
//   * uploads — the patient sends reference files (PNG/JPEG/WebP/PDF, ≤12MB):
//     the SAME whitelist, cap and error texts as the staff upload
//     (routes/patients/files.js), scope-free by construction (the patient IS
//     the owner — ownership is the WHERE, another patient's row answers 404).
//     M13 doctrine: an upload is REFERENCE material for the doctor; it never
//     lands in the official chart (patient_files) automatically — the doctor
//     files it deliberately through their own validated routes.
//   * appointment self-cancellation — only 'scheduled' rows and only with the
//     full 24h window to go; inside the window the clinic must talk to the
//     patient (the slot is operationally gone).
//   * billing — a plain-Persian read of the patient's OWN transactions and the
//     running balance; no staff internals (doctorName/treatmentPlanId) ever
//     cross this line.

const router = Router();

// --- uploads ----------------------------------------------------------------------

// Dental images (photo/scan) + PDF documents — the files.js whitelist verbatim.
// SVG is intentionally excluded (inline-SVG XSS risk).
const FILE_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const fileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!FILE_MIME[file.mimetype]) return cb(new Error('فرمت مجاز: تصویر PNG/JPEG/WebP یا PDF.'));
    cb(null, true);
  },
});

const NAME_MAX = 200;
const NOTE_MAX = 200;

// POST /me/uploads (multipart field `file` + optional `name`, `note`).
// No scope gate exists to check before the disk write — the patient IS the
// owner; multer's whitelist/cap (which runs before ANY byte is accepted)
// is the guard that matters, and a rejection leaves no bytes behind.
router.post('/me/uploads', requirePatient, (req, res) => {
  fileUpload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'فایلی برای بارگذاری ارسال نشده است.' });

    // Name defaults to the uploaded filename when not given explicitly.
    const name = String(req.body?.name || req.file.originalname || '').trim();
    if (!name) return res.status(400).json({ error: 'نام فایل الزامی است.' });
    if (name.length > NAME_MAX) return res.status(400).json({ error: 'نام فایل بیش از حد طولانی است.' });
    const note = String(req.body?.note ?? '').trim();
    if (note.length > NOTE_MAX) {
      return res.status(400).json({ error: `توضیح نمی‌تواند بیشتر از ${NOTE_MAX} نویسه باشد.` });
    }

    const ext = FILE_MIME[req.file.mimetype] || '';
    const fileName = `u${req.patient.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    // Lazy creation (queries.js patientUploadsDir contract): the directory
    // appears with the FIRST upload, not with the app install.
    fs.mkdirSync(patientUploadsDir, { recursive: true });
    // Async: a scan can be 12 MB, and node:sqlite already blocks the event loop
    // for every query — writing it synchronously would stall every other user
    // of the clinic for the duration of the disk write (files.js doctrine).
    try {
      await fs.promises.writeFile(path.join(patientUploadsDir, fileName), req.file.buffer);
    } catch (e) {
      console.error('patient upload write failed:', e);
      return res.status(500).json({ error: 'ذخیرهٔ فایل ناموفق بود.' });
    }

    // The bytes are on disk BEFORE the row exists, so a failing INSERT would
    // leave an orphan file behind — no row points at it, yet it keeps sitting
    // in the uploads dir. Keep the write-then-insert order (a row must never
    // reference bytes that failed to land) and unlink on failure instead;
    // catching here also keeps Express 4 from facing an unhandled rejection
    // from this async callback (files.js doctrine, copied verbatim in spirit).
    let row;
    try {
      row = insertUploadWithMessage({
        patientId: req.patient.id,
        name,
        note,
        filePath: fileName,
        mime: req.file.mimetype,
        size: req.file.buffer.length,
      });
    } catch (e) {
      console.error('patient upload row insert failed:', e);
      // Best-effort: the response is a 500 either way.
      try {
        fs.rmSync(path.join(patientUploadsDir, fileName), { force: true });
      } catch {
        /* ignore */
      }
      return res.status(500).json({ error: 'ذخیرهٔ اطلاعات فایل ناموفق بود.' });
    }
    res.status(201).json(serializeUpload(row));
  });
});

router.get('/me/uploads', requirePatient, (req, res) => {
  res.json(uploadsForPatient(req.patient.id).map((row) => serializeUpload(row)));
});

// Stream the patient's OWN file (ownership in the WHERE — another patient's id
// is a plain 404). The bytes never ride a static URL (SEC-004); the immutable
// Cache-Control is safe because upload filenames are never reused for
// different content (create/delete only, no update-in-place — files.js).
router.get('/me/uploads/:id/content', requirePatient, (req, res) => {
  const row = uploadByIdForPatient(req.params.id, req.patient.id);
  if (!row) return res.status(404).json({ error: 'فایل یافت نشد.' });
  // Filenames are server-generated (u<id>_<ts>_<rand>), but containment keeps a
  // corrupted file_path row from reading outside the uploads dir.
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

router.delete('/me/uploads/:id', requirePatient, (req, res) => {
  const row = uploadByIdForPatient(req.params.id, req.patient.id);
  if (!row) return res.status(404).json({ error: 'فایل یافت نشد.' });
  // Row first, then best-effort unlink (the files.js delete ordering): once the
  // row is gone no route can reach the bytes again, so a failed unlink can only
  // leave a harmless orphan — a dangling FILE must never resurrect a deleted row.
  deleteUpload(row.id, req.patient.id);
  fs.rm(path.join(patientUploadsDir, row.file_path), { force: true }, () => {});
  res.json({ ok: true });
});

// --- appointment self-cancellation ---------------------------------------------------

const CANCEL_WINDOW_MS = 24 * 60 * 60 * 1000;
const TOO_LATE_TO_CANCEL = 'تا نوبت شما کمتر از ۲۴ ساعت است؛ لطفاً با مطب تماس بگیرید.';
const NOT_CANCELLABLE = 'این نوبت قابل لغو نیست؛ برای تغییر با مطب تماس بگیرید.';
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Clinic wall-clock (the todayIso contract): appt_date/appt_time are LOCAL
// 'YYYY-MM-DD' + 'HH:MM', so the moment parses with the machine's zone — never
// a fixed +03:30 (the stamps.js doctrine). A non-HH:MM time (desk free-text)
// reads as MIDNIGHT of that day — the conservative side that refuses the
// borderline self-service cancellation instead of guessing.
function appointmentMoment(apptDate, apptTime) {
  const m = HHMM_RE.exec(String(apptTime || ''));
  return new Date(`${apptDate}T${m ? m[1] : '00'}:${m ? m[2] : '00'}:00`);
}

router.post('/me/appointments/:id/cancel', requirePatient, (req, res) => {
  // Ownership IS the WHERE — another patient's appointment id answers 404.
  const row = portalAppointmentByIdForPatient(req.params.id, req.patient.id);
  if (!row) return res.status(404).json({ error: 'نوبت یافت نشد.' });
  if (row.status !== 'scheduled') return res.status(409).json({ error: NOT_CANCELLABLE });
  if (appointmentMoment(row.appt_date, row.appt_time).getTime() - Date.now() < CANCEL_WINDOW_MS) {
    return res.status(409).json({ error: TOO_LATE_TO_CANCEL });
  }

  const when = `${isoToJalaliDisplay(row.appt_date)} ساعت ${row.appt_time}`;
  // Atomic: the status flip and the staff notification commit together.
  cancelAppointmentWithMessage(row.id, { patientId: req.patient.id, messageBody: `بیمار نوبت ${when} را لغو کرد` });
  // The accept-flow trail (staffRoutes): a cancellation leaves its trace in the
  // activity log. user_id is NULL here on purpose — the actor is the patient
  // session (no staff user exists on req), and the row names the patient.
  logActivity(req, `بیمار «${req.patient.name}» نوبت ${when} را لغو کرد`, 'delete');
  // The confirmation is implicit: the response IS the cancelled appointment,
  // in the same shape the portal overview serves.
  res.json(serializePortalAppointment(portalAppointmentByIdForPatient(row.id, req.patient.id)));
});

// --- billing -------------------------------------------------------------------------

// The patient's own ledger, plain Persian: rows + the running balance
// (Σ costs − Σ payments, integer, ریال semantics as stored — no conversion).
router.get('/me/billing', requirePatient, (req, res) => {
  const rows = transactionsForPatient(req.patient.id);
  res.json({ transactions: rows.map(serializePortalTransaction), balance: patientBalance(req.patient.id) });
});

// --- education (M16/D6) ---------------------------------------------------------------

// The patient's read-only education shelf: knowledge items the staff
// SNAPSHOT-shared (title/body/sources copied at share time — see migration
// 051 and modules/education for the three privacy rules). The WHERE carries
// the patient id itself; another patient's shares simply do not exist here.
router.get('/me/education', requirePatient, (req, res) => {
  res.json({ education: sharesForPortal(req.patient.id).map(serializeForPatient) });
});

// --- invoices (M16/E10.4) --------------------------------------------------------------

// The patient sees ONLY issued (non-draft, non-cancelled) invoices — a draft
// is an internal working document until the clinic releases it. Read-only,
// plain fields; the balance truth stays in /me/billing.
router.get('/me/invoices', requirePatient, (req, res) => {
  res.json({ invoices: invoicesForPortalPatient(req.patient.id) });
});

export default router;
