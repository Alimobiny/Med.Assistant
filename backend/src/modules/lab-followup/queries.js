import db, { tx } from '../../db/index.js';
import { analyteByKey, canonicalAnalyteKey } from './analytes.js';

// Data-access layer for the lab follow-up module (routes never touch the DB
// directly — the established Mimosa-safe contract of this repo).

const REQUEST_SELECT = `
  SELECT r.*, p.name AS patient_name, u.name AS owner_name
  FROM service_requests r
  JOIN patients p ON p.id = r.patient_id
  LEFT JOIN users u ON u.id = r.owner_id
`;

// S03 break-glass marker: the latest managerial override event for a result,
// if any. Correlated subqueries keep the select free of row multiplication
// and stay cheap on idx_clinical_audit_events_ref.
const OVERRIDE_SELECT = `
  (SELECT MAX(e.created_at) FROM clinical_audit_events e
    WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = l.id) AS override_at,
  (SELECT u.name FROM clinical_audit_events e LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = l.id
    ORDER BY e.id DESC LIMIT 1) AS override_by_name,
  (SELECT e.reason FROM clinical_audit_events e
    WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = l.id
    ORDER BY e.id DESC LIMIT 1) AS override_reason
`;

const RESULT_SELECT = `
  SELECT l.*, r.patient_id, r.title AS request_title, r.category AS request_category, p.name AS patient_name,
         ${OVERRIDE_SELECT}
  FROM lab_results l
  JOIN service_requests r ON r.id = l.request_id
  JOIN patients p ON p.id = r.patient_id
`;

const TASK_SELECT = `
  SELECT t.*, p.name AS patient_name,
         ua.name AS assigned_to_name, ud.name AS done_by_name, ur.name AS reviewed_by_name
  FROM follow_up_tasks t
  JOIN patients p ON p.id = t.patient_id
  LEFT JOIN users ua ON ua.id = t.assigned_to
  LEFT JOIN users ud ON ud.id = t.done_by
  LEFT JOIN users ur ON ur.id = t.reviewed_by
`;

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function requestRow(id) {
  return db.prepare('SELECT * FROM service_requests WHERE id = ?').get(id);
}

export function requestById(id) {
  return db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).get(id);
}

// analyte_key (038) is ALWAYS supplied by the routes layer, computed there
// from the title via canonicalAnalyteKey — the '' default below is only the
// defensive floor for module-internal callers, never a client-supplied value.
export function insertRequest(v, createdBy) {
  const info = db
    .prepare(
      `INSERT INTO service_requests (patient_id, encounter_id, category, title, analyte_key, note, status, ordered_date, expected_date, owner_id, created_by)
       VALUES (@patientId, @encounterId, @category, @title, @analyteKey, @note, @status, @orderedDate, @expectedDate, @ownerId, @createdBy)`
    )
    .run({ analyteKey: '', ...v, createdBy });
  return Number(info.lastInsertRowid);
}

export function updateRequest(id, v) {
  db.prepare(
    `UPDATE service_requests SET category=@category, title=@title, analyte_key=@analyteKey, note=@note, status=@status,
       expected_date=@expectedDate, updated_at=datetime('now') WHERE id=@id`
  ).run({ analyteKey: '', ...v, id });
}

// --- S03: audited closure & break-glass override -----------------------------

// Unreviewed results still attached to a request — drives the mandatory-reason
// rule of the closure endpoint and the tracking-center guarantee (closing the
// chapter never consumes a pending review).
export function unreviewedResultCountForRequest(requestId) {
  return db.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE request_id = ? AND reviewed_at IS NULL').get(requestId).n;
}

export function closeRequest(id) {
  db.prepare("UPDATE service_requests SET status = 'closed', updated_at = datetime('now') WHERE id = ?").run(id);
}

// reason is NOT NULL at the schema level: the optional-reason path stores ''.
export function insertClinicalAuditEvent(v) {
  const info = db
    .prepare(
      `INSERT INTO clinical_audit_events (event_type, actor_id, ref_table, ref_id, patient_id, reason)
       VALUES (@eventType, @actorId, @refTable, @refId, @patientId, @reason)`
    )
    .run({ actorId: null, patientId: null, reason: '', ...v });
  return Number(info.lastInsertRowid);
}

