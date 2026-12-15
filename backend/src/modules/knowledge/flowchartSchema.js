// Pure validation/normalization of one flowchart section's graph (Phase 2.1).
// Pure on purpose: no db, no req — trivially unit-testable, and contentSchema
// only ever stores the canonical form this returns. The frontend keeps a
// mirror of these rules for UX (utils/flowchartValidation.js) but the SERVER
// is the only authority: an invalid graph can never become a version.
//
// Contract (locked in the Phase-2.1 plan):
//   nodes: [{ id, type: start|action|decision|referral|end, label, detail? }]
//   edges: [{ from, to, label? }]
// Rules are checked in a fixed order (R1…R9) and the FIRST failure is
// reported, so the same input always yields the same verdict and message.
//
// R9 forbids cycles outright this phase: a valid graph is a DAG rooted at the
// single start node, so a three-color DFS back-edge is enough (no SCC needed).
// A future opt-in exception must come as its own explicit contract with its
// own tests — do not loosen this silently.

export const FLOWCHART_NODE_TYPES = ['start', 'action', 'decision', 'referral', 'end'];

const NODES_MAX = 120;
const EDGES_MAX = 360;
const NODE_ID_MAX = 40;
const LABEL_MAX = 500;
const DETAIL_MAX = 2000;

const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

function cleanString(value, max, label) {
  const s = value === undefined || value === null ? '' : String(value);
  if (s.length > max) return { ok: false, error: `${label} طولانی است.` };
  return { ok: true, value: s };
}

