import { Router } from 'express';
import { requireAuth, requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { todayIso } from '../../utils/jalaali.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import { checkPrescription, checkActiveSet, listDrugs, drugDetail } from './engine.js';
import {
  STATUS_LABELS, serializePrescription, prescriptionRow, prescriptionById,
  insertPrescription, updatePrescriptionStatus, listPrescriptions,
  clinicalContext, patientRef,
} from './queries.js';

// «نسخه‌ها» — medication prescriptions per patient with an interaction /
// allergy / condition check before the pen touches the paper. The engine
// (./engine.js, interactions.json-backed) is INFORMATIONAL ONLY: it proposes,
// the physician decides — /check and the save echo carry warnings, but NO
// endpoint ever blocks a prescription on them (the S03 assistant doctrine,
// applied to pharmacology: software records and warns, never prescribes).
//
// Gating follows the lab-followup/problems model: the existing `patients`
// module permission (view to read, edit to write — including /check, because
// a pre-prescription screen is a write-context tool) PLUS inPatientScope on
// every operation, creation and /check included.
//
// This file validates and orchestrates; every SQL statement lives in
// queries.js with bound parameters. The activity log records drug names and
// patient names only — never dose/frequency/note text.

const router = Router();

const DRUG_MAX = 120;
const DOSE_MAX = 120;
const FREQUENCY_MAX = 120;
const NOTE_MAX = 500;
const DURATION_MAX = 365;

// Same boundary and same error text as the encounters/problems modules, so
// every clinical surface denies identically (the read side of the scope).
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// Body keys each endpoint accepts — anything else is rejected rather than
// ignored, so a typo'd field name surfaces immediately. PATCH deliberately
// accepts ONLY `status`: the cancel/completion reason stays in the clinician's
// encounter note (v1 keeps the row itself immutable after creation).
const CHECK_FIELDS = ['patientId', 'drugName', 'dose', 'frequency', 'durationDays'];
const CREATE_FIELDS = ['patientId', 'drugName', 'dose', 'frequency', 'durationDays', 'note'];
const STATUS_FIELDS = ['status'];

// Optional bounded text: '' / null / undefined → ''; else a trimmed string
// within its length cap.
function boundedText(value, label, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > max) return { ok: false, error: `${label} نمی‌تواند بیشتر از ${max} نویسه باشد.` };
  return { ok: true, value: s };
}

// Optional positive whole-day duration: missing/'' /null → null; else an
// integer in [1, 365].
function parseDurationDays(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > DURATION_MAX) {
    return { ok: false, error: `مدت مصرف باید عدد صحیحی بین ۱ تا ${DURATION_MAX} روز باشد.` };
  }
  return { ok: true, value: n };
}

// The candidate the engine sees: only the keys its interface defines
// ({ drugName, dose?, frequency? }) — dose/frequency ride along only when
// non-empty, and patientId/durationDays (request plumbing, not pharmacology)
// never enter the engine.
function engineCandidate(v) {
  return { drugName: v.drugName, ...(v.dose ? { dose: v.dose } : {}), ...(v.frequency ? { frequency: v.frequency } : {}) };
}

// Run the engine for one candidate against a patient's full picture — the
// single computation /check, the save echo and the tests all share, so the
// doctor always sees the same warnings the endpoints return.
function checkCandidate(candidate, patientId) {
  const ctx = clinicalContext(patientId);
  const result = checkPrescription({ candidate, active: ctx.active, allergies: ctx.allergies, conditions: ctx.conditions });
  return {
    resolved: result.resolved,
    warnings: result.warnings,
    known: !!(result.resolved && result.resolved.candidate != null),
    // What the engine actually saw. `finishedCount` is honest context for
    // the UI: N of the patient's «فعال» rows are past their recorded course
    // and were deliberately left out of the active set.
    context: { activeCount: ctx.active.length, allergyCount: ctx.allergies.length, finishedCount: ctx.finishedRows.length },
    pregnant: ctx.pregnant,
  };
}

// The list screen's standing warnings: there is no new candidate when the
// doctor just OPENS the record — checkActiveSet sweeps each unordered drug
// pair once (canonical title, no mirrored duplicates) plus every drug vs
// allergies/conditions, once per matching drug.
function standingWarnings(patientId) {
  const ctx = clinicalContext(patientId);
  try {
    return checkActiveSet({ active: ctx.active, allergies: ctx.allergies, conditions: ctx.conditions }).warnings;
  } catch {
    return []; // a bad chart string must never blank the banner — show nothing rather than crash
  }
}

// Shared validation for the drug fields of /check and POST /.
function validateDrugBody(b, fields) {
  const unknown = Object.keys(b).filter((k) => !fields.includes(k));
  if (unknown.length > 0) return { error: `فیلد ناشناخته: ${unknown[0]}` };

  const drugName = boundedText(b.drugName, 'نام دارو', DRUG_MAX);
  if (!drugName.ok) return { error: drugName.error };
  if (!drugName.value) return { error: 'نام دارو الزامی است.' };
  const dose = boundedText(b.dose, 'دوز دارو', DOSE_MAX);
  if (!dose.ok) return { error: dose.error };
  const frequency = boundedText(b.frequency, 'تناوب مصرف', FREQUENCY_MAX);
  if (!frequency.ok) return { error: frequency.error };
  const duration = parseDurationDays(b.durationDays);
  if (!duration.ok) return { error: duration.error };

  return { drugName: drugName.value, dose: dose.value, frequency: frequency.value, durationDays: duration.value };
}

// --- pre-prescription check -------------------------------------------------