// The latest override event for a result (idempotency guard + marker source).
export function overrideEventForResult(resultId) {
  return db
    .prepare(
      `SELECT e.*, u.name AS actor_name FROM clinical_audit_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = ?
       ORDER BY e.id DESC LIMIT 1`
    )
    .get(resultId);
}

// Audit-first closure (S03 owner decision 5): the status change and its audit
// row are ONE atomic unit — if the audit insert fails, the closure rolls back
// and the operation must be treated as failed (never "closed but unaudited").
export function closeRequestWithAudit(requestId, { unreviewedCount, actorId, patientId, reason }) {
  return tx(() => {
    closeRequest(requestId);
    return insertClinicalAuditEvent({
      eventType: unreviewedCount > 0 ? 'request_close_unreviewed' : 'request_close_clean',
      actorId,
      refTable: 'service_requests',
      refId: requestId,
      patientId,
      reason: reason || '',
    });
  });
}

// Break-glass managerial override (S03 owner decision 6): same audit-first
// atomicity, but this is deliberately NOT a physician review — reviewed_by /
// reviewed_at / review_action are never written, so the result stays in every
// unreviewed queue, now carrying an override marker (see OVERRIDE_SELECT).
// `shouldClose` is false when the request chapter is already closed; then the
// override only records the managerial decision for THIS result.
export function overrideCloseResultWithAudit(result, { actorId, reason, shouldClose }) {
  return tx(() => {
    if (shouldClose) closeRequest(result.request_id);
    return insertClinicalAuditEvent({
      eventType: 'override_result_close',
      actorId,
      refTable: 'lab_results',
      refId: result.id,
      patientId: result.patient_id,
      reason,
    });
  });
}

// S04 (Path A): shared patient-read-scope filter. `scope` is the caller's
// array of in-scope patient ids (utils/patientScope.js) or null to disable
// scoping (module-internal callers). An empty array means "no patient in
// scope" and must yield NO rows — `1=0`, never a dropped filter.
function scopeFilter(alias, scope) {
  if (scope === null || scope === undefined) return { sql: '', params: [] };
  if (scope.length === 0) return { sql: `${alias}.patient_id = -1`, params: [] };
  return { sql: `${alias}.patient_id IN (${scope.map(() => '?').join(',')})`, params: scope };
}

// Requests list with optional filters. `overdue` = expected_date passed and the
// request still has no result recorded. `encounterId` scopes to one visit.
export function listRequests({ patientId, status, overdue, encounterId, scope = null } = {}) {
  const where = [];
  const params = [];
  const sf = scopeFilter('r', scope);
  if (sf.sql) where.push(sf.sql);
  params.push(...sf.params);
  if (patientId) {
    where.push('r.patient_id = ?');
    params.push(patientId);
  }
  if (encounterId) {
    where.push('r.encounter_id = ?');
    params.push(encounterId);
  }
  if (status) {
    where.push('r.status = ?');
    params.push(status);
  }
  if (overdue) {
    where.push("r.expected_date IS NOT NULL AND r.expected_date < date('now') AND r.status NOT IN ('result_ready', 'closed')");
  }
  const sql = `${REQUEST_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY r.ordered_date DESC, r.id DESC LIMIT 200`;
  return db.prepare(sql).all(...params);
}

export function resultRow(id) {
  return db.prepare('SELECT * FROM lab_results WHERE id = ?').get(id);
}

export function resultById(id) {
  return db.prepare(`${RESULT_SELECT} WHERE l.id = ?`).get(id);
}

// 033: the four numeric-metadata columns are OPTIONAL (null/'' defaults) so
// text-only results keep the exact same INSERT path. They are stored
// VERBATIM for trending/display — this layer never compares value_num
// against ref_low/ref_high; is_abnormal stays the clinician's manual flag
// (blueprint §5, migration 033's doctrine comment).
export function insertResult(requestId, v) {
  const info = db
    .prepare(
      `INSERT INTO lab_results (request_id, value_text, is_abnormal, source, value_num, unit, ref_low, ref_high)
       VALUES (@requestId, @valueText, @isAbnormal, @source, @valueNum, @unit, @refLow, @refHigh)`
    )
    .run({ valueNum: null, unit: '', refLow: null, refHigh: null, ...v, requestId });
  db.prepare("UPDATE service_requests SET status = 'result_ready', updated_at = datetime('now') WHERE id = ?").run(requestId);
  return Number(info.lastInsertRowid);
}

