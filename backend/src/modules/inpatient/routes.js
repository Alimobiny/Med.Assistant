import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { todayIso, jalaliToIso, isValidJalaliDate } from '../../utils/jalaali.js';
import { inPatientScope, scopePatientIds, writeScopeDenied } from '../../utils/patientScope.js';
import {
  serializeAdmission, serializeHandover, admissionById, admissionRow, patientRef,
  doctorUserRef, handoverById, listAdmissions, insertAdmission, insertHandover,
  listHandovers, dischargeAdmission,
} from './queries.js';

// «بستری و تحویل شیفت» — v1, honest scope for a GP/dental clinic that
// occasionally holds a patient under observation: admissions (پذیرش) with a
// one-way lifecycle (active → discharged, NO reactivate — a wrongly discharged
// episode stays in history and a new admission records the fresh episode;
// reopening would rewrite the clinical timeline), plus an append-only shift
// handover ledger per admission (صبح/عصر/شب + یادداشت — no edit, no delete:
// the trail IS the audit, the same spirit as clinical_audit_events).
//
// Gating follows the prescriptions/encounters model exactly: the existing
// `patients` module permission (view to read, edit to write) PLUS
// inPatientScope on every operation — the board list is bounded by the
// caller's scope (the listEncounters pattern), and the /:id endpoints resolve
// the owning patient INSIDE the scope check so a missing id denies exactly
// like an out-of-scope one (no existence oracle). Scope comes from the five
// established sources only; note the honest limit: admitting a patient does
// NOT by itself create read scope — a doctor usually documented the encounter
// first (scope source 4), which is also how the tests seed it.
//
// This file validates and orchestrates; every SQL statement lives in
// queries.js with bound parameters. The activity log records patient names
// and ward labels only — never reason/summary/handover note text.

const router = Router();

const REASON_MAX = 500;
const WARD_MAX = 80;
const NOTE_MAX = 1000;
const SUMMARY_MAX = 2000;

// Same boundary and same error text as the encounters/prescriptions modules,
// so every clinical surface denies identically (the read side of the scope).
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// Body keys each endpoint accepts — anything else is rejected rather than
// ignored, so a typo'd field name surfaces immediately.
const ADMIT_FIELDS = ['patientId', 'reason', 'ward', 'admittingDoctorId', 'admittedDate'];
const HANDOVER_FIELDS = ['shift', 'note'];
const DISCHARGE_FIELDS = ['dischargeSummary', 'dischargedDate'];

// Optional bounded text: '' / null / undefined → ''; else a trimmed string
// within its length cap (the prescriptions boundedText helper).
function boundedText(value, label, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > max) return { ok: false, error: `${label} نمی‌تواند بیشتر از ${max} نویسه باشد.` };
  return { ok: true, value: s };
}

// Optional Jalali calendar date on the wire ('YYYY/MM/DD', Persian or Latin
// digits): missing/'' → null; otherwise VALIDITY-checked (isValidJalaliDate —
// jalaali-js silently rolls 1405/08/32 into a wrong-but-valid ISO, the P2
// finding) then converted to ISO via the shared util. The patients/staff/
// inventory forms use the same contract.
function parseJalaliDate(value, label) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const s = String(value).trim();
  if (!isValidJalaliDate(s)) return { ok: false, error: `${label} معتبر نیست.` };
  return { ok: true, value: jalaliToIso(s) };
}

// --- admit ---------------------------------------------------------------------

// Record a new admission. The row lands active; admitted_at defaults to the
// clinic-local today. The optional admitting doctor must be a real doctor
// USER — and unlike treatment-plans' resolveDoctorId (which silently nulls an
// unknown staff id), an invalid id is REJECTED here: the admitting doctor is
// the responsible clinician of record for the whole episode, and silently
// dropping them would misattribute care (the encounters doctorRef pattern).
router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !ADMIT_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const reason = boundedText(b.reason, 'علت بستری', REASON_MAX);
  if (!reason.ok) return res.status(400).json({ error: reason.error });
  if (!reason.value) return res.status(400).json({ error: 'علت بستری را بنویسید.' });
  const ward = boundedText(b.ward, 'بخش', WARD_MAX);
  if (!ward.ok) return res.status(400).json({ error: ward.error });
  const admittedDate = parseJalaliDate(b.admittedDate, 'تاریخ پذیرش');
  if (!admittedDate.ok) return res.status(400).json({ error: admittedDate.error });

  // Optional admitting doctor: a real doctor user when sent.
  let admittingDoctorId = null;
  if (b.admittingDoctorId !== undefined && b.admittingDoctorId !== null && b.admittingDoctorId !== '') {
    const d = doctorUserRef(Number(b.admittingDoctorId));
    if (!d) return res.status(400).json({ error: 'پزشک پذیرش انتخاب‌شده معتبر نیست.' });
    admittingDoctorId = d.id;
  }

  // S13 order: input/existence guards first, then the scope predicate — the
  // write-side relation with the uniform write denial.
  const n = Number(b.patientId);
  if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
  const patient = patientRef(n);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patient.id)) return writeScopeDenied(res);

  const id = insertAdmission({
    patientId: patient.id,
    admittingDoctorId,
    ward: ward.value,
    reason: reason.value,
    admittedAt: admittedDate.value || todayIso(),
  });
  logActivity(req, `بستری «${patient.name}» ثبت شد${ward.value ? ` (بخش ${ward.value})` : ''}`, 'medical_information');
  res.status(201).json(serializeAdmission(admissionById(id)));
});

