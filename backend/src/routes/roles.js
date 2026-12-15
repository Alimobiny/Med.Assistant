import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { getRoles, createRole, renameRole, deleteRole, permissionsFor } from '../permissions.js';
import { logActivity } from '../utils/activity.js';
import { recordGrantEvent } from '../utils/grantAudit.js';

const router = Router();

function withCounts() {
  return getRoles().map((r) => ({
    ...r,
    userCount: db.prepare('SELECT COUNT(*) AS n FROM users WHERE role = ?').get(r.key).n,
  }));
}

router.get('/', requireModule('users', 'view'), (req, res) => {
  res.json(withCounts());
});

router.post('/', requireModule('users', 'full'), (req, res) => {
  try {
    let role;
    tx(() => {
      role = createRole(req.body?.label);
      // S05 (Path C): new custom roles start deny-by-default (dashboard only) —
      // every capability they ever receive arrives through the audited
      // permission_set path, so the creation itself closes the ledger chain.
      recordGrantEvent({
        eventType: 'role_created',
        actorId: req.user?.id,
        subjectRole: role.key,
        afterAccess: 'dashboard:full',
        reason: String(req.body?.reason ?? '').trim(),
      });
    });
    logActivity(req, `نقش/پروفایل دسترسی «${role.label}» را ایجاد کرد`, 'admin_panel_settings');
    res.status(201).json({ roles: withCounts(), role });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/:key', requireModule('users', 'full'), (req, res) => {
  try {
    const role = renameRole(req.params.key, req.body?.label);
    logActivity(req, `نام نقش را به «${role.label}» تغییر داد`, 'edit');
    res.json({ roles: withCounts(), role });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/:key', requireModule('users', 'full'), (req, res) => {
  try {
    // S05 (Path C): deleting a role destroys its permission matrix — the only
    // place that config existed. Snapshot it BEFORE the delete, then carry it
    // in both audit trails (activity text + the structured role_deleted row),
    // so "what did this role have?" stays answerable forever.
    const snapshot = permissionsFor(req.params.key);
    const nonNone = Object.entries(snapshot).filter(([, v]) => v !== 'none').map(([m, v]) => `${m}:${v}`);
    const snapshotText = nonNone.join('، ') || 'بدون دسترسی';
    const reason = String(req.body?.reason ?? '').trim().slice(0, 500) || `ماتریس حذف‌شده: ${snapshotText}`;
    tx(() => {
      deleteRole(req.params.key);
      recordGrantEvent({
        eventType: 'role_deleted',
        actorId: req.user?.id,
        subjectRole: req.params.key,
        beforeAccess: snapshotText,
        afterAccess: null,
        reason,
      });
    });
    logActivity(req, `نقش/پروفایل دسترسی «${req.params.key}» را حذف کرد (دسترسی‌ها: ${snapshotText})`, 'delete');
    res.json({ roles: withCounts() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