// Review states: unreviewed (no reviewed_at), abnormal_open (abnormal AND not
// reviewed), closed (closed_at set). `encounterId` scopes through the request.
export function listResults({ state, patientId, encounterId, scope = null } = {}) {
  const where = [];
  const params = [];
  const sf = scopeFilter('r', scope);
  if (sf.sql) where.push(sf.sql);
  params.push(...sf.params);
  if (patientId) {
    where.push('r.patient_id = ?');
    params.push(patientId);
  }
  if (encounterId) {
    where.push('r.encounter_id = ?');
    params.push(encounterId);
  }
  if (state === 'unreviewed') {
    where.push('l.reviewed_at IS NULL');
  } else if (state === 'abnormal_open') {
    where.push('l.reviewed_at IS NULL AND l.is_abnormal = 1');
  } else if (state === 'closed') {
    where.push('l.closed_at IS NOT NULL');
  }
  const sql = `${RESULT_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY l.received_at DESC, l.id DESC LIMIT 200`;
  return db.prepare(sql).all(...params);
}

// روند عددی نتایج — one patient's numeric trend series (033), the data
// behind the patient-view chart. Grouping key (038): the request's
// SERVER-COMPUTED analyte_key — two requests titled «قند خون ناشتا» and
// «FBS» carry the same canonical key and land on ONE line. A request with
// analyte_key '' (unmapped — composite or unrecognized titles) groups by its
// TRIMMED title, exactly the v1 rule, so pre-038 behavior survives
// byte-identical wherever the dictionary has no opinion. Display: a mapped
// trend's `title`/`label` is the dictionary's canonical label (the label the
// existing surfaces already show for the common spellings); an unmapped
// trend keeps the request's own trimmed title. `analyteKey` is null exactly
// when the trend is title-grouped. Only results with value_num NOT NULL
// participate; a text-only result carries no point. Points are sorted by
// received_at ascending (id as the same-second tiebreak) — the chart's x
// axis — and each trend carries min/max across its points. The trend's unit
// is the LATEST non-empty unit among its results (rows arrive ascending, so
// the last assignment wins). is_abnormal rides along VERBATIM from the
// clinician's manual flag: this query never compares value_num against the
// reference range (the §5 no-inference doctrine — a far-out value colors
// nothing here).
export function trendSeriesForPatient(patientId) {
  const rows = db
    .prepare(
      `SELECT l.id, l.request_id, l.received_at, l.value_num, l.unit, l.ref_low, l.ref_high, l.is_abnormal,
              TRIM(r.title) AS title, r.analyte_key AS analyte_key
       FROM lab_results l
       JOIN service_requests r ON r.id = l.request_id
       WHERE r.patient_id = ? AND l.value_num IS NOT NULL
       ORDER BY l.received_at, l.id`
    )
    .all(patientId);

  const byKey = new Map();
  for (const row of rows) {
    // '' (unmapped — شامل ردیف‌های پیش از 038 که backfill نشده‌اند) اول از
    // عنوان به کلید کانونی نگاشت می‌شود (مرور خلاف‌گر 2026-11-03، یافتهٔ ۱:
    // بدون این لایه، «FBS» قدیمی و «قند ناشتا» جدید دو خط جدا می‌شدند)؛
    // عنوانِ ناشناخته به v1 یعنی کلید t:عنوان؛ پیشوند t: مانع برخورد با
    // کلیدهای دیکشنری است.
    const canonical = row.analyte_key || canonicalAnalyteKey(row.title)?.key || '';
    const groupKey = canonical || `t:${row.title}`;
    let trend = byKey.get(groupKey);
    if (!trend) {
      const analyte = canonical ? analyteByKey(canonical) : null;
      const display = analyte ? analyte.label : row.title;
      trend = { title: display, label: display, analyteKey: canonical || null, unit: '', points: [] };
      byKey.set(groupKey, trend);
    }
    if (row.unit) trend.unit = row.unit;
    trend.points.push({
      resultId: row.id,
      requestId: row.request_id,
      // received_at is a UTC 'YYYY-MM-DD HH:MM:SS' audit stamp — the chart
      // wants its date part verbatim as a label; unlike due dates it is
      // never re-zoned or Jalali-shifted here.
      date: String(row.received_at).slice(0, 10),
      valueNum: row.value_num,
      refLow: row.ref_low ?? null,
      refHigh: row.ref_high ?? null,
      isAbnormal: !!row.is_abnormal,
    });
  }
  for (const trend of byKey.values()) {
    trend.min = Math.min(...trend.points.map((p) => p.valueNum));
    trend.max = Math.max(...trend.points.map((p) => p.valueNum));
  }
  // Map order = first-appearance order (rows ascending by received_at), so
  // the series themselves come oldest-line-first — stable and explainable.
  return [...byKey.values()];
}

