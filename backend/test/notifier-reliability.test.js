import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// S01 reliability card (Scheduler & Idempotency) — regression tests for the
// notifier's failure/duplication semantics. Companion of notifier.test.js
// (the feature tests); this file pins the RELIABILITY contract:
//
//   1. duplicate protection is a DATABASE constraint (UNIQUE + INSERT OR
//      IGNORE), not app logic — even truly racing writers cannot create two
//      logical events for one due occasion;
//   2. editing a task's due date/time supersedes the old occasion's pending
//      event (and a stale pending event is undeliverable even BEFORE the
//      supersede sweep runs); the new occasion fires on its own key;
//   3. late/duplicate desktop outcome reports are idempotent — nothing can
//      resurrect or corrupt a delivered/superseded/failed ledger row;
//   4. occurrence identity (due_key): the same moment on two tasks is two
//      occasions; one task never re-fires; a recurring task's spawned row is
//      its own occasion (covered in notifier.test.js);
//   5. starting the scheduler twice in one process must not stack a second
//      interval timer;
//   6. due_key is built from the clinic WALL CLOCK (local due_date/due_time)
//      while audit stamps stay SQLite-UTC — the two contracts never mix;
//   7. a transient notifier failure (no outcome reported) keeps the item
//      pending and recoverable on a later poll; a failed row never re-fires;
//   8. the whole notification lifecycle writes ONLY notification_events —
//      task/result/review rows are byte-identical before and after.
//
// scanOnce/startNotifierScheduler are imported DYNAMICALLY after boot(): a
// static import would pull db/index.js before helpers.boot() sets DB_PATH.
// Clocks are synthetic `now` values — no sleeping, no real-time dependence.

let t;
let scanOnce;
let startNotifierScheduler;
let insertEvent;
let doctor;
let nurse;
let doc;
let nrc;
let patientSeq = 0;

function at(iso) {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

function makePatient(name) {
  patientSeq += 1;
  const info = t.db.prepare('INSERT INTO patients (code, name) VALUES (?, ?)').run(`NR-${patientSeq}`, name);
  return Number(info.lastInsertRowid);
}

function insertTask(v) {
  const info = t.db
    .prepare(
      `INSERT INTO follow_up_tasks (patient_id, title, due_date, due_time, priority, status, assigned_to, repeat_minutes, review_required, review_status, created_by)
       VALUES (@patientId, @title, @dueDate, @dueTime, 'normal', 'open', @assignedTo, @repeatMinutes, @reviewRequired, @reviewStatus, @createdBy)`
    )
    .run({
      dueDate: null,
      dueTime: '',
      assignedTo: null,
      repeatMinutes: null,
      reviewRequired: 0,
      reviewStatus: null,
      createdBy: null,
      ...v,
    });
  return Number(info.lastInsertRowid);
}

function taskEvents(taskId, kind = 'task_due') {
  return t.db
    .prepare("SELECT * FROM notification_events WHERE kind = ? AND ref_table = 'follow_up_tasks' AND ref_id = ? ORDER BY id")
    .all(kind, taskId);
}

function eventById(id) {
  return t.db.prepare('SELECT * FROM notification_events WHERE id = ?').get(id);
}

// Run desktop-channel calls under a throwaway secret, restoring the env after.
async function withDesktop(fn) {
  const secret = 'reliability-desktop-secret';
  const had = process.env.DESKTOP_NOTIFIER_SECRET;
  process.env.DESKTOP_NOTIFIER_SECRET = secret;
  try {
    return await fn({
      pending: () =>
        fetch(`${t.base}/api/desktop/notifications/pending`, { headers: { 'x-desktop-secret': secret } }).then((r) => r.json()),
      outcome: (outcomes) =>
        fetch(`${t.base}/api/desktop/notifications/outcome`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-desktop-secret': secret },
          body: JSON.stringify({ outcomes }),
        }).then((r) => r.json()),
    });
  } finally {
    if (had === undefined) delete process.env.DESKTOP_NOTIFIER_SECRET;
    else process.env.DESKTOP_NOTIFIER_SECRET = had;
  }
}