// --- board list ------------------------------------------------------------------

// The admissions the CALLER may see: joined patient name/code, admitting
// doctor name and the latest handover count/stamp. `status` filters
// active|discharged (anything else is a 400 — never silently "all"); the
// scope bound is applied inside the query (scopePatientIds), exactly like
// the encounters list, so no admission of an unrelated patient ever rows
// the board.
router.get('/', requireModule('patients', 'view'), (req, res) => {
  const status = req.query.status === undefined || req.query.status === '' ? null : String(req.query.status);
  if (status && status !== 'active' && status !== 'discharged' && status !== 'all') {
    return res.status(400).json({ error: 'وضعیت فیلتر نامعتبر است.' });
  }
  const rows = listAdmissions({
    status: status && status !== 'all' ? status : null,
    scope: scopePatientIds(req.user.id),
  });
  res.json(rows.map(serializeAdmission));
});

// --- shift handovers (append-only) -------------------------------------------------

// Append one handover note. Only an ACTIVE admission takes new notes — the
// shift discussion ends at discharge and history stays readable (GET below).
// The scope resolves through the row's owning patient INSIDE the check — a
// missing id denies exactly like an out-of-scope one (no existence oracle).
router.post('/:id/handover', requireModule('patients', 'edit'), (req, res) => {
  const row = admissionRow(req.params.id);
  if (!row || !inPatientScope(req.user.id, row.patient_id)) return writeScopeDenied(res);

  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !HANDOVER_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const shift = String(b.shift ?? '');
  if (!['morning', 'evening', 'night'].includes(shift)) {
    return res.status(400).json({ error: 'شیفت را انتخاب کنید (صبح/عصر/شب).' });
  }
  const note = boundedText(b.note, 'یادداشت تحویل شیفت', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  if (!note.value) return res.status(400).json({ error: 'یادداشت تحویل شیفت را بنویسید.' });

  if (row.status !== 'active') {
    return res.status(409).json({ error: 'این بستری ترخیص شده است؛ یادداشت شیفت جدید ندارد.' });
  }

  const id = insertHandover(row.id, req.user?.id || null, shift, note.value);
  const patient = patientRef(row.patient_id);
  logActivity(req, `تحویل شیفت بستری «${patient?.name ?? ''}» ثبت شد`, 'event_note');
  res.status(201).json(serializeHandover(handoverById(id)));
});

// The handover timeline of one admission, newest first. Read-side scope and
// denial text, same as every clinical read surface.
router.get('/:id/handovers', requireModule('patients', 'view'), (req, res) => {
  const row = admissionRow(req.params.id);
  if (!row || !inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(listHandovers(row.id).map(serializeHandover));
});

// --- discharge ----------------------------------------------------------------------

// Close the episode: status → discharged, discharge stamp (default today,
// optional Jalali date) and summary. Idempotency guard first: an already
// discharged admission answers 409 in Persian — re-discharging would either
// duplicate the stamp or silently rewrite the summary. There is NO reactivate
// path in v1 (see the module header).
router.post('/:id/discharge', requireModule('patients', 'edit'), (req, res) => {
  const row = admissionRow(req.params.id);
  if (!row || !inPatientScope(req.user.id, row.patient_id)) return writeScopeDenied(res);

  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !DISCHARGE_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const summary = boundedText(b.dischargeSummary, 'خلاصهٔ ترخیص', SUMMARY_MAX);
  if (!summary.ok) return res.status(400).json({ error: summary.error });
  const dischargedDate = parseJalaliDate(b.dischargedDate, 'تاریخ ترخیص');
  if (!dischargedDate.ok) return res.status(400).json({ error: dischargedDate.error });
  if (row.status === 'discharged') {
    return res.status(409).json({ error: 'این بستری قبلاً ترخیص شده است.' });
  }

  dischargeAdmission(row.id, dischargedDate.value || todayIso(), summary.value);
  const after = serializeAdmission(admissionById(row.id));
  logActivity(req, `بستری «${after.patientName}» ترخیص شد`, 'medical_information');
  res.json(after);
});

export default router;
