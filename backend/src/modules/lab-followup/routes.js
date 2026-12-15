import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import { scopePatientIds, inPatientScope } from '../../utils/patientScope.js';
import {
  patientRef, requestRow, requestById, insertRequest, updateRequest, listRequests,
  resultById, insertResult, listResults, reviewResult, trendSeriesForPatient,
  taskRow, taskById, insertTask, completeTask, cancelTask, updateTask, reviewTask, userRef, listTasks,
  summaryCounts, followupCountFor,
  unreviewedResultCountForRequest, closeRequestWithAudit, overrideCloseResultWithAudit, overrideEventForResult,
} from './queries.js';
import { canonicalAnalyteKey } from './analytes.js';

// «پیگیری نتایج» — stage 2 of the product blueprint: service requests, their
// results and follow-up tasks.
//
// Permission split (S03): reading the queues AND the result bodies is
// `patients:view`; workflow writes — create/edit a request, execute or cancel
// a task, and the audited closure below — are `patients:edit`; the three
// clinical DECISION writes (record a result, review/close a result, the
// physician decision on a task) require the separately granted `clinical:edit`
// capability; and the break-glass override-close requires the never-by-default
// `clinical_override:edit` (independent managerial authorization).
//
// S13 (OD-S11-01/03, decision lock §1/§3): the module/capability grant alone
// is no longer enough for writes on EXISTING records — every such write below
// additionally requires `inPatientScope(user, <the record's patient>)`
// (utils/patientScope.js), denied with 403 and zero data changes. Creation
// stays the deliberate exception: POST /requests (X3, the creator becomes the
// owner → in scope from then on) and POST /tasks (assignment creation). The
// override-close keeps its capability-only break-glass design (X6).
//
// Safety rule of the blueprint (§2D): an abnormal result is not done until a
// clinician has SEEN it and recorded a next step — results close only through
// a review action with its reason/plan. Closing the REQUEST while a result is
// still unreviewed is the audited exception (POST /requests/:id/close), never
// a review: it writes no reviewed_* field and the item stays in every
// tracking queue. Nothing here infers abnormality or suggests treatment;
// is_abnormal is the clinician's own flag.

const router = Router();

const REQUEST_STATUSES = ['ordered', 'sample_given', 'pending_result', 'result_ready', 'closed'];
const CATEGORIES = ['lab', 'imaging', 'other'];
const REVIEW_ACTIONS = ['action_needed', 'repeat', 'followup', 'refer', 'no_action'];
const TASK_PRIORITIES = ['normal', 'important', 'urgent_work'];

const TITLE_MAX = 300;
const TEXT_MAX = 2000;
// 033: a lab unit is a short display label («mg/dL», «×10^9/L») — not prose.
const UNIT_MAX = 40;

// S04 (Path A): reads of the follow-up queues are bounded by the signed-in
// user's patient read scope (utils/patientScope.js) — lists return only
// in-scope rows and an explicit out-of-scope patient/record id is a 403, not
// a silent empty list, so the boundary is visible to both caller and tests.
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

// Recorded stamps are UTC (datetime('now')); utcStamp shifts them to the
// local zone for display. `due_date`/`due_time` are wall-clock local and are
// never shifted anywhere in this module.
function stamp(s) {
  return utcStamp(s);
}

// Clinic wall-clock HH:MM (same time source as todayIso) so the overdue math
// never labels a task due at 07:00 as overdue at 06:00.
function nowHm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// Real calendar date or 400 (2026-02-31 rejected) — the repo's shared rule.
function parseIsoDate(value, label, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    return required ? { ok: false, error: `${label} الزامی است.` } : { ok: true, value: null };
  }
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

function boundedText(value, label, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > max) return { ok: false, error: `${label} بیش از حد طولانی است.` };
  return { ok: true, value: s };
}

// 033: an OPTIONAL numeric field accepts a finite number or null/undefined —
// anything else (string, boolean, NaN, Infinity) is a 400. Numbers stay
// numbers end-to-end; there is no silent coercion of "12.5" strings, because
// a trend axis fed by a string today is a wrong-point chart tomorrow.
function optionalFiniteNumber(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

function serializeRequest(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    encounterId: row.encounter_id || null,
    category: row.category,
    title: row.title,
    note: row.note,
    status: row.status,
    ownerId: row.owner_id || null,
    ownerName: row.owner_name || null,
    orderedDate: row.ordered_date,
    orderedDateDisplay: isoToJalaliDisplay(row.ordered_date),
    expectedDate: row.expected_date || null,
    expectedDateDisplay: row.expected_date ? isoToJalaliDisplay(row.expected_date) : null,
    overdue:
      !!row.expected_date &&
      row.expected_date < todayIso() &&
      !['result_ready', 'closed'].includes(row.status),
    updatedAt: stamp(row.updated_at),
  };
}

