import { Router } from 'express';
import bcrypt from 'bcryptjs';
import db, { tx } from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { roleLabel, roleExists, permissionsFor, roleIsSensitive } from '../permissions.js';
import { revokeAllForUser } from '../utils/authTokens.js';
import { issueTempPassword } from '../utils/tempPassword.js';
import { logActivity } from '../utils/activity.js';
import { recordGrantEvent } from '../utils/grantAudit.js';

const router = Router();

// S05 (Path C): minting an admin persona or assigning a clinical-capable role
// is an indirect grant of the most dangerous capabilities in the app (it
// defeats the S04 clinical gate entirely — proven in the S05 audit). Only the
// admin persona may assign these roles, on every path that writes users.role.
const SENSITIVE_ROLE_ERROR = 'اختصاص این نقش (مدیر مطب یا نقش دارای دسترسی بالینی) تنها توسط مدیر مطب امکان‌پذیر است.';

function serialize(row) {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    roleLabel: roleLabel(row.role),
    levelLabel: row.level_label,
    status: row.status,
    colorId: row.color_id,
    avatarUrl: row.avatar_path ? `/uploads/avatars/${row.avatar_path}` : null,
    permissions: permissionsFor(row.role),
    // SEC-002: no plaintext is ever stored or re-readable. This flag only says
    // whether the account is still on its one-time secret (admin must hand a
    // fresh one) or the user already chose their own. No `tempPassword` field
    // is returned here anymore — it appears exactly once, in the create/reset
    // response body.
    pendingPasswordChange: !!row.must_change_password,
  };
}

function slugifyUsername(name) {
  const base = String(name)
    .trim()
    .toLowerCase()
    .replace(/[^\w]+/g, '')
    .slice(0, 16) || 'user';
  let candidate = base;
  let i = 1;
  while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(candidate)) {
    candidate = `${base}${i++}`;
  }
  return candidate;
}

router.get('/', requireModule('users', 'view'), (req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY name').all().map(serialize));
});

router.post('/', requireModule('users', 'full'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام کاربر را وارد کنید.' });
  if (!roleExists(b.role)) return res.status(400).json({ error: 'نقش نامعتبر است.' });
  // S05 (Path C): a users:full holder must not be able to MINT an admin (and
  // take the one-time password home) or create a clinical-capable account.
  if (roleIsSensitive(b.role) && req.user.role !== 'admin') {
    return res.status(403).json({ error: SENSITIVE_ROLE_ERROR });
  }
  // S05 (Path C): sensitive assignments carry a mandatory reason — the
  // structured ledger row (031) must never record an intentless transfer.
  const reason = String(b.reason ?? '').trim().slice(0, 500);
  if (roleIsSensitive(b.role) && reason.length < 3) {
    return res.status(400).json({ error: 'برای اختصاص این نقش، ثبت دلیل الزامی است.' });
  }
  // S03 (SEC-002): the admin never sets a password — the account is created
  // with a one-time temp secret (issueTempPassword below). A present
  // `password` field (any value, including null) used to be silently
  // discarded, which hid the contract from API callers; refuse it explicitly.
  // Fixed message only — the submitted value is never echoed back.
  if ('password' in b) {
    return res.status(400).json({ error: 'رمز عبور قابل تعیین نیست؛ پس از ثبت، رمز موقت یک‌بارمصرف صادر می‌شود.' });
  }

  const username = b.username?.trim() || slugifyUsername(b.name);
  // S03: an explicitly submitted username that already exists used to reach
  // the INSERT, die on the UNIQUE constraint and surface as a raw 500 with
  // the SQLite message. Answer 409 with the same safe message as the
  // self-service PUT /api/auth/username. The slug path cannot collide
  // (slugifyUsername appends a counter), so only this explicit path needs it.
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'این نام کاربری قبلاً استفاده شده است.' });
  }
  const colorId = db.prepare('SELECT COUNT(*) AS n FROM users').get().n % 6;

  // The placeholder hash is replaced by issueTempPassword below; it only
  // exists because password_hash is NOT NULL. The structured role_assigned
  // ledger row joins the insert in the same tx (031: "both or neither").
  let info;
  tx(() => {
    info = db
      .prepare(
        `INSERT INTO users (name, username, password_hash, must_change_password, role, level_label, status, color_id)
         VALUES (@name, @username, @passwordHash, 0, @role, @levelLabel, @status, @colorId)`
      )
      .run({
        name: b.name.trim(),
        username,
        passwordHash: 'pending',
        role: b.role,
        levelLabel: b.levelLabel || '',
        status: b.status === 'inactive' ? 'inactive' : 'active',
        colorId,
      });
    recordGrantEvent({
      eventType: 'role_assigned',
      actorId: req.user?.id,
      subjectRole: b.role,
      subjectUserId: Number(info.lastInsertRowid),
      beforeAccess: null,
      afterAccess: b.role,
      reason,
    });
  });

  // SEC-002: the ONLY moment the plaintext exists — returned once in the
  // response, hashed into password_hash, never stored or re-readable.
  const { tempPassword } = issueTempPassword(info.lastInsertRowid);

  logActivity(req, `کاربر «${b.name.trim()}» (${roleLabel(b.role)}) را ایجاد کرد`, 'admin_panel_settings');
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ...serialize(row), tempPassword, username });
});

