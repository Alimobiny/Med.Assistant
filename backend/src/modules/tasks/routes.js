import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import {
  getTask, listTasks, insertTask, updateTask, reopenTask, completeTask, deleteTask,
  templateRow, listTemplates, createTemplate, templateFullRow, templateVersionRow,
  saveTemplateVersion, templateIdRef, listTemplateVersions, templatePinRow, setTemplatePinned, deleteTemplate,
} from './queries.js';

const router = Router();

// «میز کار» — the logged-in user's PERSONAL workspace: a to-do list and a
// library of reusable text templates. This is not clinic data: there is no
// patient information here and no module-permission gating — requireAuth is the
// only guard, and EVERY query is scoped to req.user.id so one user can never
// see, change or delete another user's rows (a foreign id answers 404, not 403,
// so ids are not enumerable through error codes). Nothing from this workspace
// is written to the shared activity log either — personal notes and template
// text have no business in the clinic-wide audit trail.

const PRIORITIES = ['low', 'normal', 'high'];
const TITLE_MAX = 300;
const NOTES_MAX = 4000;
const BODY_MAX = 20000;

// 'YYYY-MM-DD HH:MM:SS' → { at, date (Jalali), time } — the same timestamp
// shape the messages router exposes.
function stamp(s) {
  if (!s) return null;
  return { at: s, date: isoToJalaliDisplay(String(s).slice(0, 10)), time: String(s).slice(11, 16) };
}

// Optional due date: '' / null / undefined → null; otherwise it must be a real
// ISO yyyy-mm-dd calendar date (2026-02-31 is rejected, not silently rolled).
function parseDueDate(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: 'قالب تاریخ موعد باید YYYY-MM-DD باشد.' };
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: 'تاریخ موعد معتبر نیست.' };
  }
  return { ok: true, value: s };
}

// --- tasks -------------------------------------------------------------------

function shapeTask(row) {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes || '',
    priority: row.priority,
    done: !!row.done,
    // Raw ISO rides along so the Jalali DateField can re-edit it; the display
    // string is pre-formatted server-side like every other list endpoint.
    dueDate: row.due_date || null,
    dueDateDisplay: row.due_date ? isoToJalaliDisplay(row.due_date) : null,
    completedAt: stamp(row.completed_at),
    createdAt: stamp(row.created_at),
  };
}

router.get('/tasks', requireAuth, (req, res) => {
  const status = ['open', 'done', 'all'].includes(req.query.status) ? req.query.status : 'open';
  const rows = listTasks(status, req.user.id);
  res.json(rows.map(shapeTask));
});

router.post('/tasks', requireAuth, (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.status(400).json({ error: 'عنوان کار الزامی است.' });
  if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان کار طولانی است.' });
  const due = parseDueDate(b.dueDate);
  if (!due.ok) return res.status(400).json({ error: due.error });
  const notes = b.notes === undefined || b.notes === null ? '' : String(b.notes);
  if (notes.length > NOTES_MAX) return res.status(400).json({ error: 'یادداشت کار طولانی است.' });
  const priority = b.priority === undefined || b.priority === null || b.priority === '' ? 'normal' : String(b.priority);
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ error: 'اولویت نامعتبر است.' });

  const info = insertTask(req.user.id, title, notes, due.value, priority);
  res.status(201).json(shapeTask(getTask(info.lastInsertRowid, req.user.id)));
});

// Partial update: only the fields present in the body change; everything else
// keeps its current value (same semantics as the patients PUT).
router.put('/tasks/:id', requireAuth, (req, res) => {
  const row = getTask(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'کار مورد نظر یافت نشد.' });
  const b = req.body || {};

  let title = row.title;
  if (b.title !== undefined) {
    title = String(b.title || '').trim();
    if (!title) return res.status(400).json({ error: 'عنوان کار الزامی است.' });
    if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان کار طولانی است.' });
  }
  let notes = row.notes || '';
  if (b.notes !== undefined) {
    notes = b.notes === null ? '' : String(b.notes);
    if (notes.length > NOTES_MAX) return res.status(400).json({ error: 'یادداشت کار طولانی است.' });
  }
  let dueDate = row.due_date;
  if (b.dueDate !== undefined) {
    const due = parseDueDate(b.dueDate);
    if (!due.ok) return res.status(400).json({ error: due.error });
    dueDate = due.value;
  }
  let priority = row.priority;
  if (b.priority !== undefined) {
    priority = String(b.priority);
    if (!PRIORITIES.includes(priority)) return res.status(400).json({ error: 'اولویت نامعتبر است.' });
  }

  updateTask(row.id, title, notes, dueDate, priority);
  res.json(shapeTask(getTask(row.id, req.user.id)));
});