function serializeResult(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    requestTitle: row.request_title,
    category: row.request_category,
    patientId: row.patient_id,
    patientName: row.patient_name,
    valueText: row.value_text,
    // 033: OPTIONAL numeric metadata for trending/display. Doctrine: these
    // are never compared to anything — is_abnormal below stays the
    // clinician's manual flag even when valueNum sits outside [refLow, refHigh].
    valueNum: row.value_num ?? null,
    unit: row.unit || '',
    refLow: row.ref_low ?? null,
    refHigh: row.ref_high ?? null,
    isAbnormal: !!row.is_abnormal,
    source: row.source,
    receivedAt: stamp(row.received_at),
    reviewedBy: row.reviewed_by || null,
    reviewedAt: stamp(row.reviewed_at),
    reviewAction: row.review_action || null,
    reviewNote: row.review_note,
    followupDate: row.followup_date || null,
    closedAt: stamp(row.closed_at),
    // S03 break-glass marker (null when no managerial override exists).
    overrideAt: stamp(row.override_at),
    overrideByName: row.override_by_name || null,
    overrideReason: row.override_reason || null,
  };
}

function serializeTask(row) {
  const hm = nowHm();
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    encounterId: row.encounter_id || null,
    requestId: row.request_id || null,
    resultId: row.result_id || null,
    title: row.title,
    dueDate: row.due_date || null,
    dueDateDisplay: row.due_date ? isoToJalaliDisplay(row.due_date) : null,
    dueTime: row.due_time || '',
    overdue:
      row.status === 'open' &&
      !!row.due_date &&
      (row.due_date < todayIso() || (row.due_date === todayIso() && !!row.due_time && row.due_time < hm)),
    priority: row.priority,
    status: row.status,
    assignedTo: row.assigned_to || null,
    assignedToName: row.assigned_to_name || null,
    doneBy: row.done_by || null,
    doneByName: row.done_by_name || null,
    repeatMinutes: row.repeat_minutes || null,
    reviewRequired: !!row.review_required,
    reviewStatus: row.review_status || null,
    reviewedAt: stamp(row.reviewed_at),
    reviewNote: row.review_note || '',
    doneAt: stamp(row.done_at),
    cancelReason: row.cancel_reason,
    updatedAt: stamp(row.updated_at),
  };
}

// --- service requests -----------------------------------------------------
router.get('/requests', requireModule('patients', 'view'), (req, res) => {
  const { patientId, encounterId, status, overdue } = req.query;
  if (status && !REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت درخواست نامعتبر است.' });
  if (patientId && !inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  const rows = listRequests({
    patientId: patientId ? Number(patientId) || 0 : null,
    encounterId: encounterId ? Number(encounterId) || 0 : null,
    status: status || null,
    overdue: overdue === '1' || overdue === 'true',
    scope: scopePatientIds(req.user.id),
  });
  res.json(rows.map(serializeRequest));
});

const REQUEST_FIELDS = ['patientId', 'encounterId', 'category', 'title', 'note', 'status', 'orderedDate', 'expectedDate', 'ownerId'];

// 038: the canonical analyte key is derived SERVER-SIDE from the (validated)
// title — '' when the dictionary has no entry for it. analyteKey / analyte_key
// are deliberately NOT in REQUEST_FIELDS, so a client trying to supply the
// grouping key hits the unknown-field 400 like any other untrusted field: the
// grouping key is infrastructure, never caller input.
function analyteKeyFor(title) {
  return canonicalAnalyteKey(title)?.key || '';
}

router.post('/requests', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !REQUEST_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const patient = patientRef(Number(b.patientId));
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  // §2D: every pending item needs a follow-up owner — defaults to the creator.
  const ownerId = b.ownerId ? Number(b.ownerId) : req.user?.id || null;

  const title = boundedText(b.title, 'عنوان درخواست', TITLE_MAX);
  if (!title.ok) return res.status(400).json({ error: title.error });
  if (!title.value) return res.status(400).json({ error: 'عنوان درخواست الزامی است.' });
  const note = boundedText(b.note, 'توضیح', TEXT_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });

  const category = b.category === undefined || b.category === '' ? 'lab' : String(b.category);
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'نوع درخواست نامعتبر است.' });

  const ordered = parseIsoDate(b.orderedDate, 'تاریخ درخواست');
  if (!ordered.ok) return res.status(400).json({ error: ordered.error });
  const expected = parseIsoDate(b.expectedDate, 'موعد مورد انتظار');
  if (!expected.ok) return res.status(400).json({ error: expected.error });

  const id = insertRequest(
    {
      patientId: patient.id,
      encounterId: b.encounterId ? Number(b.encounterId) : null,
      category,
      title: title.value,
      analyteKey: analyteKeyFor(title.value),
      note: note.value,
      status: 'ordered',
      orderedDate: ordered.value || todayIso(),
      expectedDate: expected.value,
      ownerId,
    },
    req.user?.id || null
  );
  logActivity(req, `درخواست «${title.value}» برای «${patient.name}» ثبت شد`, 'lab_profile');
  res.status(201).json(serializeRequest(requestById(id)));
});

