import db from '../../db/index.js';
import { settingsFor, deliveredTaskDueEventIds } from '../notifier/queries.js';

// Data-access layer for the multi-patient workstation module (routes never
// touch the DB directly — the established Mimosa-safe contract of this repo).
//
// «تحت مسئولیت» is the UNION of two honest sources, nothing inferred:
//   1. the user's explicit watchlist rows (patient_watchlist), and
//   2. patients the work itself points at the user for: open follow-up tasks
//      assigned to them, and unreviewed results on service requests they own.
// A patient with no data at all shows zero counts — «نبود داده» is displayed
// as exactly that, never as a clinical status.

// Due/overdue math is anchored to the clinic's wall clock (JS local time,
// same source as utils/jalaali.todayIso) via bound parameters — NOT SQLite's
// UTC date('now') — so a task due at 07:00 is not called overdue at 06:00.

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

export function watchedPatients(userId) {
  return db
    .prepare(
      `SELECT p.id, p.name, p.code, p.location, w.note AS watch_note, w.created_at AS watched_at
       FROM patient_watchlist w JOIN patients p ON p.id = w.patient_id
       WHERE w.user_id = ? ORDER BY p.name`
    )
    .all(userId);
}

export function isWatched(userId, patientId) {
  return !!db.prepare('SELECT 1 FROM patient_watchlist WHERE user_id = ? AND patient_id = ?').get(userId, patientId);
}

export function watchPatient(userId, patientId, note) {
  db.prepare(
    `INSERT INTO patient_watchlist (user_id, patient_id, note) VALUES (?, ?, ?)
     ON CONFLICT(user_id, patient_id) DO UPDATE SET note = excluded.note`
  ).run(userId, patientId, note || '');
}

export function unwatchPatient(userId, patientId) {
  db.prepare('DELETE FROM patient_watchlist WHERE user_id = ? AND patient_id = ?').run(userId, patientId);
}

// The board: every patient the user is responsible for, with attention
// counts. `nowIso`/`nowHm` are the caller's wall-clock date and HH:MM.
export function boardFor(userId, nowIso, nowHm) {
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.code, p.location,
              CASE WHEN w.patient_id IS NOT NULL THEN 1 ELSE 0 END AS watched,
              w.note AS watch_note
       FROM patients p
       LEFT JOIN patient_watchlist w ON w.patient_id = p.id AND w.user_id = @userId
       WHERE w.patient_id IS NOT NULL
          OR p.id IN (SELECT patient_id FROM follow_up_tasks WHERE status = 'open' AND assigned_to = @userId)
          OR p.id IN (
            SELECT r.patient_id FROM service_requests r
            JOIN lab_results l ON l.request_id = r.id
            WHERE l.reviewed_at IS NULL AND r.owner_id = @userId
          )
       ORDER BY watched DESC, p.name`
    )
    .all({ userId });
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const inList = `(${ids.map(() => '?').join(',')})`;

  // Task counts per patient. Overdue uses date AND time-of-day together;
  // "due soon" = the next 24 hours — a neutral time fact, not a triage score.
  const pastDue = `(due_date < ? OR (due_date = ? AND due_time != '' AND due_time < ?))`;
  const soonWindow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const soonIso = `${soonWindow.getFullYear()}-${String(soonWindow.getMonth() + 1).padStart(2, '0')}-${String(soonWindow.getDate()).padStart(2, '0')}`;
  const taskCounts = db
    .prepare(
      `SELECT patient_id,
              SUM(CASE WHEN status = 'open' AND due_date IS NOT NULL AND ${pastDue} THEN 1 ELSE 0 END) AS overdue,
              SUM(CASE WHEN status = 'open' AND due_date IS NOT NULL AND NOT ${pastDue} AND due_date <= ? THEN 1 ELSE 0 END) AS due_soon,
              SUM(CASE WHEN status = 'open' AND (due_date IS NULL OR due_date > ?) THEN 1 ELSE 0 END) AS open_rest,
              SUM(CASE WHEN review_status = 'pending' THEN 1 ELSE 0 END) AS awaiting_review
       FROM follow_up_tasks WHERE patient_id IN ${inList} GROUP BY patient_id`
    )
    .all(nowIso, nowIso, nowHm, nowIso, nowIso, nowHm, soonIso, soonIso, ...ids);

  // Requests still in flight (not yet result_ready/closed) and results that
  // no clinician has reviewed yet — per board patient.
  const requestCounts = db
    .prepare(
      `SELECT patient_id,
              SUM(CASE WHEN status IN ('ordered', 'sample_given', 'pending_result') THEN 1 ELSE 0 END) AS pending_requests
       FROM service_requests WHERE patient_id IN ${inList} GROUP BY patient_id`
    )
    .all(...ids);
  const resultCounts = db
    .prepare(
      `SELECT r.patient_id, COUNT(*) AS unreviewed_results
       FROM lab_results l JOIN service_requests r ON r.id = l.request_id
       WHERE l.reviewed_at IS NULL AND r.patient_id IN ${inList}
       GROUP BY r.patient_id`
    )
    .all(...ids);

  // Last time anything was recorded for the patient, across the clinical
  // tables that exist today. Null = nothing recorded yet.
  const activity = db
    .prepare(
      `SELECT patient_id, MAX(at) AS last_activity FROM (
         SELECT patient_id, updated_at AS at FROM encounters WHERE patient_id IN ${inList}
         UNION ALL SELECT patient_id, updated_at FROM follow_up_tasks WHERE patient_id IN ${inList}
         UNION ALL SELECT patient_id, updated_at FROM service_requests WHERE patient_id IN ${inList}
         UNION ALL SELECT r.patient_id, l.received_at FROM service_requests r JOIN lab_results l ON l.request_id = r.id WHERE r.patient_id IN ${inList}
         UNION ALL SELECT patient_id, updated_at FROM patient_medical_history WHERE patient_id IN ${inList}
       ) GROUP BY patient_id`
    )
    .all(...ids, ...ids, ...ids, ...ids, ...ids);

  const byPatient = (list) => Object.fromEntries(list.map((r) => [r.patient_id, r]));
  const tc = byPatient(taskCounts);
  const rc = byPatient(requestCounts);
  const lc = byPatient(resultCounts);
  const ac = byPatient(activity);

  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    code: p.code,
    location: p.location || '',
    watched: !!p.watched,
    watchNote: p.watch_note || '',
    openTasks: (tc[p.id]?.overdue || 0) + (tc[p.id]?.due_soon || 0) + (tc[p.id]?.open_rest || 0),
    overdueTasks: tc[p.id]?.overdue || 0,
    dueSoonTasks: tc[p.id]?.due_soon || 0,
    awaitingReviewTasks: tc[p.id]?.awaiting_review || 0,
    pendingRequests: rc[p.id]?.pending_requests || 0,
    unreviewedResults: lc[p.id]?.unreviewed_results || 0,
    lastActivityAt: ac[p.id]?.last_activity || null,
  }));
}

// Assignable users for the responsibility dropdown: active users whose role
// grants at least patients:view (they can actually open the board). Name +
// id + role label only — no credentials or contact data.
export function assignableUsers() {
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.role FROM users u
       JOIN role_permissions rp ON rp.role = u.role AND rp.module = 'patients'
       WHERE u.status = 'active' AND rp.access IN ('view', 'edit', 'full')
       ORDER BY u.name`
    )
    .all();
  const labels = Object.fromEntries(db.prepare('SELECT key, label FROM roles').all().map((r) => [r.key, r.label]));
  return rows.map((u) => ({ id: u.id, name: u.name, role: u.role, roleLabel: labels[u.role] || u.role }));
}