before(async () => {
  t = await boot();
  ({ scanOnce, startNotifierScheduler } = await import('../src/modules/notifier/scheduler.js'));
  ({ insertEvent } = await import('../src/modules/notifier/queries.js'));
  // Same grant as notifier.test.js: the executing nurse needs patients:edit
  // to hit the task endpoints; doctor has edit by default.
  t.db.prepare("UPDATE role_permissions SET access = 'edit' WHERE role = 'assistant' AND module = 'patients'").run();
  doctor = t.makeUser('nrdoc', 'doctor');
  nurse = t.makeUser('nrnurse', 'assistant');
  doc = t.client();
  assert.equal((await doc.login(doctor.username, doctor.password)).status, 200);
  nrc = t.client();
  assert.equal((await nrc.login(nurse.username, nurse.password)).status, 200);
});

after(async () => {
  await t.stop();
});

// --- 1. duplicate protection lives in the database, not in app flow ---------
test('a due occasion cannot be duplicated even by a racing writer (UNIQUE is the guard)', () => {
  const p = makePatient('بیمار یکتایی');
  const taskId = insertTask({ patientId: p, title: 'کار یکتا', dueDate: '2026-06-13', dueTime: '08:00', assignedTo: nurse.id });

  assert.equal(scanOnce({ now: at('2026-06-13T08:05') }).inserted, 1);
  // Back-to-back scans (the closest in-process analog of "concurrent" —
  // node:sqlite is synchronous and Node is single-threaded, so two scanOnce
  // calls physically cannot interleave; see report §1 for the cross-process
  // argument, which is covered by the raw-INSERT probe below).
  assert.equal(scanOnce({ now: at('2026-06-13T08:06') }).inserted, 0, 'second scan inserts nothing');

  // The application-layer helper also collapses.
  assert.equal(
    insertEvent({ kind: 'task_due', refTable: 'follow_up_tasks', refId: taskId, userId: nurse.id, dueKey: '2026-06-13T08:00' }),
    false,
    'direct insertEvent of the same occasion reports "not inserted"'
  );

  // The proof it is a DATABASE constraint: a raw INSERT (no OR IGNORE) — the
  // write any second writer/process would attempt — is rejected by storage.
  assert.throws(
    () =>
      t.db
        .prepare("INSERT INTO notification_events (kind, ref_table, ref_id, user_id, due_key) VALUES ('task_due', 'follow_up_tasks', ?, ?, '2026-06-13T08:00')")
        .run(taskId, nurse.id),
    /UNIQUE constraint failed/,
    'the UNIQUE(kind, ref_table, ref_id, user_id, due_key) key rejects duplicates at the storage level'
  );

  assert.equal(taskEvents(taskId).length, 1, 'exactly one ledger row for the occasion');
});

