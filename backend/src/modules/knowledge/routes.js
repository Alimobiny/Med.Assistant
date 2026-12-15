import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { isoToJalaliDisplay, toEnDigits } from '../../utils/jalaali.js';
import { validateContent } from './contentSchema.js';
import {
  findItemRow, sourcesForVersion, listItems, listOwnSourceIds, createItem, itemRow,
  getVersionRow, saveItemVersion, restoreVersion,
  itemPinRow, setItemPinned, itemIdRef, archiveItem, unarchiveItem, deleteItem,
  listVersionRows, searchSources, listSources, sourceIdRef, countSourceRefs, deleteSource,
  insertSource, sourceRow, updateSource,
} from './queries.js';

const router = Router();

// «کتابخانهٔ دانش» — the logged-in user's clinical knowledge library:
// notes, diagnostic charts, checklists, algorithms and flowcharts, each citing
// scholarly sources. Same contract as the Phase-1 desk: this is not clinic
// data, there is no patient information here and no module-permission gating —
// requireAuth is the only guard. Items carry a scope since migration 040:
//
//   * scope='personal' (the default, the library's whole history until 040):
//     strictly owner-scoped — a foreign id answers 404, not 403, so ids are
//     not enumerable through error codes.
//   * scope='clinic' (the shared clinic library): readable by ANY
//     authenticated knowledge user; every mutation (edit/version/restore/
//     pin/archive/delete) stays with the item's creator or the admin role.
//     Existence is public to knowledge users, so a forbidden write answers
//     403 (honest) rather than 404.
//
// Nothing from this library is written to the shared activity log either.
//
// Items are versioned immutably exactly like desk templates: knowledge_items
// carries ownership/status and which version is current, the content lives in
// knowledge_item_versions and editing NEVER overwrites — each save writes the
// next full-snapshot version and bumps the pointer, so history is always
// retrievable and restorable (a restore is itself just a new version).

const TYPES = ['note', 'chart', 'checklist', 'algorithm', 'flowchart'];
const SCOPES = ['personal', 'clinic'];
const TITLE_MAX = 300;
const BODY_MAX = 20000;
const CATEGORY_MAX = 120;
const CHANGE_NOTE_MAX = 500;
const SNIPPET_MAX = 200;

// 'YYYY-MM-DD HH:MM:SS' → { at, date (Jalali), time } — the same timestamp
// shape the desk and messages routers expose.
function stamp(s) {
  if (!s) return null;
  return { at: s, date: isoToJalaliDisplay(String(s).slice(0, 10)), time: String(s).slice(11, 16) };
}

// Tags travel as an array over the API and as a comma-joined string in the DB
// (SQLite has no native array column).
function tagsToCsv(tags) {
  if (!Array.isArray(tags)) return '';
  return tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20).join(',');
}

function csvToTags(csv) {
  return String(csv || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

// Optional calendar date: '' / null / undefined → null; otherwise it must be a
// real ISO yyyy-mm-dd date (2026-02-31 is rejected, not silently rolled).
function parseIsoDate(value, label) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: `${label} باید به قالب YYYY-MM-DD باشد.` };
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: `${label} معتبر نیست.` };
  }
  return { ok: true, value: s };
}

function parseType(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: 'note' };
  const s = String(value);
  if (!TYPES.includes(s)) return { ok: false, error: 'نوع مطلب نامعتبر است.' };
  return { ok: true, value: s };
}

// Item coverage: 'personal' (default — only the owner) or 'clinic' (the
// shared clinic library, readable by all authenticated knowledge users).
function parseScope(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: 'personal' };
  const s = String(value);
  if (!SCOPES.includes(s)) return { ok: false, error: 'سطح اشتراک مطلب نامعتبر است.' };
  return { ok: true, value: s };
}

// The clinic-item write rule: every mutation on a clinic item stays with its
// creator or the admin role. Personal items are only ever visible to their
// owner, so a visible personal row is by definition editable by its viewer.
function canEditItem(item, user) {
  if (item.scope !== 'clinic') return true;
  return item.user_id === user.id || user.role === 'admin';
}

function parseCategory(value) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (s.length > CATEGORY_MAX) return { ok: false, error: 'دستهٔ مطلب طولانی است.' };
  return { ok: true, value: s };
}