router.get('/requests/:id', requireModule('patients', 'view'), (req, res) => {
  const row = requestById(req.params.id);
  if (!row) return res.status(404).json({ error: 'درخواست یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(serializeRequest(row));
});

router.put('/requests/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = requestRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'درخواست یافت نشد.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !REQUEST_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const patient = patientRef(b.patientId !== undefined ? Number(b.patientId) : row.patient_id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const title = boundedText(b.title !== undefined ? b.title : row.title, 'عنوان درخواست', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان درخواست الزامی است.' : title.error });
  const note = boundedText(b.note !== undefined ? b.note : row.note, 'توضیح', TEXT_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });

  const category = b.category !== undefined ? String(b.category) : row.category;
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'نوع درخواست نامعتبر است.' });

  const status = b.status !== undefined ? String(b.status) : row.status;
  if (!REQUEST_STATUSES.includes(status)) return res.status(400).json({ error: 'وضعیت درخواست نامعتبر است.' });
  // S03: closure left the generic edit endpoint for good — it is now an
  // audited action of its own (POST /requests/:id/close), so no un-audited
  // bypass path remains here. Editing an already-closed request's fields
  // stays a status no-op, exactly as before.
  if (status === 'closed' && row.status !== 'closed') {
    return res.status(400).json({ error: 'بستن درخواست از ویرایش ممکن نیست؛ از دکمهٔ «بستن درخواست» با ثبت دلیل استفاده کنید.' });
  }

  const expected = parseIsoDate(b.expectedDate !== undefined ? b.expectedDate : row.expected_date, 'موعد مورد انتظار');
  if (!expected.ok) return res.status(400).json({ error: expected.error });

  // S13 (OD-S11-01): editing an existing request writes a patient's clinical
  // data — the caller must be in the request patient's scope (the owner is,
  // via source 3). Everything above only validated the payload.
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  // 038: the key follows the FINAL title — a rename to another analyte's
  // spelling (or to an unmapped title) regroups the request's future results.
  updateRequest(row.id, { category, title: title.value, analyteKey: analyteKeyFor(title.value), note: note.value, status, expectedDate: expected.value });
  // AUDIT-01 (S13): a status change through this endpoint — the live path is
  // the reopen closed → result_ready — now leaves an activity row; it was the
  // only request transition without a trail.
  if (status !== row.status) {
    logActivity(req, `وضعیت درخواست پیگیری «${title.value}» از «${row.status}» به «${status}» تغییر کرد`, 'edit');
  } else {
    logActivity(req, `درخواست «${title.value}» به‌روزرسانی شد`, 'edit');
  }
  res.json(serializeRequest(requestById(row.id)));
});