// --- 2. due date/time change: supersede + new occasion -----------------------
test('editing the due date supersedes the old occasion; the old pending event is undeliverable even before the sweep', async () => {
  const p = makePatient('بیمار تعویق سررسید');
  const taskId = insertTask({ patientId: p, title: 'کار تعویق‌شده', dueDate: '2026-06-13', dueTime: '09:00', assignedTo: nurse.id, createdBy: doctor.id });
  assert.equal(scanOnce({ now: at('2026-06-13T09:05') }).inserted, 1);
  const old = taskEvents(taskId)[0];
  assert.equal(old.due_key, '2026-06-13T09:00');
  assert.equal(old.status, 'pending');

  // Postpone through the real API.
  const res = await doc.api('PUT', `/api/lab-followup/tasks/${taskId}`, { dueDate: '2026-06-20', dueTime: '10:00' });
  assert.equal(res.status, 200);

  // Between the edit and the next scan the desktop channel must ALREADY
  // refuse the stale event: pendingDeliverableEvents re-joins clinical state
  // (key mismatch → not deliverable), so no toast can sneak out.
  await withDesktop(async ({ pending }) => {
    const body = await pending();
    assert.ok(!body.events.some((e) => e.id === old.id), 'stale pending event is not deliverable before supersede');
  });

  // The next sweep closes it out as superseded…
  const r = scanOnce({ now: at('2026-06-13T09:06') });
  assert.ok(r.superseded >= 1);
  assert.equal(eventById(old.id).status, 'superseded');

  // …and a late delivery report on the superseded row changes nothing.
  await withDesktop(async ({ outcome }) => {
    const body = await outcome([{ id: old.id, status: 'delivered' }]);
    assert.equal(body.applied, 0, 'late report on a superseded event applies nothing');
  });
  const afterLate = eventById(old.id);
  assert.equal(afterLate.status, 'superseded');
  assert.equal(afterLate.delivered_at, null);

  // The new occasion fires on its own key, exactly once.
  assert.equal(scanOnce({ now: at('2026-06-20T10:05') }).inserted, 1);
  assert.equal(scanOnce({ now: at('2026-06-20T11:00') }).inserted, 0);
  const rows = taskEvents(taskId);
  assert.equal(rows.length, 2, 'old occasion keeps its ledger row, the new one gets its own');
  const fresh = rows.find((x) => x.id !== old.id);
  assert.equal(fresh.due_key, '2026-06-20T10:00');
  assert.equal(fresh.status, 'pending');
});

test('reassignment supersedes the old recipient\u2019s pending event and notifies the new assignee', async () => {
  const p = makePatient('بیمار تغییر مسئول');
  const taskId = insertTask({ patientId: p, title: 'کار واگذاری', dueDate: '2026-06-13', dueTime: '09:00', assignedTo: nurse.id, createdBy: doctor.id });
  assert.equal(scanOnce({ now: at('2026-06-13T09:05') }).inserted, 1);
  const nurseEvent = taskEvents(taskId)[0];
  assert.equal(nurseEvent.user_id, nurse.id);

  assert.equal((await doc.api('PUT', `/api/lab-followup/tasks/${taskId}`, { assignedTo: doctor.id })).status, 200);

  // One scan: the new assignee's event appears, the old recipient's closes.
  const r = scanOnce({ now: at('2026-06-13T09:06') });
  assert.equal(r.inserted, 1);
  assert.ok(r.superseded >= 1);
  assert.equal(eventById(nurseEvent.id).status, 'superseded', 'the old recipient never gets the toast');
  const docEvent = taskEvents(taskId).find((x) => x.id !== nurseEvent.id);
  assert.equal(docEvent.user_id, doctor.id);
  assert.equal(docEvent.status, 'pending');
  assert.equal(docEvent.due_key, '2026-06-13T09:00', 'same occasion key — the recipient is what changed');
});

// --- 3. late / duplicate outcome reports -------------------------------------
test('late and duplicate outcome reports are idempotent across every terminal state', async () => {
  const p = makePatient('بیمار گزارش تکراری');
  const taskId = insertTask({ patientId: p, title: 'کار گزارش', dueDate: '2026-06-13', assignedTo: nurse.id });
  scanOnce({ now: at('2026-06-14T12:00') });
  const e = taskEvents(taskId)[0];

  await withDesktop(async ({ outcome }) => {
    // Deliver once, then replay every later report the agent might retry.
    assert.equal((await outcome([{ id: e.id, status: 'delivered' }])).applied, 1);
    assert.equal((await outcome([{ id: e.id, status: 'delivered' }])).applied, 0, 'duplicate delivered applies nothing');
    assert.equal((await outcome([{ id: e.id, status: 'failed', reason: 'late-failure' }])).applied, 0, 'failed after delivered applies nothing');
    // Clicked is a stamp, not a status flip — and it is write-once.
    assert.equal((await outcome([{ id: e.id, status: 'clicked' }])).applied, 0);
    assert.equal((await outcome([{ id: e.id, status: 'clicked' }])).applied, 0, 'second click report applies nothing');
    // Unknown ids are ignored, not crashed on.
    assert.equal((await outcome([{ id: 999999, status: 'delivered' }])).applied, 0);
  });

  const row = eventById(e.id);
  assert.equal(row.status, 'delivered');
  assert.ok(row.delivered_at, 'the single honest delivery stamp survives');
  assert.ok(row.clicked_at, 'the click stamp was recorded');
  assert.equal(row.failed_reason, '', 'a late failure report never overwrote the honest reason field');
});

