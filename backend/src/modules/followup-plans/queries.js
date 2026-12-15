import db, { tx } from '../../db/index.js';

// Data-access layer for the follow-up/checkup-plans module (routes never touch
// the DB directly — the established Mimosa-safe contract of this repo).
//
// Doctrine (migration 035): a plan is standing INTENT («this patient should
// be checked every N days»); materialized work stays in follow_up_tasks, the
// single source of due-work truth. Nothing here edits, completes or cancels a
// task — task lifecycle belongs to the lab-followup module — and the only
// plan column the generation path ever advances is last_generated_due.

// Generated tasks join for display the same way lab-followup task rows do
// (patient + assignee); plan tasks carry no request/result/review fields.
const PLAN_TASK_SELECT = `
  SELECT t.*, p.name AS patient_name, ua.name AS assigned_to_name
  FROM follow_up_tasks t
  JOIN patients p ON p.id = t.patient_id
  LEFT JOIN users ua ON ua.id = t.assigned_to
`;

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function insertPlan(v, createdBy) {
  const info = db
    .prepare(
      `INSERT INTO followup_plans (patient_id, title, interval_days, note, active, created_by)
       VALUES (@patientId, @title, @intervalDays, @note, 1, @createdBy)`
    )
    .run({ note: '', ...v, createdBy });
  return Number(info.lastInsertRowid);
}

export function planRow(id) {
  return db.prepare('SELECT * FROM followup_plans WHERE id = ?').get(id);
}

// Full-row update of the editable fields (the route merges with the current
// row first); the patient is deliberately not an editable field — no
// retargeting — and deactivation changes nothing but `active`.
export function updatePlan(id, v) {
  db.prepare(
    `UPDATE followup_plans SET title=@title, interval_days=@intervalDays, note=@note,
       active=@active WHERE id=@id`
  ).run({ ...v, id });
}

export function deactivatePlan(id) {
  db.prepare('UPDATE followup_plans SET active = 0 WHERE id = ?').run(id);
}

// The plan's own SELECT with the exact plan-linked open-task facts (035's
// plan_id linkage — never a title match): how many generated tasks are open
// and the earliest open due date, which the serializer prefers as nextDue.
const PLAN_COUNTS_SELECT = `
  SELECT p.*,
    (SELECT COUNT(*) FROM follow_up_tasks t WHERE t.plan_id = p.id AND t.status = 'open') AS open_task_count,
    (SELECT MIN(t.due_date) FROM follow_up_tasks t WHERE t.plan_id = p.id AND t.status = 'open' AND t.due_date IS NOT NULL) AS open_due_date
  FROM followup_plans p
`;

export function planWithCounts(id) {
  return db.prepare(`${PLAN_COUNTS_SELECT} WHERE p.id = ?`).get(id);
}

export function listPlansForPatient(patientId) {
  return db.prepare(`${PLAN_COUNTS_SELECT} WHERE p.patient_id = ? ORDER BY p.active DESC, p.id DESC`).all(patientId);
}

// The plan's open task, if any — the 409 guard of POST /plans/:id/run and the
// scheduler's no-stacking rule. Earliest due first, undated last.
export function openTaskForPlan(planId) {
  return db
    .prepare(
      `SELECT * FROM follow_up_tasks
       WHERE plan_id = ? AND status = 'open'
       ORDER BY due_date IS NULL, due_date, id
       LIMIT 1`
    )
    .get(planId);
}

// Active plans whose next checkup moment has arrived and that hold NO open
// task — the scheduler's due-for-generation set. Never-generated plans (NULL
// last_generated_due) are deliberately excluded: their first task is created
// WITH the plan (POST /plans), not by the scheduler. The date comparison is
// pure ISO-string calendar math on the caller's local `nowIso` (never SQLite
// UTC date('now') — the repo's wall-clock convention for due dates).
export function plansDueForGeneration(nowIso) {
  return db
    .prepare(
      `SELECT p.* FROM followup_plans p
       WHERE p.active = 1
         AND p.last_generated_due IS NOT NULL
         AND date(p.last_generated_due, '+' || p.interval_days || ' days') <= ?
         AND NOT EXISTS (SELECT 1 FROM follow_up_tasks t WHERE t.plan_id = p.id AND t.status = 'open')`
    )
    .all(nowIso);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// ISO calendar-date arithmetic on the local wall-clock contract. Anchored to
// UTC getters so the result never drifts with the machine zone or DST.
export function addDaysIso(iso, days) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

// The next due date this plan owes: max(last_generated_due + interval, today)
// — a plan that fell behind re-anchors to today instead of stacking a queue
// of missed slots. A never-generated plan anchors to today + interval (the
// create path's first task).
export function nextDueIsoFor(plan, today) {
  if (!plan.last_generated_due) return addDaysIso(today, plan.interval_days);
  const fromLast = addDaysIso(plan.last_generated_due, plan.interval_days);
  return fromLast > today ? fromLast : today;
}

// Insert the plan's next follow_up_tasks row. Plain statements on purpose:
// the plan-creating route wraps this with the plan INSERT in ONE transaction,
// while /run and the scheduler go through createPlanTask below.
export function insertPlanTask(plan, { dueDate, actorId }) {
  const info = db
    .prepare(
      `INSERT INTO follow_up_tasks (patient_id, title, due_date, due_time, priority, assigned_to, plan_id, created_by)
       VALUES (@patientId, @title, @dueDate, '', 'normal', @assignedTo, @planId, @createdBy)`
    )
    .run({
      patientId: plan.patient_id,
      title: `${plan.title} (چکاپ دوره‌ای)`,
      dueDate,
      assignedTo: actorId ?? null,
      planId: plan.id,
      createdBy: actorId ?? null,
    });
  return Number(info.lastInsertRowid);
}

export function setLastGeneratedDue(planId, dueDate) {
  db.prepare('UPDATE followup_plans SET last_generated_due = ? WHERE id = ?').run(dueDate, planId);
}

// One generation step, atomically: the task row AND the plan's
// last_generated_due advance together or not at all.
export function createPlanTask(plan, { today, actorId }) {
  const dueDate = nextDueIsoFor(plan, today);
  const taskId = tx(() => {
    const id = insertPlanTask(plan, { dueDate, actorId });
    setLastGeneratedDue(plan.id, dueDate);
    return id;
  });
  return { taskId, dueDate };
}

export function planTaskById(id) {
  return db.prepare(`${PLAN_TASK_SELECT} WHERE t.id = ?`).get(id);
}

// For the patient-delete guard (routes/patients/deleteGuard.js): a follow-up
// plan is clinical record (its FK cascades).
export function followupPlanCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM followup_plans WHERE patient_id = ?').get(patientId).n;
}
