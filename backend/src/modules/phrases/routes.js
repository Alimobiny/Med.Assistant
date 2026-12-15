import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { isoToJalaliDisplay } from '../../utils/jalaali.js';
import { getPhrase, listPhrases, insertPhrase, updatePhrase, deletePhrase } from './queries.js';

const router = Router();

// «عبارات پرکاربرد» — the logged-in user's personal quick phrases for clinical
// text fields (chief complaint, exam findings, assessment…). Same contract as
// the desk and the knowledge library: this is not clinic data, there is no
// patient information here and no module-permission gating — requireAuth is the
// only guard, and EVERY query is scoped to req.user.id so one user can never
// see, change or delete another user's rows (a foreign id answers 404, not 403,
// so ids are not enumerable through error codes). Nothing is written to the
// shared activity log — personal snippet text has no business in the clinic-
// wide audit trail.

const TITLE_MAX = 120;
const BODY_MAX = 2000;
// Strict bodies: anything outside these keys is refused, never silently
// dropped (the followup-plans/encounters house rule).
const FIELDS = ['title', 'body'];

// 'YYYY-MM-DD HH:MM:SS' → { at, date (Jalali), time } — the same timestamp
// shape the desk router exposes.
function stamp(s) {
  if (!s) return null;
  return { at: s, date: isoToJalaliDisplay(String(s).slice(0, 10)), time: String(s).slice(11, 16) };
}

function shapePhrase(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body || '',
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
  };
}

// Shared validation for create (title required) and edit (title required once
// present — a phrase is always title-first). Returns { error } or { title, body }.
function parsePhraseFields(b, current) {
  const title = b.title !== undefined || !current ? String(b.title || '').trim() : current.title;
  if (!title) return { error: 'عنوان عبارت الزامی است.' };
  if (title.length > TITLE_MAX) return { error: 'عنوان عبارت طولانی است.' };
  const rawBody = b.body !== undefined ? (b.body === null ? '' : String(b.body)) : current ? current.body : '';
  if (rawBody.length > BODY_MAX) return { error: 'متن عبارت طولانی است.' };
  return { title, body: rawBody };
}

router.get('/', requireAuth, (req, res) => {
  res.json(listPhrases(req.user.id).map(shapePhrase));
});

router.post('/', requireAuth, (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const parsed = parsePhraseFields(b, null);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const info = insertPhrase(req.user.id, parsed.title, parsed.body);
  res.status(201).json(shapePhrase(getPhrase(info.lastInsertRowid, req.user.id)));
});

// Partial update: only title/body are editable; a missing field keeps its
// current value (same semantics as the desk task PUT).
router.put('/:id', requireAuth, (req, res) => {
  const row = getPhrase(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'عبارت مورد نظر یافت نشد.' });
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !FIELDS.includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });

  const parsed = parsePhraseFields(b, row);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  updatePhrase(row.id, parsed.title, parsed.body);
  res.json(shapePhrase(getPhrase(row.id, req.user.id)));
});

router.delete('/:id', requireAuth, (req, res) => {
  const row = getPhrase(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'عبارت مورد نظر یافت نشد.' });
  deletePhrase(row.id);
  res.json({ ok: true });
});

export default router;