// --- 4. occurrence identity (due_key) ----------------------------------------
test('the same due moment on two tasks is two occasions; one task never re-fires', () => {
  const p = makePatient('بیمار نوبت‌ها');
  const a = insertTask({ patientId: p, title: 'کار هم‌زمان الف', dueDate: '2026-06-13', dueTime: '11:00', assignedTo: nurse.id });
  const b = insertTask({ patientId: p, title: 'کار هم‌زمان ب', dueDate: '2026-06-13', dueTime: '11:00', assignedTo: nurse.id });
  assert.equal(scanOnce({ now: at('2026-06-13T11:05') }).inserted, 2, 'two tasks, two events — even with identical due stamps');
  assert.equal(scanOnce({ now: at('2026-06-13T11:06') }).inserted, 0);
  assert.equal(scanOnce({ now: at('2026-06-13T11:07') }).inserted, 0);
  assert.equal(taskEvents(a).length, 1);
  assert.equal(taskEvents(b).length, 1);

  // A date-only task (no due_time) is due all day; its key is the bare date.
  const dayOnly = insertTask({ patientId: p, title: 'کار روزانه', dueDate: '2026-06-13', assignedTo: nurse.id });
  assert.equal(scanOnce({ now: at('2026-06-13T18:00') }).inserted, 1);
  const dayEvent = taskEvents(dayOnly)[0];
  assert.equal(dayEvent.due_key, '2026-06-13T', 'date-only occasion key keeps the fixed shape');
  assert.equal(scanOnce({ now: at('2026-06-14T00:01') }).inserted, 0, 'the day after is not a new occasion');
  assert.equal(taskEvents(dayOnly).length, 1);
});

test('postponing away and back to the same moment keeps ONE ledger row (current contract, owner-noted)', async () => {
  // Documents today's deliberate semantics: occasion identity IS the due
  // moment, and the UNIQUE key survives supersede — so returning a task to a
  // moment whose event was already superseded does NOT re-notify. Flagged
  // for the owner in RELIABILITY_03 (the in-app attention center still shows
  // the work as due-arrived with notified=false — the honest fallback).
  const p = makePatient('بیمار بازگشت سررسید');
  const taskId = insertTask({ patientId: p, title: 'کار برگشتی', dueDate: '2026-06-13', dueTime: '09:00', assignedTo: nurse.id, createdBy: doctor.id });
  scanOnce({ now: at('2026-06-13T09:05') });
  const e = taskEvents(taskId)[0];

  await doc.api('PUT', `/api/lab-followup/tasks/${taskId}`, { dueDate: '2026-06-13', dueTime: '15:00' });
  scanOnce({ now: at('2026-06-13T09:06') });
  assert.equal(eventById(e.id).status, 'superseded', 'occasion moved away → superseded');

  await doc.api('PUT', `/api/lab-followup/tasks/${taskId}`, { dueDate: '2026-06-13', dueTime: '09:00' });
  const r = scanOnce({ now: at('2026-06-13T09:07') });
  assert.equal(r.inserted, 0, 'the returned occasion hits its own UNIQUE row — no second toast');
  assert.equal(taskEvents(taskId).length, 1);
  assert.equal(eventById(e.id).status, 'superseded');
});