router.put('/:id', requireModule('users', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const b = req.body || {};
  const nextRole = b.role && roleExists(b.role) ? b.role : row.role;
  // S05 (Path C): self-promotion and every other indirect transfer of the
  // admin persona / a clinical-capable role require the admin persona. This
  // closes the "promote YOURSELF on your own open session" path the S05 audit
  // proved (auth re-reads the role per request, so a promotion would take
  // effect on the attacker's live cookies without a re-login).
  if (nextRole !== row.role && roleIsSensitive(nextRole) && req.user.role !== 'admin') {
    return res.status(403).json({ error: SENSITIVE_ROLE_ERROR });
  }
  // S05 (Path C): sensitive transfers carry a mandatory reason (ledger 031).
  const roleReason = String(b.reason ?? '').trim().slice(0, 500);
  if (nextRole !== row.role && roleIsSensitive(nextRole) && roleReason.length < 3) {
    return res.status(400).json({ error: 'برای تغییر نقش به این نقش، ثبت دلیل الزامی است.' });
  }
  const nextStatus = b.status === 'inactive' ? 'inactive' : b.status === 'active' ? 'active' : row.status;
  // Guard the last ACTIVE admin against every way of losing them: deactivation
  // AND demotion to another role. Either would lock everyone out of user management.
  if (row.role === 'admin' && row.status === 'active' && (nextStatus === 'inactive' || nextRole !== 'admin')) {
    const activeAdmins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`).get().n;
    if (activeAdmins <= 1) return res.status(400).json({ error: 'حداقل یک مدیر فعال باید وجود داشته باشد.' });
  }
  // The update and its structured ledger row are one unit (031: "both or
  // neither").
  tx(() => {
    db.prepare('UPDATE users SET name=@name, role=@role, level_label=@levelLabel, status=@status WHERE id=@id').run({
      id: row.id,
      name: b.name?.trim() || row.name,
      role: nextRole,
      levelLabel: b.levelLabel ?? row.level_label,
      status: nextStatus,
    });
    if (nextRole !== row.role) {
      recordGrantEvent({
        eventType: 'role_assigned',
        actorId: req.user?.id,
        subjectRole: nextRole,
        subjectUserId: row.id,
        beforeAccess: row.role,
        afterAccess: nextRole,
        reason: roleReason,
      });
    }
  });
  // S04 (Path C): a role change is an indirect capability transfer — moving a
  // user to `doctor` hands them clinical:edit. Audited with before -> after so
  // the transfer stays attributable after the fact.
  if (nextRole !== row.role) {
    logActivity(req, `نقش کاربر «${row.name}» از «${roleLabel(row.role)}» به «${roleLabel(nextRole)}» تغییر کرد`, 'admin_panel_settings');
  }
  // Deactivating a user must kill their sessions immediately.
  if (nextStatus === 'inactive' && row.status !== 'inactive') {
    db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(row.id);
    revokeAllForUser(row.id);
  }
  res.json(serialize(db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)));
});

router.post('/:id/reset-password', requireModule('users', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  // SEC-002: force re-login everywhere with a fresh one-time secret. The
  // plaintext is returned exactly once here — never stored or re-readable.
  const { tempPassword } = issueTempPassword(row.id);
  res.json({ ok: true, tempPassword });
});

router.delete('/:id', requireModule('users', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  if (row.id === req.user.id) return res.status(400).json({ error: 'نمی‌توانید حساب خودتان را حذف کنید.' });
  if (row.role === 'admin') {
    // Count only ACTIVE admins: with one active + one inactive admin, deleting
    // the active one used to pass the old total-count check and lock the clinic
    // out of user management.
    const admins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get().n;
    const activeAdmins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`).get().n;
    if (admins <= 1 || (row.status === 'active' && activeAdmins <= 1)) {
      return res.status(400).json({ error: 'حداقل یک مدیر فعال باید وجود داشته باشد.' });
    }
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  // AUDIT-01 (S13): the deletion leaves its trail — name and role label only,
  // never a secret or credential.
  logActivity(req, `کاربر «${row.name}» (${roleLabel(row.role)}) را حذف کرد`, 'delete');
  res.json({ ok: true });
});

export default router;