// S03 owner decision 5 — closing a request that still has an UNREVIEWED
// result is permitted, but only as an explicit, audited exception: a trimmed
// non-empty reason is validated HERE (never only in the UI), the audit row is
// written in the SAME transaction as the status change (both or neither), and
// the closure never touches reviewed_* / review_status nor removes anything
// from the attention/summary queues. With no unreviewed result left the
// reason is optional and the event is typed `request_close_clean` instead.
router.post('/requests/:id/close', requireModule('patients', 'edit'), (req, res) => {
  const row = requestRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'درخواست یافت نشد.' });
  if (row.status === 'closed') return res.status(409).json({ error: 'این درخواست قبلاً بسته شده است.' });
  if (row.status !== 'result_ready') {
    return res.status(400).json({ error: 'بستن درخواست تنها پس از ثبت نتیجه ممکن است.' });
  }
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['reason'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const unreviewed = unreviewedResultCountForRequest(row.id);
  const reason = boundedText(b.reason, 'دلیل بستن', TEXT_MAX);
  if (!reason.ok) return res.status(400).json({ error: reason.error });
  if (unreviewed > 0 && !reason.value) {
    return res.status(400).json({ error: 'این درخواست نتیجهٔ بازبینی‌نشده دارد؛ ثبت دلیل بستن الزامی است.' });
  }

  // S13 (OD-S11-03 §3): patients:edit alone is not enough — the closer must be
  // in the request patient's scope (the request owner passes via source 3).
  // Reason validation and the audit transaction below stay exactly as they
  // were.
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  closeRequestWithAudit(row.id, {
    unreviewedCount: unreviewed,
    actorId: req.user?.id || null,
    patientId: row.patient_id,
    reason: reason.value || '',
  });

  const patient = patientRef(row.patient_id);
  logActivity(
    req,
    `درخواست «${row.title}» برای «${patient?.name || ''}» بسته شد${unreviewed > 0 ? ' (دارای نتیجهٔ بازبینی‌نشده)' : ''}`,
    'lock'
  );
  res.json({
    ...serializeRequest(requestById(row.id)),
    unreviewedResults: unreviewedResultCountForRequest(row.id),
  });
});

// --- results ----------------------------------------------------------------
router.post('/requests/:id/results', requireModule('clinical', 'edit'), (req, res) => {
  const row = requestRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'درخواست یافت نشد.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['valueText', 'isAbnormal', 'source', 'valueNum', 'unit', 'refLow', 'refHigh'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const value = boundedText(b.valueText, 'متن نتیجه', TEXT_MAX);
  if (!value.ok) return res.status(400).json({ error: value.error });
  if (!value.value) return res.status(400).json({ error: 'متن نتیجه الزامی است.' });
  const source = b.source === undefined || b.source === '' ? 'external' : String(b.source);
  if (!['internal', 'external'].includes(source)) return res.status(400).json({ error: 'منبع نتیجه نامعتبر است.' });

  // 033: optional numeric metadata — valueNum, the unit, and the reference
  // range the lab printed. Every field is display/trending ONLY: the pair is
  // stored VERBATIM and nothing ever derives is_abnormal from it (the §5
  // doctrine pinned by test/lab-trends.test.js). Numbers must be finite;
  // when both bounds are given, low may not exceed high.
  const valueNum = optionalFiniteNumber(b.valueNum);
  if (!valueNum.ok) return res.status(400).json({ error: 'مقدار عددی نتیجه باید عدد باشد.' });
  const refLow = optionalFiniteNumber(b.refLow);
  if (!refLow.ok) return res.status(400).json({ error: 'کمینهٔ دامنهٔ مرجع باید عدد باشد.' });
  const refHigh = optionalFiniteNumber(b.refHigh);
  if (!refHigh.ok) return res.status(400).json({ error: 'بیشینهٔ دامنهٔ مرجع باید عدد باشد.' });
  if (refLow.value !== null && refHigh.value !== null && refLow.value > refHigh.value) {
    return res.status(400).json({ error: 'کمینهٔ دامنهٔ مرجع نباید از بیشینهٔ آن بیشتر باشد.' });
  }
  const unit = boundedText(b.unit, 'واحد نتیجه', UNIT_MAX);
  if (!unit.ok) return res.status(400).json({ error: unit.error });

  // S13 (OD-S11-03 §3): clinical:edit alone is not enough — the recorder must
  // be in the request patient's scope (the request owner passes via source 3).
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  const id = insertResult(row.id, {
    valueText: value.value,
    isAbnormal: b.isAbnormal === true || b.isAbnormal === 1 ? 1 : 0,
    source,
    valueNum: valueNum.value,
    unit: unit.value,
    refLow: refLow.value,
    refHigh: refHigh.value,
  });
  const patient = patientRef(row.patient_id);
  logActivity(req, `نتیجه برای «${patient?.name || ''}» ثبت شد و در صف بررسی است`, 'lab_profile');
  res.status(201).json(serializeResult(resultById(id)));
});

