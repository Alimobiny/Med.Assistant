import { Router } from 'express';
import { requireModule, requireAuth } from '../middleware/auth.js';
import { MODULES, getRoles, getRoleLabels, roleLabel, roleExists, allPermissions, permissionsFor, setPermission } from '../permissions.js';
import { tx, clinicalGrantWarningDetails } from '../db/index.js';
import { logActivity } from '../utils/activity.js';
import { recordGrantEvent } from '../utils/grantAudit.js';

const router = Router();

// S04 (Path C): the two clinical capabilities are exceptional — physician
// decisions and break-glass. Granting, changing or revoking them is the clinic
// owner's call and is executed by the admin persona ONLY; every other
// users:full holder keeps full control of the ordinary modules. Without this,
// any users:full holder (e.g. of a custom role) could grant itself
// clinical_override and immediately exercise break-glass (proven in the S04
// audit, run/C evidence S1).
const CLINICAL_MODULES = ['clinical', 'clinical_override'];
// تصمیم مالک ۲۰۲۶-۱۱-۰۶ — دورهٔ ارزیابی محصول («امنیت فعلاً اولویت نیست»):
// the admin role may now open its OWN access to the three capability modules
// (clinical / clinical_override / assistant) through this same governed flow —
// admin persona only, reason mandatory, every change ledgered in
// grant_audit_events (migration 031) and reversible (PUT back to 'none').
// The 10 regular modules stay fixed for admin: it already holds 'full' on all
// of them and they remain the clinic's recovery floor.
const ADMIN_OPENABLE_MODULES = ['clinical', 'clinical_override', 'assistant'];
const REASON_MAX = 500;

router.get('/', requireModule('users', 'view'), (req, res) => {
  const roles = getRoles();
  res.json({
    modules: MODULES,
    roles: roles.map((r) => r.key),
    roleList: roles,
    roleLabels: getRoleLabels(),
    matrix: allPermissions(),
  });
});

// S09 (Wave A): observability for the S05 boot grant warnings — the same rows
// and count behind /api/health's `grantWarnings` (db/index.js), enriched with
// the per-row grant-ledger label the health number cannot carry. Clinic
// security diagnostics are the admin persona's business (same gate shape as
// backup.js), so non-admins get 403 even with users:full. Strictly read-only:
// boot stays warn-only (OD-S06-04) and the permission matrix is untouched.
// Payload is role/module/access labels only — no patient data, tokens or
// secrets ever enter it.
function requireAdminPersona(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'مشاهدهٔ هشدارهای امنیتی دسترسی‌ها تنها برای مدیر مطب امکان‌پذیر است.' });
    }
    next();
  });
}
router.get('/grant-warnings', requireAdminPersona, (req, res) => {
  const warnings = clinicalGrantWarningDetails();
  res.json({ ok: true, grantWarnings: warnings.length, warnings });
});

router.put('/', requireModule('users', 'full'), (req, res) => {
  const { role, module, access } = req.body || {};
  // Policy 2026-11-06 (see ADMIN_OPENABLE_MODULES above): admin's row is
  // editable ONLY on the three capability modules; the 10 regular modules
  // keep the original blanket rejection.
  const adminSelfEdit = role === 'admin';
  if (adminSelfEdit && !ADMIN_OPENABLE_MODULES.includes(module)) {
    return res.status(400).json({ error: 'دسترسی نقش «مدیر مطب» قابل تغییر نیست.' });
  }
  if (typeof role !== 'string' || !roleExists(role)) return res.status(400).json({ error: 'نقش نامعتبر است.' });
  if (CLINICAL_MODULES.includes(module) && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'تغییر دسترسی‌های بالینی تنها توسط مدیر مطب امکان‌پذیر است.' });
  }
  // Policy 2026-11-06: assistant-for-admin rides the same admin-persona gate
  // as the clinical modules — admin's own row is editable by admin only.
  if (adminSelfEdit && !CLINICAL_MODULES.includes(module) && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'تغییر دسترسی‌های نقش «مدیر مطب» تنها توسط خود مدیر مطب امکان‌پذیر است.' });
  }
  // Optional, bounded reason — recorded with the change so a grant/revoke is
  // attributable to a stated intent, not just an actor and a timestamp.
  // S05 (Path C): for the clinical capabilities the reason is REQUIRED — an
  // exceptional grant without a stated intent is exactly what the structured
  // ledger (migration 031) exists to prevent. Policy 2026-11-06: admin's
  // self-edits carry the same rule (assistant included).
  const reason = String(req.body?.reason ?? '').trim().slice(0, REASON_MAX);
  if ((CLINICAL_MODULES.includes(module) || adminSelfEdit) && reason.length < 3) {
    return res.status(400).json({
      error: CLINICAL_MODULES.includes(module)
        ? 'برای تغییر دسترسی‌های بالینی، ثبت دلیل الزامی است.'
        : 'برای تغییر دسترسی نقش «مدیر مطب»، ثبت دلیل الزامی است.',
    });
  }
  let before;
  try {
    // Reads first (setPermission validates module/access below) — then the
    // mutation, so the audit trail can only ever be written for a change that
    // actually happened. The structured ledger row joins the SAME transaction:
    // if the audit insert fails, the whole change rolls back ("both or
    // neither", same contract as clinical_audit_events).
    tx(() => {
      before = permissionsFor(role)[module];
      setPermission(role, module, access);
      recordGrantEvent({
        eventType: 'permission_set',
        actorId: req.user?.id,
        subjectRole: role,
        module,
        beforeAccess: before,
        afterAccess: access,
        reason,
      });
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  // S04 (Path C): the audit row now carries before -> after (a revoke no
  // longer reads identical to a grant) plus the reason (mandatory for the
  // clinical modules, S05).
  logActivity(
    req,
    `دسترسی «${module}» برای نقش «${roleLabel(role)}» را از «${before ?? '—'}» به «${access}» تغییر داد${reason ? ` (دلیل: ${reason})` : ''}`,
    'admin_panel_settings'
  );
  res.json({ matrix: allPermissions() });
});

export default router;