// --- 6. wall-clock due_key vs UTC audit stamps -------------------------------
test('due_key stays on the clinic wall clock across midnight; audit stamps stay UTC', () => {
  const p = makePatient('بیمار نیمه‌شب');
  const taskId = insertTask({ patientId: p, title: 'کار ۲۳:۵۵', dueDate: '2026-06-14', dueTime: '23:55', assignedTo: nurse.id });

  assert.equal(scanOnce({ now: at('2026-06-14T23:56') }).inserted, 1, 'fires the same local evening');
  const e = taskEvents(taskId)[0];
  // due_key is the stored WALL-CLOCK pair verbatim (never a Date/UTC derived
  // value — on a UTC+03:30 machine the UTC instant would read 20:25).
  assert.equal(e.due_key, '2026-06-14T23:55');

  // The audit stamp on the very same row follows the OTHER contract: a raw
  // SQLite datetime('now') UTC 'YYYY-MM-DD HH:MM:SS' string, untouched.
  assert.match(e.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'audit stamp keeps the SQLite-UTC shape');

  // After local midnight the scan lands on the next day — the occasion is
  // still the SAME one (string compare: due_date < today), never a re-fire.
  assert.equal(scanOnce({ now: at('2026-06-15T00:01') }).inserted, 0, 'next-day scan does not treat the task as a new occasion');
  assert.equal(taskEvents(taskId).length, 1);
  assert.equal(eventById(e.id).due_key, '2026-06-14T23:55', 'the key never drifts to the scan day');
});

// --- 7. transient notifier failure → pending stays recoverable ---------------
test('an unreported outcome keeps the event pending and recoverable; a failed one never re-fires', async () => {
  const p = makePatient('بیمار خطای گذرا');
  const transient = insertTask({ patientId: p, title: 'کار بدون گزارش', dueDate: '2026-06-13', assignedTo: nurse.id });
  const failed = insertTask({ patientId: p, title: 'کار شکست‌خورده', dueDate: '2026-06-13', assignedTo: nurse.id });
  scanOnce({ now: at('2026-06-14T12:00') });
  const eT = taskEvents(transient)[0];
  const eF = taskEvents(failed)[0];

  await withDesktop(async ({ pending, outcome }) => {
    // Agent polls, crashes / loses the network before any outcome: the next
    // poll must still see the SAME event — nothing was lost or swallowed.
    let body = await pending();
    assert.ok(body.events.some((x) => x.id === eT.id), 'first poll sees the event');
    body = await pending();
    assert.ok(body.events.some((x) => x.id === eT.id), 'poll with no outcome report sees it again — recoverable');

    // Recovery: a later successful delivery closes it.
    assert.equal((await outcome([{ id: eT.id, status: 'delivered' }])).applied, 1);
    body = await pending();
    assert.ok(!body.events.some((x) => x.id === eT.id), 'delivered → never pending again');

    // A hard failure is terminal for the desktop channel too…
    assert.equal((await outcome([{ id: eF.id, status: 'failed', reason: 'agent-crash' }])).applied, 1);
    body = await pending();
    assert.ok(!body.events.some((x) => x.id === eF.id), 'failed → not re-delivered by the desktop channel');
  });

  // …but it stays visible as an honest unseen failure in the user's feed.
  const feed = await (await nrc.api('GET', '/api/notifications/feed')).json();
  const failedRow = feed.recent.find((x) => x.id === eF.id);
  assert.equal(failedRow.status, 'failed');
  assert.equal(failedRow.failedReason, 'agent-crash');
  assert.ok(feed.failedUnseen >= 1, 'the failure keeps demanding attention in-app');

  // Scans never resurrect a failed row to pending.
  scanOnce({ now: at('2026-06-14T12:30') });
  assert.equal(eventById(eF.id).status, 'failed');
  assert.equal(eventById(eT.id).status, 'delivered');
});

