import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { validateFlowchart } from '../src/modules/knowledge/flowchartSchema.js';

// Phase-2.1 flowchart sections: the pure R1–R9 validator (unit) and the HTTP
// behavior through the existing item endpoints (integration). The graph rides
// knowledge_item_versions.content — no routes or tables of its own — so every
// test below exercises the normal item/version/restore contract with graph
// content, plus the rule that an invalid graph is a plain 400 with no partial
// write.

// A small, fully valid clinical graph: start → assess → (severity decision)
// severe→refer / mild→treat → done. The referral continues to done here; the
// terminal-referral variant lives in its own test.
function graphSection(overrides = {}) {
  return {
    kind: 'flowchart',
    title: 'الگوی ارزیابی',
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'assess', type: 'action', label: 'ارزیابی اولیه', detail: 'شرح حال و معاینه' },
      { id: 'severity', type: 'decision', label: 'شدت درد' },
      { id: 'refer', type: 'referral', label: 'ارجاع فوری' },
      { id: 'treat', type: 'action', label: 'درمان' },
      { id: 'done', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'assess' },
      { from: 'assess', to: 'severity' },
      { from: 'severity', to: 'refer', label: 'شدید' },
      { from: 'severity', to: 'treat', label: 'خفیف' },
      { from: 'refer', to: 'done' },
      { from: 'treat', to: 'done' },
    ],
    ...overrides,
  };
}

const canonicalGraph = {
  kind: 'flowchart',
  title: 'الگوی ارزیابی',
  nodes: [
    { id: 'start', type: 'start', label: 'شروع' },
    { id: 'assess', type: 'action', label: 'ارزیابی اولیه', detail: 'شرح حال و معاینه' },
    { id: 'severity', type: 'decision', label: 'شدت درد' },
    { id: 'refer', type: 'referral', label: 'ارجاع فوری' },
    { id: 'treat', type: 'action', label: 'درمان' },
    { id: 'done', type: 'end', label: 'پایان' },
  ],
  edges: [
    { from: 'start', to: 'assess' },
    { from: 'assess', to: 'severity' },
    { from: 'severity', to: 'refer', label: 'شدید' },
    { from: 'severity', to: 'treat', label: 'خفیف' },
    { from: 'refer', to: 'done' },
    { from: 'treat', to: 'done' },
  ],
};

// --- unit: the pure validator ---------------------------------------------------

test('R1-R9 accept the reference graph and canonicalize it', () => {
  const res = validateFlowchart(graphSection());
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, { nodes: canonicalGraph.nodes, edges: canonicalGraph.edges });
});

test('canonicalization trims labels, drops unknown fields and blank edge labels', () => {
  const res = validateFlowchart({
    kind: 'flowchart',
    nodes: [
      { id: 'start', type: 'start', label: '  شروع  ', bogus: 'x' },
      { id: 'finish', type: 'end', label: 'پایان', detail: '   ' },
    ],
    edges: [{ from: 'start', to: 'finish', label: '  ', weight: 3 }],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.value.nodes, [
    { id: 'start', type: 'start', label: 'شروع' },
    { id: 'finish', type: 'end', label: 'پایان' }, // blank detail dropped
  ]);
  assert.deepEqual(res.value.edges, [{ from: 'start', to: 'finish' }]); // blank label dropped
});

test('R1 rejects non-array or non-object graph parts', () => {
  assert.equal(validateFlowchart({ nodes: 'x', edges: [] }).ok, false);
  assert.equal(validateFlowchart({ nodes: [], edges: 'x' }).ok, false);
  assert.equal(validateFlowchart({ nodes: ['x'], edges: [] }).ok, false);
  assert.equal(validateFlowchart({ nodes: [], edges: ['x'] }).ok, false);
});

test('R2 enforces caps, id format and id uniqueness', () => {
  const tooMany = {
    nodes: [{ id: 'start', type: 'start', label: 'شروع' }, ...Array.from({ length: 120 }, (_, i) => ({ id: `n${i}`, type: 'end', label: `پایان ${i}` }))],
    edges: [{ from: 'start', to: 'n0' }],
  };
  assert.equal(validateFlowchart(tooMany).ok, false, '121 nodes rejected');

  const longId = graphSection({ nodes: [{ id: 'a'.repeat(41), type: 'start', label: 'شروع' }, { id: 'e', type: 'end', label: 'پایان' }], edges: [{ from: 'a'.repeat(41), to: 'e' }] });
  assert.equal(validateFlowchart(longId).ok, false, '41-char id rejected');

  const dup = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'start', type: 'end', label: 'پایان' },
    ],
    edges: [],
  });
  assert.equal(validateFlowchart(dup).ok, false, 'duplicate id rejected');
});