// Returns { ok: true, value: { nodes, edges } } (canonical, trimmed) or
// { ok: false, error }. Unknown fields on nodes/edges are dropped.
export function validateFlowchart(raw) {
  // R1 — shape.
  if (!Array.isArray(raw?.nodes)) return { ok: false, error: 'گره‌های فلوچارت باید آرایه باشند.' };
  if (!Array.isArray(raw?.edges)) return { ok: false, error: 'یال‌های فلوچارت باید آرایه باشند.' };
  for (const entry of raw.nodes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'هر گره فلوچارت باید یک شیء باشد.' };
    }
  }
  for (const entry of raw.edges) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'هر یال فلوچارت باید یک شیء باشد.' };
    }
  }

  // R2 — caps, id format, id uniqueness.
  if (raw.nodes.length > NODES_MAX) return { ok: false, error: `فلوچارت حداکثر ${NODES_MAX} گره می‌تواند داشته باشد.` };
  if (raw.edges.length > EDGES_MAX) return { ok: false, error: `فلوچارت حداکثر ${EDGES_MAX} یال می‌تواند داشته باشد.` };
  const nodes = [];
  const ids = new Set();
  for (const entry of raw.nodes) {
    const id = String(entry.id ?? '');
    if (!NODE_ID_PATTERN.test(id)) {
      return { ok: false, error: `شناسهٔ گره «${id.slice(0, NODE_ID_MAX) || '—'}» نامعتبر است.` };
    }
    if (ids.has(id)) return { ok: false, error: `شناسهٔ گره «${id}» تکراری است.` };
    ids.add(id);
    nodes.push({ id });
  }

  // R3 — node type / label / detail (canonical nodes completed here).
  let startCount = 0;
  for (let i = 0; i < raw.nodes.length; i++) {
    const entry = raw.nodes[i];
    const type = String(entry.type ?? '');
    if (!FLOWCHART_NODE_TYPES.includes(type)) return { ok: false, error: 'نوع گره فلوچارت نامعتبر است.' };
    if (type === 'start') startCount++;
    const label = cleanString(entry.label, LABEL_MAX, 'برچسب گره');
    if (!label.ok) return label;
    if (!label.value.trim()) return { ok: false, error: `برچسب گره «${nodes[i].id}» نمی‌تواند خالی باشد.` };
    nodes[i].type = type;
    nodes[i].label = label.value.trim();
    if (entry.detail !== undefined && entry.detail !== null && String(entry.detail).trim() !== '') {
      const detail = cleanString(entry.detail, DETAIL_MAX, 'توضیح گره');
      if (!detail.ok) return detail;
      nodes[i].detail = detail.value;
    }
  }

  // R4 — exactly one start node.
  if (startCount !== 1) return { ok: false, error: 'فلوچارت باید دقیقاً یک گره شروع داشته باشد.' };

  // R5 — edge endpoints exist; exact duplicate edges forbidden.
  const edges = [];
  const seenEdges = new Set();
  for (const entry of raw.edges) {
    const from = String(entry.from ?? '');
    const to = String(entry.to ?? '');
    if (!ids.has(from) || !ids.has(to)) {
      return { ok: false, error: 'یال فلوچارت به گرهٔ ناموجود اشاره می‌کند.' };
    }
    const label = cleanString(entry.label, LABEL_MAX, 'برچسب یال');
    if (!label.ok) return label;
    const edge = label.value.trim() ? { from, to, label: label.value.trim() } : { from, to };
    const key = `${edge.from}\u0000${edge.to}\u0000${edge.label ?? ''}`;
    if (seenEdges.has(key)) return { ok: false, error: 'یال تکراری در فلوچارت مجاز نیست.' };
    seenEdges.add(key);
    edges.push(edge);
  }

  // Outgoing adjacency, used by R6–R9.
  const outgoing = new Map(nodes.map((n) => [n.id, []]));
  for (const edge of edges) outgoing.get(edge.from).push(edge);

  // R6 — a node with no outgoing edge must be an end or a referral; an end
  // node never has outgoing edges.
  for (const node of nodes) {
    const out = outgoing.get(node.id);
    if (out.length === 0 && node.type !== 'end' && node.type !== 'referral') {
      return { ok: false, error: `گره «${node.id}» یال خروجی ندارد؛ فقط گرهٔ پایان یا ارجاع می‌تواند مسیر را تمام کند.` };
    }
    if (node.type === 'end' && out.length > 0) {
      return { ok: false, error: `گرهٔ پایان «${node.id}» نمی‌تواند یال خروجی داشته باشد.` };
    }
  }

  // R7 — decision nodes branch (≥2 labeled outcomes); start/action continue.
  for (const node of nodes) {
    const out = outgoing.get(node.id);
    if (node.type === 'decision') {
      if (out.length < 2) {
        return { ok: false, error: `گرهٔ تصمیم «${node.id}» باید دست‌کم دو یال خروجی داشته باشد.` };
      }
      if (out.some((e) => !e.label)) {
        return { ok: false, error: `همهٔ یال‌های خروجی گرهٔ تصمیم «${node.id}» باید برچسب داشته باشند.` };
      }
    } else if (node.type === 'start' || node.type === 'action') {
      if (out.length < 1) {
        return { ok: false, error: `گرهٔ ${node.type === 'start' ? 'شروع' : 'اقدام'} «${node.id}» باید دست‌کم یک یال خروجی داشته باشد.` };
      }
    }
  }

  // R8 — every node reachable from the single start node.
  const startId = nodes.find((n) => n.type === 'start').id;
  const reached = new Set([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    for (const edge of outgoing.get(queue.shift())) {
      if (!reached.has(edge.to)) {
        reached.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  const unreachable = nodes.find((n) => !reached.has(n.id));
  if (unreachable) {
    return { ok: false, error: `گره «${unreachable.id}» از گرهٔ شروع قابل دسترسی نیست.` };
  }

  // R9 — cycles are absolutely forbidden (back edge in a three-color DFS;
  // a self-loop is a back edge too).
  const color = new Map(nodes.map((n) => [n.id, 0])); // 0 white, 1 gray, 2 black
  const hasCycle = (id) => {
    color.set(id, 1);
    for (const edge of outgoing.get(id)) {
      const c = color.get(edge.to);
      if (c === 1) return true;
      if (c === 0 && hasCycle(edge.to)) return true;
    }
    color.set(id, 2);
    return false;
  };
  if (hasCycle(startId)) {
    return { ok: false, error: 'فلوچارت نباید حلقه داشته باشد.' };
  }

  return { ok: true, value: { nodes, edges } };
}
