import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import db from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import { patientFilesDir, filesFor } from './helpers.js';

const router = Router();

// Dental images (X-ray / clinical photo / scan) + PDF documents. SVG is
// intentionally excluded (inline-SVG XSS risk).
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

const ICON_BY_TYPE = { رادیوگرافی: 'radiology', 'تصویر بالینی': 'photo_camera', اسکن: 'document_scanner', مدرک: 'description', سایر: 'attach_file' };

// Accepts multipart/form-data (field `file`) for a real image/PDF upload, or a
// plain JSON body for a legacy metadata-only entry. multer ignores non-multipart
// requests, so both paths share this handler.
router.post('/:id/files', requireModule('patients', 'edit'), (req, res) => {
  fileUpload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    const patient = db.prepare('SELECT name FROM patients WHERE id = ?').get(req.params.id);
    if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
    // S13 (OD-S11-01): no clinical upload without a patient relation — checked
    // before any disk write, so a denial leaves no bytes behind either.
    if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);

    const fileType = (req.body?.fileType || 'سایر').trim();
    const icon = ICON_BY_TYPE[fileType] || 'attach_file';
    // Name defaults to the uploaded filename when not given explicitly.
    const name = String(req.body?.name || req.file?.originalname || '').trim();
    if (!name) return res.status(400).json({ error: 'نام فایل الزامی است.' });

    let filePath = null;
    let mime = null;
    if (req.file) {
      const ext = FILE_MIME[req.file.mimetype] || '';
      filePath = `p${req.params.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
      // Async: an X-ray can be 12 MB, and node:sqlite already blocks the event
      // loop for every query — writing it synchronously would stall every other
      // user in the clinic for the duration of the disk write.
      try {
        await fs.promises.writeFile(path.join(patientFilesDir, filePath), req.file.buffer);
      } catch (e) {
        console.error('patient file write failed:', e);
        return res.status(500).json({ error: 'ذخیرهٔ فایل ناموفق بود.' });
      }
      mime = req.file.mimetype;
    }

    // The bytes are on disk BEFORE the row exists, so a failing INSERT would
    // leave an orphan PHI file behind — no row points at it, yet it keeps
    // sitting in the clinical-files dir and gets packed into every backup.
    // Keep the write-then-insert order (a row must never reference bytes that
    // failed to land) and unlink on failure instead; catching here also keeps
    // Express 4 from facing an unhandled rejection from this async callback.
    try {
      db.prepare('INSERT INTO patient_files (patient_id, name, file_type, icon, file_path, mime) VALUES (?, ?, ?, ?, ?, ?)').run(
        req.params.id,
        name,
        fileType,
        icon,
        filePath,
        mime
      );
    } catch (e) {
      console.error('patient file row insert failed:', e);
      if (filePath) {
        // Best-effort: the response is a 500 either way.
        try {
          fs.rmSync(path.join(patientFilesDir, filePath), { force: true });
        } catch {
          /* ignore */
        }
      }
      return res.status(500).json({ error: 'ذخیرهٔ اطلاعات فایل ناموفق بود.' });
    }
    logActivity(req, `فایل «${name}» را به پروندهٔ «${patient.name}» افزود`, 'upload_file');
    res.status(201).json(filesFor(req.params.id));
  });
});

router.delete('/:id/files/:fileId', requireModule('patients', 'edit'), (req, res) => {
  // AUDIT-01: pre-check — a nonexistent file id answers 404 instead of the old
  // silent {ok:true} no-op, and the join proves the file belongs to THIS
  // patient (a mismatched patient id finds no row either).
  const file = db
    .prepare(
      `SELECT f.file_path, f.name, p.name AS patient_name
       FROM patient_files f JOIN patients p ON p.id = f.patient_id
       WHERE f.id = ? AND f.patient_id = ?`
    )
    .get(req.params.fileId, req.params.id);
  if (!file) return res.status(404).json({ error: 'فایل یافت نشد.' });
  // S13 (OD-S11-01): destructive writes follow the same relation as reads.
  if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
  db.prepare('DELETE FROM patient_files WHERE id = ? AND patient_id = ?').run(req.params.fileId, req.params.id);
  if (file.file_path) fs.rm(path.join(patientFilesDir, file.file_path), { force: true }, () => {});
  logActivity(req, `فایل «${file.name}» را از پروندهٔ «${file.patient_name}» حذف کرد`, 'delete');
  res.json({ ok: true });
});

// SEC-004: stream a clinical file through the per-record permission check
// (patients:view) instead of a shared static URL. The link is bound to patient
// id + file id, so a leaked URL is worthless without module permission and
// access is re-evaluated on every request. Images/PDFs render inline; the
// immutable Cache-Control is safe because upload filenames are never reused
// for different content (create/delete only, no update-in-place).
// S05: clinical file bytes are clinical reads — module permission alone must
// not let an id-enumeration stream every chart in the clinic, so the caller's
// patient read scope bounds this route exactly like the tooth chart below.
router.get('/:id/files/:fileId/content', requireModule('patients', 'view'), (req, res) => {
  if (!inPatientScope(req.user.id, req.params.id)) {
    return res.status(403).json({ error: 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.' });
  }
  const row = db
    .prepare('SELECT name, mime, file_path FROM patient_files WHERE id = ? AND patient_id = ?')
    .get(req.params.fileId, req.params.id);
  if (!row?.file_path) return res.status(404).json({ error: 'فایل یافت نشد.' });
  // Filenames are server-generated (p<id>_<ts>_<rand>), but containment keeps
  // a corrupted file_path row from reading outside the clinical-files dir.
  const root = path.resolve(patientFilesDir);
  const abs = path.resolve(root, row.file_path);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    return res.status(404).json({ error: 'فایل یافت نشد.' });
  }
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`);
  if (row.mime) res.setHeader('Content-Type', row.mime);
  res.sendFile(abs, { dotfiles: 'deny', cacheControl: false }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'فایل یافت نشد.' });
  });
});

export default router;
