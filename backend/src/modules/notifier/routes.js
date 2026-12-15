import { Router } from 'express';
import crypto from 'node:crypto';
import { requireAuth } from '../../middleware/auth.js';
import { utcStamp } from '../../utils/stamps.js';
import {
  eventsForUser,
  unseenCountForUser,
  markSeenForUser,
  settingsFor,
  saveSettings,
  pendingDeliverableEvents,
  applyOutcomes,
} from './queries.js';

// Reliable clinical reminders — HTTP surface.
//
// Two very different consumers share this module:
//
//   /api/notifications/*  — the signed-in user (cookie auth): their reminder
//     feed (status of what was toasted / what failed to toast), the
//     seen-marker for that feed, and their own «نزدیک سررسید» lead setting.
//     Contains NO clinical content: kinds, statuses and times only — so the
//     patients-module permission is not needed and nothing leaks to roles
//     that couldn't see the underlying data anyway.
//
//   /api/desktop/*  — the Electron main process (the desktop notification
//     agent). Authenticated by DESKTOP_NOTIFIER_SECRET, a random value the
//     shell generates per boot and passes ONLY to its own backend child via
//     the environment. When the env is unset (plain `node src/server.js`,
//     Docker, tests) the whole /api/desktop router answers 404: the desktop
//     channel does not exist outside the shell. The payloads are ids/kinds
//     only — patient names, diagnoses, medications and result text NEVER
//     enter this channel; the OS-visible wording is composed in the shell.

const router = Router();

// --- user-facing: reminder feed + settings -----------------------------------

function serializeEvent(row) {
  return {
    id: row.id,
    kind: row.kind,
    refTable: row.ref_table,
    refId: row.ref_id,
    status: row.status,
    createdAt: utcStamp(row.created_at),
    deliveredAt: utcStamp(row.delivered_at),
    clickedAt: utcStamp(row.clicked_at),
    seenAt: utcStamp(row.seen_at),
    failedReason: row.failed_reason || '',
  };
}

router.get('/feed', requireAuth, (req, res) => {
  const events = eventsForUser(req.user.id);
  const unseenCount = unseenCountForUser(req.user.id);
  const failedUnseen = events.filter((e) => e.status === 'failed' && !e.seen_at).length;
  const settings = settingsFor(req.user.id);
  res.json({
    unseenCount,
    failedUnseen,
    recent: events.map(serializeEvent),
    settings: { dueSoonMinutes: settings ? settings.due_soon_minutes : null },
  });
});

// «دیدن» is its own state: marking the feed seen says the user LOOKED at the
// reminders — it never touches task/result status, and delivery state
// (delivered/failed) is preserved as-is.
router.post('/seen', requireAuth, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (ids.length > 200 || ids.some((id) => !Number.isInteger(Number(id)))) {
    return res.status(400).json({ error: 'فهرست شناسه‌ها نامعتبر است.' });
  }
  res.json({ seen: markSeenForUser(req.user.id, ids) });
});

const DUE_SOON_MAX = 30 * 24 * 60; // same ceiling as task recurrence

router.get('/settings', requireAuth, (req, res) => {
  const s = settingsFor(req.user.id);
  res.json({ dueSoonMinutes: s ? s.due_soon_minutes : null });
});

router.put('/settings', requireAuth, (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['dueSoonMinutes'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const v = b.dueSoonMinutes;
  if (v === null || v === '') {
    saveSettings(req.user.id, null);
    return res.json({ dueSoonMinutes: null });
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > DUE_SOON_MAX) {
    return res.status(400).json({ error: 'بازهٔ «نزدیک سررسید» باید بین ۱ دقیقه و ۳۰ روز باشد (یا خالی).' });
  }
  saveSettings(req.user.id, n);
  res.json({ dueSoonMinutes: n });
});

// --- desktop agent -----------------------------------------------------------

function requireDesktopSecret(req, res, next) {
  const expected = process.env.DESKTOP_NOTIFIER_SECRET;
  if (!expected) return res.status(404).json({ error: 'یافت نشد.' });
  const got = req.get('x-desktop-secret') || '';
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'یافت نشد.' });
  next();
}

const desktop = Router();
desktop.use(requireDesktopSecret);

// Pending, still-valid events for the shell to toast. Ids/kinds only.
desktop.get('/notifications/pending', (req, res) => {
  res.json({ events: pendingDeliverableEvents() });
});
desktop.post('/notifications/outcome', (req, res) => {
  const outcomes = Array.isArray(req.body?.outcomes) ? req.body.outcomes : [];
  if (outcomes.length > 200) return res.status(400).json({ error: 'گزارش‌ها بیش از حد زیاد است.' });
  const clean = [];
  for (const o of outcomes) {
    const id = Number(o?.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'شناسهٔ رویداد نامعتبر است.' });
    if (!['delivered', 'failed', 'clicked'].includes(o.status)) {
      return res.status(400).json({ error: 'وضعیت تحویل نامعتبر است.' });
    }
    clean.push({ id, status: o.status, reason: o.reason });
  }
  res.json({ applied: applyOutcomes(clean) });
});

export default router;

// The desktop-agent router, mounted at /api/desktop by app.js — the shell
// polls /api/desktop/notifications/pending and reports outcomes to
// /api/desktop/notifications/outcome (CSSF-exempted: no cookies involved).
export { desktop as desktopRouter };
