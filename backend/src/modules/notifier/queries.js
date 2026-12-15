import db from '../../db/index.js';

// Data-access layer for the reminder/notifier module (routes never touch the
// DB directly — the established Mimosa-safe contract of this repo).
//
// Everything here READS clinical state and writes ONLY to notification_events
// / user_notification_settings. No function in this module ever updates a
// follow_up_tasks or lab_results row: notifying about work is strictly
// separate from the work itself (execution ≠ review ≠ notification).
//
// Due math follows the module's wall-clock convention: `nowIso`/`nowHm` are
// the caller's local date and HH:MM (same source as utils/jalaali.todayIso),
// never SQLite's UTC date('now'). A task's due moment is
// `due_date` (local ISO date) + optional `due_time` (local HH:MM); a task
// with no due_time is due for the whole of due_date and overdue from the
// next day (the repo's existing overdue convention — kept unchanged).

// Open, assigned tasks whose due moment has ARRIVED (not yet «عقب‌افتاده»
// necessarily — a task due today at 14:30 has arrived at 14:31 but is only
// one convention away from overdue; both states need the same reminder).
export function dueArrivedAssignedTasks(nowIso, nowHm) {
  return db
    .prepare(
      `SELECT t.id, t.patient_id, t.assigned_to, t.due_date, t.due_time, t.status, t.review_required, t.review_status
       FROM follow_up_tasks t
       WHERE t.status = 'open'
         AND t.assigned_to IS NOT NULL
         AND t.due_date IS NOT NULL
         AND (t.due_date < ? OR (t.due_date = ? AND (t.due_time = '' OR t.due_time <= ?)))`
    )
    .all(nowIso, nowIso, nowHm);
}

// Open, assigned tasks whose due moment is still in the FUTURE — the due-soon
// candidates. Filtering per-user lead windows happens in the scheduler (one
// cheap scan, tiny clinic-scale row counts).
export function upcomingAssignedTasks(nowIso, nowHm) {
  return db
    .prepare(
      `SELECT t.id, t.patient_id, t.assigned_to, t.due_date, t.due_time
       FROM follow_up_tasks t
       WHERE t.status = 'open'
         AND t.assigned_to IS NOT NULL
         AND t.due_date IS NOT NULL
         AND t.due_time != ''
         AND (t.due_date > ? OR (t.due_date = ? AND t.due_time > ?))`
    )
    .all(nowIso, nowIso, nowHm);
}

// Results recorded but never reviewed, on requests with a named follow-up
// owner (blueprint §2D). Ownerless requests surface only in-app — there is no
// honest per-user recipient to toast for them.
export function unreviewedOwnedResults() {
  return db
    .prepare(
      `SELECT l.id AS result_id, r.owner_id
       FROM lab_results l JOIN service_requests r ON r.id = l.request_id
       WHERE l.reviewed_at IS NULL AND r.owner_id IS NOT NULL`
    )
    .all();
}

// The occurrence identity of a task's due moment. A postponed or recurring
// task gets a NEW key, so the old occasion's event can be superseded and the
// new occasion notified on its own merits.
export function dueKeyOf(task) {
  return `${task.due_date || ''}T${task.due_time || ''}`;
}

// INSERT OR IGNORE is the whole duplicate story: the UNIQUE(kind, ref, user,
// due_key) constraint collapses re-scans, page refreshes and restarts.
export function insertEvent({ kind, refTable, refId, userId, dueKey }) {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO notification_events (kind, ref_table, ref_id, user_id, due_key)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(kind, refTable, refId, userId, dueKey);
  return Number(info.changes) === 1;
}

// Pending events that are STILL VALID to deliver, joined against current
// clinical state. Privacy: the response carries ids/kinds only — patient
// names, task titles and result text never enter the desktop channel.
export function pendingDeliverableEvents() {
  return db
    .prepare(
      `SELECT e.id, e.kind, e.ref_table, e.ref_id, e.user_id, e.due_key
       FROM notification_events e
       WHERE e.status = 'pending'
         AND (
           (e.kind IN ('task_due', 'task_due_soon')
             AND EXISTS (
               SELECT 1 FROM follow_up_tasks t
               WHERE t.id = e.ref_id AND t.status = 'open' AND t.assigned_to = e.user_id
                 AND t.due_date IS NOT NULL AND (t.due_date || 'T' || t.due_time || '') = e.due_key
             ))
           OR (e.kind = 'result_unreviewed'
             AND EXISTS (
               SELECT 1 FROM lab_results l JOIN service_requests r ON r.id = l.request_id
               WHERE l.id = e.ref_id AND l.reviewed_at IS NULL AND r.owner_id = e.user_id
             ))
         )
       ORDER BY e.id
       LIMIT 200`
    )
    .all();
}

