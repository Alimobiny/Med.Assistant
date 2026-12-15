import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { boot, listenOnFetchablePort } from './helpers.js';
import { todayIso } from '../src/utils/jalaali.js';

// «برنامه‌های چکاپ دوره‌ای» (035) — the recurring-checkup plan flow:
//   * a plan is standing INTENT; its occasions are ordinary follow_up_tasks
//     (the FIRST one materialized with the plan, plan_id-linked);
//   * the next occasion appears only when no open task remains — by hand
//     (POST /plans/:id/run, 409 while one is open) or by the notifier
//     scheduler's tick (scanOnce), due = max(last + interval, today);
//   * deactivation stops generation and keeps existing tasks untouched;
//     a hard delete is refused — DELETE only deactivates (append-only);
//   * module gate patients view/edit + the patient read scope on EVERY
//     patient-bound op (an unrelated doctor is a visible 403).
//
// The router is mounted by the supervisor in app.js; until that line lands,
// this file mounts it on its own throwaway Express app over the SAME booted
// database/session layer (dynamic imports AFTER boot — a static src import
// would open db/index.js before helpers.boot() sets DB_PATH). The full-app
// surfaces the flow touches (lab-followup task completion, workstation
// watchlist for the read-scope source) go through the normal booted server.

let t;
let miniServer;
let plansBase;
let c; // doctor inside the patient's read scope (watchlist source)
let other; // unrelated doctor — the scope-denial persona
let doctor;
let patientId;
let planId;
let scanOnce;

// Authenticated fetch against the mini app: the session cookie comes from a
// login on the main booted app (same JWT secret, same user rows).
async function call(client, method, path, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const at = client.jar.get('dc_at');
  if (at) headers.Cookie = `dc_at=${at}`;
  return fetch(`${plansBase}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function openPlanTasks(id) {
  return t.db.prepare("SELECT COUNT(*) AS n FROM follow_up_tasks WHERE plan_id = ? AND status = 'open'").get(id).n;
}

before(async () => {
  t = await boot();
  doctor = t.makeUser('fpdoc', 'doctor');
  const otherDoctor = t.makeUser('fpdoc2', 'doctor');
  patientId = t.makePatient('بیمار چکاپ دوره‌ای');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  other = t.client();
  assert.equal((await other.login(otherDoctor.username, otherDoctor.password)).status, 200);

  // Read-scope source 1 (utils/patientScope.js): the doctor watches the
  // patient — creation in this module is scope-gated too, so the fixtures
  // need an honest relation, exactly like the notifier tests arrange.
  assert.equal((await c.api('POST', '/api/workstation/watchlist', { patientId })).status, 201);

  const { cookieParser } = await import('../src/middleware/cookies.js');
  const { default: followupPlansRoutes } = await import('../src/modules/followup-plans/routes.js');
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser);
  app.use('/api/followup-plans', followupPlansRoutes);
  miniServer = await listenOnFetchablePort(app);
  plansBase = `http://127.0.0.1:${miniServer.address().port}/api/followup-plans`;

  // The scheduler's tick, imported the established way (post-boot dynamic
  // import — see test/notifier.test.js).
  ({ scanOnce } = await import('../src/modules/notifier/scheduler.js'));
});

after(async () => {
  await new Promise((resolve) => {
    miniServer.closeAllConnections?.();
    miniServer.close(resolve);
  });
  await t.stop();
});

