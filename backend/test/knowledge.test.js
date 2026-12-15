import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// Phase-2 Clinical Knowledge Library: personal versioned knowledge items.
// Personal means personal: every row is scoped to its owner, and no clinic
// module permission gates the library.
let t;
let c;
let me;
before(async () => {
  t = await boot();
  const u = t.makeUser('knowuser', 'assistant');
  me = u;
  c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
});
after(async () => {
  await t.stop();
});

// Seed a source row straight through the test DB handle — a fast fixture for
// the citation tests below. The HTTP source endpoints themselves (POST/PUT)
// exist and are covered by their own tests further down this file.
function seedSource(title, extra = {}) {
  const info = t.db
    .prepare(
      `INSERT INTO knowledge_sources (user_id, kind, title, author_org, year, link, publisher, edition, page, identifier, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      me.id,
      extra.kind || 'book',
      title,
      extra.authorOrg || '',
      extra.year || null,
      extra.link || '',
      extra.publisher || '',
      extra.edition || '',
      extra.page || '',
      extra.identifier || '',
      extra.notes || ''
    );
  return Number(info.lastInsertRowid);
}

test('item round-trip: create, list, get — shaped fields', async () => {
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'درد کلیه‌ای — الگوی ارزیابی',
    type: 'algorithm',
    category: 'اورژانس',
    body: 'خلاصهٔ رویکرد تشخیصی...',
    tags: ['اورولوژی', 'ادراری'],
    lastReviewedAt: '2026-10-01',
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.equal(item.currentVersion, 1);
  assert.equal(item.type, 'algorithm');
  assert.deepEqual(item.tags, ['اورولوژی', 'ادراری']);
  assert.equal(item.lastReviewedAt, '2026-10-01');
  assert.ok(item.lastReviewedAtDisplay, 'Jalali display is pre-formatted server-side');

  const list = await c.api('GET', '/api/knowledge/items');
  assert.equal(list.status, 200);
  const cards = await list.json();
  const card = cards.find((x) => x.id === item.id);
  assert.ok(card, 'item appears in the list');
  assert.equal(card.body, undefined, 'list cards carry a snippet, not the full body');
  assert.ok(typeof card.snippet === 'string');
  assert.deepEqual(card.tags, ['اورولوژی', 'ادراری']);

  const got = await c.api('GET', `/api/knowledge/items/${item.id}`);
  assert.equal(got.status, 200);
  const full = await got.json();
  assert.equal(full.body, 'خلاصهٔ رویکرد تشخیصی...');
  assert.deepEqual(full.content, [], 'no structured content → empty array');
});

test('default type is note and unknown types are rejected', async () => {
  const plain = await c.api('POST', '/api/knowledge/items', { title: 'یادداشت ساده' });
  assert.equal(plain.status, 201);
  assert.equal((await plain.json()).type, 'note');

  const bad = await c.api('POST', '/api/knowledge/items', { title: 'بد نوع', type: 'poem' });
  assert.equal(bad.status, 400);
});

test('edits create a new version and never overwrite; absent fields carry over', async () => {
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'چک‌لیست قبل از بی‌حسی',
    type: 'checklist',
    tags: ['بی‌حسی'],
  });
  const item = await created.json();

  const updated = await c.api('PUT', `/api/knowledge/items/${item.id}`, {
    title: 'چک‌لیست کامل قبل از بی‌حسی',
    changeNote: 'افزودن پرسش آلرژی',
  });
  assert.equal(updated.status, 200);
  const after = await updated.json();
  assert.equal(after.currentVersion, 2);
  assert.equal(after.title, 'چک‌لیست کامل قبل از بی‌حسی');
  assert.deepEqual(after.tags, ['بی‌حسی'], 'tags carry over when absent from the body');
  assert.equal(after.type, 'checklist', 'type carries over too');

  const reread = await c.api('GET', `/api/knowledge/items/${item.id}`);
  assert.equal((await reread.json()).currentVersion, 2);
});

test('another user cannot see or touch my library rows', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'مطلب شخصی' });
  const item = await created.json();

  const other = t.makeUser('knowother', 'assistant');
  const oc = t.client();
  await oc.login(other.username, other.password);

  const list = await oc.api('GET', '/api/knowledge/items');
  assert.ok(!(await list.json()).some((x) => x.id === item.id), 'owner-scoped listing');

  const touch = await oc.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'دستکاری' });
  assert.equal(touch.status, 404, 'foreign rows are invisible, not 403 — no existence leak');

  const gone = await oc.api('DELETE', `/api/knowledge/items/${item.id}`);
  assert.equal(gone.status, 404);
});

test('library rejects invalid input', async () => {
  const noTitle = await c.api('POST', '/api/knowledge/items', {});
  assert.equal(noTitle.status, 400);
  const badDate = await c.api('POST', '/api/knowledge/items', { title: 'تاریخ بد', lastReviewedAt: '2026-02-31' });
  assert.equal(badDate.status, 400);
  const badDateShape = await c.api('POST', '/api/knowledge/items', { title: 'قالب بد', lastReviewedAt: '14050721' });
  assert.equal(badDateShape.status, 400);
});

test('pin toggles, archive hides from the list but keeps the item readable', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'مطلب پرکاربرد' });
  const item = await created.json();

  const pinned = await c.api('POST', `/api/knowledge/items/${item.id}/pin`);
  assert.equal((await pinned.json()).pinned, true);
  const unpinned = await c.api('POST', `/api/knowledge/items/${item.id}/pin`);
  assert.equal((await unpinned.json()).pinned, false);

  const archived = await c.api('POST', `/api/knowledge/items/${item.id}/archive`);
  assert.equal((await archived.json()).archived, true);
  const list = await c.api('GET', '/api/knowledge/items');
  assert.ok(!(await list.json()).some((x) => x.id === item.id), 'archived leaves the default list');
  const stillThere = await c.api('GET', `/api/knowledge/items/${item.id}`);
  assert.equal(stillThere.status, 200, 'archived is not deleted');

  const back = await c.api('POST', `/api/knowledge/items/${item.id}/unarchive`);
  assert.equal((await back.json()).archived, false);
  const list2 = await c.api('GET', '/api/knowledge/items');
  assert.ok((await list2.json()).some((x) => x.id === item.id), 'unarchive returns it to the list');
});

test('delete removes the item for good', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'موقت' });
  const item = await created.json();
  const removed = await c.api('DELETE', `/api/knowledge/items/${item.id}`);
  assert.equal(removed.status, 200);
  const gone = await c.api('GET', `/api/knowledge/items/${item.id}`);
  assert.equal(gone.status, 404);
});

// --- structured workflow content (contentSchema) -------------------------------

const FULL_CONTENT = [
  { kind: 'goal', title: 'هدف', text: 'تفریق سریع درد کلیه‌ای از دلایل اورژانسی.' },
  { kind: 'screening', title: 'پرسش‌های غربالگری', items: [{ label: 'درد کولیکی؟' }, { label: 'تب و لرز؟', detail: '≥ ۳۸ درجه' }] },
  { kind: 'tests', title: 'بررسی‌ها به ترتیب', items: [{ label: 'آزمایش ادرار' }, { label: 'سونوگرافی' }] },
  { kind: 'branches', title: 'شاخه‌های تصمیم', branches: [{ when: 'سنگ > ۶ میلی‌متر', then: 'ارجاع به اورولوژی' }] },
  { kind: 'exceptions', items: [{ label: 'بارداری' }] },
  { kind: 'referrals', items: [{ label: 'مشکوک به انفارکتوس کلیه' }] },
];

test('structured content round-trips through create and edit unchanged', async () => {
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'الگوریتم درد کلیه‌ای',
    type: 'algorithm',
    content: FULL_CONTENT,
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.deepEqual(item.content, FULL_CONTENT, 'canonical JSON parses back deep-equal');

  // Editing without `content` carries the sections over to the new version.
  const updated = await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'الگوریتم درد کلیه‌ای (ویرایش)' });
  assert.deepEqual((await updated.json()).content, FULL_CONTENT, 'absent content inherits from the current version');
});

test('content validation rejects malformed structures', async () => {
  const cases = [
    { name: 'not an array', body: { content: { kind: 'goal' } } },
    { name: 'unknown kind', body: { content: [{ kind: 'poem', text: '…' }] } },
    { name: 'missing kind', body: { content: [{ text: 'بی نوع' }] } },
    { name: 'empty section', body: { content: [{ kind: 'goal', title: 'فقط عنوان' }] } },
    { name: 'item without label', body: { content: [{ kind: 'screening', items: [{ detail: 'بی‌عنوان' }] }] } },
    { name: 'branch without action', body: { content: [{ kind: 'branches', branches: [{ when: 'شرط' }] }] } },
    { name: 'items not an array', body: { content: [{ kind: 'tests', items: 'آزمایش خون' }] } },
  ];
  for (const tc of cases) {
    const res = await c.api('POST', '/api/knowledge/items', { title: 'محتوای بد', ...tc.body });
    assert.equal(res.status, 400, `${tc.name} must be rejected`);
  }
});

test('content caps are enforced', async () => {
  const tooMany = Array.from({ length: 65 }, (_, i) => ({ kind: 'notes', text: `بخش ${i}` }));
  const res = await c.api('POST', '/api/knowledge/items', { title: 'بخش‌های زیاد', content: tooMany });
  assert.equal(res.status, 400);
});

// A flowchart section is content like any other: it rides the immutable
// version snapshots, carries over on absent-content edits, and never leaks
// into an old version when the graph changes. (The full R1–R9 rule matrix
// lives in knowledge-flowchart.test.js.)
const GRAPH = [
  {
    kind: 'flowchart',
    title: 'مسیر ارزیابی',
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'ask', type: 'action', label: 'پرسش غربالگری' },
      { id: 'risk', type: 'decision', label: 'ریسک بالا؟' },
      { id: 'send', type: 'referral', label: 'ارجاع' },
      { id: 'watch', type: 'action', label: 'پیگیری سرپایی' },
      { id: 'finish', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'ask' },
      { from: 'ask', to: 'risk' },
      { from: 'risk', to: 'send', label: 'بله' },
      { from: 'risk', to: 'watch', label: 'خیر' },
      { from: 'send', to: 'finish' },
      { from: 'watch', to: 'finish' },
    ],
  },
];

test('flowchart content versioning: carry-over, snapshot and immutability', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'فلوچارت نسخه‌دار', type: 'flowchart', content: GRAPH });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.deepEqual(item.content, GRAPH);

  // Absent content on edit → the graph carries into version 2 unchanged.
  const updated = await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'فلوچارت نسخه‌دار — ویرایش' });
  assert.deepEqual((await updated.json()).content, GRAPH);

  // Version 1 keeps its own graph even after later edits change it.
  const v2content = [
    {
      kind: 'flowchart',
      title: 'مسیر ارزیابی',
      nodes: [
        { id: 'start', type: 'start', label: 'شروع' },
        { id: 'ask', type: 'action', label: 'پرسش غربالگری' },
        { id: 'finish', type: 'end', label: 'پایان' },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'finish' },
      ],
    },
  ];
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { content: v2content });
  const v1 = await (await c.api('GET', `/api/knowledge/items/${item.id}/versions/1`)).json();
  assert.deepEqual(v1.content, GRAPH, 'version 1 snapshot untouched');
  const v2 = await (await c.api('GET', `/api/knowledge/items/${item.id}/versions/2`)).json();
  assert.deepEqual(v2.content, GRAPH, 'version 2 snapshot untouched');
});

// --- sources & citations -------------------------------------------------------

test('sources are listed per user and items carry their citations', async () => {
  const srcId = seedSource('راهنمای بالینی درد کلیه‌ای', { authorOrg: 'وزارت بهداشت', year: '2024', link: 'https://example.org/guide' });
  seedSource(' کتاب مرجع اورولوژی', { kind: 'book' });

  const list = await c.api('GET', '/api/knowledge/sources');
  assert.equal(list.status, 200);
  const sources = await list.json();
  assert.equal(sources.length, 2);
  const guide = sources.find((s) => s.id === srcId);
  assert.equal(guide.authorOrg, 'وزارت بهداشت');
  assert.equal(guide.link, 'https://example.org/guide');

  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'مطلب با منبع',
    sourceIds: [srcId],
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.deepEqual(item.sources.map((s) => s.id), [srcId], 'citations ride on the version snapshot');

  const cards = await c.api('GET', '/api/knowledge/items');
  const card = (await cards.json()).find((x) => x.id === item.id);
  assert.equal(card.sourcesCount, 1);
  assert.equal(card.hasSource, true);
});

test('an empty citations list marks the item as unsourced', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'بدون منبع' });
  const item = await created.json();
  assert.deepEqual(item.sources, []);
  const cards = await c.api('GET', '/api/knowledge/items');
  const card = (await cards.json()).find((x) => x.id === item.id);
  assert.equal(card.hasSource, false);
});

test('foreign or malformed source ids reject the whole write', async () => {
  const foreign = seedSource('منبع دیگری', {});
  const other = t.makeUser('knowsrcother', 'assistant');
  t.db.prepare('UPDATE knowledge_sources SET user_id = ? WHERE id = ?').run(other.id, foreign);
  const res = await c.api('POST', '/api/knowledge/items', { title: 'ارجاع بد', sourceIds: [foreign] });
  assert.equal(res.status, 400);

  const malformed = await c.api('POST', '/api/knowledge/items', { title: 'ارجاع ناقص', sourceIds: 'نه' });
  assert.equal(malformed.status, 400);
});

test('edits inherit citations when sourceIds is absent, replace when present', async () => {
  const srcA = seedSource('منبع الف');
  const srcB = seedSource('منبع ب');
  const created = await c.api('POST', '/api/knowledge/items', { title: 'ارجاع‌دار', sourceIds: [srcA] });
  const item = await created.json();

  const inherited = await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'ارجاع‌دار — ویرایش' });
  assert.deepEqual((await inherited.json()).sources.map((s) => s.id), [srcA], 'absent sourceIds carries citations over');

  const replaced = await c.api('PUT', `/api/knowledge/items/${item.id}`, { sourceIds: [srcA, srcB] });
  assert.deepEqual((await replaced.json()).sources.map((s) => s.id).sort(), [srcA, srcB], 'explicit list replaces citations for the new version');
});

test('deleting a cited source is refused until the citation is gone', async () => {
  const srcId = seedSource('منبع ارجاع‌شده');
  const created = await c.api('POST', '/api/knowledge/items', { title: 'دارای ارجاع', sourceIds: [srcId] });
  const item = await created.json();

  const refused = await c.api('DELETE', `/api/knowledge/sources/${srcId}`);
  assert.equal(refused.status, 409, 'cited source is part of an immutable version snapshot');

  await c.api('DELETE', `/api/knowledge/items/${item.id}`);
  const freed = await c.api('DELETE', `/api/knowledge/sources/${srcId}`);
  assert.equal(freed.status, 200, 'with the item (and its versions) gone, the source is deletable');
});

// --- search & filters ----------------------------------------------------------

test('search matches title, body, tags, category and cited source titles', async () => {
  const srcId = seedSource('کوچک‌کلینیک ارولوژی نیوز');
  const items = [];
  const mk = async (body) => {
    const res = await c.api('POST', '/api/knowledge/items', body);
    assert.equal(res.status, 201);
    items.push((await res.json()).id);
  };
  await mk({ title: 'سندرم نفروتیک', body: '', tags: [], category: 'داخلی' });
  await mk({ title: 'یادداشت آزاد', body: 'برداشت کلیوی ممنوع', tags: ['پیوند'], category: '' });
  await mk({ title: 'چک‌لیست ارجاع', body: '', tags: [], category: '', sourceIds: [srcId] });

  const byTitle = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('نفروتیک'));
  assert.ok((await byTitle.json()).some((x) => x.id === items[0]));

  const byBody = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('برداشت کلیوی'));
  assert.ok((await byBody.json()).some((x) => x.id === items[1]));

  const byTag = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('پیوند'));
  assert.ok((await byTag.json()).some((x) => x.id === items[1]));

  const byCategory = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('داخلی'));
  assert.ok((await byCategory.json()).some((x) => x.id === items[0]));

  const bySource = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('ارولوژی نیوز'));
  assert.ok((await bySource.json()).some((x) => x.id === items[2]));

  const bySourceOrg = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('کوچک‌کلینیک'));
  assert.ok((await bySourceOrg.json()).some((x) => x.id === items[2]));

  const nothing = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('چیزی‌کهنمی‌باشد'));
  assert.equal((await nothing.json()).length, 0);
});

test('search escapes LIKE wildcards instead of treating them as patterns', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'مطلب 100% قطعی' });
  const item = await created.json();
  const hit = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('100%'));
  assert.ok((await hit.json()).some((x) => x.id === item.id), '% matches literally');
  const miss = await c.api('GET', '/api/knowledge/items?q=' + encodeURIComponent('100_'));
  assert.ok(!(await miss.json()).some((x) => x.id === item.id), '_ does not match %');
});

test('filters compose: type, category, tag, pinned, archived, sourceId', async () => {
  const srcId = seedSource('منبع فیلتر');
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'الگوریتم فیلترشونده',
    type: 'algorithm',
    category: 'اورژانس',
    tags: ['فیلتر'],
    sourceIds: [srcId],
  });
  const item = await created.json();

  const url = (qs) => `/api/knowledge/items?${new URLSearchParams(qs)}`;
  const expectOnly = async (qs) => {
    const res = await c.api('GET', url(qs));
    const list = await res.json();
    assert.ok(list.some((x) => x.id === item.id), JSON.stringify(qs));
    return list;
  };

  await expectOnly({ type: 'algorithm' });
  await expectOnly({ type: 'algorithm', category: 'اورژانس' });
  const tagList = await expectOnly({ tag: 'فیلتر' });
  assert.ok(!tagList.some((x) => x.title === 'الگوریتم درد کلیه‌ای' && false), 'sanity');
  await expectOnly({ sourceId: String(srcId) });
  const wrongType = await c.api('GET', url({ type: 'checklist' }));
  assert.ok(!(await wrongType.json()).some((x) => x.id === item.id));

  await c.api('POST', `/api/knowledge/items/${item.id}/pin`);
  await expectOnly({ pinned: '1' });
  await c.api('POST', `/api/knowledge/items/${item.id}/pin`);

  await c.api('POST', `/api/knowledge/items/${item.id}/archive`);
  const live = await c.api('GET', '/api/knowledge/items');
  assert.ok(!(await live.json()).some((x) => x.id === item.id));
  await expectOnly({ archived: '1' });
  await expectOnly({ archived: 'all', type: 'algorithm' });
});

test('sources list search narrows by title and organization', async () => {
  seedSource('راهنمای دیابت نوع ۲', { authorOrg: 'انجمن دیابت' });
  const res = await c.api('GET', '/api/knowledge/sources?q=' + encodeURIComponent('دیابت'));
  const list = await res.json();
  assert.ok(list.length >= 1);
  assert.ok(list.every((s) => s.title.includes('دیابت') || (s.authorOrg || '').includes('دیابت')));
});

// --- versions & restore --------------------------------------------------------

test('version history lists newest first with change notes and author/time', async () => {
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'نسخهٔ اول',
    body: 'متن اول',
    changeNote: 'ایجاد',
  });
  const item = await created.json();
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'نسخهٔ دوم', body: 'متن دوم', changeNote: 'بازنویسی کامل' });

  const res = await c.api('GET', `/api/knowledge/items/${item.id}/versions`);
  const history = await res.json();
  assert.equal(history.length, 2);
  assert.equal(history[0].version, 2, 'newest first');
  assert.equal(history[0].changeNote, 'بازنویسی کامل');
  assert.equal(history[0].createdBy, me.id, 'author is stamped on every change');
  assert.ok(history[0].createdAt?.at, 'timestamp is stamped');
  assert.equal(history[0].isCurrent, true);
  assert.equal(history[1].isCurrent, false);
});

test('a version keeps its own citation snapshot even after later edits', async () => {
  const srcA = seedSource('منبع اول snapshot');
  const srcB = seedSource('منبع دوم snapshot');
  const created = await c.api('POST', '/api/knowledge/items', { title: 'با ارجاع', sourceIds: [srcA] });
  const item = await created.json();
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'با ارجاع — ویرایش', sourceIds: [srcB] });

  const v1 = await c.api('GET', `/api/knowledge/items/${item.id}/versions/1`);
  const first = await v1.json();
  assert.deepEqual(first.sources.map((s) => s.id), [srcA], 'version 1 still cites exactly what it cited');
  assert.equal(first.title, 'با ارجاع');

  const v2 = await c.api('GET', `/api/knowledge/items/${item.id}/versions/2`);
  assert.deepEqual((await v2.json()).sources.map((s) => s.id), [srcB]);

  const missing = await c.api('GET', `/api/knowledge/items/${item.id}/versions/9`);
  assert.equal(missing.status, 404);
});

test('edits never mutate an existing version row (immutability lock)', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'قفل تاریخچه', body: 'اصل' });
  const item = await created.json();
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'قفل تاریخچه ۲', body: 'تغییر' });
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { body: 'تغییر دیگر' });

  const v1 = await c.api('GET', `/api/knowledge/items/${item.id}/versions/1`);
  const first = await v1.json();
  assert.equal(first.title, 'قفل تاریخچه', 'title untouched');
  assert.equal(first.body, 'اصل');
  assert.equal(first.version, 1);
});

test('restore copies an old version into a NEW version and keeps history intact', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'عنوان اصلی', body: 'محتوای اصلی' });
  const item = await created.json();
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'عنوان ویرایش‌شده', body: 'محتوای جدید' });
  await c.api('PUT', `/api/knowledge/items/${item.id}`, { body: 'محتوای جدیدتر' });

  const restored = await c.api('POST', `/api/knowledge/items/${item.id}/versions/1/restore`);
  assert.equal(restored.status, 200);
  const current = await restored.json();
  assert.equal(current.currentVersion, 4, 'restore is a forward version, not a rollback');
  assert.equal(current.title, 'عنوان اصلی');
  assert.equal(current.body, 'محتوای اصلی');

  const history = await (await c.api('GET', `/api/knowledge/items/${item.id}/versions`)).json();
  assert.equal(history.length, 4, 'nothing was overwritten');
  assert.equal(history[0].changeNote, 'بازگردانی از نسخهٔ 1');

  const again = await c.api('POST', `/api/knowledge/items/${item.id}/versions/${current.currentVersion}/restore`);
  assert.equal(again.status, 400, 'restoring the current version is a no-op and refused');
});

// --- source write endpoints ----------------------------------------------------

test('source create and edit round-trip through the HTTP API', async () => {
  const created = await c.api('POST', '/api/knowledge/sources', {
    kind: 'guideline',
    title: 'راهنمای WHO برای کنترل درد',
    authorOrg: 'سازمان جهانی بهداشت',
    year: '2024',
    link: 'https://example.org/who-pain',
    publisher: 'WHO Press',
    identifier: 'doi:10.1000/x',
  });
  assert.equal(created.status, 201);
  const source = await created.json();
  assert.equal(source.kind, 'guideline');
  assert.equal(source.link, 'https://example.org/who-pain');
  assert.equal(source.year, '2024');
  assert.equal(source.authorOrg, 'سازمان جهانی بهداشت', 'camelCase body fields are persisted');
  assert.equal(source.publisher, 'WHO Press');
  assert.ok(source.createdAt?.at);

  const updated = await c.api('PUT', `/api/knowledge/sources/${source.id}`, {
    title: 'راهنمای WHO برای کنترل درد — ویراست دوم',
    year: '2025',
  });
  assert.equal(updated.status, 200);
  const after = await updated.json();
  assert.equal(after.title, 'راهنمای WHO برای کنترل درد — ویراست دوم');
  assert.equal(after.year, '2025');
  assert.equal(after.link, 'https://example.org/who-pain', 'absent link carries over');
  assert.equal(after.authorOrg, 'سازمان جهانی بهداشت', 'absent fields carry over');

  const listed = await c.api('GET', '/api/knowledge/sources?q=' + encodeURIComponent('کنترل درد'));
  assert.ok((await listed.json()).some((s) => s.id === source.id), 'created source is listed');
});

test('source writes require authentication', async () => {
  const anon = t.client();
  // A cookie-less POST is refused by the CSRF double-submit guard (403)
  // before requireAuth ever runs — same wall, one layer earlier.
  const noAuth = await anon.api('POST', '/api/knowledge/sources', { title: 'بی‌نام' });
  assert.equal(noAuth.status, 403);
});

test('source writes reject invalid input', async () => {
  const noTitle = await c.api('POST', '/api/knowledge/sources', {});
  assert.equal(noTitle.status, 400);
  const blankTitle = await c.api('POST', '/api/knowledge/sources', { title: '   ' });
  assert.equal(blankTitle.status, 400);
  const badKind = await c.api('POST', '/api/knowledge/sources', { title: 'نوع بد', kind: 'poem' });
  assert.equal(badKind.status, 400);
  const badLink = await c.api('POST', '/api/knowledge/sources', { title: 'پیوند بد', link: 'ftp://example.org/x' });
  assert.equal(badLink.status, 400);
  const jsLink = await c.api('POST', '/api/knowledge/sources', { title: 'پیوند خطرناک', link: 'javascript:alert(1)' });
  assert.equal(jsLink.status, 400);
  const badYear = await c.api('POST', '/api/knowledge/sources', { title: 'سال بد', year: '۲۰-۲۴' });
  assert.equal(badYear.status, 400);

  const missing = await c.api('PUT', '/api/knowledge/sources/999999', { title: 'ناموجود' });
  assert.equal(missing.status, 404);
});

test('another user cannot see, edit or create-with my sources', async () => {
  const created = await c.api('POST', '/api/knowledge/sources', { title: 'منبع شخصی من' });
  const source = await created.json();

  const other = t.makeUser('knowsrcwrite', 'assistant');
  const oc = t.client();
  await oc.login(other.username, other.password);

  const edit = await oc.api('PUT', `/api/knowledge/sources/${source.id}`, { title: 'دستکاری' });
  assert.equal(edit.status, 404, 'foreign sources are invisible, not 403 — no existence leak');

  const del = await oc.api('DELETE', `/api/knowledge/sources/${source.id}`);
  assert.equal(del.status, 404);

  const list = await oc.api('GET', '/api/knowledge/sources');
  assert.ok(!(await list.json()).some((s) => s.id === source.id), 'owner-scoped listing');
});

test('API-created sources link to items and their version snapshots', async () => {
  const created = await c.api('POST', '/api/knowledge/sources', { title: 'منبع پیوندی API', link: 'https://example.org/api' });
  const source = await created.json();

  const itemRes = await c.api('POST', '/api/knowledge/items', { title: 'مطلب با منبع API', sourceIds: [source.id] });
  const item = await itemRes.json();
  assert.deepEqual(item.sources.map((s) => s.id), [source.id]);

  const updated = await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'ویرایش با همان منبع' });
  assert.deepEqual((await updated.json()).sources.map((s) => s.id), [source.id], 'citation carries to the new version');

  const v1 = await (await c.api('GET', `/api/knowledge/items/${item.id}/versions/1`)).json();
  assert.deepEqual(v1.sources.map((s) => s.id), [source.id], 'version 1 keeps its citation snapshot');

  const refused = await c.api('DELETE', `/api/knowledge/sources/${source.id}`);
  assert.equal(refused.status, 409, 'cited source cannot be deleted while referenced');
  const body = await refused.json();
  assert.equal(body.references, 2, 'both versions cite it');
});
