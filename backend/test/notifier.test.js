import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { utcStamp } from '../src/utils/stamps.js';
import { isoToJalaliDisplay } from '../src/utils/jalaali.js';

// scanOnce is imported DYNAMICALLY after boot(): a static import would pull
// db/index.js in before helpers.boot() sets DB_PATH, silently pointing every
// query at the dev database instead of the throwaway one.

// «یادآوری‌های قابل‌اعتماد» — the reminder core:
//   * scanOnce turns DUE STATE into idempotent notification_events rows
//     (assigned task due-arrived, opt-in due-soon, unreviewed owned result);
//   * the UNIQUE(kind, ref, user, due_key) key collapses re-scans, refreshes
//     and restarts — one toast per occasion, ever;
//   * the desktop channel is secret-gated and carries NO clinical content;
//   * delivery/failed/clicked/seen are ledger states — task/result rows and
//     their review lifecycle are never touched by notifying;
//   * /workstation/attention is the user-scoped in-app center over the same
//     data (not a parallel inbox), with the honest «notified» marker;
//   * utcStamp renders UTC audit stamps in the local zone (no fixed +03:30).
//
// Clock control: scan tests pass synthetic `now` values with matching due
// data — no sleeping, no real-time dependence, midnight crossings included.

let t;
let scanOnce;
let doctor;
let nurse;
let otherDoctor;
let doc;
let nrc;
let other;
let patientSeq = 0;

