import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { todayIso } from '../../utils/jalaali.js';
import { scopePatientIds, inPatientScope } from '../../utils/patientScope.js';
import {
  serializeBrief, serializeFull, encounterById, encounterRow, patientRef,
  doctorRef, appointmentRef, listEncounters, insertEncounter, updateEncounter,
} from './queries.js';

// «ویزیت‌های بالینی» — visit records for a patient: chief complaint, clinical
// note, assessment, plan and follow-up for one clinical session. Gated by the
// existing `patients` module permission (a visit belongs to the patient's
// record — view to read, edit to write), exactly like the tooth chart and
// treatment plans; no separate permission module is introduced.
//
// This file validates and orchestrates; every SQL statement lives in
// queries.js with bound parameters. Privacy: the list endpoint returns a
// minimal row (no clinical note text), and the activity log only ever records
// the patient's name — never note, assessment or plan text.

const router = Router();

const STATUS_VALUES = ['draft', 'completed'];
const COMPLAINT_MAX = 500;
const NOTE_MAX = 10000;
const ASSESSMENT_MAX = 2000;
const PLAN_MAX = 2000;
const FOLLOW_UP_MAX = 1000;
const VITALS_NOTE_MAX = 200;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Body keys this API accepts — anything else is rejected rather than ignored,
// so a typo'd field name surfaces immediately instead of silently vanishing.
const WRITABLE_FIELDS = [
  'patientId', 'appointmentId', 'date', 'time', 'chiefComplaint',
  'clinicalNote', 'examFindings', 'assessment', 'plan', 'followUp', 'doctorId', 'status', 'vitals',
];

// 036 «علائم حیاتی» — OPTIONAL structured measurements per visit, additive to
// the SOAP text fields (which stay the narrative source). Doctrine (blueprint
// §5, same rule as the 033 lab numerics): the software RECORDS, never
// interprets. The bounds below are typo guards for what a device can print —
// not clinical ranges; no value is ever flagged, colored or alerted on. All
// numeric fields are optional finite numbers (a whole-number pulse may arrive
// as 72 or 72.0 — both are fine); `note` is free text ≤200 chars.
const VITALS_NUMERIC = {
  bpSys: { label: 'فشار خون سیستولیک', min: 40, max: 300 },
  bpDia: { label: 'فشار خون دیاستولیک', min: 20, max: 200 },
  hr: { label: 'نبض', min: 20, max: 250 },
  rr: { label: 'تنفس', min: 4, max: 60 },
  temp: { label: 'دما', min: 30, max: 45 },
  spo2: { label: 'اشباع اکسیژن (SpO2)', min: 50, max: 100 },
  pain: { label: 'شدت درد', min: 0, max: 10 },
};

// Optional bounded text field: '' / null / undefined → ''; else a trimmed
// string within its length cap.
function parseText(value, label, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > max) return { ok: false, error: `${label} نمی‌تواند بیشتر از ${max} نویسه باشد.` };
  return { ok: true, value: s };
}

// Optional calendar date: missing/empty → null; otherwise a real ISO
// yyyy-mm-dd date (2026-02-31 is rejected, not silently rolled).
function parseIsoDate(value, label) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: `${label} باید به قالب YYYY-MM-DD باشد.` };
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: `${label} معتبر نیست.` };
  }
  return { ok: true, value: s };
}

function parseTime(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: '' };
  const s = String(value).trim();
  if (!TIME_RE.test(s)) return { ok: false, error: 'ساعت باید به قالب ۲۴ساعته HH:MM باشد.' };
  return { ok: true, value: s };
}