// Pending events whose item changed before delivery (task edited, completed,
// cancelled, unassigned, or result reviewed): nothing to tell anymore. This
// never touches delivered history — only undelivered rows become superseded.
export function supersedeStalePendingEvents() {
  const info = db
    .prepare(
      `UPDATE notification_events SET status = 'superseded'
       WHERE status = 'pending' AND NOT (
           (kind IN ('task_due', 'task_due_soon')
             AND EXISTS (
               SELECT 1 FROM follow_up_tasks t
               WHERE t.id = ref_id AND t.status = 'open' AND t.assigned_to = user_id
                 AND t.due_date IS NOT NULL AND (t.due_date || 'T' || t.due_time || '') = due_key
             ))
           OR (kind = 'result_unreviewed'
             AND EXISTS (
               SELECT 1 FROM lab_results l JOIN service_requests r ON r.id = l.request_id
               WHERE l.id = ref_id AND l.reviewed_at IS NULL AND r.owner_id = user_id
             ))
         )`
    )
    .run();
  return Number(info.changes);
}

// Desktop agent outcome report. Ids not in 'pending' state are ignored — a
// late/duplicated report can never resurrect or corrupt a delivered event.
export function applyOutcomes(outcomes) {
  const markDelivered = db.prepare(
    `UPDATE notification_events SET status = 'delivered', delivered_at = datetime('now') WHERE id = ? AND status = 'pending'`
  );
  const markClicked = db.prepare(
    `UPDATE notification_events SET clicked_at = datetime('now') WHERE id = ? AND clicked_at IS NULL`
  );
  const markFailed = db.prepare(
    `UPDATE notification_events SET status = 'failed', failed_reason = ?
     WHERE id = ? AND status = 'pending'`
  );
  let applied = 0;
  for (const o of outcomes) {
    if (o.status === 'delivered') {
      applied += Number(markDelivered.run(o.id).changes);
    } else if (o.status === 'clicked') {
      markClicked.run(o.id);
    } else if (o.status === 'failed') {
      applied += Number(markFailed.run(String(o.reason || 'unknown').slice(0, 200), o.id).changes);
    }
  }
  return applied;
}

// The signed-in user's notification feed (status panel for the in-app side).
// No clinical content: kind/status/times only.
export function eventsForUser(userId, limit = 50) {
  return db
    .prepare(
      `SELECT id, kind, ref_table, ref_id, due_key, status, created_at, delivered_at, clicked_at, seen_at, failed_reason
       FROM notification_events WHERE user_id = ? ORDER BY id DESC LIMIT ?`
    )
    .all(userId, limit);
}

export function unseenCountForUser(userId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM notification_events
       WHERE user_id = ? AND seen_at IS NULL AND status IN ('delivered', 'failed')`
    )
    .get(userId);
  return row.n;
}

export function markSeenForUser(userId, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE notification_events SET seen_at = datetime('now')
     WHERE user_id = ? AND id = ? AND seen_at IS NULL AND status IN ('delivered', 'failed')`
  );
  let n = 0;
  for (const id of ids) n += Number(stmt.run(userId, Number(id)).changes);
  return n;
}

// --- per-user reminder settings ---------------------------------------------
export function settingsFor(userId) {
  return (
    db
      .prepare('SELECT user_id, due_soon_minutes, updated_at FROM user_notification_settings WHERE user_id = ?')
      .get(userId) || null
  );
}

export function saveSettings(userId, dueSoonMinutes) {
  db.prepare(
    `INSERT INTO user_notification_settings (user_id, due_soon_minutes, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET due_soon_minutes = excluded.due_soon_minutes, updated_at = datetime('now')`
  ).run(userId, dueSoonMinutes);
}

// userId → lead minutes for every user who opted in to pre-due reminders.
export function dueSoonLeadWindows() {
  const rows = db
    .prepare('SELECT user_id, due_soon_minutes FROM user_notification_settings WHERE due_soon_minutes IS NOT NULL')
    .all();
  return new Map(rows.map((r) => [r.user_id, r.due_soon_minutes]));
}

// Has this task OCCASION already had a due notification DELIVERED — by any
// recipient? Powers the center's honest «جدید از آخرین اجرا» marker: the
// marker is about the occasion, not about who received the toast (the board
// viewer may not be the assignee).
export function deliveredTaskDueEventIds(taskIds) {
  if (taskIds.length === 0) return new Set();
  const inList = `(${taskIds.map(() => '?').join(',')})`;
  const rows = db
    .prepare(
      `SELECT t.id AS task_id FROM follow_up_tasks t
       JOIN notification_events e
         ON e.kind = 'task_due' AND e.ref_table = 'follow_up_tasks' AND e.ref_id = t.id
        AND e.status = 'delivered' AND e.due_key = (t.due_date || 'T' || t.due_time || '')
       WHERE t.id IN ${inList}`
    )
    .all(...taskIds);
  return new Set(rows.map((r) => r.task_id));
}