test('rejects unauthenticated and non-patients-module access', async () => {
  assert.equal((await fetch(`${plansBase}/plans?patientId=${patientId}`)).status, 401);
  assert.equal((await fetch(`${plansBase}/plans`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  const inv = t.makeUser('fpinv', 'inventory_manager');
  const ic = t.client();
  await ic.login(inv.username, inv.password);
  assert.equal((await call(ic, 'GET', `/plans?patientId=${patientId}`)).status, 403);
  assert.equal((await call(ic, 'POST', '/plans', { patientId, title: 'x', intervalDays: 30 })).status, 403);
});

test('creating a plan materializes its first checkup task immediately', async () => {
  const res = await call(c, 'POST', '/plans', {
    patientId,
    title: 'کنترل دوره‌ای لثه',
    intervalDays: 30,
    note: 'پس از جراحت',
  });
  assert.equal(res.status, 201);
  const plan = await res.json();
  assert.equal(plan.title, 'کنترل دوره‌ای لثه');
  assert.equal(plan.intervalDays, 30);
  assert.equal(plan.active, true);
  assert.equal(plan.openTaskCount, 1, 'the first task exists right away');

  const due = addDays(todayIso(), 30);
  assert.equal(plan.lastGeneratedDue, due);
  assert.equal(plan.nextDueDate, due, 'open-task-aware next due = the generated task due');
  planId = plan.id;

  const task = t.db.prepare('SELECT * FROM follow_up_tasks WHERE id = (SELECT MAX(id) FROM follow_up_tasks)').get();
  assert.equal(task.plan_id, plan.id, 'exact plan linkage (035 plan_id), never a title match');
  assert.equal(task.patient_id, patientId);
  assert.equal(task.title, 'کنترل دوره‌ای لثه (چکاپ دوره‌ای)');
  assert.equal(task.due_date, due);
  assert.equal(task.priority, 'normal');
  assert.equal(task.status, 'open');
  assert.equal(task.assigned_to, doctor.id, 'the creator owns the first occasion');
  assert.equal(task.created_by, doctor.id);
});

test('rejects invalid payloads (unknown field, interval bounds, empty title, long note, bad patient)', async () => {
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: 'x', intervalDays: 30, evil: 1 })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: 'x', intervalDays: 0 })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: 'x', intervalDays: 3660 })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: 'x', intervalDays: 'هفتگی' })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: '   ', intervalDays: 30 })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId, title: 'x', intervalDays: 30, note: 'ی'.repeat(1001) })).status, 400);
  assert.equal((await call(c, 'POST', '/plans', { patientId: 999999, title: 'x', intervalDays: 30 })).status, 404);
  assert.equal((await call(c, 'GET', '/plans')).status, 400, 'patientId is required');
});