// Result text is clinical content, but reading it is part of following the
// patient's record (S03 owner decision 4): view-level access reads the
// bodies; the decision writes are gated on the clinical module above. Since
// S04 the read is additionally bounded by the reader's patient scope — a
// patients:view holder only sees results of patients under their
// responsibility (S04 coordination; refines S03 decision 4).
router.get('/results', requireModule('patients', 'view'), (req, res) => {
  const { state, patientId, encounterId } = req.query;
  if (state && !['unreviewed', 'abnormal_open', 'closed', 'all'].includes(state)) {
    return res.status(400).json({ error: 'حالت فهرست نتایج نامعتبر است.' });
  }
  if (patientId && !inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  const rows = listResults({
    state: state === 'all' ? null : state || null,
    patientId: patientId ? Number(patientId) || 0 : null,
    encounterId: encounterId ? Number(encounterId) || 0 : null,
    scope: scopePatientIds(req.user.id),
  });
  res.json(rows.map(serializeResult));
});

// روند عددی نتایج بیمار (033) — the patient's numeric trend series for the
// chart view: every numeric result grouped by the request's trimmed title
// (see queries.trendSeriesForPatient for the v1 grouping rules). Reading
// follows the SAME S04 contract as /results above: patients:view plus the
// reader's patient scope — an explicit out-of-scope patientId is a visible
// 403, never a silently empty chart. The payload is metadata only; each
// point's isAbnormal is the clinician's manual flag passed through verbatim.
router.get('/trends', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json({ trends: trendSeriesForPatient(patientId) });
});

