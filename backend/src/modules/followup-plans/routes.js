import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import { inPatientScope } from '../../utils/patientScope.js';
import { tx } from '../../db/index.js';
import {
  patientRef, insertPlan, planRow, planWithCounts, updatePlan, deactivatePlan, listPlansForPatient,
  openTaskForPlan, nextDueIsoFor, insertPlanTask, setLastGeneratedDue, createPlanTask, planTaskById,
} from './queries.js';

// «برنامه‌های پیگیری/چکاپ دوره‌ای» — the standing INTENT side of recurring
// checkups (migration 035): a plan says «this patient should be checked every
// N days»; the materialized work stays follow_up_tasks, the single source of
// due-work truth. Creating a plan materializes its FIRST task immediately
// (due = today + interval); POST /plans/:id/run and the notifier scheduler
// create the NEXT one only when no open task remains, due =
// max(last_generated_due + interval, today). A plan never edits, completes or
// cancels existing tasks, and deactivating keeps them untouched. There is no
// hard delete — DELETE only deactivates (append-only audit spirit).
//
// Permissions follow the lab-followup module: reads need `patients:view`,
// writes `patients:edit` — and this module applies the S13 write-scope rule
// to EVERY patient-bound operation, creation included: the caller must be in
// the patient's read scope (utils/patientScope.js; no role bypasses it). A
// plan ties a patient to work the clinic will keep generating — an
// out-of-scope caller gets the uniform Persian denial, not a quieter
// exception than the other writes on the same patient.

const router = Router();

const TITLE_MAX = 300;
const NOTE_MAX = 1000;
const INTERVAL_MIN = 1;
const INTERVAL_MAX = 3650;

// Same visible-boundary denial as the sibling clinical modules (S04).
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

function boundedText(value, label, max) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > max) return { ok: false, error: `${label} بیش از حد طولانی است.` };
  return { ok: true, value: s };
}

function parseIntervalDays(value) {
  if (value === undefined || value === null || value === '') return { ok: false, error: 'بازهٔ چکاپ الزامی است.' };
  const n = Number(value);
  if (!Number.isInteger(n) || n < INTERVAL_MIN || n > INTERVAL_MAX) {
    return { ok: false, error: `بازهٔ چکاپ باید عددی بین ۱ و ${INTERVAL_MAX} روز باشد.` };
  }
  return { ok: true, value: n };
}

// nextDue is OPEN-TASK-AWARE: while a generated task is still open, ITS due
// date is the honest next occasion (the plan clock already produced it) —
// حتی اگر تاریخ تسکِ باز پاک شده باشد (NULL)، به ساعتِ برنامه برنمی‌گردیم
// که با واقعیتِ /run=409 ناسازگار می‌شد (مرور خلاف‌گر 2026-11-03، یافتهٔ ۵)؛
// فقط وقتی تسکِ بازی نیست، ساعت برنامه جواب می‌دهد.
function serializePlan(row, today) {
  const openCount = row.open_task_count || 0;
  const nextDue = openCount > 0 ? row.open_due_date || null : nextDueIsoFor(row, today);
  return {
    id: row.id,
    patientId: row.patient_id,
    title: row.title,
    intervalDays: row.interval_days,
    note: row.note,
    active: !!row.active,
    lastGeneratedDue: row.last_generated_due || null,
    lastGeneratedDueDisplay: row.last_generated_due ? isoToJalaliDisplay(row.last_generated_due) : null,
    nextDueDate: nextDue,
    nextDueDateDisplay: isoToJalaliDisplay(nextDue),
    openTaskCount: openCount,
  };
}

// The generated task is an ordinary follow-up task; this mirrors the
// lab-followup serializer for the fields a plan task can carry (no
// request/result/review — a plan task never has them).
function serializeTask(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name || null,
    planId: row.plan_id || null,
    title: row.title,
    dueDate: row.due_date || null,
    dueDateDisplay: row.due_date ? isoToJalaliDisplay(row.due_date) : null,
    dueTime: row.due_time || '',
    overdue: row.status === 'open' && !!row.due_date && row.due_date < todayIso(),
    priority: row.priority,
    status: row.status,
    assignedTo: row.assigned_to || null,
    assignedToName: row.assigned_to_name || null,
    createdAt: utcStamp(row.created_at),
  };
}

// --- plans -------------------------------------------------------------------
router.get('/plans', requireModule('patients', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
  const today = todayIso();
  res.json({ plans: listPlansForPatient(patientId).map((row) => serializePlan(row, today)) });
});

const PLAN_FIELDS = ['patientId', 'title', 'intervalDays', 'note'];

