import fs from 'node:fs';
import {
  dueArrivedAssignedTasks,
  upcomingAssignedTasks,
  unreviewedOwnedResults,
  dueKeyOf,
  insertEvent,
  supersedeStalePendingEvents,
  dueSoonLeadWindows,
} from './queries.js';
import { plansDueForGeneration, createPlanTask } from '../followup-plans/queries.js';

// The reminder scheduler. Runs INSIDE the backend process, so it keeps
// scanning whether or not any renderer page is open, focused or minimized —
// the SPA is never part of the timing chain (it only refreshes displays).
//
// One scan does four things, all idempotent:
//   1. (035) materialize the next checkup task for every ACTIVE follow-up
//      plan that is due and holds no open task (guarded by
//      DC_FOLLOWUP_PLANS_DISABLED; per-plan try/catch — never throws);
//   2. INSERT OR IGNORE a notification_events row for every due-arrived
//      assigned task, every due-soon task inside its assignee's OWN lead
//      window (opt-in, off by default) and every unreviewed owned result;
//   3. supersede pending events whose item changed before delivery;
//   4. nothing else. Beyond the plan-generation pass (which materializes
//      exactly the task rows an active plan owes; its only plan write is
//      last_generated_due), task/result rows are never written here.
//
// Time source: the caller's clinic wall clock (`now` option). Production uses
// the real Date; tests inject a fake. The DC_NOTIFIER_CLOCK_FILE env (JSON
// {"now":"YYYY-MM-DDTHH:MM"} local time) exists ONLY for isolated end-to-end
// runs that need to move time deterministically — it changes no stored stamps.

const MIN_INTERVAL_MS = 5_000;
const DEFAULT_INTERVAL_MS = 60_000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function wallClockOf(at) {
  return {
    nowIso: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`,
    nowHm: `${pad2(at.getHours())}:${pad2(at.getMinutes())}`,
  };
}

// Minutes (fractional) from `at` until the task's local wall-clock due
// moment; negative = already past. Date-only tasks have no due-soon moment
// (they are due all day) — returns null.
export function minutesUntilDue(task, at) {
  if (!task.due_date || !task.due_time) return null;
  const dueAt = new Date(
    Number(task.due_date.slice(0, 4)),
    Number(task.due_date.slice(5, 7)) - 1,
    Number(task.due_date.slice(8, 10)),
    Number(task.due_time.slice(0, 2)),
    Number(task.due_time.slice(3, 5))
  );
  return (dueAt.getTime() - at.getTime()) / 60_000;
}

// Pure-ish single scan (DB-backed, but deterministic for a given DB + clock).
// Exported for tests and for one-off boot scans.
export function scanOnce({ now } = {}) {
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const { nowIso, nowHm } = wallClockOf(at);

  let inserted = 0;
  let generated = 0;

  // «برنامه‌های چکاپ دوره‌ای» (035) — the ONE generation hook of the scan:
  // every ACTIVE plan whose next checkup moment has arrived and that holds NO
  // open task gets its next follow_up_tasks row right here, under the same
  // rules as POST /api/followup-plans/plans/:id/run (due =
  // max(last_generated_due + interval, today); assigned to the plan's
  // creator; the task and last_generated_due advance atomically). Plans stay
  // pure intent — only the task row and that one plan column move. Placement
  // is deliberate: a catch-up task due TODAY flows straight into the
  // due-arrived pass below and notifies in this same tick. The env guard
  // switches the hook off without touching the reminder passes, and one
  // failing plan never aborts the scan for the others.
  if (process.env.DC_FOLLOWUP_PLANS_DISABLED !== '1') {
    for (const plan of plansDueForGeneration(nowIso)) {
      try {
        createPlanTask(plan, { today: nowIso, actorId: plan.created_by ?? null });
        generated += 1;
      } catch (err) {
        // Schema-level error text only — no clinical data is ever logged
        // (same convention as the scan-failure log below).
        console.error(`[notifier] followup plan ${plan.id} generation failed: ${err.message}`);
      }
    }
  }

  // Due ARRIVED (includes overdue): the moment to tell the assignee.
  for (const t of dueArrivedAssignedTasks(nowIso, nowHm)) {
    if (insertEvent({ kind: 'task_due', refTable: 'follow_up_tasks', refId: t.id, userId: t.assigned_to, dueKey: dueKeyOf(t) })) {
      inserted += 1;
    }
  }

  // Due SOON: strictly future due moments inside the assignee's own lead
  // window. Users without a setting are skipped entirely — pre-due pings are
  // opt-in by design, never a default behavior.
  const leads = dueSoonLeadWindows();
  if (leads.size > 0) {
    for (const t of upcomingAssignedTasks(nowIso, nowHm)) {
      const lead = leads.get(t.assigned_to);
      if (!lead) continue;
      const minutes = minutesUntilDue(t, at);
      if (minutes !== null && minutes > 0 && minutes <= lead) {
        if (insertEvent({ kind: 'task_due_soon', refTable: 'follow_up_tasks', refId: t.id, userId: t.assigned_to, dueKey: dueKeyOf(t) })) {
          inserted += 1;
        }
      }
    }
  }

  // Unreviewed owned results — the physician-decision queue (blueprint §2D).
  for (const r of unreviewedOwnedResults()) {
    if (insertEvent({ kind: 'result_unreviewed', refTable: 'lab_results', refId: r.result_id, userId: r.owner_id, dueKey: '' })) {
      inserted += 1;
    }
  }

  const superseded = supersedeStalePendingEvents();
  return { inserted, superseded, generated };
}

function readClockFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const m = String(raw.now || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  } catch {
    /* missing/invalid file → fall back to the real clock */
  }
  return new Date();
}

// Interval scheduler for the server process. Returns a handle with stop();
// the timer is unref'd so it never keeps the process alive on its own.
//
// At most ONE interval scheduler runs per process: a second start() while
// one is running returns the SAME handle instead of stacking a duplicate
// timer. Duplicate scans would be ledger-idempotent anyway (INSERT OR
// IGNORE), but a second timer would double the boot-scan work and make
// "stopped" ambiguous. stop() releases the slot, so a genuine
// stop → start restart still works.
let runningScheduler = null;

export function startNotifierScheduler(opts = {}) {
  if (process.env.DC_NOTIFIER_DISABLED === '1') {
    return { started: false, stopped: true, stop() {} };
  }
  if (runningScheduler) return runningScheduler;
  const envInterval = Number(process.env.DC_NOTIFIER_INTERVAL_MS);
  const intervalMs = Math.max(
    MIN_INTERVAL_MS,
    Number.isFinite(opts.intervalMs) ? opts.intervalMs : Number.isFinite(envInterval) ? envInterval : DEFAULT_INTERVAL_MS
  );
  const nowFn = opts.now || (process.env.DC_NOTIFIER_CLOCK_FILE ? () => readClockFile(process.env.DC_NOTIFIER_CLOCK_FILE) : () => new Date());

  const tick = () => {
    try {
      scanOnce({ now: nowFn() });
    } catch (err) {
      // A failed scan must never kill the interval; the next tick retries.
      // Schema-level error text only — no clinical data is ever logged.
      console.error(`[notifier] scan failed: ${err.message}`);
    }
  };
  tick(); // boot scan: recovers everything that came due while the app was closed

  const timer = setInterval(tick, intervalMs);
  timer.unref();
  const handle = {
    started: true,
    stopped: false,
    intervalMs,
    stop() {
      clearInterval(timer);
      handle.stopped = true;
      if (runningScheduler === handle) runningScheduler = null;
    },
  };
  runningScheduler = handle;
  return handle;
}
