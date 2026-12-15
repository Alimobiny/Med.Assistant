import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { inPatientScope } from '../../utils/patientScope.js';
import {
  STATUS_LABELS, serializeProblem, problemRow, problemById, insertProblem, updateProblem, listProblems,
  patientRef, encounterRef, linkRow, linkEncounter, deleteLink, problemIdsForEncounter,
} from './queries.js';

// «فهرست مسائل» — the POMR problem list (research pass 2026-11-02,
// recommendation #1). A problem is what the doctor SAYS it is: a diagnosis, a
// symptom or a state, in the clinician's own words, anchoring the disease
// course — visits chain to it through /link, so سیر بیماری is reconstructible
// per problem. The doctrine (POMR/Weed via the NIST-Cimino problem-list
// critiques; ICPC-3 episode of care): SOFTWARE never creates or infers a
// problem — every row here is a physician assertion; nothing computes or
// constrains status either (active/controlled/resolved/inactive transitions
// are free clinical judgement, like is_abnormal in lab-followup).
//
// Gating follows the lab-followup model: the existing `patients` module
// permission (view to read, edit to write) PLUS inPatientScope on EVERY
// operation — including creation (a doctor with no relationship to the
// patient asserts nothing about them; the honest way in is the workstation
// watchlist, the same self-service source patientScope.js documents).
//
// Append-only: DELETE /:id is REFUSED (400) — history is never erased; a
// finished problem is set resolved/inactive. Only the visit↔problem LINK may
// be removed (a mis-tagging is undone by unlinking, not by deleting history).
//
// This file validates and orchestrates; every SQL statement lives in
// queries.js with bound parameters. The activity log records only titles and
// patient names — never note text.

const router = Router();

const STATUSES = ['active', 'controlled', 'resolved', 'inactive'];
const TITLE_MAX = 300;
const NOTE_MAX = 1000;

// Same boundary and same error text as the lab-followup/encounters modules,
// so every clinical surface denies identically.
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// Append-only refusal — the module's one unbreakable rule.
const DELETE_REFUSED = 'سابقهٔ مسئله حذف نمی‌شود؛ برای بستن آن، وضعیت را «برطرف‌شده» یا «غیرفعال» کنید.';

// The patient is part of a problem's identity (the S13 OD-S11-02 precedent):
// a retarget is refused with a static message before field validation.
const PATIENT_IMMUTABLE = 'تغییر بیمارِ مسئله مجاز نیست؛ برای بیمار دیگر مسئلهٔ جدیدی ثبت کنید.';

// Optional bounded text: '' / null / undefined → ''; else trimmed within cap.
function boundedText(value, label, max) {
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

// Body keys each endpoint accepts — anything else is rejected rather than
// ignored, so a typo'd field name surfaces immediately.
const CREATE_FIELDS = ['patientId', 'title', 'onsetDate', 'note', 'status'];
// patientId appears here only so a retarget attempt gets the clear refusal
// below instead of a generic unknown-field error.
const EDIT_FIELDS = ['patientId', 'title', 'onsetDate', 'note', 'status'];

// --- the list ----------------------------------------------------------------

// One patient's problems with their course columns (تعداد ویزیت‌های پیوندی و
// آخرین ویزیت). patientId is REQUIRED — this surface only ever answers about
// a named patient inside the caller's scope, never a clinic-wide sweep.
router.get('/', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  const { status } = req.query;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت مسئله نامعتبر است.' });
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json({ problems: listProblems({ patientId, status: status || null }).map(serializeProblem) });
});

// A clinician asserts a problem. status defaults to 'active' — the module
// never picks a smarter initial state.
router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !CREATE_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const n = Number(b.patientId);
  if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
  const patient = patientRef(n);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const title = boundedText(b.title, 'عنوان مسئله', TITLE_MAX);
  if (!title.ok) return res.status(400).json({ error: title.error });
  if (!title.value) return res.status(400).json({ error: 'عنوان مسئله الزامی است.' });
  const note = boundedText(b.note, 'یادداشت', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  const onset = parseIsoDate(b.onsetDate, 'تاریخ شروع');
  if (!onset.ok) return res.status(400).json({ error: onset.error });
  const status = b.status === undefined || b.status === '' ? 'active' : String(b.status);
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت مسئله نامعتبر است.' });

  // Every op is scope-gated, creation included (see the module header).
  if (!inPatientScope(req.user.id, patient.id)) return res.status(403).json({ error: SCOPE_DENIED });

  const id = insertProblem(
    { patientId: patient.id, title: title.value, status, onsetDate: onset.value, note: note.value },
    req.user?.id || null
  );
  logActivity(req, `مسئلهٔ «${title.value}» برای «${patient.name}» ثبت شد`, 'medical_information');
  res.status(201).json(serializeProblem(problemById(id)));
});

