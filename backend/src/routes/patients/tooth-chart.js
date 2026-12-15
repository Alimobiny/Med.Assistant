import { Router } from 'express';
import db from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';

const router = Router();

// FDI two-digit notation — the only numbering this chart stores. Quadrants
// 1–4 are the permanent ones (teeth 1–8), 5–8 the deciduous ones (teeth 1–5:
// a primary quadrant has five). The old guard was a bare 11 ≤ n ≤ 85, which
// stored 19 or 29 — numbers that exist nowhere in a mouth.
export function isValidFdi(value) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return false;
  const quadrant = Math.floor(value / 10);
  const tooth = value % 10;
  if (quadrant < 1 || quadrant > 8 || tooth < 1) return false;
  return quadrant <= 4 ? tooth <= 8 : tooth <= 5;
}

// The chart's whole vocabulary, in ONE place: the keys of the frontend's
// TOOTH_STATUS (frontend/src/utils/constants.js) — parity is pinned by
// test/tooth-chart-validation.test.js. «healthy» is never stored: a healthy
// tooth has no row (the DELETE below), which is why a missing row reads as
// healthy. Anything else used to be stored verbatim and then drawn as a
// healthy tooth, the UI having no swatch for an unknown status.
// (Exported for test/tooth-chart-validation.test.js, which pins it to the
// frontend's keys.)
export const TOOTH_STATUSES = new Set(['healthy', 'caries', 'filling', 'rct', 'crown', 'implant', 'extracted']);

// --- tooth chart ---
// S04 (Path A): the chart is clinical content — its read is bounded by the
// caller's patient read scope (a nonexistent id is simply out of scope, so it
// denies the same way and leaks no existence signal).
router.get('/:id/tooth-chart', requireModule('patients', 'view'), (req, res) => {
  if (!inPatientScope(req.user.id, req.params.id)) {
    return res.status(403).json({ error: 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.' });
  }
  const rows = db.prepare('SELECT tooth_number AS tooth, status FROM tooth_records WHERE patient_id = ?').all(req.params.id);
  const map = {};
  rows.forEach((r) => { map[r.tooth] = r.status; });
  res.json(map);
});

router.put('/:id/tooth-chart/:tooth', requireModule('patients', 'edit'), (req, res) => {
  // Guard existence + tooth number: tooth_records.patient_id is a NOT NULL FK,
  // so an unknown patient id used to surface as an English 500.
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(req.params.id)) {
    return res.status(404).json({ error: 'بیمار یافت نشد.' });
  }
  // Exactly two digits, then FDI: Number() alone would also accept «0x24».
  const raw = String(req.params.tooth);
  const tooth = /^\d{2}$/.test(raw) ? Number(raw) : NaN;
  if (!isValidFdi(tooth)) {
    return res.status(400).json({ error: 'شمارهٔ دندان نامعتبر است (نمودار FDI، مثل ۳۶).' });
  }
  const { status } = req.body || {};
  if (typeof status !== 'string' || !TOOTH_STATUSES.has(status)) {
    return res.status(400).json({ error: 'وضعیت دندان نامعتبر است.' });
  }
  // S13 (OD-S11-01): after the input guards, the write itself requires a real
  // relation with the patient — the chart's READ has been scope-bounded since
  // S04; now the two sides cannot diverge.
  if (!inPatientScope(req.user.id, req.params.id)) return writeScopeDenied(res);
  if (!status || status === 'healthy') {
    db.prepare('DELETE FROM tooth_records WHERE patient_id = ? AND tooth_number = ?').run(req.params.id, tooth);
  } else {
    db.prepare(
      `INSERT INTO tooth_records (patient_id, tooth_number, status) VALUES (?, ?, ?)
       ON CONFLICT(patient_id, tooth_number) DO UPDATE SET status = excluded.status, updated_at = datetime('now')`
    ).run(req.params.id, tooth, status);
  }
  const rows = db.prepare('SELECT tooth_number AS tooth, status FROM tooth_records WHERE patient_id = ?').all(req.params.id);
  const map = {};
  rows.forEach((r) => { map[r.tooth] = r.status; });
  res.json(map);
});

export default router;