// «مرکز پیگیری» — the in-app follow-up center. Same responsibility scoping
// as the board (watchlist ∪ assigned-to-me ∪ owned-unreviewed patients), so
// it is a VIEW over the same data, never a parallel inbox. `nowIso`/`nowHm`
// are the caller's wall clock. The user's own due-soon lead window and the
// «has a desktop notification actually been delivered for this occasion»
// marker are resolved here so routes stay a thin serializer.
export function attentionFor(userId, nowIso, nowHm) {
  // The user's own due-soon lead window (null → empty due-soon section).
  const settings = settingsFor(userId);
  const leadMinutes = settings ? settings.due_soon_minutes : null;

  const ids = db
    .prepare(
      `SELECT p.id FROM patients p
       LEFT JOIN patient_watchlist w ON w.patient_id = p.id AND w.user_id = @userId
       WHERE w.patient_id IS NOT NULL
          OR p.id IN (SELECT patient_id FROM follow_up_tasks WHERE status = 'open' AND assigned_to = @userId)
          OR p.id IN (
            SELECT r.patient_id FROM service_requests r
            JOIN lab_results l ON l.request_id = r.id
            WHERE l.reviewed_at IS NULL AND r.owner_id = @userId
          )`
    )
    .all({ userId })
    .map((r) => r.id);
  if (ids.length === 0) {
    return { scopePatients: 0, dueSoonMinutes: leadMinutes, dueArrived: [], dueSoon: [], awaitingReview: [], unreviewedResults: [] };
  }
  const inList = `(${ids.map(() => '?').join(',')})`;

  const pastDue = `(t.due_date < ? OR (t.due_date = ? AND t.due_time != '' AND t.due_time < ?))`;

  // Due ARRIVED = overdue by the repo's convention, PLUS tasks due today
  // whose time hasn't passed yet and date-only tasks due today (they are due
  // for the whole day). These all deserve a reminder; the «عقب‌افتاده» badge
  // itself still follows the stricter existing convention.
  const dueArrived = db
    .prepare(
      `SELECT t.id, t.patient_id, p.name AS patient_name, t.title, t.due_date, t.due_time, t.priority,
              t.assigned_to, ua.name AS assigned_to_name, t.review_required, t.review_status,
              (${pastDue}) AS overdue
       FROM follow_up_tasks t JOIN patients p ON p.id = t.patient_id
       LEFT JOIN users ua ON ua.id = t.assigned_to
       WHERE t.status = 'open' AND t.due_date IS NOT NULL
         AND (t.due_date < ? OR (t.due_date = ? AND (t.due_time = '' OR t.due_time <= ?)))
         AND t.patient_id IN ${inList}
       ORDER BY t.due_date, t.due_time`
    )
    .all(nowIso, nowIso, nowHm, nowIso, nowIso, nowHm, ...ids);

  // Due SOON: strictly future due moments inside the user's own lead window.
  // SQL narrows to a conservative date window (lead can span several days);
  // the exact minute math runs in JS on the local wall clock — SQLite's
  // julianday has no local-zone support and must not be trusted here.
  const dueSoon = [];
  if (leadMinutes != null && leadMinutes >= 1) {
    const nowAt = new Date(
      Number(nowIso.slice(0, 4)),
      Number(nowIso.slice(5, 7)) - 1,
      Number(nowIso.slice(8, 10)),
      Number(nowHm.slice(0, 2)),
      Number(nowHm.slice(3, 5))
    );
    const horizon = new Date(nowAt.getTime() + leadMinutes * 60_000);
    const horizonIso = `${horizon.getFullYear()}-${pad2(horizon.getMonth() + 1)}-${pad2(horizon.getDate())}`;
    const candidates = db
      .prepare(
        `SELECT t.id, t.patient_id, p.name AS patient_name, t.title, t.due_date, t.due_time, t.priority,
                t.assigned_to, ua.name AS assigned_to_name, t.review_required, t.review_status
         FROM follow_up_tasks t JOIN patients p ON p.id = t.patient_id
         LEFT JOIN users ua ON ua.id = t.assigned_to
         WHERE t.status = 'open' AND t.due_date IS NOT NULL AND t.due_time != ''
           AND t.due_date <= ? AND (t.due_date > ? OR (t.due_date = ? AND t.due_time > ?))
           AND t.patient_id IN ${inList}
         ORDER BY t.due_date, t.due_time`
      )
      .all(horizonIso, nowIso, nowIso, nowHm, ...ids);
    for (const t of candidates) {
      const dueAt = new Date(
        Number(t.due_date.slice(0, 4)),
        Number(t.due_date.slice(5, 7)) - 1,
        Number(t.due_date.slice(8, 10)),
        Number(t.due_time.slice(0, 2)),
        Number(t.due_time.slice(3, 5))
      );
      const mins = (dueAt.getTime() - nowAt.getTime()) / 60_000;
      if (mins > 0 && mins <= leadMinutes) dueSoon.push(t);
    }
  }

  // The physician-decision queue on scope patients: review still pending,
  // whether or not execution already happened (اجرا ≠ تصمیم).
  const awaitingReview = db
    .prepare(
      `SELECT t.id, t.patient_id, p.name AS patient_name, t.title, t.due_date, t.due_time,
              t.status, t.done_by, ud.name AS done_by_name, t.done_at, t.reviewed_at
       FROM follow_up_tasks t JOIN patients p ON p.id = t.patient_id
       LEFT JOIN users ud ON ud.id = t.done_by
       WHERE t.review_status = 'pending' AND t.patient_id IN ${inList}
       ORDER BY t.due_date IS NULL, t.due_date, t.due_time`
    )
    .all(...ids);

  // S03 break-glass marker: the managerial override event for an unreviewed
  // result, if one exists (correlated subquery — no row multiplication, cheap
  // on idx_clinical_audit_events_ref). The center deliberately exposes only
  // who/when here, never the override reason: this surface shows titles and
  // flags, not full clinical text.
  const unreviewedResults = db
    .prepare(
      `SELECT l.id, r.patient_id, p.name AS patient_name, r.title AS request_title, r.category,
              l.is_abnormal, l.received_at,
              (SELECT MAX(e.created_at) FROM clinical_audit_events e
                WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = l.id) AS override_at,
              (SELECT u.name FROM clinical_audit_events e LEFT JOIN users u ON u.id = e.actor_id
                WHERE e.event_type = 'override_result_close' AND e.ref_table = 'lab_results' AND e.ref_id = l.id
                ORDER BY e.id DESC LIMIT 1) AS override_by_name
       FROM lab_results l
       JOIN service_requests r ON r.id = l.request_id
       JOIN patients p ON p.id = r.patient_id
       WHERE l.reviewed_at IS NULL AND r.patient_id IN ${inList}
       ORDER BY l.received_at`
    )
    .all(...ids);

  // Which due-arrived OCCASIONS already got a DELIVERED desktop toast (any
  // recipient) — the honest «جدید از آخرین اجرا» marker for items that came
  // due unseen.
  const notifiedIds = deliveredTaskDueEventIds(
    dueArrived.map((t) => t.id)
  );

  return {
    scopePatients: ids.length,
    dueSoonMinutes: leadMinutes,
    dueArrived: dueArrived.map((t) => ({ ...t, notified: notifiedIds.has(t.id) })),
    dueSoon,
    awaitingReview,
    unreviewedResults,
  };
}

// For the patient-delete guard (routes/patients/deleteGuard.js): the patient's
// watchlist row goes with the patient — said out loud, with its count, before
// the delete.
export function watchlistCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM patient_watchlist WHERE patient_id = ?').get(patientId).n;
}