test('R3 rejects unknown types, blank labels and over-long text', () => {
  const badType = graphSection({ nodes: [{ id: 'start', type: 'poem', label: 'شروع' }, { id: 'e', type: 'end', label: 'پایان' }], edges: [] });
  assert.equal(validateFlowchart(badType).ok, false);

  const blank = graphSection({ nodes: [{ id: 'start', type: 'start', label: '   ' }, { id: 'e', type: 'end', label: 'پایان' }], edges: [] });
  assert.equal(validateFlowchart(blank).ok, false);

  const longLabel = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'ش'.repeat(501) },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [{ from: 'start', to: 'e' }],
  });
  assert.equal(validateFlowchart(longLabel).ok, false);

  const longDetail = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع', detail: 'ش'.repeat(2001) },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [{ from: 'start', to: 'e' }],
  });
  assert.equal(validateFlowchart(longDetail).ok, false);
});

test('R4 demands exactly one start node', () => {
  const none = graphSection({ nodes: [{ id: 'a', type: 'action', label: 'اقدام' }], edges: [] });
  assert.equal(validateFlowchart(none).ok, false, 'no start rejected');

  const two = graphSection({
    nodes: [
      { id: 's1', type: 'start', label: 'شروع ۱' },
      { id: 's2', type: 'start', label: 'شروع ۲' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 's1', to: 'e' },
      { from: 's2', to: 'e' },
    ],
  });
  assert.equal(validateFlowchart(two).ok, false, 'two starts rejected');
});

test('R5 rejects missing endpoints and exact duplicate edges', () => {
  const missingTo = graphSection({ edges: [...graphSection().edges.slice(0, -1), { from: 'treat', to: 'ghost' }] });
  assert.equal(validateFlowchart(missingTo).ok, false, 'edge to missing node rejected');

  const missingFrom = graphSection({ edges: [...graphSection().edges.slice(0, -1), { from: 'ghost', to: 'done' }] });
  assert.equal(validateFlowchart(missingFrom).ok, false, 'edge from missing node rejected');

  const dup = graphSection({ edges: [...graphSection().edges, { from: 'start', to: 'assess' }] });
  assert.equal(validateFlowchart(dup).ok, false, 'exact duplicate edge rejected');

  const samePairDiffLabel = graphSection({
    edges: [...graphSection().edges, { from: 'severity', to: 'treat', label: 'متوسط' }],
  });
  assert.equal(validateFlowchart(samePairDiffLabel).ok, true, 'same pair with a different label is a distinct branch');
});

test('R6 dead-ends only on end/referral; end has no outgoing edges', () => {
  const deadEndAction = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'orphan', type: 'action', label: 'بن‌بست' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'e' },
      { from: 'start', to: 'orphan' },
    ],
  });
  assert.equal(validateFlowchart(deadEndAction).ok, false, 'action with no outgoing edge rejected');

  const endWithOutgoing = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'e' },
      { from: 'e', to: 'start' },
    ],
  });
  assert.equal(validateFlowchart(endWithOutgoing).ok, false, 'end with outgoing edge rejected');

  const terminalReferral = {
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'r', type: 'referral', label: 'ارجاع' },
    ],
    edges: [{ from: 'start', to: 'r' }],
  };
  assert.equal(validateFlowchart(terminalReferral).ok, true, 'terminal referral is a valid ending');
});

test('R7 decision branches labeled; start/action continue', () => {
  const oneWayDecision = graphSection({
    edges: [
      { from: 'start', to: 'assess' },
      { from: 'assess', to: 'severity' },
      { from: 'severity', to: 'treat', label: 'خفیف' },
      { from: 'treat', to: 'done' },
      { from: 'refer', to: 'done' },
    ],
  });
  assert.equal(validateFlowchart(oneWayDecision).ok, false, 'decision with a single outcome rejected');

  const unlabeledDecision = graphSection({
    edges: [
      { from: 'start', to: 'assess' },
      { from: 'assess', to: 'severity' },
      { from: 'severity', to: 'refer' },
      { from: 'severity', to: 'treat', label: 'خفیف' },
      { from: 'refer', to: 'done' },
      { from: 'treat', to: 'done' },
    ],
  });
  assert.equal(validateFlowchart(unlabeledDecision).ok, false, 'unlabeled decision branch rejected');

  const strandedStart = graphSection({ edges: graphSection().edges.filter((e) => e.from !== 'start' && e.to !== 'assess') });
  assert.equal(validateFlowchart(strandedStart).ok, false, 'start without outgoing edge rejected');
});