test('an unrelated doctor is scope-denied on every patient-bound op', async () => {
  assert.equal((await call(other, 'GET', `/plans?patientId=${patientId}`)).status, 403);
  assert.equal((await call(other, 'POST', '/plans', { patientId, title: 'خارج از برد', intervalDays: 30 })).status, 403);
  assert.equal((await call(other, 'PUT', `/plans/${planId}`, { title: 'خارج از برد' })).status, 403);
  assert.equal((await call(other, 'POST', `/plans/${planId}/run`)).status, 403);
  assert.equal((await call(other, 'DELETE', `/plans/${planId}`)).status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM followup_plans WHERE title = ?').get('خارج از برد').n, 0, 'nothing slipped through');
});

test('the list is open-task-aware: nextDue follows the open task until it closes', async () => {
  const mine = (await (await call(c, 'GET', `/plans?patientId=${patientId}`)).json()).plans.find((p) => p.id === planId);
  assert.equal(mine.openTaskCount, 1);
  assert.equal(mine.nextDueDate, mine.lastGeneratedDue);

  // Close the open occasion through the normal lab-followup path (the creator
  // may execute) → the plan clock takes over: nextDue = last + interval.
  const taskId = t.db.prepare("SELECT id FROM follow_up_tasks WHERE plan_id = ? AND status = 'open'").get(planId).id;
  assert.equal((await c.api('POST', `/api/lab-followup/tasks/${taskId}/complete`)).status, 200);

  const after = (await (await call(c, 'GET', `/plans?patientId=${patientId}`)).json()).plans.find((p) => p.id === planId);
  assert.equal(after.openTaskCount, 0);
  assert.equal(after.nextDueDate, addDays(after.lastGeneratedDue, after.intervalDays));
});

test('run creates the next task only when none is open; an open one is a 409', async () => {
  const before = t.db.prepare('SELECT * FROM followup_plans WHERE id = ?').get(planId);
  const expected = (() => {
    const fromLast = addDays(before.last_generated_due, before.interval_days);
    const today = todayIso();
    return fromLast > today ? fromLast : today;
  })();

  const res = await call(c, 'POST', `/plans/${planId}/run`);
  assert.equal(res.status, 201);
  const task = await res.json();
  assert.equal(task.planId, planId);
  assert.equal(task.title, 'کنترل دوره‌ای لثه (چکاپ دوره‌ای)');
  assert.equal(task.dueDate, expected, 'due = max(last_generated_due + interval, today)');
  assert.equal(task.assignedTo, doctor.id);
  assert.equal((await call(c, 'POST', `/plans/${planId}/run`, { evil: 1 })).status, 400, 'run takes no fields');

  const again = await call(c, 'POST', `/plans/${planId}/run`);
  assert.equal(again.status, 409);
  assert.ok((await again.json()).error.includes('باز'), 'the Persian conflict names the open task');
  assert.equal(openPlanTasks(planId), 1, 'no stacking while one is open');

  assert.equal((await call(c, 'POST', '/plans/999999/run')).status, 404);
});

test('edits never retarget the patient; deactivation keeps tasks; hard delete is refused', async () => {
  assert.equal((await call(c, 'PUT', `/plans/${planId}`, { patientId, title: 'x' })).status, 400, 'patientId is not an editable field');
  assert.equal((await call(c, 'PUT', '/plans/999999', { title: 'x' })).status, 404);

  const res = await call(c, 'PUT', `/plans/${planId}`, { title: 'کنترل دوره‌ای لثه (ویرایش‌شده)', intervalDays: 90, active: false });
  assert.equal(res.status, 200);
  const plan = await res.json();
  assert.equal(plan.active, false);
  assert.equal(plan.intervalDays, 90);
  assert.ok(openPlanTasks(planId) >= 1, 'deactivation leaves existing tasks untouched');
  assert.equal((await call(c, 'POST', `/plans/${planId}/run`)).status, 400, 'an inactive plan generates nothing, not even by hand');

  // Hard delete is refused; DELETE only deactivates (append-only audit).
  const hard = await call(c, 'DELETE', `/plans/${planId}`, { hard: true });
  assert.equal(hard.status, 400);
  assert.ok(t.db.prepare('SELECT 1 FROM followup_plans WHERE id = ?').get(planId), 'the row survives');

  const created = await (await call(c, 'POST', '/plans', { patientId, title: 'چکاپ سالانه', intervalDays: 365 })).json();
  const soft = await call(c, 'DELETE', `/plans/${created.id}`);
  assert.equal(soft.status, 200);
  const softPlan = await soft.json();
  assert.equal(softPlan.active, false);
  assert.ok(openPlanTasks(created.id) === 1, 'the soft-deleted plan keeps its first task open');
});

test('the scheduler tick materializes a due plan task once; the env guard switches it off', async () => {
  const created = await (await call(c, 'POST', '/plans', { patientId, title: 'چکاپ هفتگی', intervalDays: 7 })).json();
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM follow_up_tasks WHERE plan_id = ?').get(created.id).n;

  // The first occasion is done and the interval has fully elapsed → due.
  t.db.prepare("UPDATE follow_up_tasks SET status = 'done' WHERE plan_id = ?").run(created.id);
  t.db.prepare('UPDATE followup_plans SET last_generated_due = ? WHERE id = ?').run('2020-01-01', created.id);

  const r1 = scanOnce({ now: new Date() });
  assert.ok(r1.generated >= 1, 'the tick generated the elapsed plan');
  const gen = t.db.prepare("SELECT * FROM follow_up_tasks WHERE plan_id = ? AND status = 'open'").get(created.id);
  assert.ok(gen, 'the next occasion exists');
  assert.equal(gen.due_date, todayIso(), 'a plan that fell behind re-anchors to today (no backfill)');
  assert.equal(gen.assigned_to, doctor.id, 'assigned to the plan creator, like every generated occasion');

  const r2 = scanOnce({ now: new Date() });
  assert.equal(r2.generated, 0, 'no stacking while the generated task is open');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM follow_up_tasks WHERE plan_id = ?').get(created.id).n, before + 1);

  // DC_FOLLOWUP_PLANS_DISABLED=1 switches the hook off entirely.
  t.db.prepare("UPDATE follow_up_tasks SET status = 'done' WHERE plan_id = ?").run(created.id);
  t.db.prepare('UPDATE followup_plans SET last_generated_due = ? WHERE id = ?').run('2020-01-01', created.id);
  const had = process.env.DC_FOLLOWUP_PLANS_DISABLED;
  process.env.DC_FOLLOWUP_PLANS_DISABLED = '1';
  try {
    assert.equal(scanOnce({ now: new Date() }).generated, 0);
    assert.equal(openPlanTasks(created.id), 0, 'nothing materialized with the hook off');
  } finally {
    if (had === undefined) delete process.env.DC_FOLLOWUP_PLANS_DISABLED;
    else process.env.DC_FOLLOWUP_PLANS_DISABLED = had;
  }
  // Keep the last test's global generation count honest: this plan (due, no
  // open task) would otherwise generate on the next tick.
  t.db.prepare('UPDATE followup_plans SET active = 0 WHERE id = ?').run(created.id);
});

test('a deactivated plan generates nothing on the tick, even when due', async () => {
  const created = await (await call(c, 'POST', '/plans', { patientId, title: 'چکاپ متوقف‌شده', intervalDays: 7 })).json();
  t.db.prepare("UPDATE follow_up_tasks SET status = 'cancelled' WHERE plan_id = ?").run(created.id);
  t.db.prepare('UPDATE followup_plans SET last_generated_due = ?, active = 0 WHERE id = ?').run('2020-01-01', created.id);

  assert.equal(scanOnce({ now: new Date() }).generated, 0, 'inactive plans are outside the generation set');
  assert.equal(openPlanTasks(created.id), 0);
});