function at(iso) {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

function makePatient(name) {
  patientSeq += 1;
  const info = t.db.prepare('INSERT INTO patients (code, name) VALUES (?, ?)').run(`NT-${patientSeq}`, name);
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

function events() {
  return t.db.prepare('SELECT * FROM notification_events ORDER BY id').all();
}

function taskEvent(kind, taskId) {
  return t.db
    .prepare("SELECT * FROM notification_events WHERE kind = ? AND ref_table = 'follow_up_tasks' AND ref_id = ?")
    .get(kind, taskId);
}

before(async () => {
  t = await boot();
  ({ scanOnce } = await import('../src/modules/notifier/scheduler.js'));
  // The executing nurse records work — exactly what a clinic admin grants in
  // the role matrix (assistant defaults to patients:view). The
  // execution/decision SPLIT still comes from the task's own review fields.
  t.db.prepare("UPDATE role_permissions SET access = 'edit' WHERE role = 'assistant' AND module = 'patients'").run();
  doctor = t.makeUser('ntdoc', 'doctor');
  nurse = t.makeUser('ntnurse', 'assistant');
  otherDoctor = t.makeUser('ntdoc2', 'doctor');
  doc = t.client();
  assert.equal((await doc.login(doctor.username, doctor.password)).status, 200);
  nrc = t.client();
  assert.equal((await nrc.login(nurse.username, nurse.password)).status, 200);
  other = t.client();
  assert.equal((await other.login(otherDoctor.username, otherDoctor.password)).status, 200);
});

after(async () => {
  await t.stop();
});

// --- utcStamp: zone-correct display without a hardcoded offset -----------
test('utcStamp converts UTC audit stamps to the local zone for display', () => {
  const utc = '2026-10-16 20:45:00'; // UTC instant
  const local = new Date(Date.UTC(2026, 9, 16, 20, 45));
  const pad = (n) => String(n).padStart(2, '0');
  const expectedDate = isoToJalaliDisplay(`${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`);
  const expectedTime = `${pad(local.getHours())}:${pad(local.getMinutes())}`;

  const got = utcStamp(utc);
  assert.equal(got.at, utc, 'raw UTC value is preserved untouched');
  assert.equal(got.time, expectedTime, 'display time follows the machine zone (DST-safe), not a fixed +03:30');
  assert.equal(got.date, expectedDate, 'Jalali date follows the local calendar day');
  assert.equal(utcStamp(null), null);
});

test('utcStamp leaves date-only local values alone', () => {
  const got = utcStamp('2026-10-16');
  assert.equal(got.date, isoToJalaliDisplay('2026-10-16'));
  assert.equal(got.time, '');
});

// --- scanOnce: due-arrival, dedup, day boundaries --------------------------
test('a due-arrived assigned task creates exactly one event (idempotent across scans)', () => {
  const p = makePatient('بیمار سررسید');
  const taskId = insertTask({ patientId: p, title: 'کنترل فشار', dueDate: '2026-06-14', dueTime: '09:30', assignedTo: nurse.id });

  // 09:29 → not yet due; 09:30 → due exactly; re-scan → no duplicate.
  let r = scanOnce({ now: at('2026-06-14T09:29') });
  assert.equal(r.inserted, 0);
  r = scanOnce({ now: at('2026-06-14T09:30') });
  assert.equal(r.inserted, 1);
  r = scanOnce({ now: at('2026-06-14T10:00') });
  assert.equal(r.inserted, 0, 're-scan never duplicates the same occasion');

  const e = taskEvent('task_due', taskId);
  assert.ok(e);
  assert.equal(e.user_id, nurse.id, 'the ASSIGNEE is the recipient');
  assert.equal(e.status, 'pending');
  assert.equal(e.due_key, '2026-06-14T09:30');
});

test('day boundary: a task due at 00:05 fires after midnight, not at 00:03', () => {
  const p = makePatient('بیمار مرز روز');
  const taskId = insertTask({ patientId: p, title: 'گاوارژن صبح‌زود', dueDate: '2026-06-15', dueTime: '00:05', assignedTo: nurse.id });

  assert.equal(scanOnce({ now: at('2026-06-15T00:03') }).inserted, 0, 'start-of-day: not yet');
  assert.equal(scanOnce({ now: at('2026-06-15T00:06') }).inserted, 1, 'just after: due');
  assert.equal(taskEvent('task_due', taskId).status, 'pending');
});

test('old timestamps and yesterday boundaries: overdue items still fire once', () => {
  const p = makePatient('بیمار قدیمی');
  const old = insertTask({ patientId: p, title: 'کار مانده از دیروز', dueDate: '2026-06-13', dueTime: '23:50', assignedTo: nurse.id });
  assert.equal(scanOnce({ now: at('2026-06-14T00:01') }).inserted, 1, 'yesterday 23:50 task is due one minute past midnight');
  assert.equal(scanOnce({ now: at('2026-06-20T12:00') }).inserted, 0, 'a week later it still does not re-fire');
  assert.ok(taskEvent('task_due', old));
});

test('unassigned tasks and future tasks create no desktop events', () => {
  const p = makePatient('بیمار بدون مسول');
  insertTask({ patientId: p, title: 'بدون مسول', dueDate: '2026-06-13', assignedTo: null });
  insertTask({ patientId: p, title: 'آینده', dueDate: '2026-06-20', dueTime: '10:00', assignedTo: nurse.id });
  const r = scanOnce({ now: at('2026-06-14T12:00') });
  assert.equal(r.inserted, 0, 'unassigned → in-app only; future → nothing yet');
});

// --- due-soon is opt-in per user -------------------------------------------
test('due-soon fires only inside the assignee\u2019s own lead window', async () => {
  const p = makePatient('بیمار نزدیک سررسید');
  const inWindow = insertTask({ patientId: p, title: '۳۰ دقیقه دیگر', dueDate: '2026-06-14', dueTime: '12:30', assignedTo: nurse.id });
  const outWindow = insertTask({ patientId: p, title: '۳ ساعت دیگر', dueDate: '2026-06-14', dueTime: '15:00', assignedTo: nurse.id });

  // No setting → nothing, even 30 minutes out.
  assert.equal(scanOnce({ now: at('2026-06-14T12:00') }).inserted, 0);

  await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: 60 });
  let r = scanOnce({ now: at('2026-06-14T12:00') });
  assert.equal(r.inserted, 1);
  assert.ok(taskEvent('task_due_soon', inWindow), 'inside the window → event');
  assert.equal(taskEvent('task_due_soon', outWindow), undefined, 'outside the window → none');
  assert.equal(scanOnce({ now: at('2026-06-14T12:05') }).inserted, 0, 'deduped');

  // When the due moment actually arrives, the due event is a SEPARATE
  // occasion (different kind) — both may exist, each once.
  r = scanOnce({ now: at('2026-06-14T12:31') });
  assert.equal(r.inserted, 1, 'the arrival itself is its own single event');
  assert.ok(taskEvent('task_due', inWindow));
});