// Short plain-text preview of the free-text body for list cards.
function snippetOf(body) {
  const s = String(body || '').replace(/\s+/g, ' ').trim();
  return s.length > SNIPPET_MAX ? `${s.slice(0, SNIPPET_MAX)}…` : s;
}

function shapeItem(row, { withBody = true } = {}, viewer = null) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    category: row.category || '',
    scope: row.scope || 'personal',
    editableByMe: viewer ? canEditItem(row, viewer) : undefined,
    body: withBody ? row.body || '' : undefined,
    content: withBody ? JSON.parse(row.content || '[]') : undefined,
    snippet: withBody ? undefined : snippetOf(row.body),
    tags: csvToTags(row.tags),
    pinned: !!row.pinned,
    archived: !!row.archived,
    archivedAt: stamp(row.archived_at),
    currentVersion: row.current_version,
    lastReviewedAt: row.last_reviewed_at || null,
    lastReviewedAtDisplay: row.last_reviewed_at ? isoToJalaliDisplay(row.last_reviewed_at) : null,
    versionCreatedAt: stamp(row.version_created_at),
    updatedAt: stamp(row.updated_at),
  };
}

// Citation rows flow to the client through the same shapeSource the /sources
// endpoints use — NOT raw DB rows. Before 2026-11-08 GET /items/:id (and the
// POST/PUT/pin/archive/unarchive/restore echoes through findItem, plus the
// version snapshot below) returned snake_case rows verbatim, so the detail
// view showed titles only: authorOrg and the other shapeSource fields existed
// in the DB but were dropped on this surface (they render fine on /sources).
function shapedSources(versionRowId) {
  return sourcesForVersion(versionRowId).map(shapeSource);
}

function findItem(id, viewer) {
  const row = findItemRow(id, viewer.id);
  if (!row) return null;
  const item = shapeItem(row, {}, viewer);
  item.sources = shapedSources(row.version_row_id);
  return item;
}

router.get('/items', requireAuth, (req, res) => {
  const rows = listItems(req.query, req.user.id);
  res.json(
    rows.map((r) => {
      const card = shapeItem(r, { withBody: false }, req.user);
      const sources = sourcesForVersion(r.version_row_id);
      card.sourcesCount = sources.length;
      card.hasSource = sources.length > 0;
      return card;
    })
  );
});

// A citation list posted with an item: an array of the caller's own source
// ids. Duplicates collapse, foreign ids reject the whole write (the list is
// one field — either all of it is valid or none of it lands).
const SOURCE_IDS_MAX = 50;

function parseSourceIds(value, userId) {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (!Array.isArray(value)) return { ok: false, error: 'فهرست منابع باید آرایه باشد.' };
  if (value.length > SOURCE_IDS_MAX) return { ok: false, error: `هر مطلب حداکثر ${SOURCE_IDS_MAX} منبع می‌تواند داشته باشد.` };
  const mine = new Set(listOwnSourceIds(userId).map((r) => r.id));
  const ids = [];
  for (const raw of value) {
    const id = Number(raw);
    if (!Number.isInteger(id) || !mine.has(id)) return { ok: false, error: 'منبع نامعتبر است.' };
    if (!ids.includes(id)) ids.push(id);
  }
  return { ok: true, value: ids };
}

router.post('/items', requireAuth, (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.status(400).json({ error: 'عنوان مطلب الزامی است.' });
  if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان مطلب طولانی است.' });
  const type = parseType(b.type);
  if (!type.ok) return res.status(400).json({ error: type.error });
  const scope = parseScope(b.scope);
  if (!scope.ok) return res.status(400).json({ error: scope.error });
  const category = parseCategory(b.category);
  if (!category.ok) return res.status(400).json({ error: category.error });
  const body = b.body === undefined || b.body === null ? '' : String(b.body);
  if (body.length > BODY_MAX) return res.status(400).json({ error: 'متن مطلب طولانی است.' });
  const content = validateContent(b.content);
  if (!content.ok) return res.status(400).json({ error: content.error });
  const reviewed = parseIsoDate(b.lastReviewedAt, 'تاریخ آخرین بازبینی');
  if (!reviewed.ok) return res.status(400).json({ error: reviewed.error });
  const changeNote = b.changeNote === undefined || b.changeNote === null ? '' : String(b.changeNote);
  if (changeNote.length > CHANGE_NOTE_MAX) return res.status(400).json({ error: 'یادداشت تغییر طولانی است.' });
  const sourceIds = parseSourceIds(b.sourceIds, req.user.id);
  if (!sourceIds.ok) return res.status(400).json({ error: sourceIds.error });

  const itemId = createItem(
    req.user.id,
    {
      title,
      type: type.value,
      scope: scope.value,
      category: category.value,
      body,
      content: content.value,
      tags: tagsToCsv(b.tags),
      lastReviewedAt: reviewed.value,
      changeNote,
    },
    sourceIds.value
  );
  const created = findItem(itemId, req.user);
  res.status(201).json(created);
});

