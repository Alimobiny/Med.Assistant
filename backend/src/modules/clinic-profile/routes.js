import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { SPECIALTIES, getSpecialty, setSpecialty } from './queries.js';

// «پروفایل مطب» (M17) — GET /api/clinic-profile, PUT /api/clinic-profile.
//
// WHO may call what: the READ is the clinic's shape, not clinical data — every
// signed-in role needs it, because it decides what each screen shows. The
// WRITE is the admin persona alone (the clinic-lan/backup requireAdmin idiom:
// 401 when signed out, 403 for every other role, doctor included).
// خواندن برای هر کاربرِ واردشده؛ فقط مدیر مطب می‌تواند تخصص را تغییر دهد.
//
// What a change does NOT do: delete, migrate or hide a single row. It flips
// what the UI shows, it is logged, and the admin can flip it back the same way.

const router = Router();

const LABELS = Object.freeze({ general: 'مطب عمومی', dental: 'مطب دندان‌پزشکی' });

function payload() {
  const specialty = getSpecialty();
  return {
    specialty,
    label: LABELS[specialty],
    // The full option list rides along, so the Settings card never hardcodes
    // a value the server would reject.
    specialties: SPECIALTIES.map((value) => ({ value, label: LABELS[value] })),
  };
}

router.get('/', requireAuth, (req, res) => {
  res.json(payload());
});

router.put('/', requireAuth, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'فقط مدیر مطب می‌تواند تخصص مطب را تغییر دهد.' });
  }
  const requested = req.body?.specialty;
  if (!SPECIALTIES.includes(requested)) {
    return res.status(400).json({ error: 'تخصص مطب نامعتبر است (general یا dental).' });
  }
  const before = getSpecialty();
  // Saving the current value again is not an event: nothing is written and
  // the activity log is not spammed.
  if (requested !== before) {
    setSpecialty(requested, req.user.id);
    logActivity(req, `پروفایل مطب تغییر کرد: «${LABELS[before]}» → «${LABELS[requested]}»`, 'settings');
  }
  res.json(payload());
});

export default router;