// Informational screen: what would the engine say about THIS candidate for
// THIS patient right now. Never blocks, never writes — the UI shows the
// warnings (and the «unknown drug» hint via `known`) and the doctor decides.
router.post('/check', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const v = validateDrugBody(b, CHECK_FIELDS);
  if (v.error) return res.status(400).json({ error: v.error });

  const n = Number(b.patientId);
  if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
  const patient = patientRef(n);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  // A pre-prescription screen is a write-context tool — the write-side
  // relation and the uniform write denial (S13 order: input/existence guards
  // first, then the scope predicate).
  if (!inPatientScope(req.user.id, patient.id)) return writeScopeDenied(res);

  const outcome = checkCandidate(engineCandidate(v), patient.id);
  res.json(outcome);
});

// --- create ------------------------------------------------------------------

// Record a prescription. The response echoes the SAME warnings computation
// the doctor saw on /check (candidate vs the picture BEFORE this row landed)
// so the saved row carries its own advisory — informational only, the INSERT
// happens regardless.
router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const v = validateDrugBody(b, CREATE_FIELDS);
  if (v.error) return res.status(400).json({ error: v.error });
  const note = boundedText(b.note, 'یادداشت نسخه', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });

  const n = Number(b.patientId);
  if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
  const patient = patientRef(n);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patient.id)) return writeScopeDenied(res);

  // Compute BEFORE the insert: the echo must describe the world the doctor
  // judged, with this drug as the candidate — not the drug against itself.
  const outcome = checkCandidate(engineCandidate(v), patient.id);

  const id = insertPrescription(
    { ...v, patientId: patient.id, note: note.value, startedAt: todayIso() },
    req.user?.id || null
  );
  logActivity(req, `نسخهٔ «${v.drugName}» برای «${patient.name}» ثبت شد`, 'medical_information');
  res.status(201).json({ ...serializePrescription(prescriptionById(id)), warnings: outcome.warnings });
});

// --- drug list (autocomplete) ------------------------------------------------

// The engine-owned dataset's drug list for the prescription UI's autocomplete
// and drug picker: canonical key, every known name (deduplicated — generics,
// Latin and Iranian brands), class and its Persian label. Static reference
// data, no patient context: the module gate is the ONLY guard (same view
// level as GET /), the engine remains the single owner of the dataset.
router.get('/drugs', requireModule('patients', 'view'), (req, res) => {
  res.json({ drugs: listDrugs() });
});

// --- دارونامه: drug reference detail (M15) -------------------------------------

// One drug's full reference entry (class effects with the source note, every
// interaction rule it takes part in ordered contraindicated → minor, the
// class's allergy/condition chart patterns, reference-search links).
//
// Gating note / نکتهٔ دسترسی: this route is requireAuth ONLY — looser than
// every other route in this module, deliberately. The module's clinical
// routes guard `patients` because they touch a named patient's chart; the
// drug LIST above keeps that gate only for consistency with the prescribing
// workflow it serves. The detail carries NO patient data whatsoever — it is
// static pharmacology reference material, the same contract as the knowledge
// module (routes/modules/knowledge/routes.js: requireAuth is the only guard
// because «this is not clinic data»). Any logged-in staff member — including
// roles with patients:none — may look a drug up; the physician-is-final
// doctrine is unchanged: this screen informs, never prescribes.
// این مسیر فقط ورود به سیستم می‌خواهد (بدون مجوز ماژول) چون هیچ دادهٔ بیماری
// ندارد — مرجع دارویی ایستا است، هم‌قراردادِ ماژول دانش.
router.get('/drugs/:key', requireAuth, (req, res) => {
  const detail = drugDetail(String(req.params.key ?? ''));
  if (!detail) return res.status(404).json({ error: 'دارویی با این کلید در دارونامه یافت نشد.' });
  res.json(detail);
});

// --- list --------------------------------------------------------------------

// One patient's prescriptions, newest first, with the standing warnings over
// the CURRENT active set (opening the screen re-surfaces them) and the
// allergy/condition strings for the UI banner. patientId is required — this
// surface only ever answers about a named patient, never a clinic-wide sweep.
// The scope check IS the existence check: an unknown id denies exactly like
// an out-of-scope one (the treatment-plans pattern — no existence leak).
router.get('/', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });

  const ctx = clinicalContext(patientId);
  res.json({
    prescriptions: listPrescriptions(patientId).map(serializePrescription),
    activeWarnings: standingWarnings(patientId),
    // The banner strings — the MERGED picture (legacy rows + structured
    // history + active problems), so the doctor sees exactly what the engine
    // was warned against.
    allergies: ctx.allergies,
    conditions: ctx.conditions,
  });
});

// --- status change -------------------------------------------------------------

// Close or cancel a prescription. The scope resolves through the row's owning
// patient INSIDE the check — a missing id denies exactly like an out-of-scope
// one (the materials deep-link pattern, no existence oracle). Body accepts
// ONLY `status`; a `reason`-style extra key is rejected as unknown — the
// clinician's rationale belongs in the encounter note, and the row stays
// immutable after creation apart from its status.
router.patch('/:id/status', requireModule('patients', 'edit'), (req, res) => {
  const row = prescriptionRow(req.params.id);
  if (!row || !inPatientScope(req.user.id, row.patient_id)) return writeScopeDenied(res);

  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !STATUS_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const status = String(b.status ?? '');
  if (status !== 'completed' && status !== 'cancelled') {
    return res.status(400).json({ error: 'وضعیت نسخه نامعتبر است.' });
  }

  updatePrescriptionStatus(row.id, status);
  logActivity(req, `وضعیت نسخهٔ «${row.drug_name}» به «${STATUS_LABELS[status]}» تغییر کرد`, 'edit');
  res.json(serializePrescription(prescriptionById(row.id)));
});

export default router;