router.get('/items/:id', requireAuth, (req, res) => {
  const item = findItem(req.params.id, req.user);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  res.json(item);
});

// Editing NEVER overwrites: the new content is written as the next immutable
// version and current_version is bumped, so every prior version stays
// retrievable. Missing fields carry over from the current version (a version is
// always a full snapshot).
router.put('/items/:id', requireAuth, (req, res) => {
  const item = itemRow(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  // Clinic items are readable by everyone but writable only by their creator
  // or an admin — existence is no secret here, so the honest answer is 403.
  if (!canEditItem(item, req.user)) {
    return res.status(403).json({ error: 'ویرایش مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  const b = req.body || {};
  const current = getVersionRow(item.id, item.current_version);

  const title = b.title !== undefined ? String(b.title || '').trim() : current.title;
  if (!title) return res.status(400).json({ error: 'عنوان مطلب الزامی است.' });
  if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان مطلب طولانی است.' });
  const type = b.type !== undefined ? parseType(b.type) : { ok: true, value: current.type };
  if (!type.ok) return res.status(400).json({ error: type.error });
  const category = b.category !== undefined ? parseCategory(b.category) : { ok: true, value: current.category };
  if (!category.ok) return res.status(400).json({ error: category.error });
  const body = b.body !== undefined ? (b.body === null ? '' : String(b.body)) : current.body;
  if (body.length > BODY_MAX) return res.status(400).json({ error: 'متن مطلب طولانی است.' });
  const content =
    b.content !== undefined ? validateContent(b.content) : { ok: true, value: current.content };
  if (!content.ok) return res.status(400).json({ error: content.error });
  const reviewed =
    b.lastReviewedAt !== undefined ? parseIsoDate(b.lastReviewedAt, 'تاریخ آخرین بازبینی') : { ok: true, value: current.last_reviewed_at };
  if (!reviewed.ok) return res.status(400).json({ error: reviewed.error });
  const changeNote = b.changeNote === undefined || b.changeNote === null ? '' : String(b.changeNote);
  if (changeNote.length > CHANGE_NOTE_MAX) return res.status(400).json({ error: 'یادداشت تغییر طولانی است.' });
  const sourceIds = parseSourceIds(b.sourceIds, req.user.id);
  if (!sourceIds.ok) return res.status(400).json({ error: sourceIds.error });

  saveItemVersion(
    item,
    current,
    {
      title,
      type: type.value,
      category: category.value,
      body,
      content: content.value,
      tags: b.tags !== undefined ? tagsToCsv(b.tags) : current.tags,
      lastReviewedAt: reviewed.value,
      changeNote,
      createdBy: req.user.id,
    },
    sourceIds.value
  );
  const updated = findItem(item.id, req.user);
  res.json(updated);
});

// Toggle. On a clinic item a pin reorders the list for every viewer, so it is
// gated to creator-or-admin like every other mutation.
router.post('/items/:id/pin', requireAuth, (req, res) => {
  const item = itemPinRow(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  if (!canEditItem(item, req.user)) {
    return res.status(403).json({ error: 'تغییر مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  setItemPinned(item.id, item.pinned ? 0 : 1);
  const fresh = findItem(item.id, req.user);
  res.json(fresh);
});

router.post('/items/:id/archive', requireAuth, (req, res) => {
  const item = itemIdRef(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  if (!canEditItem(item, req.user)) {
    return res.status(403).json({ error: 'آرشیو مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  archiveItem(item.id);
  const fresh = findItem(item.id, req.user);
  res.json(fresh);
});

router.post('/items/:id/unarchive', requireAuth, (req, res) => {
  const item = itemIdRef(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  if (!canEditItem(item, req.user)) {
    return res.status(403).json({ error: 'خروج از آرشیو مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  unarchiveItem(item.id);
  const fresh = findItem(item.id, req.user);
  res.json(fresh);
});

router.delete('/items/:id', requireAuth, (req, res) => {
  const item = itemIdRef(req.params.id, req.user.id);
  if (!item) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  if (!canEditItem(item, req.user)) {
    return res.status(403).json({ error: 'حذف مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  deleteItem(item.id);
  res.json({ ok: true });
});

// --- sources -------------------------------------------------------------------
//
// A small personal reference library: books, articles, guidelines, websites…
// Sources are standalone rows so one registration can be cited by many items;
// the per-version citation snapshot lives in knowledge_version_sources.

const SOURCE_KINDS = ['book', 'article', 'journal', 'guideline', 'website', 'other'];
const SOURCE_TITLE_MAX = 300;
const SOURCE_FIELD_MAX = {
  author_org: 300,
  link: 2000,
  publisher: 200,
  edition: 100,
  page: 100,
  identifier: 200,
  notes: 2000,
};

function parseSourceKind(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: 'other' };
  const s = String(value);
  if (!SOURCE_KINDS.includes(s)) return { ok: false, error: 'نوع منبع نامعتبر است.' };
  return { ok: true, value: s };
}

// Stored links must be http(s) — a personal library is clicked through, so
// javascript:/data: schemes have no business in the field. Pure syntax check
// only: the server never requests the address, it just stores it for the
// reader; the scheme is pinned and whitespace/control chars are refused.
function parseLink(value) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > SOURCE_FIELD_MAX.link) return { ok: false, error: 'نشانی منبع طولانی است.' };
  if (!/^https?:\/\/[^\s]+$/i.test(s) || /[\u0000-\u001f\u007f]/.test(s)) {
    return { ok: false, error: 'نشانی منبع باید یک نشانی http یا https معتبر باشد.' };
  }
  return { ok: true, value: s };
}

function parseYear(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const s = toEnDigits(String(value).trim());
  if (!/^\d{4}$/.test(s)) return { ok: false, error: 'سال منبع باید یک عدد چهاررقمی باشد.' };
  return { ok: true, value: s };
}

// Optional capped text field: absent → keep (or default ''), present → string.
function optionalText(value, field, fallback = '') {
  if (value === undefined || value === null) return { ok: true, value: fallback };
  const s = String(value);
  if (s.length > SOURCE_FIELD_MAX[field]) return { ok: false, error: 'اطلاعات منبع طولانی است.' };
  return { ok: true, value: s };
}

function shapeSource(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    authorOrg: row.author_org || '',
    year: row.year || null,
    link: row.link || '',
    publisher: row.publisher || '',
    edition: row.edition || '',
    page: row.page || '',
    identifier: row.identifier || '',
    notes: row.notes || '',
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
  };
}

router.get('/sources', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q) {
    const rows = searchSources(q, req.user.id);
    return res.json(rows.map(shapeSource));
  }
  const rows = listSources(req.user.id);
  res.json(rows.map(shapeSource));
});

// Validate a full or partial source payload against `current` (null on
// create). Returns { ok, values } with the merged DB-shaped fields.
function mergeSourceFields(b, current) {
  const merged = {
    kind: current?.kind || 'other',
    title: current?.title,
    author_org: current?.author_org || '',
    year: current?.year ?? null,
    link: current?.link || '',
    publisher: current?.publisher || '',
    edition: current?.edition || '',
    page: current?.page || '',
    identifier: current?.identifier || '',
    notes: current?.notes || '',
  };
  if (b.kind !== undefined) {
    const kind = parseSourceKind(b.kind);
    if (!kind.ok) return kind;
    merged.kind = kind.value;
  }
  if (b.title !== undefined) {
    const title = String(b.title || '').trim();
    if (!title) return { ok: false, error: 'عنوان منبع الزامی است.' };
    if (title.length > SOURCE_TITLE_MAX) return { ok: false, error: 'عنوان منبع طولانی است.' };
    merged.title = title;
  } else if (!merged.title) {
    return { ok: false, error: 'عنوان منبع الزامی است.' };
  }
  if (b.year !== undefined) {
    const year = parseYear(b.year);
    if (!year.ok) return year;
    merged.year = year.value;
  }
  if (b.link !== undefined) {
    const link = parseLink(b.link);
    if (!link.ok) return link;
    merged.link = link.value;
  }
  // The API body speaks camelCase (authorOrg, …) while the DB columns are
  // snake_case — map explicitly so no field is silently dropped.
  const optionalFields = [
    ['authorOrg', 'author_org'],
    ['publisher', 'publisher'],
    ['edition', 'edition'],
    ['page', 'page'],
    ['identifier', 'identifier'],
    ['notes', 'notes'],
  ];
  for (const [bodyKey, field] of optionalFields) {
    if (b[bodyKey] === undefined) continue;
    const val = optionalText(b[bodyKey], field);
    if (!val.ok) return val;
    merged[field] = val.value;
  }
  return { ok: true, values: merged };
}

router.delete('/sources/:id', requireAuth, (req, res) => {
  const row = sourceIdRef(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'منبع مورد نظر یافت نشد.' });
  const refs = countSourceRefs(row.id, req.user.id);
  if (refs > 0) {
    return res.status(409).json({ error: `این منبع در ${refs} نسخهٔ مطلب ارجاع شده است؛ ابتدا ارجاع‌ها را بردارید.`, references: refs });
  }
  deleteSource(row.id);
  res.json({ ok: true });
});

// --- versions & restore --------------------------------------------------------

function shapeVersion(v) {
  return {
    version: v.version,
    title: v.title,
    type: v.type,
    category: v.category || '',
    body: v.body || '',
    content: JSON.parse(v.content || '[]'),
    tags: csvToTags(v.tags),
    lastReviewedAt: v.last_reviewed_at || null,
    lastReviewedAtDisplay: v.last_reviewed_at ? isoToJalaliDisplay(v.last_reviewed_at) : null,
    changeNote: v.change_note || '',
    createdBy: v.created_by,
    createdAt: stamp(v.created_at),
  };
}

router.get('/items/:id/versions', requireAuth, (req, res) => {
  const row = findItemRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  const rows = listVersionRows(row.id);
  const history = rows.map((v) => ({ ...shapeVersion(v), isCurrent: v.version === row.current_version }));
  res.json(history);
});

// One version with its own citation snapshot — what this item looked like at
// that point in time, sources included.
router.get('/items/:id/versions/:version', requireAuth, (req, res) => {
  const row = findItemRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  const old = getVersionRow(row.id, req.params.version);
  if (!old) return res.status(404).json({ error: 'نسخه مورد نظر یافت نشد.' });
  const snapshot = { ...shapeVersion(old), isCurrent: old.version === row.current_version };
  snapshot.sources = shapedSources(old.id);
  res.json(snapshot);
});

router.post('/items/:id/versions/:version/restore', requireAuth, (req, res) => {
  const row = findItemRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'مطلب مورد نظر یافت نشد.' });
  if (!canEditItem(row, req.user)) {
    return res.status(403).json({ error: 'بازگردانی نسخه در مطالب مشترک مطب فقط برای سازندهٔ مطلب یا مدیر ممکن است.' });
  }
  const old = getVersionRow(row.id, req.params.version);
  if (!old) return res.status(404).json({ error: 'نسخه مورد نظر یافت نشد.' });
  if (old.version === row.current_version) {
    return res.status(400).json({ error: 'این نسخه همین الان نسخهٔ فعلی است.' });
  }
  const current = getVersionRow(row.id, row.current_version);

  restoreVersion(row, old, current.id, req.user.id);
  const fresh = findItem(row.id, req.user);
  res.json(fresh);
});

router.post('/sources', requireAuth, (req, res) => {
  const b = req.body || {};
  const merged = mergeSourceFields(b, null);
  if (!merged.ok) return res.status(400).json({ error: merged.error });
  const v = merged.values;
  const info = insertSource(req.user.id, v);
  const row = sourceRow(info.lastInsertRowid, req.user.id);
  const created = shapeSource(row);
  res.status(201).json(created);
});

// Partial update: only the fields present in the body change.
router.put('/sources/:id', requireAuth, (req, res) => {
  const row = sourceRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'منبع مورد نظر یافت نشد.' });
  const merged = mergeSourceFields(req.body || {}, row);
  if (!merged.ok) return res.status(400).json({ error: merged.error });
  const v = merged.values;
  updateSource(row.id, v);
  const fresh = sourceRow(row.id, req.user.id);
  const updated = shapeSource(fresh);
  res.json(updated);
});

export default router;
