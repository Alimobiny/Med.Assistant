// Pure validation/normalization of an item's structured workflow content.
// Pure on purpose: no db, no req — trivially unit-testable, and the router
// only ever stores the canonical JSON this returns.
//
// The content is an ordered array of typed sections covering the clinical
// workflow building blocks (problem/goal, screening questions, findings,
// suggested tests with their review order, decision branches, exceptions,
// referrals, checklists and free notes). Unknown fields are dropped and
// everything is length-capped so a personal library can never smuggle
// megabytes through the 1 MB express body limit one section at a time.
// New section kinds are a whitelist addition here — no schema migration,
// because the array is stored as plain JSON text. Phase 2.1 added the
// 'flowchart' kind: a validated node/edge graph (flowchartSchema.js), at
// most ONE per item so the interactive navigator always has one chart.

import { validateFlowchart } from './flowchartSchema.js';

const SECTION_KINDS = [
  'goal', // مسئله یا هدف بالینی — free text
  'screening', // پرسش‌های غربالگری و شرح حال — item list
  'findings', // علائم، یافته‌ها و شروط تصمیم — item list
  'tests', // آزمایش‌های پیشنهادی به ترتیب بررسی — item list
  'branches', // شاخه‌های تصمیم‌گیری و اقدامات — when/then pairs
  'exceptions', // موارد استثنا — item list
  'referrals', // موارد ارجاع — item list
  'checklist', // چک‌لیست اجرا — item list
  'notes', // یادداشت آزاد — free text
  'flowchart', // فلوچارت تعاملی — validated node/edge graph (max one)
];

const SECTIONS_MAX = 64;
const ITEMS_MAX = 200;
const SECTION_TITLE_MAX = 300;
const SECTION_TEXT_MAX = 20000;
const LABEL_MAX = 500;
const DETAIL_MAX = 2000;
const BRANCH_MAX = 2000;
const CONTENT_JSON_MAX = 100000;

function cleanString(value, max, label) {
  const s = value === undefined || value === null ? '' : String(value);
  if (s.length > max) return { ok: false, error: `${label} طولانی است.` };
  return { ok: true, value: s };
}

// items: [{ label, detail? }] — label is the line the reader sees, detail an
// optional longer explanation.
function cleanItems(raw) {
  if (!Array.isArray(raw)) return { ok: false, error: 'فهرست موارد باید آرایه باشد.' };
  if (raw.length > ITEMS_MAX) return { ok: false, error: `هر بخش حداکثر ${ITEMS_MAX} مورد می‌تواند داشته باشد.` };
  const items = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'هر مورد باید یک شیء باشد.' };
    }
    const label = cleanString(entry.label, LABEL_MAX, 'عنوان مورد');
    if (!label.ok) return label;
    if (!label.value.trim()) return { ok: false, error: 'عنوان مورد نمی‌تواند خالی باشد.' };
    const detail = cleanString(entry.detail, DETAIL_MAX, 'توضیح مورد');
    if (!detail.ok) return detail;
    items.push(detail.value ? { label: label.value, detail: detail.value } : { label: label.value });
  }
  return { ok: true, value: items };
}

// branches: [{ when, then }] — a flat condition→action pair. Deliberately NOT
// a node graph yet: the pair shape keeps hand-written algorithms readable now
// and upgrades to real flowchart nodes later without touching stored history.
function cleanBranches(raw) {
  if (!Array.isArray(raw)) return { ok: false, error: 'فهرست شاخه‌ها باید آرایه باشد.' };
  if (raw.length > ITEMS_MAX) return { ok: false, error: `هر بخش حداکثر ${ITEMS_MAX} شاخه می‌تواند داشته باشد.` };
  const branches = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'هر شاخه باید یک شیء باشد.' };
    }
    const when = cleanString(entry.when, BRANCH_MAX, 'شرط شاخه');
    if (!when.ok) return when;
    if (!when.value.trim()) return { ok: false, error: 'شرط شاخه نمی‌تواند خالی باشد.' };
    const then = cleanString(entry.then, BRANCH_MAX, 'اقدام شاخه');
    if (!then.ok) return then;
    if (!then.value.trim()) return { ok: false, error: 'اقدام شاخه نمی‌تواند خالی باشد.' };
    branches.push({ when: when.value, then: then.value });
  }
  return { ok: true, value: branches };
}

// Returns { ok: true, value: canonicalJson } or { ok: false, error }. The
// canonical form is what gets stored; GET /items/:id parses it back.
export function validateContent(content) {
  if (content === undefined || content === null || content === '') return { ok: true, value: '[]' };
  if (!Array.isArray(content)) return { ok: false, error: 'ساختار محتوا باید فهرستی از بخش‌ها باشد.' };
  if (content.length > SECTIONS_MAX) return { ok: false, error: `محتوا حداکثر ${SECTIONS_MAX} بخش می‌تواند داشته باشد.` };

  const sections = [];
  let sawFlowchart = false;
  for (const raw of content) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'هر بخش از محتوا باید یک شیء باشد.' };
    }
    const kind = String(raw.kind || '');
    if (!SECTION_KINDS.includes(kind)) return { ok: false, error: 'نوع بخش محتوا نامعتبر است.' };
    const section = { kind };

    if (raw.title !== undefined && raw.title !== null && raw.title !== '') {
      const title = cleanString(raw.title, SECTION_TITLE_MAX, 'عنوان بخش');
      if (!title.ok) return title;
      section.title = title.value;
    }
    if (kind === 'flowchart') {
      // The graph rides the same immutable version snapshot as every other
      // section; nodes/edges are validated (and canonicalized) by the pure
      // flowchartSchema — R1…R9, cycles forbidden. One chart per item.
      if (sawFlowchart) return { ok: false, error: 'هر مطلب حداکثر یک بخش فلوچارت می‌تواند داشته باشد.' };
      sawFlowchart = true;
      const graph = validateFlowchart(raw);
      if (!graph.ok) return graph;
      section.nodes = graph.value.nodes;
      section.edges = graph.value.edges;
      sections.push(section);
      continue;
    }
    if (raw.text !== undefined && raw.text !== null && raw.text !== '') {
      const text = cleanString(raw.text, SECTION_TEXT_MAX, 'متن بخش');
      if (!text.ok) return text;
      section.text = text.value;
    }
    if (raw.items !== undefined && raw.items !== null) {
      const items = cleanItems(raw.items);
      if (!items.ok) return items;
      if (items.value.length > 0) section.items = items.value;
    }
    if (raw.branches !== undefined && raw.branches !== null) {
      const branches = cleanBranches(raw.branches);
      if (!branches.ok) return branches;
      if (branches.value.length > 0) section.branches = branches.value;
    }

    if (section.text === undefined && section.items === undefined && section.branches === undefined) {
      return { ok: false, error: 'بخش محتوا نمی‌تواند خالی باشد.' };
    }
    sections.push(section);
  }

  const json = JSON.stringify(sections);
  if (json.length > CONTENT_JSON_MAX) return { ok: false, error: 'حجم محتوای ساختاری بیش از حد مجاز است.' };
  return { ok: true, value: json };
}
