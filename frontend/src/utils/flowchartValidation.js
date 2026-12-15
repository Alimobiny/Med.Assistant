// Client-side mirror of the backend's R1–R9 flowchart rules
// (backend/src/modules/knowledge/flowchartSchema.js). UX ONLY: it lets the
// editor show a Persian error before the save round-trip; the SERVER remains
// the single authority and rejects anything invalid with a 400. Keep the
// messages and the check order in sync with the backend module.

export const FLOWCHART_NODE_TYPE_LIST = ['start', 'action', 'decision', 'referral', 'end'];

const NODES_MAX = 120;
const EDGES_MAX = 360;
const LABEL_MAX = 500;
const DETAIL_MAX = 2000;

const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

// Returns { ok: true } or { ok: false, error } — same rule order and wording
// as the server, so the editor's message matches the API's 400 exactly.
export function validateFlowchartClient(section) {
  const raw = section || {};
  // R1 — shape.
  if (!Array.isArray(raw.nodes)) return { ok: false, error: 'گره‌های فلوچارت باید آرایه باشند.' };
  if (!Array.isArray(raw.edges)) return { ok: false, error: 'یال‌های فلوچارت باید آرایه باشند.' };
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
  const ids = new Set();
  for (const entry of raw.nodes) {
    const id = String(entry.id ?? '');
    if (!NODE_ID_PATTERN.test(id)) return { ok: false, error: `شناسهٔ گره «${id.slice(0, 40) || '—'}» نامعتبر است.` };
    if (ids.has(id)) return { ok: false, error: `شناسهٔ گره «${id}» تکراری است.` };
    ids.add(id);
  }

  // R3 — node type / label / detail.
  let startCount = 0;
  for (const entry of raw.nodes) {
    const type = String(entry.type ?? '');
    if (!FLOWCHART_NODE_TYPE_LIST.includes(type)) return { ok: false, error: 'نوع گره فلوچارت نامعتبر است.' };
    if (type === 'start') startCount++;
    const label = entry.label === undefined || entry.label === null ? '' : String(entry.label);
    if (label.length > LABEL_MAX) return { ok: false, error: 'برچسب گره طولانی است.' };
    if (!label.trim()) return { ok: false, error: `برچسب گره «${entry.id}» نمی‌تواند خالی باشد.` };
    const detail = entry.detail === undefined || entry.detail === null ? '' : String(entry.detail);
    if (detail.length > DETAIL_MAX) return { ok: false, error: 'توضیح گره طولانی است.' };
  }

  // R4 — exactly one start node.
  if (startCount !== 1) return { ok: false, error: 'فلوچارت باید دقیقاً یک گره شروع داشته باشد.' };

  // R5 — edge endpoints exist; exact duplicate edges forbidden.
  const seenEdges = new Set();
  for (const entry of raw.edges) {
    const from = String(entry.from ?? '');
    const to = String(entry.to ?? '');
    if (!ids.has(from) || !ids.has(to)) return { ok: false, error: 'یال فلوچارت به گرهٔ ناموجود اشاره می‌کند.' };
    const label = entry.label === undefined || entry.label === null ? '' : String(entry.label);
    if (label.length > LABEL_MAX) return { ok: false, error: 'برچسب یال طولانی است.' };
    const key = `${from}\u0000${to}\u0000${label.trim()}`;
    if (seenEdges.has(key)) return { ok: false, error: 'یال تکراری در فلوچارت مجاز نیست.' };
    seenEdges.add(key);
  }

  // Outgoing adjacency, used by R6–R9.
  const outgoing = new Map([...ids].map((id) => [id, raw.edges.filter((e) => String(e.from) === id)]));

  // R6 — dead-ends only on end/referral; end has no outgoing edges.
  for (const entry of raw.nodes) {
    const out = outgoing.get(String(entry.id));
    if (out.length === 0 && entry.type !== 'end' && entry.type !== 'referral') {
      return { ok: false, error: `گره «${entry.id}» یال خروجی ندارد؛ فقط گرهٔ پایان یا ارجاع می‌تواند مسیر را تمام کند.` };
    }
    if (entry.type === 'end' && out.length > 0) {
      return { ok: false, error: `گرهٔ پایان «${entry.id}» نمی‌تواند یال خروجی داشته باشد.` };
    }
  }

  // R7 — decision branches labeled; start/action continue.
  for (const entry of raw.nodes) {
    const out = outgoing.get(String(entry.id));
    if (entry.type === 'decision') {
      if (out.length < 2) return { ok: false, error: `گرهٔ تصمیم «${entry.id}» باید دست‌کم دو یال خروجی داشته باشد.` };
      if (out.some((e) => !String(e.label ?? '').trim())) {
        return { ok: false, error: `همهٔ یال‌های خروجی گرهٔ تصمیم «${entry.id}» باید برچسب داشته باشند.` };
      }
    } else if (entry.type === 'start' || entry.type === 'action') {
      if (out.length < 1) {
        return { ok: false, error: `گرهٔ ${entry.type === 'start' ? 'شروع' : 'اقدام'} «${entry.id}» باید دست‌کم یک یال خروجی داشته باشد.` };
      }
    }
  }

  // R8 — every node reachable from the single start node.
  const startId = raw.nodes.find((n) => n.type === 'start').id;
  const reached = new Set([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    for (const edge of outgoing.get(queue.shift())) {
      const to = String(edge.to);
      if (!reached.has(to)) {
        reached.add(to);
        queue.push(to);
      }
    }
  }
  const unreachable = raw.nodes.find((n) => !reached.has(String(n.id)));
  if (unreachable) return { ok: false, error: `گره «${unreachable.id}» از گرهٔ شروع قابل دسترسی نیست.` };

  // R9 — cycles are absolutely forbidden (three-color DFS back edge).
  const color = new Map([...ids].map((id) => [id, 0]));
  const hasCycle = (id) => {
    color.set(id, 1);
    for (const edge of outgoing.get(id)) {
      const c = color.get(String(edge.to));
      if (c === 1) return true;
      if (c === 0 && hasCycle(String(edge.to))) return true;
    }
    color.set(id, 2);
    return false;
  };
  if (hasCycle(startId)) return { ok: false, error: 'فلوچارت نباید حلقه داشته باشد.' };

  return { ok: true };
}
