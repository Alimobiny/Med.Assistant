import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { utcStamp } from '../../utils/stamps.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import { validateHistory, HISTORY_SCHEMA_VERSION, SUPPORTED_HISTORY_VERSIONS } from './schema.js';
import { patientRef, patientNameRef, historyRowFor, upsertHistory } from './queries.js';

// «شرح حال پزشکی» — one structured, checkbox-first baseline history per
// patient. Gated by the existing patients-module permission (view to read,
// edit to write), exactly like the other per-patient clinical sub-resources.
// Mounted on the SAME /api/patients prefix as routes/patients.js (the
// dual-router precedent of /api/reports): the paths /:id/medical-history are
// more specific than patients.js's single-segment /:id routes, so there is no
// overlap.
//
// Privacy: validation errors never echo input values, and the activity log
// only ever records the patient's name — never history content (the document
// includes sensitive sections: mental health, substances).

const router = Router();

// 'YYYY-MM-DD HH:MM:SS' (UTC) → { at, date (Jalali), time } rendered in the
// LOCAL zone via the shared util — the shared stamp shape, zone-correct.
function stamp(s) {
  return utcStamp(s);
}

function serialize(row) {
  return {
    patientId: row.patient_id,
    schemaVersion: row.schema_version,
    data: JSON.parse(row.data),
    updatedBy: row.updated_by || null,
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
  };
}

// S04 (Path A): reading a patient's structured history is bounded by the
// reader's patient read scope — same boundary and error text as every other
// clinical surface (lab-followup, encounters, tooth chart). The write path
// below keeps its module gate for the FIRST intake (X4) and is scope-bounded
// once a row exists — see the comment on the PUT route.
router.get('/:id/medical-history', requireModule('patients', 'view'), (req, res) => {
  const patient = patientRef(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patient.id)) return res.status(403).json({ error: 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.' });
  const row = historyRowFor(patient.id);
  // No row yet → the BASE version is reported (a blank document starts as v1;
  // v2 is opt-in per save). A saved row always reports its own stored version.
  if (!row) return res.json({ patientId: patient.id, schemaVersion: HISTORY_SCHEMA_VERSION, data: null });
  res.json(serialize(row));
});

router.put('/:id/medical-history', requireModule('patients', 'edit'), (req, res) => {
  const patient = patientNameRef(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const body = req.body || {};
  if (typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'ساختار درخواست نامعتبر است.' });
  const unknown = Object.keys(body).filter((k) => !['schemaVersion', 'data'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  if (body.schemaVersion !== undefined && !SUPPORTED_HISTORY_VERSIONS.includes(body.schemaVersion)) {
    return res.status(400).json({ error: 'نسخهٔ ساختار شرح حال پشتیبانی نمی‌شود.' });
  }
  // v2 (2026-11-02) is additive: only an explicit schemaVersion:2 saves as v2;
  // everything else keeps validating and storing as v1 — no forced upgrade,
  // no migration (the JSON document itself carries the version).
  const version = body.schemaVersion === 2 ? 2 : HISTORY_SCHEMA_VERSION;

  const v = validateHistory(body.data, version);
  if (!v.ok) return res.status(400).json({ error: v.error });

  // مرور خلاف‌گر 2026-11-03، یافتهٔ ۲: PUT با v1 روی ردیفِ v2 کل سند را
  // جایگزین می‌کرد و کلیدهای v2 (itemDetails/redFlags/packYears/…) بی‌صدا
  // حذف و نسخه به ۱ سقوط می‌کرد (کلاینت قدیمی/تب کهنه). Downgrade عمدی
  // ممنوع — 409 با پیام روشن؛ ارتقا/هم‌نسخه آزاد.
  const existingRow = historyRowFor(patient.id);
  if (existingRow && existingRow.schema_version === 2 && version === 1) {
    return res.status(409).json({
      error:
        'این شرح حال با ساختار نسخهٔ ۲ (فیلدهای جدید) ذخیره شده است. برای ویرایش، فرم به‌روز را باز کنید تا فیلدهای جدید از قلم نیفتند.',
    });
  }

  // S13 (OD-S11-01) with the X4 first-intake exception (S12-B decision lock):
  // a patient with NO recorded history row keeps the module gate alone —
  // front-desk intake stays possible exactly as OD-S06-06 pinned it. Once a
  // row exists, updating it is a write on existing-patient clinical data and
  // requires the write scope. The recorder passes automatically (scope source
  // 5: patient_medical_history.updated_by).
  if (existingRow && !inPatientScope(req.user.id, patient.id)) {
    return writeScopeDenied(res);
  }

  const row = upsertHistory(patient.id, version, JSON.stringify(v.value), req.user?.id || null);
  logActivity(req, `شرح حال پزشکی «${patient.name}» را ثبت کرد`, 'medical_information');
  res.json(serialize(row));
});

export default router;
