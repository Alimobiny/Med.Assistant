import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { smsProviderName } from './provider.js';
import { listOutbox, counts, OUTBOX_DEFAULT_LIMIT, OUTBOX_MAX_LIMIT } from './queries.js';

// «پیامک (بیمار)» — the DORMANT SMS seam's only HTTP surface (owner directive
// 2026-11-09: plumbing only, no provider connected, no messaging feature).
//
// Strictly READ-ONLY and admin-only. There is deliberately NO POST/PUT/DELETE
// here: nothing over HTTP can queue, send, retry or erase a message. The
// internal seam (queries.js queueSms) is called by no feature code yet.
//
//   GET /status  → { provider, enabled, queued, sent, failed, skipped }
//                  provider is what modules/sms/provider.js resolves — today
//                  always 'none', so enabled is always false.
//   GET /outbox  → newest outbox rows (?limit, clamped to 1..100). The full
//                  phone and body are shown: the admin super-role is the only
//                  reader of this surface (owner decision — no masking).

const router = Router();

// The backup.js requireAdmin idiom: authenticate first (401 when signed out),
// then the admin persona only (403 for every other role, doctor included).
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'فقط مدیر مطب به وضعیت و صف پیامک دسترسی دارد.' });
    }
    next();
  });
}

router.get('/status', requireAdmin, (req, res) => {
  const provider = smsProviderName();
  res.json({ provider, enabled: provider !== 'none', ...counts() });
});

router.get('/outbox', requireAdmin, (req, res) => {
  let limit = OUTBOX_DEFAULT_LIMIT;
  const raw = req.query.limit;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    // Junk is a 400 (never silently the default); an oversized ask is clamped.
    if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: 'مقدار limit نامعتبر است.' });
    limit = Math.min(n, OUTBOX_MAX_LIMIT);
  }
  res.json(listOutbox(limit));
});

export default router;
