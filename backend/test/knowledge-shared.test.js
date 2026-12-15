import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { searchKnowledge } from '../src/modules/assistant/retrieval.js';

// 040 — «کتابخانهٔ دانش مشترک مطب». Three access truths pinned here:
//   S1 a CLINIC item created by user A is READ by user B (list, detail) and
//      found by user B's retrieval (the assistant's knowledge_ask path) —
//      while A's PERSONAL item stays invisible to B on every surface;
//   S2 editing a clinic item is creator-or-admin only (B cannot PUT/archive
//      A's clinic item; an admin can);
//   S3 sources cited by a clinic item are readable by any viewer.
let t;
let alice; // creator of both items
let bob; // the other clinic user
let admin;
let ca;
let cb;
let cadm;
let personalId;
let clinicId;
let clinicSourceId;

before(async () => {
  t = await boot();
  alice = t.makeUser('kshared_a', 'doctor');
  bob = t.makeUser('kshared_b', 'doctor');
  admin = t.makeUser('kshared_adm', 'admin');
  ca = t.client(); cb = t.client(); cadm = t.client();
  assert.equal((await ca.login(alice.username, alice.password)).status, 200);
  assert.equal((await cb.login(bob.username, bob.password)).status, 200);
  assert.equal((await cadm.login(admin.username, admin.password)).status, 200);
});

after(async () => { await t.stop(); });

test('S1: clinic items cross users; personal items never do', async () => {
  // Alice creates one personal and one clinic item, citing a source on the clinic one.
  {
    const src = await ca.api('POST', '/api/knowledge/sources', { kind: 'guideline', title: 'منبع مشترک مطب' });
    assert.equal(src.status, 201, 'source created');
    clinicSourceId = (await src.json()).id;
  }
  const mk = (scope, title, body) =>
    ca.api('POST', '/api/knowledge/items', {
      title, type: 'note', category: 'مشترک', body,
      tags: ['تست'], lastReviewedAt: '2026-11-06', changeNote: 'seed',
      scope, sourceIds: scope === 'clinic' ? [clinicSourceId] : [],
    });
  const p = await mk('personal', 'نکتهٔ شخصی آلیس', 'محتوای خصوصی که نباید دیده شود');
  const k = await mk('clinic', 'پروتکل مشترک مراقبت زخم', 'پاکسازی با سرم نمکی، پانسمان روزانه');
  assert.equal(p.status, 201); assert.equal(k.status, 201);
  personalId = (await p.json()).id;
  clinicId = (await k.json()).id;

  // Bob lists: sees the clinic item, never the personal one.
  const list = await (await cb.api('GET', '/api/knowledge/items')).json();
  const titles = (list.items || list).map((x) => x.title);
  assert.ok(titles.includes('پروتکل مشترک مراقبت زخم'), 'clinic item visible to bob');
  assert.ok(!titles.includes('نکتهٔ شخصی آلیس'), 'alice personal item hidden from bob');

  // Bob reads the clinic item's detail directly; the personal one 404s.
  assert.equal((await cb.api('GET', `/api/knowledge/items/${clinicId}`)).status, 200);
  assert.equal((await cb.api('GET', `/api/knowledge/items/${personalId}`)).status, 404);

  // Retrieval (the assistant's knowledge_ask search): finds clinic, never foreign-personal.
  const hits = searchKnowledge(bob.id, 'مراقبت زخم');
  const titlesR = (hits.snippets || []).map((s) => s.title);
  assert.ok(titlesR.some((x) => x.includes('پروتکل مشترک')), 'retrieval finds clinic item for bob');
  const hitsPrivate = searchKnowledge(bob.id, 'نکتهٔ شخصی');
  assert.ok(!(hitsPrivate.snippets || []).some((s) => s.title.includes('آلیس')), 'retrieval never returns foreign personal');
});

test('S2: clinic item edits are creator-or-admin only', async () => {
  // Bob cannot edit or archive Alice's clinic item.
  const put = await cb.api('PUT', `/api/knowledge/items/${clinicId}`, {
    title: 'دستبرد باب', type: 'note', category: 'مشترک', body: '!!!', tags: [],
    lastReviewedAt: '2026-11-06', changeNote: 'hack',
  });
  assert.ok([403, 404].includes(put.status), `bob edit denied (${put.status})`);
  assert.equal((await cb.api('POST', `/api/knowledge/items/${clinicId}/archive`)).status, 403, 'bob archive denied');

  // Alice (creator) can; admin can too — pin both by restoring the title via admin.
  const editAsCreator = await ca.api('PUT', `/api/knowledge/items/${clinicId}`, {
    title: 'پروتکل مشترک مراقبت زخم — ویرایش سازنده', type: 'note', category: 'مشترک',
    body: 'پاکسازی با سرم نمکی، پانسمان روزانه، بازبینی هفتگی', tags: ['تست'],
    lastReviewedAt: '2026-11-06', changeNote: 'creator edit',
  });
  assert.equal(editAsCreator.status, 200, 'creator may edit clinic item');
  const editAsAdmin = await cadm.api('PUT', `/api/knowledge/items/${clinicId}`, {
    title: 'پروتکل مشترک مراقبت زخم', type: 'note', category: 'مشترک',
    body: 'پاکسازی با سرم نمکی، پانسمان روزانه، بازبینی هفتگی', tags: ['تست'],
    lastReviewedAt: '2026-11-06', changeNote: 'admin edit',
  });
  assert.equal(editAsAdmin.status, 200, 'admin may edit clinic item');
});

test('S3: clinic item sources are readable by any viewer', async () => {
  const item = await (await cb.api('GET', `/api/knowledge/items/${clinicId}`)).json();
  const srcs = item.sources || [];
  assert.ok(srcs.some((s) => s.title === 'منبع مشترک مطب'), 'bob reads the clinic item citations');
});

test('scope validation: only personal|clinic accepted', async () => {
  const bad = await ca.api('POST', '/api/knowledge/items', {
    title: 'x', type: 'note', category: 'c', body: 'x'.repeat(60), tags: [],
    lastReviewedAt: '2026-11-06', changeNote: 's', scope: 'global',
  });
  assert.equal(bad.status, 400, 'invalid scope rejected');
});