// Validate the vitals object → the JSON text queries.js stores ('' = none).
// Absent keeps the stored value (unchanged on update, none on create);
// explicit null CLEARS it; an object is validated field by field with the
// same strict-unknown rejection the top-level body gets. Numbers stay
// numbers end-to-end (no "12.5" string coercion — the 033 rule: a trend axis
// fed by a string today is a wrong-point chart tomorrow). An all-empty
// object normalizes to '' — «nothing recorded», not a phantom '{}'.
function parseVitalsBody(value, existingRaw) {
  if (value === undefined) return { ok: true, stored: existingRaw || '' };
  if (value === null) return { ok: true, stored: '' };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'علائم حیاتی باید به‌صورت مجموعه‌ای از فیلدهای مجاز ارسال شود.' };
  }
  const unknown = Object.keys(value).filter((k) => k !== 'note' && !(k in VITALS_NUMERIC));
  if (unknown.length > 0) return { ok: false, error: `فیلد ناشناخته در علائم حیاتی: ${unknown.join('، ')}` };

  const out = {};
  for (const [key, cfg] of Object.entries(VITALS_NUMERIC)) {
    const raw = value[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: `${cfg.label} باید عدد باشد.` };
    if (raw < cfg.min || raw > cfg.max) return { ok: false, error: `${cfg.label} باید عددی بین ${cfg.min} تا ${cfg.max} باشد.` };
    out[key] = raw;
  }
  const note = parseText(value.note, 'یادداشت علائم حیاتی', VITALS_NOTE_MAX);
  if (!note.ok) return { ok: false, error: note.error };
  if (note.value) out.note = note.value;

  // Physically impossible cuff pair (dia ≥ sys) is a recording mistake, not a
  // clinical finding — refuse it at the door like the ranges above.
  if (out.bpSys !== undefined && out.bpDia !== undefined && out.bpDia >= out.bpSys) {
    return { ok: false, error: 'فشار خون دیاستولیک باید کمتر از فشار خون سیستولیک باشد.' };
  }
  return { ok: true, stored: Object.keys(out).length > 0 ? JSON.stringify(out) : '' };
}

// Validate the shared writable fields of a create/update body. Returns
// { error } or the normalized values (ready for queries.js). `existing` (for
// updates) supplies the fallbacks for omitted fields.
function validateBody(b, existing = {}) {
  const unknown = Object.keys(b).filter((k) => !WRITABLE_FIELDS.includes(k));
  if (unknown.length > 0) return { error: `فیلد ناشناخته: ${unknown.join('، ')}` };

  // Patient: required on create, validated when sent on update.
  let patientId = existing.patient_id;
  if (b.patientId !== undefined) {
    const n = Number(b.patientId);
    if (!Number.isInteger(n) || n <= 0) return { error: 'بیمار را انتخاب کنید.' };
    patientId = n;
  }
  if (!patientId) return { error: 'بیمار را انتخاب کنید.' };
  const patient = patientRef(patientId);
  if (!patient) return { error: 'بیمار یافت نشد.', notFound: true };

  // Date: omitted/empty → today on create, unchanged on update.
  const dateResult = b.date !== undefined ? parseIsoDate(b.date, 'تاریخ ویزیت') : { ok: true, value: null };
  if (!dateResult.ok) return { error: dateResult.error };
  const date = dateResult.value || existing.encounter_date || todayIso();

  const time = b.time !== undefined ? parseTime(b.time) : { ok: true, value: existing.encounter_time ?? '' };
  if (!time.ok) return { error: time.error };

  const texts = {};
  for (const [key, label, max] of [
    ['chiefComplaint', 'شکایت اصلی', COMPLAINT_MAX],
    ['clinicalNote', 'شرح حال بیماری فعلی', NOTE_MAX],
    ['examFindings', 'یافته‌های معاینه', NOTE_MAX],
    ['assessment', 'ارزیابی', ASSESSMENT_MAX],
    ['plan', 'برنامه/اقدام درمانی', PLAN_MAX],
    ['followUp', 'توضیحات پیگیری', FOLLOW_UP_MAX],
  ]) {
    const r = b[key] !== undefined ? parseText(b[key], label, max) : { ok: true, value: existing[key] ?? '' };
    if (!r.ok) return { error: r.error };
    texts[key] = r.value;
  }

  let status = existing.status;
  if (b.status !== undefined) {
    if (!STATUS_VALUES.includes(b.status)) return { error: 'وضعیت ویزیت نامعتبر است.' };
    status = b.status;
  }
  if (!status) status = 'draft';

  // Optional doctor: must be a real treating staff member when sent.
  let doctorId = existing.doctor_id ?? null;
  if (b.doctorId !== undefined) {
    if (b.doctorId === null || b.doctorId === '') doctorId = null;
    else {
      const d = doctorRef(Number(b.doctorId));
      if (!d) return { error: 'پزشک انتخاب‌شده معتبر نیست.' };
      doctorId = d.id;
    }
  }

  // Optional appointment: must exist AND belong to the same patient.
  let appointmentId = existing.appointment_id ?? null;
  if (b.appointmentId !== undefined) {
    if (b.appointmentId === null || b.appointmentId === '') appointmentId = null;
    else {
      const a = appointmentRef(Number(b.appointmentId));
      if (!a) return { error: 'نوبت انتخاب‌شده یافت نشد.' };
      if (a.patient_id !== patientId) return { error: 'نوبت انتخاب‌شده به این بیمار تعلق ندارد.' };
      appointmentId = a.id;
    }
  }

  // 036: absent → keep the stored JSON; null → clear; object → validate.
  const vitals = parseVitalsBody(b.vitals, existing.vitals);
  if (!vitals.ok) return { error: vitals.error };

  return { patientName: patient.name, patientId, date, time: time.value, ...texts, status, doctorId, appointmentId, vitals: vitals.stored };
}

