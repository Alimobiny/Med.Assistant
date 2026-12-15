import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// Phase-1 Clinical Desk: personal tasks + versioned personal templates.
// Personal means personal: every row is scoped to its owner, and no clinic
// module permission gates the workspace.
let t;
let c;
before(async () => {
  t = await boot();
  const u = t.makeUser('deskuser', 'assistant');
  c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
});
after(async () => {
  await t.stop();
});

test('task round-trip: create, list, complete, filter', async () => {
  const created = await c.api('POST', '/api/desk/tasks', { title: 'پیگیری آزمایش', priority: 'high' });
  assert.equal(created.status, 201);
  const task = await created.json();

  const open = await c.api('GET', '/api/desk/tasks?status=open');
  assert.equal(open.status, 200);
  const openList = await open.json();
  assert.ok(openList.some((x) => x.id === task.id && x.title === 'پیگیری آزمایش'));

  const done = await c.api('POST', `/api/desk/tasks/${task.id}/complete`);
  assert.equal(done.status, 200);

  const afterDone = await c.api('GET', '/api/desk/tasks?status=open');
  assert.ok(!(await afterDone.json()).some((x) => x.id === task.id), 'completed task leaves the open list');
});

test('template edits create immutable versions, never overwrite', async () => {
  const created = await c.api('POST', '/api/desk/templates', { title: 'الگوی ویزیت', body: 'نسخه ۱', tags: ['بازبینی'] });
  assert.equal(created.status, 201);
  const tpl = await created.json();

  const updated = await c.api('PUT', `/api/desk/templates/${tpl.id}`, { title: 'الگوی ویزیت', body: 'نسخه ۲' });
  assert.equal(updated.status, 200);

  const versions = await c.api('GET', `/api/desk/templates/${tpl.id}/versions`);
  const list = await versions.json();
  assert.equal(list.length, 2, 'both versions kept');
  assert.ok(list.some((v) => v.body === 'نسخه ۱'), 'the original version survives edits');
});

test('another user cannot see or touch my workspace rows', async () => {
  const created = await c.api('POST', '/api/desk/tasks', { title: 'کار شخصی' });
  const task = await created.json();

  const other = t.makeUser('deskother', 'assistant');
  const oc = t.client();
  await oc.login(other.username, other.password);

  const list = await oc.api('GET', '/api/desk/tasks?status=all');
  assert.ok(!(await list.json()).some((x) => x.id === task.id), 'owner-scoped listing');

  const touch = await oc.api('PUT', `/api/desk/tasks/${task.id}`, { title: 'دستکاری' });
  assert.equal(touch.status, 404, 'foreign rows are invisible, not 403 — no existence leak');
});

test('desk rejects invalid input', async () => {
  const noTitle = await c.api('POST', '/api/desk/tasks', {});
  assert.equal(noTitle.status, 400);
  const badDate = await c.api('POST', '/api/desk/tasks', { title: 'تاریخ بد', dueDate: '2026-02-31' });
  assert.equal(badDate.status, 400);
});