// --- unreviewed results ------------------------------------------------------
test('an unreviewed owned result notifies its owner once; review supersedes pending delivery', async () => {
  const p = makePatient('بیمار آزمایش');
  const req = await (await doc.api('POST', '/api/lab-followup/requests', { patientId: p, title: 'CBC آزمون', orderedDate: '2026-06-10' })).json();
  const res = await (await doc.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'Hb 8.1 — ساختگی', isAbnormal: true })).json();

  assert.equal(scanOnce({ now: at('2026-06-14T12:00') }).inserted, 1);
  const e = t.db.prepare("SELECT * FROM notification_events WHERE kind = 'result_unreviewed' AND ref_id = ?").get(res.id);
  assert.equal(e.user_id, doctor.id, 'the request owner is the recipient');
  assert.equal(scanOnce({ now: at('2026-06-14T12:01') }).inserted, 0, 'once ever');

  // Reviewed before delivery → the pending event is superseded, not fired.
  await doc.api('POST', `/api/lab-followup/results/${res.id}/review`, { action: 'no_action', note: 'دیده شد — آزمون' });
  const r = scanOnce({ now: at('2026-06-14T12:02') });
  assert.ok(r.superseded >= 1);
  const after = t.db.prepare('SELECT status FROM notification_events WHERE id = ?').get(e.id);
  assert.equal(after.status, 'superseded');

  // The clinical rows were closed through the normal review path, untouched
  // by anything notification-related.
  const row = t.db.prepare('SELECT reviewed_at, review_action FROM lab_results WHERE id = ?').get(res.id);
  assert.ok(row.reviewed_at);
  assert.equal(row.review_action, 'no_action');
});

// --- recurrence: the next occasion is a new event; the old never refires ----
test('completing a recurring task notifies the next occurrence only when it is due', async () => {
  const p = makePatient('بیمار تکرارشونده');
  const first = insertTask({ patientId: p, title: 'چرخش تخت', dueDate: '2026-06-14', dueTime: '12:00', assignedTo: nurse.id, repeatMinutes: 120 });
  scanOnce({ now: at('2026-06-14T12:01') });
  const done = await (await nrc.api('POST', `/api/lab-followup/tasks/${first}/complete`)).json();
  assert.ok(done.spawnedNext, 'next occurrence spawned');

  const nextId = done.spawnedNext.id;
  // The spawn anchors to the REAL completion moment (repo logic) — read the
  // next occurrence's own due stamp and scan around IT.
  const nextDue = at(`${done.spawnedNext.dueDate}T${done.spawnedNext.dueTime}`);
  const before = new Date(nextDue.getTime() - 60_000);
  const after = new Date(nextDue.getTime() + 60_000);

  scanOnce({ now: before });
  assert.equal(taskEvent('task_due', nextId), undefined, 'next occurrence is not due yet');
  // The old occasion was COMPLETED before its toast was delivered → there is
  // nothing left to tell: superseded, never re-fired, never «delivered».
  assert.equal(taskEvent('task_due', first).status, 'superseded', 'old occasion keeps its ledger row, closed out');

  scanOnce({ now: after });
  assert.ok(taskEvent('task_due', nextId), 'the NEW occasion fires exactly once');
  scanOnce({ now: new Date(after.getTime() + 60_000) });
  const rows = t.db.prepare("SELECT COUNT(*) n FROM notification_events WHERE ref_id = ? AND kind = 'task_due'").get(nextId);
  assert.equal(rows.n, 1, 'no second toast for the same occasion');
});