// S04 (Path A): encounter reads (the list AND the full note text behind the
// detail) are bounded by the reader's patient read scope — same boundary and
// same error text as the lab-followup module, so every clinical surface
// denies identically.
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// S13 (OD-S11-02): the patient is part of a visit record's identity. The edit
// UI shows the current patient read-only; a DIFFERENT patientId is refused
// here — before field validation, with a static message, so the refusal never
// confirms or names the target patient. The equal-to-current value falls
// through and is harmlessly ignored (defense in depth continues in
// queries.js: updateEncounter no longer writes patient_id at all).
const PATIENT_IMMUTABLE = 'تغییر بیمارِ ویزیت مجاز نیست؛ ویزیت را حذف/ثبت مجدد نکنید — انتقال ویزیت قابلیت جداگانه‌ای است.';

router.get('/', requireModule('patients', 'view'), (req, res) => {
  const { patientId, status, q, from, to } = req.query;
  if (status && !STATUS_VALUES.includes(status)) return res.status(400).json({ error: 'وضعیت ویزیت نامعتبر است.' });
  const fromResult = from ? parseIsoDate(from, 'از تاریخ') : { ok: true, value: null };
  if (!fromResult.ok) return res.status(400).json({ error: fromResult.error });
  const toResult = to ? parseIsoDate(to, 'تا تاریخ') : { ok: true, value: null };
  if (!toResult.ok) return res.status(400).json({ error: toResult.error });
  if (patientId && !inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });

  const rows = listEncounters({
    patientId: patientId ? Number(patientId) || 0 : null,
    status: status || null,
    from: fromResult.value,
    to: toResult.value,
    q: q && String(q).trim() ? String(q).trim() : null,
    scope: scopePatientIds(req.user.id),
  });
  res.json(rows.map(serializeBrief));
});

router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const v = validateBody(b);
  if (v.error) return res.status(v.notFound ? 404 : 400).json({ error: v.error });

  const id = insertEncounter(v, req.user?.id || null);
  logActivity(req, `ویزیت «${v.patientName}» را ثبت کرد`, 'event_note');
  res.status(201).json(serializeFull(encounterById(id)));
});

router.get('/:id', requireModule('patients', 'view'), (req, res) => {
  const row = encounterById(req.params.id);
  if (!row) return res.status(404).json({ error: 'ویزیت یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(serializeFull(row));
});

router.put('/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = encounterRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'ویزیت یافت نشد.' });
  // S13 (OD-S11-01): the write now follows the same patient relationship the
  // reads above enforce — a patients:edit holder with no relation to this
  // encounter's patient cannot rewrite the clinical note. The author passes
  // through scope source 4 (encounters.created_by). Checked before the
  // identity guard below so an out-of-scope editor gets one uniform denial
  // (no patient-existence oracle), and like every denial here it writes
  // nothing — the database stays byte-identical.
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  // S13 (OD-S11-02): refuse a retarget attempt before validation. A missing/
  // malformed patientId still falls through to validateBody's own messages.
  const b = req.body || {};
  if (b.patientId !== undefined) {
    const n = Number(b.patientId);
    if (Number.isInteger(n) && n > 0 && n !== row.patient_id) {
      return res.status(400).json({ error: PATIENT_IMMUTABLE });
    }
  }

  const v = validateBody(b, row);
  if (v.error) return res.status(v.notFound ? 404 : 400).json({ error: v.error });

  updateEncounter(row.id, v);
  // Audit keeps the existing logActivity style — and because a retarget can
  // no longer succeed, the patient named in this line is always the record's
  // real patient (never the attempted target).
  logActivity(req, `ویزیت «${v.patientName}» را ویرایش کرد`, 'edit');
  res.json(serializeFull(encounterById(row.id)));
});

export default router;
