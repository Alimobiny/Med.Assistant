import { Router } from 'express';
import multer from 'multer';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { previewImport, commitImport, MAX_IMPORT_BYTES } from '../../modules/patients/import.js';

// POST /api/patients/import — bulk patient import from a CSV file (multipart:
// `file` + `mode`). Transport only: parsing, validation, the duplicate rules
// and the single-transaction insert live in modules/patients/import.js
// (RULES.md #3 — no SQL in routes). Same gate as the single create route.
//   mode=preview → { rows, summary, ignoredColumns }   — writes nothing
//   mode=commit  → { created, skippedInvalid, skippedDuplicate, errors }
const router = Router();

// memoryStorage like patients/files: the CSV is parsed in memory and never
// touches the disk. One file plus the small `mode` text field.
const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 5, fieldSize: 1024 },
});

router.post('/import', requireModule('patients', 'edit'), (req, res, next) => {
  csvUpload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'حجم فایل نباید بیشتر از 2 مگابایت باشد.' });
      return res.status(400).json({ error: 'درخواست بارگذاری فایل نامعتبر است.' });
    }
    const mode = String(req.body?.mode || '');
    if (mode !== 'preview' && mode !== 'commit') return res.status(400).json({ error: 'حالت ورود نامعتبر است (preview یا commit).' });
    if (!req.file?.buffer?.length) return res.status(400).json({ error: 'فایل CSV را انتخاب کنید.' });
    try {
      if (mode === 'preview') return res.json(previewImport(req.file.buffer));
      const result = commitImport(req.file.buffer);
      // One summary line, not one per patient: a 500-row import must not
      // flush the rest of the clinic's recent activity off the feed.
      if (result.created > 0) logActivity(req, `${result.created} پرونده بیمار را از فایل CSV وارد کرد`, 'upload_file');
      res.json(result);
    } catch (e) {
      // ImportError (status 400) keeps its Persian message; anything else
      // becomes the app handler's generic 500 with a correlation ref.
      next(e);
    }
  });
});

export default router;
