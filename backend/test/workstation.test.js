import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «میز کار چندبیماره» (workstation) — the multi-patient clinical board and
// the responsibility split on follow-up tasks:
//   * watchlist add/remove sculpts «بیماران تحت مسئولیت»;
//   * the board unions the watchlist with patients the WORK points at the
//     user (open tasks assigned to them, unreviewed results on requests they
//     own) and never mixes one patient's items into another's row;
//   * execution (complete, done_by) and the physician's decision (review)
//     are separate states — completing a review-requiring task leaves
//     review_status='pending';
//   * recurrence spawns exactly one next occurrence at completion time;
//   * due time-of-day participates in the overdue math (wall clock, not UTC).

let t;
let doctor;
let nurse;
let otherDoctor;
let noAccess;
let doc;
let nrc;
let other;
let noneClient;

function iso(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function hm(offsetMinutes) {
  const d = new Date(Date.now() + offsetMinutes * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

// dueDate+dueTime pair for the moment `offsetMinutes` from now, as ONE
// consistent instant — `hm()` alone wraps past midnight and, combined with a
// fixed `iso(0)`, made this suite fail whenever it ran in the late evening
// (a «3 hours from now» due time landing on tomorrow's date). The pair keeps
// the test's meaning at any wall-clock hour.
function dueAt(offsetMinutes, dayOffset = 0) {
  const d = new Date(Date.now() + offsetMinutes * 60 * 1000 + dayOffset * 24 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    dueDate: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
    dueTime: `${p(d.getHours())}:${p(d.getMinutes())}`,
  };
}

before(async () => {
  t = await boot();
  doctor = t.makeUser('wsdoc', 'doctor');
  nurse = t.makeUser('wsnurse', 'assistant');
  otherDoctor = t.makeUser('wsdoc2', 'doctor');
  noAccess = t.makeUser('wsinv', 'inventory_manager');
  // The executing nurse needs write access to record their work — exactly
  // what a clinic admin configures in the role matrix (assistant defaults to
  // patients:view). The responsibility SPLIT below comes from the task's own
  // review fields, never from the role alone.
  t.db.prepare("UPDATE role_permissions SET access = 'edit' WHERE role = 'assistant' AND module = 'patients'").run();

  doc = t.client();
  assert.equal((await doc.login(doctor.username, doctor.password)).status, 200);
  nrc = t.client();
  assert.equal((await nrc.login(nurse.username, nurse.password)).status, 200);
  other = t.client();
  assert.equal((await other.login(otherDoctor.username, otherDoctor.password)).status, 200);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

// --- permissions -------------------------------------------------------------
test('workstation endpoints require auth and the patients module', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/workstation/board')).status, 401);
  assert.equal((await noneClient.api('GET', '/api/workstation/board')).status, 403);
  assert.equal((await noneClient.api('GET', '/api/workstation/assignees')).status, 403);
});

test('assignees list only includes active users with patients access', async () => {
  const res = await doc.api('GET', '/api/workstation/assignees');
  assert.equal(res.status, 200);
  const rows = await res.json();
  const ids = rows.map((u) => u.id);
  assert.ok(ids.includes(doctor.id));
  assert.ok(ids.includes(nurse.id));
  assert.ok(!ids.includes(noAccess.id), 'inventory_manager has no patients access');
});

// --- watchlist ---------------------------------------------------------------
test('watchlist add/remove drives the board membership', async () => {
  const p1 = t.makePatient('بیمار میز کار یک');
  const res = await doc.api('POST', '/api/workstation/watchlist', { patientId: p1, note: 'پس از عمل' });
  assert.equal(res.status, 201);

  let board = await (await doc.api('GET', '/api/workstation/board')).json();
  let row = board.find((r) => r.id === p1);
  assert.ok(row, 'watched patient is on the board');
  assert.equal(row.watched, true);
  assert.equal(row.watchNote, 'پس از عمل');
  assert.equal(row.openTasks, 0);
  assert.equal(row.unreviewedResults, 0);
  assert.equal(row.lastActivityAt, null, 'nothing recorded yet — no fabricated activity');

  // Another doctor's board does NOT include p1 (no shared responsibility).
  const otherBoard = await (await other.api('GET', '/api/workstation/board')).json();
  assert.ok(!otherBoard.some((r) => r.id === p1), 'no patient leak across users');

  const del = await doc.api('DELETE', `/api/workstation/watchlist/${p1}`);
  assert.equal(del.status, 200);
  board = await (await doc.api('GET', '/api/workstation/board')).json();
  assert.ok(!board.some((r) => r.id === p1));

  // Removing something not on the list is a 404, not a silent success.
  assert.equal((await doc.api('DELETE', `/api/workstation/watchlist/${p1}`)).status, 404);
});

test('watchlist rejects unknown patients and unknown fields', async () => {
  assert.equal((await doc.api('POST', '/api/workstation/watchlist', { patientId: 999999 })).status, 404);
  assert.equal((await doc.api('POST', '/api/workstation/watchlist', { patientId: 1, evil: 1 })).status, 400);
  assert.equal((await doc.api('POST', '/api/workstation/watchlist', {})).status, 400);
});

// --- board aggregation -------------------------------------------------------
test('board counts open/overdue/awaiting-review per patient without mixing rows', async () => {
  const pA = t.makePatient('بیمار الف');
  const pB = t.makePatient('بیمار ب');

  // pA: an overdue task (yesterday), a task due later today (already past due
  // by time-of-day), and a review-requiring task assigned to the nurse.
  const overdue = await (
    await doc.api('POST', '/api/lab-followup/tasks', { patientId: pA, title: 'کنترل درد دیروز', dueDate: iso(-1) })
  ).json();
  assert.equal(overdue.overdue, true);

  const dueSoon = await (
    await doc.api('POST', '/api/lab-followup/tasks', { patientId: pA, title: 'چک لیست عصر', ...dueAt(180) })
  ).json();
  assert.equal(dueSoon.overdue, false, 'due 3 hours from now → not overdue');

  // Due in the recent past (same instant arithmetic — safe across midnight):
  // the time-of-day has already passed → overdue by wall clock.
  const pastToday = await (
    await doc.api('POST', '/api/lab-followup/tasks', { patientId: pA, title: 'چک صبح', ...dueAt(-60) })
  ).json();
  assert.equal(pastToday.overdue, true, 'a due moment 60 minutes ago is overdue');

  await doc.api('POST', '/api/lab-followup/tasks', {
    patientId: pA,
    title: 'ثبت دیابتی‌شیت توسط پرستار',
    dueDate: iso(1),
    assignedTo: nurse.id,
    reviewRequired: true,
  });

  // pB: a lab request owned by the doctor with an unreviewed result.
  const req = await (
    await doc.api('POST', '/api/lab-followup/requests', { patientId: pB, title: 'آزمایش خون', orderedDate: iso(0) })
  ).json();
  await doc.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'Hb 8.1 — ساختگی برای تست', isAbnormal: true });

  // The doctor's board: pA via watchlist, pB via the owned unreviewed result.
  await doc.api('POST', '/api/workstation/watchlist', { patientId: pA });
  const board = await (await doc.api('GET', '/api/workstation/board')).json();
  const rowA = board.find((r) => r.id === pA);
  const rowB = board.find((r) => r.id === pB);

  assert.equal(rowA.overdueTasks, 2);
  assert.equal(rowA.openTasks, 4);
  assert.equal(rowA.awaitingReviewTasks, 1);
  assert.equal(rowA.unreviewedResults, 0);
  assert.ok(rowA.lastActivityAt, 'task writes count as activity');

  assert.ok(rowB, 'owner of an unreviewed result sees the patient on the board');
  assert.equal(rowB.unreviewedResults, 1);
  assert.equal(rowB.pendingRequests, 0, 'request moved to result_ready once a result exists');
  assert.equal(rowB.overdueTasks, 0);

  // The nurse sees pA too — a task is assigned to them — but with THEIR counts.
  const nurseBoard = await (await nrc.api('GET', '/api/workstation/board')).json();
  const nurseA = nurseBoard.find((r) => r.id === pA);
  assert.ok(nurseA, 'assigned work puts the patient on the assignee board');
  assert.equal(nurseA.awaitingReviewTasks, 1);
  assert.ok(!nurseBoard.some((r) => r.id === pB), 'nurse does not own the request → no leak');
});

// --- responsibility split: execution vs physician review ---------------------
test('completing a review-requiring task keeps the decision pending, then review closes it', async () => {
  const p = t.makePatient('بیمار بازبینی');
  const created = await (
    await doc.api('POST', '/api/lab-followup/tasks', {
      patientId: p,
      title: 'پایش قند — نوبت صبح',
      dueDate: iso(0),
      dueTime: hm(120),
      assignedTo: nurse.id,
      reviewRequired: true,
    })
  ).json();
  assert.equal(created.reviewRequired, true);
  assert.equal(created.reviewStatus, 'pending');
  assert.equal(created.assignedToName, nurse.username);

  // The nurse executes and records.
  const done = await (await nrc.api('POST', `/api/lab-followup/tasks/${created.id}/complete`)).json();
  assert.equal(done.task.status, 'done');
  assert.equal(done.task.doneBy, nurse.id);
  assert.equal(done.task.doneByName, nurse.username);
  assert.equal(done.task.reviewStatus, 'pending', 'execution done ≠ physician decision done');
  assert.equal(done.spawnedNext, null, 'no recurrence on this task');

  // Reviewing a non-review task or an already-reviewed one fails cleanly.
  const plain = await (await doc.api('POST', '/api/lab-followup/tasks', { patientId: p, title: 'کار ساده', dueDate: iso(1) })).json();
  assert.equal((await doc.api('POST', `/api/lab-followup/tasks/${plain.id}/review`, { note: 'x' })).status, 409);

  // The physician's decision requires an actual recorded note.
  assert.equal((await doc.api('POST', `/api/lab-followup/tasks/${created.id}/review`, {})).status, 400);
  const reviewed = await (await doc.api('POST', `/api/lab-followup/tasks/${created.id}/review`, { note: 'قند پایین است؛ نوبت عصر تکرار شود' })).json();
  assert.equal(reviewed.reviewStatus, 'done');
  assert.ok(reviewed.reviewedAt);
  assert.equal((await doc.api('POST', `/api/lab-followup/tasks/${created.id}/review`, { note: 'دوباره' })).status, 409);

  // The queue filter reflects the split.
  const pendingBefore = await (await doc.api('GET', '/api/lab-followup/tasks?reviewState=pending&state=all')).json();
  assert.ok(!pendingBefore.some((x) => x.id === created.id));
});

// --- recurrence --------------------------------------------------------------
test('a recurring task spawns exactly one next occurrence at completion', async () => {
  const p = t.makePatient('بیمار تکرارشونده');
  const created = await (
    await doc.api('POST', '/api/lab-followup/tasks', {
      patientId: p,
      title: 'چرخش تخت هر ۲ ساعت',
      dueDate: iso(0),
      dueTime: hm(0),
      repeatMinutes: 120,
    })
  ).json();
  assert.equal(created.repeatMinutes, 120);

  const done = await (await doc.api('POST', `/api/lab-followup/tasks/${created.id}/complete`)).json();
  assert.equal(done.task.status, 'done');
  assert.ok(done.spawnedNext, 'next occurrence exists');
  assert.equal(done.spawnedNext.title, created.title);
  assert.equal(done.spawnedNext.status, 'open');
  assert.equal(done.spawnedNext.repeatMinutes, 120);
  assert.notEqual(done.spawnedNext.id, created.id);

  // The spawned due moment is ~now + 120 minutes (wall clock), i.e. today or
  // early tomorrow depending on when the test runs.
  const row = t.db.prepare('SELECT * FROM follow_up_tasks WHERE id = ?').get(done.spawnedNext.id);
  const p2 = (n) => String(n).padStart(2, '0');
  const expected = new Date(Date.now() + 120 * 60 * 1000);
  const expectedDate = `${expected.getFullYear()}-${p2(expected.getMonth() + 1)}-${p2(expected.getDate())}`;
  const expectedTime = `${p2(expected.getHours())}:${p2(expected.getMinutes())}`;
  assert.equal(row.due_date, expectedDate);
  assert.equal(row.due_time, expectedTime);

  // Exactly one extra row exists for this patient.
  const count = t.db.prepare('SELECT COUNT(*) AS n FROM follow_up_tasks WHERE patient_id = ?').get(p).n;
  assert.equal(count, 2);

  // Recurrence bounds are enforced.
  assert.equal((await doc.api('POST', '/api/lab-followup/tasks', { patientId: p, title: 'x', dueDate: iso(0), repeatMinutes: 0 })).status, 400);
  assert.equal((await doc.api('POST', '/api/lab-followup/tasks', { patientId: p, title: 'x', dueDate: iso(0), repeatMinutes: 999999 })).status, 400);
});

// --- assignment validation and edit ------------------------------------------
test('assignment needs a real active user; open tasks can be reassigned', async () => {
  const p = t.makePatient('بیمار واگذاری');
  assert.equal((await doc.api('POST', '/api/lab-followup/tasks', { patientId: p, title: 'x', dueDate: iso(0), assignedTo: 999999 })).status, 404);

  const created = await (
    await doc.api('POST', '/api/lab-followup/tasks', { patientId: p, title: 'آموزش تنفسی', dueDate: iso(1) })
  ).json();
  assert.equal(created.assignedTo, null);

  const moved = await (
    await doc.api('PUT', `/api/lab-followup/tasks/${created.id}`, { assignedTo: nurse.id, dueDate: iso(2), dueTime: '14:30' })
  ).json();
  assert.equal(moved.assignedToName, nurse.username);
  assert.equal(moved.dueTime, '14:30');

  // The nurse's «mine» queue finds it; the other doctor's does not.
  const mine = await (await nrc.api('GET', '/api/lab-followup/tasks?assignedTo=me')).json();
  assert.ok(mine.some((x) => x.id === created.id));
  const otherMine = await (await other.api('GET', '/api/lab-followup/tasks?assignedTo=me')).json();
  assert.ok(!otherMine.some((x) => x.id === created.id));

  // Bad time format and unknown fields are rejected; closed tasks are locked.
  assert.equal((await doc.api('PUT', `/api/lab-followup/tasks/${created.id}`, { dueTime: '25:00' })).status, 400);
  assert.equal((await doc.api('PUT', `/api/lab-followup/tasks/${created.id}`, { evil: 1 })).status, 400);
  await doc.api('POST', `/api/lab-followup/tasks/${created.id}/complete`);
  assert.equal((await doc.api('PUT', `/api/lab-followup/tasks/${created.id}`, { title: 'بعد از بستن' })).status, 409);
});

// --- summary counters --------------------------------------------------------
test('summary exposes the physician-decision queue alongside overdue counts', async () => {
  const res = await doc.api('GET', '/api/lab-followup/summary');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.awaitingReviewTasks, 'number');
  assert.equal(typeof body.overdueTasks, 'number');
});

// --- schema sanity -----------------------------------------------------------
test('migration 027 columns exist with backward-compatible defaults', async () => {
  const cols = Object.fromEntries(t.db.prepare('PRAGMA table_info(follow_up_tasks)').all().map((c) => [c.name, c]));
  assert.ok(cols.assigned_to);
  assert.ok(cols.done_by);
  assert.ok(cols.due_time);
  assert.ok(cols.repeat_minutes);
  assert.ok(cols.review_required);
  assert.ok(cols.review_status);
  assert.ok(cols.reviewed_by);
  assert.ok(cols.reviewed_at);
  assert.ok(cols.review_note);
  assert.equal(cols.location, undefined, 'location lives on patients, not tasks');

  const pCols = Object.fromEntries(t.db.prepare('PRAGMA table_info(patients)').all().map((c) => [c.name, c]));
  assert.ok(pCols.location);

  // A legacy-shaped row (only pre-027 columns) still round-trips.
  const p = t.makePatient('بیمار قدیمی');
  t.db
    .prepare(
      `INSERT INTO follow_up_tasks (patient_id, title, due_date, priority, status, created_by)
       VALUES (?, 'کار موروثی', ?, 'normal', 'open', ?)`
    )
    .run(p, iso(1), doctor.id);
  // S04 (Path A): the list read is scope-gated; `created_by` alone is not a
  // scope source (ownership lives on requests), so the doctor watches the
  // patient first — the honest way any user widens their own read scope.
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(doctor.id, p);
  const list = await (await doc.api('GET', `/api/lab-followup/tasks?patientId=${p}&state=open`)).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].reviewRequired, false);
  assert.equal(list[0].reviewStatus, null);
  assert.equal(list[0].assignedTo, null);
});