// Edit: title/note/onset/status — transitions are FREE (clinician judgement:
// a resolved problem may reopen; no state machine is imposed). The patient is
// immutable.
router.put('/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = problemRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'مسئله یافت نشد.' });
  // Scope first — an out-of-scope editor gets one uniform denial, no
  // patient-existence oracle (the encounters PUT precedent).
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !EDIT_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  // Refuse a retarget attempt before validation; the equal-to-current value
  // falls through harmlessly (S13 OD-S11-02).
  if (b.patientId !== undefined) {
    const n = Number(b.patientId);
    if (Number.isInteger(n) && n > 0 && n !== row.patient_id) {
      return res.status(400).json({ error: PATIENT_IMMUTABLE });
    }
  }

  const title = boundedText(b.title !== undefined ? b.title : row.title, 'عنوان مسئله', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان مسئله الزامی است.' : title.error });
  const note = boundedText(b.note !== undefined ? b.note : row.note, 'یادداشت', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  const onset = parseIsoDate(b.onsetDate !== undefined ? b.onsetDate : row.onset_date, 'تاریخ شروع');
  if (!onset.ok) return res.status(400).json({ error: onset.error });
  const status = b.status !== undefined && b.status !== '' ? String(b.status) : row.status;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت مسئله نامعتبر است.' });

  updateProblem(row.id, { title: title.value, status, onsetDate: onset.value, note: note.value });
  if (status !== row.status) {
    logActivity(
      req,
      `وضعیت مسئلهٔ «${title.value}» از «${STATUS_LABELS[row.status] || row.status}» به «${STATUS_LABELS[status] || status}» تغییر کرد`,
      'edit'
    );
  } else {
    logActivity(req, `مسئلهٔ «${title.value}» به‌روزرسانی شد`, 'edit');
  }
  res.json(serializeProblem(problemById(row.id)));
});

// REFUSED — the problem list is append-only. Kept as an explicit route (not a
// 404) so the intent answers with the actionable Persian message: set the
// status instead of deleting history.
router.delete('/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = problemRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'مسئله یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  return res.status(400).json({ error: DELETE_REFUSED });
});

// --- visit ↔ problem links (سیر بیماری) --------------------------------------

// Chain a visit to a problem: both must exist, belong to the SAME patient and
// sit inside the caller's scope. Idempotent — re-asserting an existing link
// is a 200 with alreadyLinked, never an error and never a duplicate row.
router.post('/link', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['encounterId', 'problemId'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const encounterId = Number(b.encounterId);
  if (!Number.isInteger(encounterId) || encounterId <= 0) return res.status(400).json({ error: 'شناسهٔ ویزیت نامعتبر است.' });
  const problemId = Number(b.problemId);
  if (!Number.isInteger(problemId) || problemId <= 0) return res.status(400).json({ error: 'شناسهٔ مسئله نامعتبر است.' });

  const encounter = encounterRef(encounterId);
  if (!encounter) return res.status(404).json({ error: 'ویزیت یافت نشد.' });
  const problem = problemRow(problemId);
  if (!problem) return res.status(404).json({ error: 'مسئله یافت نشد.' });

  // Scope is anchored on the problem's patient — the record the assertion
  // lands on; the same-patient rule below then pins both ends together.
  if (!inPatientScope(req.user.id, problem.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  if (encounter.patient_id !== problem.patient_id) {
    return res.status(400).json({ error: 'ویزیت و مسئله باید متعلق به یک بیمار باشند.' });
  }

  const inserted = linkEncounter(encounterId, problemId, req.user?.id || null);
  if (inserted) logActivity(req, `ویزیت به مسئلهٔ «${problem.title}» زنجیر شد`, 'medical_information');
  res.json({ encounterId, problemId, alreadyLinked: !inserted });
});

// Unlink: undoing a mis-tagging removes the LINK, never either record.
// Absent link → 404.
router.delete('/link/:encounterId/:problemId', requireModule('patients', 'edit'), (req, res) => {
  const encounterId = Number(req.params.encounterId);
  const problemId = Number(req.params.problemId);
  if (!Number.isInteger(encounterId) || encounterId <= 0) return res.status(400).json({ error: 'شناسهٔ ویزیت نامعتبر است.' });
  if (!Number.isInteger(problemId) || problemId <= 0) return res.status(400).json({ error: 'شناسهٔ مسئله نامعتبر است.' });

  const link = linkRow(encounterId, problemId);
  if (!link) return res.status(404).json({ error: 'پیوند یافت نشد.' });
  if (!inPatientScope(req.user.id, link.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  deleteLink(encounterId, problemId);
  logActivity(req, `پیوند ویزیت از مسئلهٔ «${link.problem_title}» برداشته شد`, 'delete');
  res.json({ ok: true });
});

// The visit UI's minimal v1 payload: this visit's problem ids (the encounter
// linking UI itself is a later round; the backend contract is ready).
router.get('/encounter/:id', requireModule('patients', 'view'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'شناسهٔ ویزیت نامعتبر است.' });
  const encounter = encounterRef(id);
  if (!encounter) return res.status(404).json({ error: 'ویزیت یافت نشد.' });
  if (!inPatientScope(req.user.id, encounter.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json({ problemIds: problemIdsForEncounter(id) });
});

export default router;