// --- desktop channel: secret gate + no PHI ----------------------------------
test('the desktop channel is secret-gated and carries no patient data', async () => {
  const p = makePatient('بیمار محرمانه');
  insertTask({ patientId: p, title: 'عنوان بسیار محرمانه', dueDate: '2026-06-13', dueTime: '08:00', assignedTo: nurse.id });
  scanOnce({ now: at('2026-06-14T12:00') });

  const secret = 'test-desktop-secret-1234';
  const hadSecret = process.env.DESKTOP_NOTIFIER_SECRET;
  try {
    // Feature off without the env: plain server deployments have no channel.
    delete process.env.DESKTOP_NOTIFIER_SECRET;
    let res = await fetch(`${t.base}/api/desktop/notifications/pending`);
    assert.equal(res.status, 404);

    process.env.DESKTOP_NOTIFIER_SECRET = secret;
    res = await fetch(`${t.base}/api/desktop/notifications/pending`);
    assert.equal(res.status, 401, 'no header → rejected');
    res = await fetch(`${t.base}/api/desktop/notifications/pending`, { headers: { 'x-desktop-secret': 'wrong' } });
    assert.equal(res.status, 401, 'wrong secret → rejected');

    res = await fetch(`${t.base}/api/desktop/notifications/pending`, { headers: { 'x-desktop-secret': secret } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.events.length >= 1);
    const raw = JSON.stringify(body);
    assert.ok(!raw.includes('بیمار محرمانه'), 'no patient names in the desktop channel');
    assert.ok(!raw.includes('محرمانه'), 'no task titles either');
    assert.ok(!raw.includes('قند'), 'no clinical text at all');
    for (const e of body.events) {
      assert.deepEqual(Object.keys(e).sort(), ['due_key', 'id', 'kind', 'ref_id', 'ref_table', 'user_id'], 'ids/kinds only');
    }
  } finally {
    if (hadSecret === undefined) delete process.env.DESKTOP_NOTIFIER_SECRET;
    else process.env.DESKTOP_NOTIFIER_SECRET = hadSecret;
  }
});

test('outcome reports are idempotent and record failure honestly', async () => {
  const p = makePatient('بیمار تحویل');
  const taskId = insertTask({ patientId: p, title: 'کار تحویل', dueDate: '2026-06-13', assignedTo: nurse.id });
  scanOnce({ now: at('2026-06-14T12:00') });
  const e = taskEvent('task_due', taskId);
  assert.ok(e);

  const secret = 'test-desktop-secret-1234';
  const hadSecret = process.env.DESKTOP_NOTIFIER_SECRET;
  process.env.DESKTOP_NOTIFIER_SECRET = secret;
  try {
    const post = (outcomes) =>
      fetch(`${t.base}/api/desktop/notifications/outcome`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-desktop-secret': secret },
        body: JSON.stringify({ outcomes }),
      });

    // Failed first (e.g. OS refused): recorded, not swallowed, not «seen».
    let res = await post([{ id: e.id, status: 'failed', reason: 'os-notifications-unsupported' }]);
    assert.equal(res.status, 200);
    let row = t.db.prepare('SELECT * FROM notification_events WHERE id = ?').get(e.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.failed_reason, 'os-notifications-unsupported');
    assert.equal(row.seen_at, null);
    assert.equal(row.delivered_at, null, 'a failed toast never counts as delivered');

    // The task itself is untouched — notification state ≠ work state.
    let taskRow = t.db.prepare('SELECT status, done_at FROM follow_up_tasks WHERE id = ?').get(taskId);
    assert.equal(taskRow.status, 'open');
    assert.equal(taskRow.done_at, null);

    // A late duplicate report changes nothing.
    await post([{ id: e.id, status: 'delivered' }]);
    row = t.db.prepare('SELECT status FROM notification_events WHERE id = ?').get(e.id);
    assert.equal(row.status, 'failed', 'late re-report cannot resurrect/overwrite');

    // Invalid payloads are rejected.
    res = await post([{ id: e.id, status: 'wat' }]);
    assert.equal(res.status, 400);
    res = await post([{ id: 'x', status: 'delivered' }]);
    assert.equal(res.status, 400);
  } finally {
    if (hadSecret === undefined) delete process.env.DESKTOP_NOTIFIER_SECRET;
    else process.env.DESKTOP_NOTIFIER_SECRET = hadSecret;
  }
});