router.post('/plans', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !PLAN_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const patient = patientRef(Number(b.patientId));
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const title = boundedText(b.title, 'عنوان برنامه', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان برنامه الزامی است.' : title.error });
  const note = boundedText(b.note, 'توضیح', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  const interval = parseIntervalDays(b.intervalDays);
  if (!interval.ok) return res.status(400).json({ error: interval.error });

  // Scope gates creation here too (this module's contract): everything above
  // only validated the payload.
  if (!inPatientScope(req.user.id, patient.id)) return res.status(403).json({ error: SCOPE_DENIED });

  const actorId = req.user?.id || null;
  const today = todayIso();
  // The plan and its FIRST task are one atomic unit — a plan never exists
  // without its first materialized checkup (due = today + interval).
  const planId = tx(() => {
    const id = insertPlan({ patientId: patient.id, title: title.value, intervalDays: interval.value, note: note.value }, actorId);
    const plan = planRow(id);
    const dueDate = nextDueIsoFor(plan, today);
    insertPlanTask(plan, { dueDate, actorId });
    setLastGeneratedDue(id, dueDate);
    return id;
  });

  logActivity(req, `برنامهٔ چکاپ دوره‌ای «${title.value}» برای «${patient.name}» ساخته شد`, 'event_repeat');
  res.status(201).json(serializePlan(planWithCounts(planId), todayIso()));
});

// Editing never retargets the patient — `patientId` is not an editable field
// and therefore arrives above as an unknown field (400). Deactivating
// (`active: false`) stops future generation and leaves every existing task
// untouched.
const PLAN_EDIT_FIELDS = ['title', 'intervalDays', 'note', 'active'];

router.put('/plans/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = planRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'برنامهٔ چکاپ یافت نشد.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !PLAN_EDIT_FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const title = boundedText(b.title !== undefined ? b.title : row.title, 'عنوان برنامه', TITLE_MAX);
  if (!title.ok || !title.value) return res.status(400).json({ error: title.ok ? 'عنوان برنامه الزامی است.' : title.error });
  const note = boundedText(b.note !== undefined ? b.note : row.note, 'توضیح', NOTE_MAX);
  if (!note.ok) return res.status(400).json({ error: note.error });
  const interval = parseIntervalDays(b.intervalDays !== undefined ? b.intervalDays : row.interval_days);
  if (!interval.ok) return res.status(400).json({ error: interval.error });
  let active = !!row.active;
  if (b.active !== undefined) {
    if (b.active === true || b.active === 1) active = true;
    else if (b.active === false || b.active === 0) active = false;
    else return res.status(400).json({ error: 'وضعیت فعال بودن باید درست/نادرست باشد.' });
  }

  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  updatePlan(row.id, { title: title.value, intervalDays: interval.value, note: note.value, active: active ? 1 : 0 });
  if (active !== !!row.active) {
    logActivity(req, `برنامهٔ چکاپ دوره‌ای «${title.value}» ${active ? 'فعال' : 'غیرفعال'} شد`, 'edit');
  } else {
    logActivity(req, `برنامهٔ چکاپ دوره‌ای «${title.value}» به‌روزرسانی شد`, 'edit');
  }
  res.json(serializePlan(planWithCounts(row.id), todayIso()));
});

// v1 is append-only: DELETE only ever deactivates. A hard delete is refused
// with 400 — the plan and its generated tasks are the audit trail of what
// the clinic intended and did; deactivation already stops all generation.
router.delete('/plans/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = planRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'برنامهٔ چکاپ یافت نشد.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['hard'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  if (b.hard === true) {
    return res.status(400).json({ error: 'حذف کامل برنامهٔ چکاپ ممکن نیست؛ برنامه فقط غیرفعال می‌شود تا سابقهٔ چکاپ‌ها حفظ شود.' });
  }
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });

  deactivatePlan(row.id);
  logActivity(req, `برنامهٔ چکاپ دوره‌ای «${row.title}» غیرفعال شد`, 'delete');
  res.json(serializePlan(planWithCounts(row.id), todayIso()));
});

// «ایجاد نوبت الان» — materialize the next checkup task by hand (the
// scheduler does the same on its tick). Only when no open task remains;
// due = max(last_generated_due + interval, today).
router.post('/plans/:id/run', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b);
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const row = planRow(req.params.id);
  if (!row) return res.status(404).json({ error: 'برنامهٔ چکاپ یافت نشد.' });
  if (!inPatientScope(req.user.id, row.patient_id)) return res.status(403).json({ error: SCOPE_DENIED });
  if (!row.active) return res.status(400).json({ error: 'برنامهٔ چکاپ غیرفعال است و نوبت جدید ایجاد نمی‌کند.' });
  if (openTaskForPlan(row.id)) {
    return res.status(409).json({ error: 'برای این برنامهٔ چکاپ، کارِ پیگیریِ باز وجود دارد؛ نخست کارِ باز را ببندید.' });
  }

  const { taskId } = createPlanTask(row, { today: todayIso(), actorId: req.user?.id || null });
  logActivity(req, `نوبت چکاپ دوره‌ای «${row.title}» ایجاد شد`, 'task_alt');
  res.status(201).json(serializeTask(planTaskById(taskId)));
});

export default router;