// --- 8. notification lifecycle never writes clinical rows --------------------
test('scan/deliver/click/seen/supersede leave task, request and result rows byte-identical', async () => {
  const p = makePatient('بیمار تفکیک وضعیت');
  // Two independent tracks: one goes through the DELIVERED lifecycle, the
  // other stays pending and is superseded by real clinical actions. (A
  // delivered event is never superseded afterwards — delivered history is
  // immutable — so the two churns need separate fixtures by design.)
  const deliveredTask = insertTask({
    patientId: p,
    title: 'کار تحویل‌شده',
    dueDate: '2026-06-13',
    dueTime: '09:00',
    assignedTo: nurse.id,
    reviewRequired: 1,
    reviewStatus: 'pending',
  });
  const pendingTask = insertTask({ patientId: p, title: 'کار لغو‌شونده', dueDate: '2026-06-13', dueTime: '10:00', assignedTo: nurse.id });
  const reqA = await (await doc.api('POST', '/api/lab-followup/requests', { patientId: p, title: 'آزمون الف', orderedDate: '2026-06-10' })).json();
  const reqB = await (await doc.api('POST', '/api/lab-followup/requests', { patientId: p, title: 'آزمون ب', orderedDate: '2026-06-10' })).json();
  const resA = await (await doc.api('POST', `/api/lab-followup/requests/${reqA.id}/results`, { valueText: 'مقدار الف ساختگی', isAbnormal: 1 })).json();
  const resB = await (await doc.api('POST', `/api/lab-followup/requests/${reqB.id}/results`, { valueText: 'مقدار ب ساختگی' })).json();

  const taskRow = (id) => t.db.prepare('SELECT * FROM follow_up_tasks WHERE id = ?').get(id);
  const resultRow = (id) => t.db.prepare('SELECT * FROM lab_results WHERE id = ?').get(id);
  const requestRow = (id) => t.db.prepare('SELECT * FROM service_requests WHERE id = ?').get(id);
  const snap = () => ({
    taskA: taskRow(deliveredTask),
    taskB: taskRow(pendingTask),
    resultA: resultRow(resA.id),
    resultB: resultRow(resB.id),
    requestA: requestRow(reqA.id),
    requestB: requestRow(reqB.id),
  });

  const snap1 = snap();

  // Happy-path churn: scan → deliver → click → in-app seen → scan again.
  scanOnce({ now: at('2026-06-13T10:05') });
  const deliveredTaskEvent = t.db.prepare("SELECT * FROM notification_events WHERE kind = 'task_due' AND ref_id = ?").get(deliveredTask);
  const deliveredResultEvent = t.db.prepare("SELECT * FROM notification_events WHERE kind = 'result_unreviewed' AND ref_id = ?").get(resA.id);
  assert.ok(deliveredTaskEvent && deliveredResultEvent);
  await withDesktop(async ({ outcome }) => {
    await outcome([
      { id: deliveredTaskEvent.id, status: 'delivered' },
      { id: deliveredResultEvent.id, status: 'delivered' },
      { id: deliveredTaskEvent.id, status: 'clicked' },
    ]);
  });
  await nrc.api('POST', '/api/notifications/seen', { ids: [deliveredTaskEvent.id] });
  await doc.api('POST', '/api/notifications/seen', { ids: [deliveredResultEvent.id] });
  scanOnce({ now: at('2026-06-13T10:06') });
  assert.deepEqual(snap(), snap1, 'the delivery/seen lifecycle changed no clinical row');

  // Supersede churn through the clinical endpoints themselves (cancel task,
  // review result) — snapshot, then scan + late outcomes on the superseded
  // pending events — still byte-identical.
  const pendingTaskEvent = t.db.prepare("SELECT * FROM notification_events WHERE kind = 'task_due' AND ref_id = ?").get(pendingTask);
  const pendingResultEvent = t.db.prepare("SELECT * FROM notification_events WHERE kind = 'result_unreviewed' AND ref_id = ?").get(resB.id);
  assert.ok(pendingTaskEvent && pendingResultEvent);
  assert.equal(pendingTaskEvent.status, 'pending');
  await doc.api('POST', `/api/lab-followup/tasks/${pendingTask}/cancel`, { reason: 'آزمون — لغو' });
  await doc.api('POST', `/api/lab-followup/results/${resB.id}/review`, { action: 'no_action', note: 'آزمون — بازبینی' });
  const snap2 = snap();
  scanOnce({ now: at('2026-06-13T10:07') });
  assert.equal(eventById(pendingTaskEvent.id).status, 'superseded');
  assert.equal(eventById(pendingResultEvent.id).status, 'superseded');
  await withDesktop(async ({ outcome }) => {
    await outcome([
      { id: pendingTaskEvent.id, status: 'delivered' },
      { id: pendingResultEvent.id, status: 'failed', reason: 'too-late' },
    ]);
  });
  assert.deepEqual(snap(), snap2, 'supersede + late outcomes changed no clinical row');
  assert.equal(snap2.taskB.status, 'cancelled', 'the task changed ONLY through its own cancel endpoint');
  assert.ok(snap2.resultB.reviewed_at, 'the result changed ONLY through its own review endpoint');
  assert.equal(eventById(pendingTaskEvent.id).status, 'superseded', 'late reports could not resurrect the superseded rows');
  // And the already-delivered history stays immutable through it all.
  assert.equal(eventById(deliveredTaskEvent.id).status, 'delivered');
  assert.equal(snap2.taskA.status, 'open', 'the delivered task is untouched — notification state ≠ work state');
  assert.equal(snap2.taskA.review_status, 'pending', 'the physician decision stays outstanding');
});