router.post('/tasks/:id/complete', requireAuth, (req, res) => {
  const row = getTask(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'کار مورد نظر یافت نشد.' });
  if (row.done) {
    reopenTask(row.id);
  } else {
    completeTask(row.id);
  }
  res.json(shapeTask(getTask(row.id, req.user.id)));
});

router.delete('/tasks/:id', requireAuth, (req, res) => {
  const row = getTask(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'کار مورد نظر یافت نشد.' });
  deleteTask(row.id);
  res.json({ ok: true });
});

// --- templates ---------------------------------------------------------------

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

function shapeVersion(v) {
  return {
    id: v.id,
    version: v.version,
    title: v.title,
    body: v.body || '',
    tags: csvToTags(v.tags),
    createdAt: stamp(v.created_at),
  };
}

function shapeTemplate(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body || '',
    tags: csvToTags(row.tags),
    pinned: !!row.pinned,
    currentVersion: row.current_version,
    versionCreatedAt: stamp(row.version_created_at),
    updatedAt: stamp(row.updated_at),
  };
}

function getTemplate(id, userId) {
  const row = templateRow(id, userId);
  return row ? shapeTemplate(row) : null;
}

router.get('/templates', requireAuth, (req, res) => {
  const rows = listTemplates(req.user.id);
  res.json(rows.map(shapeTemplate));
});

router.post('/templates', requireAuth, (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.status(400).json({ error: 'عنوان قالب الزامی است.' });
  if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان قالب طولانی است.' });
  const body = b.body === undefined || b.body === null ? '' : String(b.body);
  if (body.length > BODY_MAX) return res.status(400).json({ error: 'متن قالب طولانی است.' });

  const templateId = createTemplate(req.user.id, title, body, tagsToCsv(b.tags));
  res.status(201).json(getTemplate(templateId, req.user.id));
});

// Editing NEVER overwrites: the new content is written as the next immutable
// version and current_version is bumped, so every prior version stays
// retrievable. Missing fields carry over from the current version (a version is
// always a full snapshot). `pinned` may also be set in the same call.
router.put('/templates/:id', requireAuth, (req, res) => {
  const tpl = templateFullRow(req.params.id, req.user.id);
  if (!tpl) return res.status(404).json({ error: 'قالب مورد نظر یافت نشد.' });
  const b = req.body || {};
  const current = templateVersionRow(tpl.id, tpl.current_version);

  const title = b.title !== undefined ? String(b.title || '').trim() : current.title;
  if (!title) return res.status(400).json({ error: 'عنوان قالب الزامی است.' });
  if (title.length > TITLE_MAX) return res.status(400).json({ error: 'عنوان قالب طولانی است.' });
  const body = b.body !== undefined ? (b.body === null ? '' : String(b.body)) : current.body;
  if (body.length > BODY_MAX) return res.status(400).json({ error: 'متن قالب طولانی است.' });
  const tags = b.tags !== undefined ? tagsToCsv(b.tags) : current.tags;
  const pinned = b.pinned !== undefined ? (b.pinned ? 1 : 0) : tpl.pinned;

  saveTemplateVersion(tpl.id, tpl.current_version + 1, { title, body, tags, pinned });
  res.json(getTemplate(tpl.id, req.user.id));
});

router.get('/templates/:id/versions', requireAuth, (req, res) => {
  const tpl = templateIdRef(req.params.id, req.user.id);
  if (!tpl) return res.status(404).json({ error: 'قالب مورد نظر یافت نشد.' });
  const rows = listTemplateVersions(tpl.id);
  res.json(rows.map(shapeVersion));
});

router.post('/templates/:id/pin', requireAuth, (req, res) => {
  const tpl = templatePinRow(req.params.id, req.user.id);
  if (!tpl) return res.status(404).json({ error: 'قالب مورد نظر یافت نشد.' });
  setTemplatePinned(tpl.id, tpl.pinned ? 0 : 1);
  res.json(getTemplate(tpl.id, req.user.id));
});

router.delete('/templates/:id', requireAuth, (req, res) => {
  const tpl = templateIdRef(req.params.id, req.user.id);
  if (!tpl) return res.status(404).json({ error: 'قالب مورد نظر یافت نشد.' });
  deleteTemplate(tpl.id);
  res.json({ ok: true });
});

export default router;