// Review = the safety step: a recorded action, optional note, optional
// follow-up date, and (only here) closing the result.
router.post('/results/:id/review', requireModule('clinical', 'edit'), (req, res) => {
  const row = requestRow(req.params.id); // sanity: result exists via row below
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['action', 'note', 'followupDate', 'createTask'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  void row;

  const result = resultById(req.params.id);
  if (!result) return res.status(404).json({ error: 'نتیجه یافت نشد.' });
  if (result.reviewed_at) return res.status(409).json({ error: 'این نتیجه قبلاً بازبینی شده است.' });

  const action = String(b.action || '');
  if (!REVIEW_ACTIONS.includes(action)) return res.status(400).json({ error: 'اقدام بازبینی نامعتبر است.' });
  const note = boundedText(b.note, 'یادداشت بازبینی', TEXT_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  if (action === 'no_action' && !note.value) {
    return res.status(400).json({ error: 'برای «عدم نیاز به اقدام»، ثبت دلیل الزامی است.' });
  }
  const followup = parseIsoDate(b.followupDate, 'تاریخ پیگیری');
  if (!followup.ok) return res.status(400).json({ error: followup.error });
  if (action === 'followup' && !followup.value) {
    return res.status(400).json({ error: 'برای پیگیری در تاریخ مشخص، تاریخ الزامی است.' });
  }

  // S13 (OD-S11-03 §3): same split as recording — the reviewer must hold
  // clinical:edit AND be in the scope of the result's request patient. The
  // review/auto-close semantics below are unchanged.
  if (!inPatientScope(req.user.id, result.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  const reviewed = reviewResult(
    result.id,
    { reviewAction: action, reviewNote: note.value, followupDate: followup.value },
    req.user?.id || null
  );

  let task = null;
  if (b.createTask === true || action === 'followup') {
    const taskId = insertTask(
      {
        patientId: result.patient_id,
        requestId: result.request_id,
        resultId: result.id,
        title: `پیگیری نتیجهٔ «${result.request_title}»`,
        dueDate: followup.value,
        priority: result.is_abnormal ? 'important' : 'normal',
      },
      req.user?.id || null
    );
    task = taskById(taskId);
  }

  logActivity(req, `نتیجهٔ «${result.patient_name}» بازبینی شد`, 'task_alt');
  res.json({ result: serializeResult(resultById(result.id)), task: task ? serializeTask(task) : null });
});

// S03 owner decision 6 — the break-glass managerial exception, deliberately a
// separate path from the review above: gated on the independently granted
// `clinical_override:edit` capability (never seeded for any role, admin
// included — the owner grants it at runtime when needed), with a mandatory
// trimmed reason and audit-first semantics: the audit insert runs in the SAME
// transaction as the state change, so an audit failure fails the whole
// operation. The override NEVER writes reviewed_by / reviewed_at /
// review_action / review_status — it is not a physician review and must never
// look like one — so the result stays in every unreviewed queue, now carrying
// an override marker (see serializeResult / the attention center).
router.post('/results/:id/override-close', requireModule('clinical_override', 'edit'), (req, res) => {
  const result = resultById(req.params.id);
  if (!result) return res.status(404).json({ error: 'نتیجه یافت نشد.' });
  if (result.reviewed_at) return res.status(409).json({ error: 'این نتیجه بازبینی شده است؛ ریزالو معنا ندارد.' });
  if (overrideEventForResult(result.id)) {
    return res.status(409).json({ error: 'برای این نتیجه قبلاً ریزالوی مدیریتی ثبت شده است.' });
  }
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['reason'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const reason = boundedText(b.reason, 'دلیل ریزالو', TEXT_MAX);
  if (!reason.ok) return res.status(400).json({ error: reason.error });
  if (!reason.value) return res.status(400).json({ error: 'ثبت دلیل ریزالوی مدیریتی الزامی است.' });

  const request = requestRow(result.request_id);
  // The request chapter may already be closed (e.g. audited closure of a
  // sibling result); the override then only records the managerial decision
  // for THIS result — it reopens and rewrites nothing.
  overrideCloseResultWithAudit(result, {
    actorId: req.user?.id || null,
    reason: reason.value,
    shouldClose: !request || request.status !== 'closed',
  });

  logActivity(req, `ریزالوی مدیریتی برای نتیجهٔ «${result.patient_name}» ثبت شد (بدون بازبینی پزشک)`, 'admin_panel_settings');
  res.json({
    result: serializeResult(resultById(result.id)),
    request: serializeRequest(requestById(result.request_id)),
  });
});

// --- follow-up tasks ---------------------------------------------------------
const TASK_FIELDS = ['patientId', 'encounterId', 'requestId', 'resultId', 'title', 'dueDate', 'dueTime', 'priority', 'assignedTo', 'repeatMinutes', 'reviewRequired'];
const TASK_EDIT_FIELDS = ['title', 'dueDate', 'dueTime', 'priority', 'assignedTo', 'repeatMinutes'];
// Recurrence ceiling: 30 days — enough for daily/shift rounds, short enough to
// keep a runaway interval from silently hiding work for months.
const REPEAT_MAX = 30 * 24 * 60;

// Shared validation for due time, recurrence and assignee. `mode` picks which
// fields are checked (create checks everything, edit only the editable set).
function validateTaskFields(b, mode) {
  if (b.dueTime !== undefined && b.dueTime !== null && b.dueTime !== '') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.dueTime))) {
      return { error: 'ساعت سررسید باید به قالب HH:MM (۲۴ ساعته) باشد.' };
    }
  }
  if (b.repeatMinutes !== undefined && b.repeatMinutes !== null && b.repeatMinutes !== '') {
    const n = Number(b.repeatMinutes);
    if (!Number.isInteger(n) || n < 1 || n > REPEAT_MAX) {
      return { error: 'بازهٔ تکرار باید بین ۱ دقیقه و ۳۰ روز باشد.' };
    }
  }
  if (mode === 'create' && (b.reviewRequired !== undefined) && typeof b.reviewRequired !== 'boolean') {
    return { error: 'نیاز به بازبینی پزشک باید درست/نادرست باشد.' };
  }
  return {};
}

router.get('/tasks', requireModule('patients', 'view'), (req, res) => {
  const { state, patientId, assignedTo, reviewState } = req.query;
  if (state && !['open', 'overdue', 'done', 'all'].includes(state)) {
    return res.status(400).json({ error: 'حالت فهرست کارها نامعتبر است.' });
  }
  if (reviewState && !['pending', 'done'].includes(reviewState)) {
    return res.status(400).json({ error: 'حالت بازبینی نامعتبر است.' });
  }
  if (patientId && !inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  const rows = listTasks({
    state: state === 'all' ? null : state || 'open',
    patientId: patientId ? Number(patientId) || 0 : null,
    // assignedTo=me → the signed-in user's own responsibility queue.
    assignedTo: !assignedTo ? null : assignedTo === 'me' ? req.user.id : Number(assignedTo) || 0,
    reviewState: reviewState || null,
    nowIso: todayIso(),
    nowHm: nowHm(),
    scope: scopePatientIds(req.user.id),
  });
  res.json(rows.map(serializeTask));
});

// Single task by id — the deep-link target a desktop notification's click
// resolves through (focus routing on the workstation). Module-level view
// gate plus the patient read scope, same as the list.
router.get('/tasks/:id', requireModule('patients', 'view'), (req, res) => {
  const row = taskById(req.params.id);
  if (!row) return res.status(404).json({ error: 'کار یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  res.json(serializeTask(row));
});

router.post('/tasks', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !TASK_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const patient = patientRef(Number(b.patientId));
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  const title = boundedText(b.title, 'عنوان کار', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان کار الزامی است.' : title.error });
  const due = parseIsoDate(b.dueDate, 'سررسید');
  if (!due.ok) return res.status(400).json({ error: due.error });
  const priority = b.priority === undefined || b.priority === '' ? 'normal' : String(b.priority);
  if (!TASK_PRIORITIES.includes(priority)) return res.status(400).json({ error: 'اولویت نامعتبر است.' });
  const invalid = validateTaskFields(b, 'create');
  if (invalid.error) return res.status(400).json({ error: invalid.error });

  // The assignee must be a real active login — responsibility is never a
  // free-text guess.
  let assignedTo = null;
  if (b.assignedTo !== undefined && b.assignedTo !== null && b.assignedTo !== '') {
    assignedTo = Number(b.assignedTo);
    const assignee = userRef(assignedTo);
    if (!assignee) return res.status(404).json({ error: 'کاربر مسئول یافت نشد.' });
  }
  const repeatMinutes = b.repeatMinutes === undefined || b.repeatMinutes === null || b.repeatMinutes === '' ? null : Number(b.repeatMinutes);
  const reviewRequired = b.reviewRequired === true;
  const dueTime = b.dueTime === undefined || b.dueTime === null ? '' : String(b.dueTime);

  const id = insertTask(
    {
      patientId: patient.id,
      encounterId: b.encounterId ? Number(b.encounterId) : null,
      requestId: b.requestId ? Number(b.requestId) : null,
      resultId: b.resultId ? Number(b.resultId) : null,
      title: title.value,
      dueDate: due.value,
      dueTime,
      priority,
      assignedTo,
      repeatMinutes,
      reviewRequired: reviewRequired ? 1 : 0,
      // A review-requiring task starts its decision lifecycle immediately —
      // «در انتظار تصمیم پزشک» — independent of execution status.
      reviewStatus: reviewRequired ? 'pending' : null,
    },
    req.user?.id || null
  );
  logActivity(req, `کار پیگیری «${title.value}» برای «${patient.name}» ساخته شد`, 'task_alt');
  res.status(201).json(serializeTask(taskById(id)));
});

// Reassignment/adjustment while still open (title, due, priority, assignee,
// recurrence). The review requirement itself is fixed at creation.
router.put('/tasks/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = taskRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'کار یافت نشد.' });
  if (row.status !== 'open') return res.status(409).json({ error: 'این کار بسته شده و قابل ویرایش نیست.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !TASK_EDIT_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const title = boundedText(b.title !== undefined ? b.title : row.title, 'عنوان کار', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان کار الزامی است.' : title.error });
  const due = parseIsoDate(b.dueDate !== undefined ? b.dueDate : row.due_date, 'سررسید');
  if (!due.ok) return res.status(400).json({ error: due.error });
  const priority = b.priority !== undefined && b.priority !== '' ? String(b.priority) : row.priority;
  if (!TASK_PRIORITIES.includes(priority)) return res.status(400).json({ error: 'اولویت نامعتبر است.' });
  const invalid = validateTaskFields(b, 'edit');
  if (invalid.error) return res.status(400).json({ error: invalid.error });

  let assignedTo = row.assigned_to;
  if (b.assignedTo !== undefined) {
    if (b.assignedTo === null || b.assignedTo === '') assignedTo = null;
    else {
      assignedTo = Number(b.assignedTo);
      const assignee = userRef(assignedTo);
      if (!assignee) return res.status(404).json({ error: 'کاربر مسئول یافت نشد.' });
    }
  }
  const dueTime = b.dueTime !== undefined ? (b.dueTime === null ? '' : String(b.dueTime)) : row.due_time;
  const repeatMinutes =
    b.repeatMinutes === undefined ? row.repeat_minutes : b.repeatMinutes === null || b.repeatMinutes === '' ? null : Number(b.repeatMinutes);

  // S13 (OD-S11-01, exception X5 — «مالکیت/انتساب وظیفه»): editing an
  // existing task needs the caller to be the task's creator, its assignee
  // (in scope automatically via source 2) or otherwise in the task
  // patient's read scope.
  if (row.created_by !== req.user.id && !inPatientScope(req.user.id, row.patient_id)) {
    return res.status(403).json({ error: SCOPE_DENIED });
  }

  updateTask(row.id, { title: title.value, dueDate: due.value, dueTime, priority, assignedTo, repeatMinutes });
  logActivity(req, `کار پیگیری «${title.value}» به‌روزرسانی شد`, 'edit');
  res.json(serializeTask(taskById(row.id)));
});

// Execution complete: records the executor (done_by). For a review-requiring
// task this does NOT close the decision — review_status stays 'pending' until
// the physician records it (the two-phase responsibility split). A recurring
// task spawns exactly one next occurrence (see queries.completeTask).
router.post('/tasks/:id/complete', requireModule('patients', 'edit'), (req, res) => {
  const row = taskRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'کار یافت نشد.' });
  if (row.status !== 'open') return res.status(409).json({ error: 'این کار قبلاً بسته شده است.' });
  // S13 (OD-S11-01, exception X5 — «مالکیت/انتساب وظیفه»): execution needs
  // the creator-or-assignee-or-scope relation — a patients:edit holder with
  // no relation to the task or its patient is a 403.
  if (row.created_by !== req.user.id && !inPatientScope(req.user.id, row.patient_id)) {
    return res.status(403).json({ error: SCOPE_DENIED });
  }
  const spawned = completeTask(row.id, req.user?.id || null);
  // AUDIT-01 (S13): execution now leaves its trail; the actor is recorded by
  // logActivity as activity_log.user_id (done_by names the executor on the row).
  logActivity(req, `کار پیگیری «${row.title}» انجام شد`, 'task_alt');
  res.json({ task: serializeTask(taskById(row.id)), spawnedNext: spawned ? serializeTask(spawned) : null });
});

// The physician's decision on a review-requiring task — deliberately a
// separate action from completion, with its own audit fields.
router.post('/tasks/:id/review', requireModule('clinical', 'edit'), (req, res) => {
  const row = taskRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'کار یافت نشد.' });
  if (!row.review_required) return res.status(409).json({ error: 'این کار نیاز به بازبینی پزشک ندارد.' });
  if (row.review_status === 'done') return res.status(409).json({ error: 'این کار قبلاً بازبینی شده است.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['note'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const note = boundedText(b.note, 'یادداشت تصمیم', TEXT_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  if (!note.value) return res.status(400).json({ error: 'ثبت متن تصمیم/یادداشت پزشک الزامی است.' });
  // S13 (OD-S11-03 §3): the physician decision needs clinical:edit AND a
  // valid relation with the task — its creator, its assignee (in scope via
  // source 2) or the task patient's read scope.
  if (row.created_by !== req.user.id && !inPatientScope(req.user.id, row.patient_id)) {
    return res.status(403).json({ error: SCOPE_DENIED });
  }
  reviewTask(row.id, note.value, req.user?.id || null);
  logActivity(req, `کار «${row.title}» توسط پزشک بازبینی شد`, 'verified');
  res.json(serializeTask(taskById(row.id)));
});

router.post('/tasks/:id/cancel', requireModule('patients', 'edit'), (req, res) => {
  const row = taskRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'کار یافت نشد.' });
  if (row.status !== 'open') return res.status(409).json({ error: 'این کار قبلاً بسته شده است.' });
  const reason = boundedText((req.body || {}).reason, 'علت لغو', TEXT_MAX);
  if (!reason.ok) return res.status(400).json({ error: reason.error });
  if (!reason.value) return res.status(400).json({ error: 'ثبت علت لغو الزامی است.' });
  // S13 (OD-S11-01, exception X5 — «مالکیت/انتساب وظیفه»): cancelling needs
  // the creator-or-assignee-or-scope relation, exactly like execution above.
  if (row.created_by !== req.user.id && !inPatientScope(req.user.id, row.patient_id)) {
    return res.status(403).json({ error: SCOPE_DENIED });
  }
  cancelTask(row.id, reason.value);
  // AUDIT-01 (S13): the cancellation now leaves its trail; the reason itself
  // stays off the log (no extra content), the actor is activity_log.user_id.
  logActivity(req, `کار پیگیری «${row.title}» لغو شد`, 'delete');
  res.json(serializeTask(taskById(row.id)));
});

// --- dashboard summary --------------------------------------------------------
router.get('/summary', requireModule('patients', 'view'), (req, res) => {
  res.json(summaryCounts(todayIso(), nowHm(), scopePatientIds(req.user.id)));
});

export { followupCountFor };
export default router;