test('R8 every node must be reachable from start', () => {
  const unreachable = graphSection({
    nodes: [...graphSection().nodes, { id: 'island', type: 'end', label: 'جزیره' }],
  });
  assert.equal(validateFlowchart(unreachable).ok, false);
});

test('R9 forbids every cycle, including self-loops', () => {
  const selfLoop = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'a', type: 'action', label: 'اقدام' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'a' },
      { from: 'a', to: 'a', label: 'تکرار' },
      { from: 'a', to: 'e', label: 'پایان کار' },
    ],
  });
  assert.equal(validateFlowchart(selfLoop).ok, false, 'self-loop rejected');

  const twoCycle = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'a', type: 'action', label: 'اقدام' },
      { id: 'd', type: 'decision', label: 'تصمیم' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'a' },
      { from: 'a', to: 'd' },
      { from: 'd', to: 'a', label: 'بازارزیابی' },
      { from: 'd', to: 'e', label: 'اتمام' },
    ],
  });
  assert.equal(validateFlowchart(twoCycle).ok, false, 'two-node cycle rejected even with a labeled exit');

  const threeCycle = graphSection({
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'a', type: 'action', label: 'الف' },
      { id: 'b', type: 'action', label: 'ب' },
      { id: 'c', type: 'action', label: 'ج' },
      { id: 'e', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'a' },
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'a' },
      { from: 'c', to: 'e', label: 'خروج' },
    ],
  });
  assert.equal(validateFlowchart(threeCycle).ok, false, 'three-node cycle rejected');
});

// --- integration: HTTP through the existing item endpoints ---------------------

let t;
let c;
before(async () => {
  t = await boot();
  const u = t.makeUser('knowflow', 'assistant');
  c = t.client();
  const res = await c.login(u.username, u.password);
  assert.equal(res.status, 200);
});
after(async () => {
  await t.stop();
});

test('a valid graph round-trips through create and get, canonical form stored', async () => {
  const created = await c.api('POST', '/api/knowledge/items', {
    title: 'فلوچارت درد کلیه‌ای',
    type: 'flowchart',
    content: [graphSection({ bogus: 'drop me' })],
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.deepEqual(item.content, [canonicalGraph], 'unknown section fields dropped, graph canonical');

  const got = await c.api('GET', `/api/knowledge/items/${item.id}`);
  assert.deepEqual((await got.json()).content, [canonicalGraph]);
});

test('an edit without content carries the graph over to the new version', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'فلوچارت حملاتی', type: 'flowchart', content: [graphSection()] });
  const item = await created.json();

  const updated = await c.api('PUT', `/api/knowledge/items/${item.id}`, { title: 'فلوچارت حملاتی — ویرایش' });
  assert.equal(updated.status, 200);
  const after = await updated.json();
  assert.equal(after.currentVersion, 2);
  assert.deepEqual(after.content, [canonicalGraph], 'graph inherits like every other section');
});