// --- 5. one interval scheduler per process -----------------------------------
test('starting the scheduler twice in one process never stacks a second timer', () => {
  const frozen = () => at('2026-01-01T00:00'); // before every fixture → boot scans are no-ops
  const hadDisabled = process.env.DC_NOTIFIER_DISABLED;
  delete process.env.DC_NOTIFIER_DISABLED;
  const h1 = startNotifierScheduler({ intervalMs: 60_000, now: frozen });
  const h2 = startNotifierScheduler({ intervalMs: 60_000, now: frozen });
  try {
    assert.equal(h1.started, true);
    assert.ok(h1.intervalMs >= 5_000, 'interval respects the 5s floor');
    assert.equal(h2, h1, 'a second start while running returns the SAME handle — no duplicate timer');
    h1.stop();
    assert.equal(h1.stopped, true);

    // A real restart after stop() works and is single again.
    const h3 = startNotifierScheduler({ intervalMs: 60_000, now: frozen });
    try {
      assert.notEqual(h3, h1);
      assert.equal(h3.started, true);
      assert.equal(startNotifierScheduler({ intervalMs: 60_000, now: frozen }), h3, 'still one handle after restart');
    } finally {
      h3.stop();
    }
  } finally {
    h1.stop();
    h2.stop();
    if (hadDisabled === undefined) delete process.env.DC_NOTIFIER_DISABLED;
    else process.env.DC_NOTIFIER_DISABLED = hadDisabled;
  }

  // The opt-out env keeps short-circuiting without any timer.
  process.env.DC_NOTIFIER_DISABLED = '1';
  try {
    const off = startNotifierScheduler({ now: frozen });
    assert.equal(off.started, false);
    assert.equal(off.stopped, true);
  } finally {
    if (hadDisabled === undefined) delete process.env.DC_NOTIFIER_DISABLED;
    else process.env.DC_NOTIFIER_DISABLED = hadDisabled;
  }
});
