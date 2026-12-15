import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «عبارات پرکاربرد» — personal quick snippets for clinical text fields.
// Personal means personal: every row is scoped to its owner, no clinic module
// permission gates the surface, and strict bodies refuse unknown fields.

let t;
let c;
before(async () => {
  t = await boot();
  const u = t.makeUser('phraseuser', 'assistant');
  c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
});
after(async () => {
  await t.stop();
});

test('phrase round-trip: create, list, partial edit, delete', async () => {
  const created = await c.api('POST', '/api/phrases', { title: 'برنامهٔ بعد از عصب‌کشی', body: 'کنترل بعد از یک هفته' });
  assert.equal(created.status, 201);
  const phrase = await created.json();
  assert.equal(phrase.title, 'برنامهٔ بعد از عصب‌کشی');
  assert.equal(phrase.body, 'کنترل بعد از یک هفته');
  assert.ok(phrase.id > 0);

  const listRes = await c.api('GET', '/api/phrases');
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.ok(list.some((x) => x.id === phrase.id && x.title === phrase.title));

  // Partial update: only the body arrives — the title must survive untouched.
  const updated = await c.api('PUT', `/api/phrases/${phrase.id}`, { body: 'کنترل بعد از ده روز' });
  assert.equal(updated.status, 200);
  const after = await updated.json();
  assert.equal(after.title, 'برنامهٔ بعد از عصب‌کشی');
  assert.equal(after.body, 'کنترل بعد از ده روز');

  const gone = await c.api('DELETE', `/api/phrases/${phrase.id}`);
  assert.equal(gone.status, 200);
  const afterList = await (await c.api('GET', '/api/phrases')).json();
  assert.ok(!afterList.some((x) => x.id === phrase.id), 'deleted phrase leaves the list');
});

test('another user cannot see or touch my phrases', async () => {
  const created = await c.api('POST', '/api/phrases', { title: 'عبارت شخصی', body: 'متن شخصی' });
  const phrase = await created.json();

  const other = t.makeUser('phraseother', 'assistant');
  const oc = t.client();
  await oc.login(other.username, other.password);

  const list = await oc.api('GET', '/api/phrases');
  assert.ok(!(await list.json()).some((x) => x.id === phrase.id), 'owner-scoped listing');

  const touch = await oc.api('PUT', `/api/phrases/${phrase.id}`, { title: 'دستکاری' });
  assert.equal(touch.status, 404, 'foreign rows are invisible, not 403 — no existence leak');
  const del = await oc.api('DELETE', `/api/phrases/${phrase.id}`);
  assert.equal(del.status, 404);
});

test('phrases reject invalid input', async () => {
  const noTitle = await c.api('POST', '/api/phrases', { body: 'بدون عنوان' });
  assert.equal(noTitle.status, 400);
  const longTitle = await c.api('POST', '/api/phrases', { title: 'ط'.repeat(121) });
  assert.equal(longTitle.status, 400);
  const longBody = await c.api('POST', '/api/phrases', { title: 'عنوان', body: 'م'.repeat(2001) });
  assert.equal(longBody.status, 400);
  const unknown = await c.api('POST', '/api/phrases', { title: 'عنوان', tags: ['غیرمجاز'] });
  assert.equal(unknown.status, 400);
  // Unknown-field rejection is per-row: a live phrase answers 400 for a body
  // key outside title/body; a row that is not the caller's answers 404 first.
  const mine = await (await c.api('POST', '/api/phrases', { title: 'عنوان موقت' })).json();
  const unknownPut = await c.api('PUT', `/api/phrases/${mine.id}`, { title: 'عنوان', pinned: true });
  assert.equal(unknownPut.status, 400);
  const foreign = await c.api('PUT', '/api/phrases/999999', { title: 'عنوان' });
  assert.equal(foreign.status, 404);
});

test('phrases require authentication', async () => {
  const anon = t.client();
  const res = await anon.api('GET', '/api/phrases');
  assert.equal(res.status, 401);
});