export function reviewResult(id, v, reviewedBy) {
  db.prepare(
    `UPDATE lab_results SET reviewed_by=@reviewedBy, reviewed_at=datetime('now'), review_action=@reviewAction,
       review_note=@reviewNote, followup_date=@followupDate,
       closed_at=CASE WHEN @reviewAction IN ('no_action', 'action_needed', 'repeat', 'followup', 'refer') THEN datetime('now') ELSE NULL END
     WHERE id=@id`
  ).run({ ...v, reviewedBy, id });
  // A reviewed result closes its request's follow-up chapter; the task (if
  // created) stays open until the clinician completes it.
  db.prepare("UPDATE service_requests SET status = 'closed', updated_at = datetime('now') WHERE id = (SELECT request_id FROM lab_results WHERE id = ?)").run(id);
  return resultRow(id);
}

export function taskRow(id) {
  return db.prepare('SELECT * FROM follow_up_tasks WHERE id = ?').get(id);
}

export function taskById(id) {
  return db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id);
}

// Active user lookup for task assignment (the «مسئول اجرا» dropdown).
export function userRef(id) {
  return db.prepare("SELECT id, name FROM users WHERE id = ? AND status = 'active'").get(id);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function insertTask(v, createdBy) {
  const info = db
    .prepare(
      `INSERT INTO follow_up_tasks (patient_id, encounter_id, request_id, result_id, title, due_date, due_time,
         priority, assigned_to, repeat_minutes, review_required, review_status, created_by)
       VALUES (@patientId, @encounterId, @requestId, @resultId, @title, @dueDate, @dueTime,
         @priority, @assignedTo, @repeatMinutes, @reviewRequired, @reviewStatus, @createdBy)`
    )
    .run({
      encounterId: null,
      requestId: null,
      resultId: null,
      dueDate: null,
      dueTime: '',
      priority: 'normal',
      assignedTo: null,
      repeatMinutes: null,
      reviewRequired: 0,
      reviewStatus: null,
      ...v,
      createdBy,
    });
  return Number(info.lastInsertRowid);
}

// Completing a task records WHO executed it (done_by) and, when the task
// recurs, spawns exactly ONE next occurrence anchored to the completion
// moment: due = now + interval. No bulk pre-generation of future rows and no
// backfill of missed slots — the recurring row exists only while work is
// actually being done. A recurring task with review_required starts its next
// occurrence back at review_status='pending' (each occurrence gets its own
// physician decision).
export function completeTask(id, doneBy) {
  const row = taskRow(id);
  db.prepare(
    "UPDATE follow_up_tasks SET status='done', done_at=datetime('now'), done_by=?, updated_at=datetime('now') WHERE id=?"
  ).run(doneBy ?? null, id);
  if (!row || !row.repeat_minutes) return null;
  const next = new Date(Date.now() + row.repeat_minutes * 60 * 1000);
  const nextDate = `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-${pad2(next.getDate())}`;
  const nextTime = `${pad2(next.getHours())}:${pad2(next.getMinutes())}`;
  const info = db
    .prepare(
      `INSERT INTO follow_up_tasks (patient_id, encounter_id, request_id, title, due_date, due_time,
         priority, assigned_to, repeat_minutes, review_required, review_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.patient_id, row.encounter_id, row.request_id, row.title, nextDate, nextTime,
      row.priority, row.assigned_to, row.repeat_minutes, row.review_required,
      row.review_required ? 'pending' : null, row.created_by
    );
  return taskById(Number(info.lastInsertRowid));
}

// The physician's decision on a task whose review was required — the second,
// deliberately separate step after execution (nurse performs ≠ doctor decides).
export function reviewTask(id, note, reviewedBy) {
  db.prepare(
    `UPDATE follow_up_tasks SET review_status='done', reviewed_by=?, reviewed_at=datetime('now'),
       review_note=?, updated_at=datetime('now') WHERE id=?`
  ).run(reviewedBy ?? null, note || '', id);
}

// Reassignment/adjustment while the task is still open.
export function updateTask(id, v) {
  db.prepare(
    `UPDATE follow_up_tasks SET title=@title, due_date=@dueDate, due_time=@dueTime, priority=@priority,
       assigned_to=@assignedTo, repeat_minutes=@repeatMinutes, updated_at=datetime('now') WHERE id=@id`
  ).run({ ...v, id });
}

export function cancelTask(id, reason) {
  db.prepare("UPDATE follow_up_tasks SET status='cancelled', cancel_reason=?, updated_at=datetime('now') WHERE id=?").run(reason, id);
}

// nowIso/nowHm come from the caller (clinic wall clock) so a task due at
// 07:00 is not called overdue at 06:00 — the due moment is date AND time.
export function listTasks({ state, patientId, assignedTo, reviewState, nowIso, nowHm, scope = null } = {}) {
  const where = [];
  const params = [];
  const sf = scopeFilter('t', scope);
  if (sf.sql) where.push(sf.sql);
  params.push(...sf.params);
  if (patientId) {
    where.push('t.patient_id = ?');
    params.push(patientId);
  }
  if (assignedTo) {
    where.push('t.assigned_to = ?');
    params.push(assignedTo);
  }
  if (reviewState === 'pending') {
    where.push("t.review_status = 'pending'");
  } else if (reviewState === 'done') {
    where.push("t.review_status = 'done'");
  }
  if (state === 'open') {
    where.push("t.status = 'open'");
  } else if (state === 'overdue') {
    where.push("t.status = 'open' AND t.due_date IS NOT NULL AND (t.due_date < ? OR (t.due_date = ? AND t.due_time != '' AND t.due_time < ?))");
    params.push(nowIso, nowIso, nowHm);
  } else if (state === 'done') {
    where.push("t.status IN ('done', 'cancelled')");
  }
  const sql = `${TASK_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY t.due_date IS NULL, t.due_date, t.due_time, t.id DESC LIMIT 200`;
  return db.prepare(sql).all(...params);
}

// Dashboard counters (the "attention" surface of stage 2). overdueTasks uses
// date AND time-of-day; awaitingReviewTasks is the physician-decision queue.
// `scope` (S04 Path A) restricts every counter to the caller's patient read
// scope (null keeps clinic-wide totals for module-internal callers; an empty
// array means no in-scope patient and every counter is 0). Results carry no
// patient column of their own — they scope through their service request.
export function summaryCounts(todayIso, nowHm, scope = null) {
  const scoped = scope !== null && scope !== undefined;
  const inList = scoped && scope.length > 0 ? scope.map(() => '?').join(',') : null;
  const inParams = scoped && scope.length > 0 ? scope : [];
  // SQL fragment for "restrict this table to the scope patients": empty when
  // unscoped, `0` (false) when scoped with no patients, else the IN list.
  const patientIn = (table) => (!scoped ? '' : inList ? ` AND ${table}.patient_id IN (${inList})` : ' AND 0');
  const resultPatientIn = (!scoped ? '' : inList ? ` AND r.patient_id IN (${inList})` : ' AND 0');
  const count = (sql, ...params) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params, ...inParams).n;
  return {
    unreviewedResults: count(`lab_results l JOIN service_requests r ON r.id = l.request_id WHERE l.reviewed_at IS NULL${resultPatientIn}`),
    abnormalOpen: count(`lab_results l JOIN service_requests r ON r.id = l.request_id WHERE l.reviewed_at IS NULL AND l.is_abnormal = 1${resultPatientIn}`),
    overdueRequests: count(
      `service_requests WHERE expected_date IS NOT NULL AND expected_date < ? AND status NOT IN ('result_ready', 'closed')${patientIn('service_requests')}`,
      todayIso
    ),
    overdueTasks: count(
      `follow_up_tasks WHERE status = 'open' AND due_date IS NOT NULL AND (due_date < ? OR (due_date = ? AND due_time != '' AND due_time < ?))${patientIn('follow_up_tasks')}`,
      todayIso,
      todayIso,
      nowHm || '00:00'
    ),
    awaitingReviewTasks: count(`follow_up_tasks WHERE review_status = 'pending'${patientIn('follow_up_tasks')}`),
  };
}

// Patient-delete fail-safe counts (routes/patients.js guard).
export function followupCountFor(patientId) {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM service_requests WHERE patient_id = ?').get(patientId).n +
    db.prepare('SELECT COUNT(*) AS n FROM follow_up_tasks WHERE patient_id = ?').get(patientId).n
  );
}