test('invalid graphs are a plain 400 with NO partial write', async () => {
  const before = await (await c.api('GET', '/api/knowledge/items')).json();
  const beforeCount = before.length;

  const badGraphs = [
    { name: 'nodes not an array', section: { kind: 'flowchart', nodes: 'x', edges: [] } },
    {
      name: 'edge to missing node',
      section: graphSection({ edges: [...graphSection().edges.slice(0, -1), { from: 'treat', to: 'ghost' }] }),
    },
    {
      name: 'two starts',
      section: graphSection({
        nodes: [
          { id: 's1', type: 'start', label: 'شروع ۱' },
          { id: 's2', type: 'start', label: 'شروع ۲' },
          { id: 'e', type: 'end', label: 'پایان' },
        ],
        edges: [
          { from: 's1', to: 'e' },
          { from: 's2', to: 'e' },
        ],
      }),
    },
    {
      name: 'dead-end action',
      section: graphSection({
        nodes: [
          { id: 'start', type: 'start', label: 'شروع' },
          { id: 'orphan', type: 'action', label: 'بن‌بست' },
          { id: 'e', type: 'end', label: 'پایان' },
        ],
        edges: [
          { from: 'start', to: 'e' },
          { from: 'start', to: 'orphan' },
        ],
      }),
    },
    {
      name: 'self-loop',
      section: graphSection({
        nodes: [
          { id: 'start', type: 'start', label: 'شروع' },
          { id: 'a', type: 'action', label: 'اقدام' },
          { id: 'e', type: 'end', label: 'پایان' },
        ],
        edges: [
          { from: 'start', to: 'a' },
          { from: 'a', to: 'a', label: 'تکرار' },
          { from: 'a', to: 'e', label: 'پایان' },
        ],
      }),
    },
    {
      name: 'two-node cycle',
      section: graphSection({
        nodes: [
          { id: 'start', type: 'start', label: 'شروع' },
          { id: 'a', type: 'action', label: 'الف' },
          { id: 'e', type: 'end', label: 'پایان' },
        ],
        edges: [
          { from: 'start', to: 'a' },
          { from: 'a', to: 'start' },
          { from: 'a', to: 'e', label: 'خروج' },
        ],
      }),
    },
  ];
  for (const tc of badGraphs) {
    const res = await c.api('POST', '/api/knowledge/items', { title: `گراف بد: ${tc.name}`, content: [tc.section] });
    assert.equal(res.status, 400, `${tc.name} must 400`);
    const body = await res.json();
    assert.ok(typeof body.error === 'string' && body.error.length > 0, `${tc.name} carries a Persian error`);
  }

  const after = await (await c.api('GET', '/api/knowledge/items')).json();
  assert.equal(after.length, beforeCount, 'no item row landed for any invalid graph');
});

test('an invalid graph PUT leaves the current version untouched', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'قفل گراف', type: 'flowchart', content: [graphSection()] });
  const item = await created.json();

  const bad = await c.api('PUT', `/api/knowledge/items/${item.id}`, {
    content: [graphSection({ edges: [...graphSection().edges, { from: 'done', to: 'start' }] })],
  });
  assert.equal(bad.status, 400);

  const still = await (await c.api('GET', `/api/knowledge/items/${item.id}`)).json();
  assert.equal(still.currentVersion, 1, 'version pointer did not move');
  assert.deepEqual(still.content, [canonicalGraph], 'current content intact');
});

test('an item holds at most one flowchart section', async () => {
  const res = await c.api('POST', '/api/knowledge/items', {
    title: 'دو فلوچارت',
    content: [graphSection(), graphSection()],
  });
  assert.equal(res.status, 400);
});

test('version snapshots keep their graph and restore copies it forward', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'تاریخچهٔ گراف', type: 'flowchart', content: [graphSection()] });
  const item = await created.json();

  // v2: a different valid graph (decision branches straight to the ending).
  const simpler = graphSection({
    edges: [
      { from: 'start', to: 'assess' },
      { from: 'assess', to: 'severity' },
      { from: 'severity', to: 'refer', label: 'شدید' },
      { from: 'severity', to: 'treat', label: 'خفیف' },
      { from: 'treat', to: 'done' },
    ],
  });
  const edited = await c.api('PUT', `/api/knowledge/items/${item.id}`, { content: [simpler] });
  assert.equal(edited.status, 200);

  const v1 = await (await c.api('GET', `/api/knowledge/items/${item.id}/versions/1`)).json();
  assert.deepEqual(v1.content, [canonicalGraph], 'version 1 keeps exactly the graph it was saved with');

  const restored = await c.api('POST', `/api/knowledge/items/${item.id}/versions/1/restore`);
  assert.equal(restored.status, 200);
  const current = await restored.json();
  assert.equal(current.currentVersion, 3, 'restore is a new forward version');
  assert.deepEqual(current.content, [canonicalGraph], 'restored graph equals version 1');
});

test('another user cannot touch my flowchart item', async () => {
  const created = await c.api('POST', '/api/knowledge/items', { title: 'فلوچارت شخصی', type: 'flowchart', content: [graphSection()] });
  const item = await created.json();

  const other = t.makeUser('knowflowother', 'assistant');
  const oc = t.client();
  await oc.login(other.username, other.password);

  const touch = await oc.api('PUT', `/api/knowledge/items/${item.id}`, { content: [graphSection()] });
  assert.equal(touch.status, 404, 'foreign rows are invisible, not 403');
});