// --- user feed + seen + settings ---------------------------------------------
test('the reminder feed is per-user, PHI-free and tracks seen state', async () => {
  const p = makePatient('بیمار فید');
  const taskId = insertTask({ patientId: p, title: 'کار فید', dueDate: '2026-06-13', assignedTo: nurse.id });
  scanOnce({ now: at('2026-06-14T12:00') });
  const secret = 'test-desktop-secret-1234';
  const hadSecret = process.env.DESKTOP_NOTIFIER_SECRET;
  process.env.DESKTOP_NOTIFIER_SECRET = secret;
  try {
    await fetch(`${t.base}/api/desktop/notifications/outcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-desktop-secret': secret },
      body: JSON.stringify({ outcomes: [{ id: taskEvent('task_due', taskId).id, status: 'delivered' }] }),
    });
  } finally {
    if (hadSecret === undefined) delete process.env.DESKTOP_NOTIFIER_SECRET;
    else process.env.DESKTOP_NOTIFIER_SECRET = hadSecret;
  }

  // Logged out → 401.
  assert.equal((await fetch(`${t.base}/api/notifications/feed`)).status, 401);

  const feed = await (await nrc.api('GET', '/api/notifications/feed')).json();
  assert.ok(feed.unseenCount >= 1, 'the just-delivered reminder is unseen');
  assert.ok(feed.recent.some((e) => e.kind === 'task_due' && e.refId === taskId && e.status === 'delivered'));
  const raw = JSON.stringify(feed);
  assert.ok(!raw.includes('بیمار فید') && !raw.includes('کار فید'), 'no PHI in the feed');

  // Other users see nothing of the nurse's reminders.
  const docFeed = await (await doc.api('GET', '/api/notifications/feed')).json();
  assert.equal(docFeed.unseenCount, 0);

  // Seeing is its own state and only applies to delivered/failed rows.
  const seen = await (await nrc.api('POST', '/api/notifications/seen', { ids: feed.recent.map((e) => e.id) })).json();
  assert.ok(seen.seen >= 1);
  const after = await (await nrc.api('GET', '/api/notifications/feed')).json();
  assert.equal(after.unseenCount, 0);
  const still = after.recent.find((e) => e.kind === 'task_due' && e.refId === taskId);
  assert.ok(still.seenAt, 'seen recorded without changing delivery status');
  assert.equal(still.status, 'delivered');
});

test('settings validation bounds the lead window', async () => {
  assert.equal((await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: 0 })).status, 400);
  assert.equal((await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: 43201 })).status, 400);
  assert.equal((await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: 'abc' })).status, 400);
  assert.equal((await nrc.api('PUT', '/api/notifications/settings', { evil: 1 })).status, 400);
  let res = await (await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: null })).json();
  assert.equal(res.dueSoonMinutes, null);
  res = await (await nrc.api('PUT', '/api/notifications/settings', { dueSoonMinutes: 30 })).json();
  assert.equal(res.dueSoonMinutes, 30);
  const got = await (await other.api('GET', '/api/notifications/settings')).json();
  assert.equal(got.dueSoonMinutes, null, 'per-user, no leakage');
});

// --- /workstation/attention: the in-app center -------------------------------
test('attention center lists user-scoped work with the honest notified marker', async () => {
  const pA = makePatient('بیمار مرکز الف');
  const pB = makePatient('بیمار مرکز ب');

  // Doctor watches pA. Overdue task on pA assigned to the nurse; a
  // review-pending task on pA; pB is nobody's scope here.
  const overdueTask = insertTask({ patientId: pA, title: 'سررسید گذشته', dueDate: '2026-06-13', assignedTo: nurse.id, reviewRequired: 1, reviewStatus: 'pending' });
  insertTask({ patientId: pB, title: 'خارج از برد', dueDate: '2026-06-13', assignedTo: nurse.id });
  await doc.api('POST', '/api/workstation/watchlist', { patientId: pA });

  const a1 = await (await doc.api('GET', '/api/workstation/attention')).json();
  assert.equal(a1.scopePatients, 1);
  assert.equal(a1.dueArrived.length, 1);
  assert.equal(a1.dueArrived[0].id, overdueTask);
  assert.equal(a1.dueArrived[0].notified, false, 'nothing delivered yet → honest «جدید»');
  assert.equal(a1.awaitingReview.length, 1, 'physician-decision queue on scope patients');
  assert.equal(a1.dueSoon.length, 0, 'no lead window set → no due-soon rows');

  // Deliver through the desktop channel → the marker flips.
  scanOnce({ now: new Date() });
  const secret = 'test-desktop-secret-1234';
  const hadSecret = process.env.DESKTOP_NOTIFIER_SECRET;
  process.env.DESKTOP_NOTIFIER_SECRET = secret;
  try {
    const pend = await (await fetch(`${t.base}/api/desktop/notifications/pending`, { headers: { 'x-desktop-secret': secret } })).json();
    await fetch(`${t.base}/api/desktop/notifications/outcome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-desktop-secret': secret },
      body: JSON.stringify({ outcomes: pend.events.map((e) => ({ id: e.id, status: 'delivered' })) }),
    });
  } finally {
    if (hadSecret === undefined) delete process.env.DESKTOP_NOTIFIER_SECRET;
    else process.env.DESKTOP_NOTIFIER_SECRET = hadSecret;
  }

  const a2 = await (await doc.api('GET', '/api/workstation/attention')).json();
  const row = a2.dueArrived.find((r) => r.id === overdueTask);
  assert.equal(row.notified, true, 'delivered → notified');

  // Completing the work removes it from due-arrived; the decision queue
  // keeps it until the physician reviews (اجرا ≠ تصمیم).
  await nrc.api('POST', `/api/lab-followup/tasks/${overdueTask}/complete`);
  const a3 = await (await doc.api('GET', '/api/workstation/attention')).json();
  assert.ok(!a3.dueArrived.some((r) => r.id === overdueTask), 'done work leaves the due list');
  assert.ok(a3.awaitingReview.some((r) => r.id === overdueTask), '…but the physician decision is still outstanding');
  assert.ok(a3.awaitingReview.find((r) => r.id === overdueTask).doneByName, 'executor recorded');

  await doc.api('POST', `/api/lab-followup/tasks/${overdueTask}/review`, { note: 'بررسی شد — آزمون' });
  const a4 = await (await doc.api('GET', '/api/workstation/attention')).json();
  assert.ok(!a4.awaitingReview.some((r) => r.id === overdueTask), 'review closes the decision queue');
});

test('attention includes unreviewed results on scope patients', async () => {
  const p = makePatient('بیمار نتیجهٔ مرکز');
  const req = await (await doc.api('POST', '/api/lab-followup/requests', { patientId: p, title: 'آزمایش مرکز', orderedDate: '2026-06-10' })).json();
  await doc.api('POST', `/api/lab-followup/requests/${req.id}/results`, { valueText: 'مقدار ساختگی', isAbnormal: 1 });

  const mine = await (await doc.api('GET', '/api/workstation/attention')).json();
  assert.ok(mine.unreviewedResults.some((r) => r.patientId === p), 'owner sees it through the owned-result scope');
  const theirs = await (await other.api('GET', '/api/workstation/attention')).json();
  assert.ok(!theirs.unreviewedResults.some((r) => r.patientId === p), 'outside scope → invisible');
});

test('attention gating follows the patients module', async () => {
  const inv = t.makeUser('ntinv', 'inventory_manager');
  const c = t.client();
  await c.login(inv.username, inv.password);
  assert.equal((await c.api('GET', '/api/workstation/attention')).status, 403);
});
