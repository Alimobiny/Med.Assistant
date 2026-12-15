import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { utcStamp } from '../../utils/stamps.js';
import { patientRef, sharableItem, sourcesForItem, sharesForPatient, insertShare } from './queries.js';

// «آموزش بیمار» (M16/D6) — sharing a knowledge item with a patient via the
// portal, with the privacy review the roadmap asked for baked in as three
// hard rules (pinned in test/patient-education.test.js):
//
//   1. SNAPSHOT: title/body/sources are COPIED at share time. Later edits to
//      the internal document never leak to the patient.
//   2. OWNERSHIP: only the caller's OWN personal items or clinic-scope items
//      are shareable — another user's personal item is refused even for an
//      admin (a personal draft was never meant for patients).
//   3. TEXT ONLY (v1): flowcharts are refused — their content is structured
//      JSON meant for the staff UI; an honest 400 instead of a broken render.
//
// Gating: requireAuth only, like the knowledge module itself (education
// material, no clinical data) — any logged-in staff member may educate.

const router = Router();

const CONTENT_MAX = 20000;
const SHARABLE_TYPES = new Set(['note', 'checklist', 'algorithm', 'chart']);

function serializeStaff(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name || null,
    title: row.title,
    sharedByName: row.shared_by_name || null,
    sharedAt: utcStamp(row.shared_at),
  };
}

// The staff list (per patient) — powers the patient-file education view.
router.get('/patient/:patientId', requireAuth, (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  if (!patientRef(patientId)) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  res.json({ shares: sharesForPatient(patientId).map(serializeStaff) });
});

router.post('/share', requireAuth, (req, res) => {
  const b = req.body || {};
  const patientId = Number(b.patientId);
  const itemId = Number(b.itemId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  const patient = patientRef(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!Number.isInteger(itemId) || itemId <= 0) return res.status(400).json({ error: 'شناسهٔ مطلب نامعتبر است.' });

  const item = sharableItem(itemId);
  if (!item) return res.status(404).json({ error: 'مطلب دانش یافت نشد.' });
  if (item.user_id !== req.user.id && item.scope !== 'clinic') {
    // Rule 2 — a personal item belongs to its author only.
    return res.status(403).json({ error: 'مطلب شخصی دیگران قابل اشتراک با بیمار نیست.' });
  }
  if (!SHARABLE_TYPES.has(item.type)) {
    // Rule 3 — honest v1 limit.
    return res.status(400).json({ error: 'فلوچارت فعلاً قابل اشتراک با بیمار نیست؛ از مطلب متنی استفاده کنید.' });
  }

  const content = String(item.body || '').slice(0, CONTENT_MAX);
  const sources = sourcesForItem(itemId);
  const share = insertShare({
    patientId,
    itemId,
    sharedBy: req.user.id,
    title: String(item.title || 'مطلب آموزشی').slice(0, 300),
    content,
    sourcesJson: JSON.stringify(sources),
  });
  logActivity(req, `مطلب آموزشی «${share.title}» با «${patient.name}» به اشتراک گذاشته شد`, 'school');
  res.status(201).json({ id: share.id, title: share.title, sharedAt: utcStamp(share.shared_at) });
});

// The patient-facing serializer, shared with the portal route (same shape
// the portal tab renders; sources are parsed defensively — a corrupt JSON
// blob shows an empty list, never a crash).
export function serializeForPatient(row) {
  let sources = [];
  try {
    sources = JSON.parse(row.sources_json || '[]');
  } catch {
    sources = [];
  }
  return {
    id: row.id,
    title: row.title,
    content: row.content || '',
    sources: Array.isArray(sources) ? sources : [],
    sharedAt: utcStamp(row.shared_at),
  };
}

export default router;
