import { Router } from 'express';
import db, { tx } from '../db/index.js';
import { requireModule, requireAuth } from '../middleware/auth.js';
import { roleLabel, roleExists, roleIsSensitive } from '../permissions.js';
import { isoToJalaliDisplay, jalaliToIso, isValidJalaliDate, todayIso } from '../utils/jalaali.js';
import { validatePhone, validateNationalId } from '../utils/validate.js';
import { logActivity } from '../utils/activity.js';
import { revokeAllForUser } from '../utils/authTokens.js';
import { issueTempPassword } from '../utils/tempPassword.js';
import { recordGrantEvent } from '../utils/grantAudit.js';

const router = Router();

// Cut off a staff member's system access for good.
//
// Nulling staff.user_id alone (what this used to do) left the `users` row
// ACTIVE — so "revoke login" and even deleting the staff member entirely left
// that person able to log in and open patient records. We deactivate rather than
// delete the row so the activity log keeps attributing their past actions.
function disableStaffLogin(userId) {
  if (!userId) return;
  const user = db.prepare('SELECT id, status FROM users WHERE id = ?').get(userId);
  if (!user) return;
  db.prepare(`UPDATE users SET status = 'inactive', token_version = token_version + 1 WHERE id = ?`).run(userId);
  // token_version invalidates live access tokens; this kills the refresh tokens.
  revokeAllForUser(userId);
}

const STATUSES = ['active', 'on_leave', 'inactive'];

// SEC-002: the temp password itself is never stored or re-readable — it exists
// exactly once, in the create/reset response. The list only exposes whether the
// account is still waiting on its first password change.
function serialize(row) {
  const user = row.user_id ? db.prepare('SELECT username, role, status, must_change_password FROM users WHERE id = ?').get(row.user_id) : null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    specialty: row.specialty || '',
    nationalId: row.national_id || '',
    phone: row.phone || '',
    isDoctor: !!row.is_doctor,
    employmentType: row.employment_type,
    status: row.status,
    hireDate: row.hire_date ? isoToJalaliDisplay(row.hire_date) : '',
    hours: row.hours || '—',
    salary: row.salary,
    // Leave is now the sum of the staff's leave entries in staff_ledger, not the
    // old editable column — it's recorded as dated entries in the accounting panel.
    leaveDays: db.prepare(`SELECT COALESCE(SUM(days), 0) AS d FROM staff_ledger WHERE staff_id = ? AND kind = 'leave'`).get(row.id).d,
    performance: row.performance,
    colorId: row.color_id,
    login: user
      ? {
          username: user.username,
          systemRole: user.role,
          roleLabel: roleLabel(user.role),
          status: user.status,
          pendingPasswordChange: !!user.must_change_password,
        }
      : null,
  };
}

router.get('/', requireModule('staff', 'view'), (req, res) => {
  res.json(db.prepare('SELECT * FROM staff ORDER BY name').all().map((r) => serialize(r)));
});

// Lightweight doctor list for treatment/appointment forms — any authenticated
// user may read it (only id/name/role, nothing sensitive).
router.get('/doctors', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT id, name, role FROM staff WHERE is_doctor = 1 AND status != 'inactive' ORDER BY name`).all();
  res.json(rows.map((r) => ({ id: r.id, name: r.name, role: r.role })));
});

function fieldsFrom(b, existing = {}) {
  return {
    role: b.role || existing.role || 'دستیار',
    isDoctor: b.isDoctor !== undefined ? (b.isDoctor ? 1 : 0) : existing.is_doctor ?? 0,
    specialty: b.specialty !== undefined ? b.specialty || null : existing.specialty ?? null,
    nationalId: b.nationalId !== undefined ? b.nationalId || null : existing.national_id ?? null,
    phone: b.phone !== undefined ? b.phone || null : existing.phone ?? null,
    employmentType: b.employmentType ? String(b.employmentType).trim() : existing.employment_type || 'تمام‌وقت',
    status: STATUSES.includes(b.status) ? b.status : existing.status || 'active',
    hireDate: b.hireDate !== undefined ? (b.hireDate ? jalaliToIso(b.hireDate) : null) : existing.hire_date ?? null,
    hours: b.hours !== undefined ? b.hours || null : existing.hours ?? null,
    salary: b.salary !== undefined ? Number(b.salary) || 0 : existing.salary ?? 0,
    leaveDays: b.leaveDays !== undefined ? Number(b.leaveDays) || 0 : existing.leave_days ?? 0,
    performance: b.performance !== undefined ? Math.max(0, Math.min(100, Number(b.performance) || 0)) : existing.performance ?? 85,
  };
}

// Validate phone/nationalId when present; return an error string or null, and
// normalize the accepted values in-place onto the body.
function validateContact(b) {
  if (b.phone !== undefined) {
    const p = validatePhone(b.phone);
    if (!p.ok) return p.error;
    b.phone = p.value;
  }
  if (b.nationalId !== undefined) {
    const n = validateNationalId(b.nationalId);
    if (!n.ok) return n.error;
    b.nationalId = n.value;
  }
  return null;
}

router.post('/', requireModule('staff', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام کارمند را وارد کنید.' });
  const contactError = validateContact(b);
  if (contactError) return res.status(400).json({ error: contactError });
  // مرور خلاف‌گر 2026-11-03، یافتهٔ ۴: تاریخ استخدام جلالیِ ناموجود قبلاً
  // بی‌صدا غلتان ذخیره می‌شد.
  if (b.hireDate && !isValidJalaliDate(b.hireDate)) return res.status(400).json({ error: 'تاریخ استخدام معتبر نیست.' });
  const colorId = db.prepare('SELECT COUNT(*) AS n FROM staff').get().n % 6;
  const f = fieldsFrom(b);
  const info = db
    .prepare(
      `INSERT INTO staff (name, role, specialty, national_id, phone, is_doctor, employment_type, status, hire_date, hours, salary, leave_days, performance, color_id)
       VALUES (@name, @role, @specialty, @nationalId, @phone, @isDoctor, @employmentType, @status, @hireDate, @hours, @salary, @leaveDays, @performance, @colorId)`
    )
    .run({ name: b.name.trim(), colorId, ...f });
  logActivity(req, `کارمند «${b.name.trim()}» (${f.role}) را افزود`, 'badge');
  res.status(201).json(serialize(db.prepare('SELECT * FROM staff WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/:id', requireModule('staff', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'یافت نشد.' });
  const b = req.body || {};
  const contactError = validateContact(b);
  if (contactError) return res.status(400).json({ error: contactError });
  if (b.hireDate && !isValidJalaliDate(b.hireDate)) return res.status(400).json({ error: 'تاریخ استخدام معتبر نیست.' });
  const f = fieldsFrom(b, row);
  db.prepare(
    `UPDATE staff SET name=@name, role=@role, specialty=@specialty, national_id=@nationalId, phone=@phone,
       is_doctor=@isDoctor, employment_type=@employmentType, status=@status, hire_date=@hireDate, hours=@hours, salary=@salary,
       leave_days=@leaveDays, performance=@performance WHERE id=@id`
  ).run({ id: row.id, name: b.name?.trim() || row.name, ...f });
  res.json(serialize(db.prepare('SELECT * FROM staff WHERE id = ?').get(row.id)));
});

function slugifyUsername(name) {
  const base = String(name).trim().toLowerCase().replace(/[^\w]+/g, '').slice(0, 16) || 'user';
  let candidate = base;
  let i = 1;
  while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(candidate)) candidate = `${base}${i++}`;
  return candidate;
}

router.post('/:id/login', requireModule('staff', 'full'), (req, res) => {
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'یافت نشد.' });
  if (staff.user_id) return res.status(400).json({ error: 'این کارمند قبلاً حساب کاربری دارد.' });

  const systemRole = roleExists(req.body?.systemRole) ? req.body.systemRole : 'assistant';
  // S05 (Path C): this path is gated at staff:full — WEAKER than users:full —
  // and hands back a one-time password, so it must never mint an admin or a
  // clinical-capable account (proven bypass in the S05 audit).
  if (roleIsSensitive(systemRole) && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'اختصاص این نقش (مدیر مطب یا نقش دارای دسترسی بالینی) تنها توسط مدیر مطب امکان‌پذیر است.' });
  }
  const reason = String(req.body?.reason ?? '').trim().slice(0, 500);
  if (roleIsSensitive(systemRole) && reason.length < 3) {
    return res.status(400).json({ error: 'برای اختصاص این نقش، ثبت دلیل الزامی است.' });
  }
  const username = slugifyUsername(staff.name);
  const colorId = db.prepare('SELECT COUNT(*) AS n FROM users').get().n % 6;

  // Account creation + linking it to the staff row are one unit; an orphaned
  // active login that no staff row points at could never be revoked from the UI.
  // The placeholder hash is replaced by issueTempPassword right after;
  // password_hash is NOT NULL and the real secret is hashed, never stored raw.
  // S05 (Path C): the structured role_assigned ledger row (031) joins the same
  // tx — an account whose audit row failed to write never exists.
  let userId;
  tx(() => {
    const info = db
      .prepare(
        `INSERT INTO users (name, username, password_hash, must_change_password, role, level_label, status, color_id)
         VALUES (?, ?, 'pending', 0, ?, ?, 'active', ?)`
      )
      .run(staff.name, username, systemRole, staff.role, colorId);
    db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').run(info.lastInsertRowid, staff.id);
    userId = Number(info.lastInsertRowid);
    recordGrantEvent({
      eventType: 'role_assigned',
      actorId: req.user?.id,
      subjectRole: systemRole,
      subjectUserId: userId,
      beforeAccess: null,
      afterAccess: systemRole,
      reason,
    });
  });
  // SEC-002: strong one-time secret (bcrypt hash + 72h expiry + forced change
  // + session revocation). The plaintext is returned exactly once, right here.
  const { tempPassword } = issueTempPassword(userId);
  logActivity(req, `برای کارمند «${staff.name}» حساب کاربری با نقش «${roleLabel(systemRole)}» ایجاد کرد`, 'admin_panel_settings');
  res.status(201).json({ ...serialize(db.prepare('SELECT * FROM staff WHERE id = ?').get(staff.id)), tempPassword, username });
});

router.delete('/:id/login', requireModule('staff', 'full'), (req, res) => {
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'یافت نشد.' });
  disableStaffLogin(staff.user_id);
  db.prepare('UPDATE staff SET user_id = NULL WHERE id = ?').run(staff.id);
  logActivity(req, `دسترسی سامانهٔ کارمند «${staff.name}» را لغو کرد`, 'lock');
  res.json(serialize(db.prepare('SELECT * FROM staff WHERE id = ?').get(staff.id)));
});

router.delete('/:id', requireModule('staff', 'full'), (req, res) => {
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'یافت نشد.' });
  // A staff member who leaves the clinic must lose their login with them.
  // treatment_plans.doctor_id / transactions.doctor_id / appointments.doctor_id
  // are bare INTEGER columns (no FK): nulling them here moves that history into
  // the reports' explicit "unassigned" bucket instead of leaving dangling ids
  // that vanish from every report while still counting in finance.
  tx(() => {
    disableStaffLogin(staff.user_id);
    db.prepare('UPDATE treatment_plans SET doctor_id = NULL WHERE doctor_id = ?').run(staff.id);
    db.prepare('UPDATE transactions SET doctor_id = NULL WHERE doctor_id = ?').run(staff.id);
    db.prepare('UPDATE appointments SET doctor_id = NULL WHERE doctor_id = ?').run(staff.id);
    db.prepare('DELETE FROM staff WHERE id = ?').run(staff.id);
  });
  logActivity(req, `کارمند «${staff.name}» را حذف کرد`, 'delete');
  res.json({ ok: true });
});

// --- staff accounting + leave ledger ---
// A month-end settlement view: leave taken (days) plus money in/out (damages,
// bonuses, advances), each a dated entry, and a summary with the net payable.
const LEDGER_KINDS = ['leave', 'deduction', 'bonus', 'advance'];

function serializeLedger(r) {
  return {
    id: r.id,
    kind: r.kind,
    amount: r.amount,
    days: r.days,
    note: r.note || '',
    date: r.entry_date ? isoToJalaliDisplay(r.entry_date) : '',
  };
}

function ledgerSummary(staffId, salary) {
  const sum = (kind, col) =>
    db.prepare(`SELECT COALESCE(SUM(${col}), 0) AS s FROM staff_ledger WHERE staff_id = ? AND kind = ?`).get(staffId, kind).s;
  const deduction = sum('deduction', 'amount');
  const bonus = sum('bonus', 'amount');
  const advance = sum('advance', 'amount');
  return {
    salary,
    leaveDays: sum('leave', 'days'),
    deduction,
    bonus,
    advance,
    // Take-home = base salary + bonuses − damages/deductions − advances drawn.
    net: salary + bonus - deduction - advance,
  };
}

router.get('/:id/ledger', requireModule('staff', 'view'), (req, res) => {
  const staff = db.prepare('SELECT id, name, salary FROM staff WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'کارمند یافت نشد.' });
  const records = db
    .prepare(`SELECT * FROM staff_ledger WHERE staff_id = ? ORDER BY COALESCE(entry_date, substr(created_at, 1, 10)) DESC, id DESC`)
    .all(staff.id);
  res.json({
    staff: { id: staff.id, name: staff.name, salary: staff.salary },
    records: records.map(serializeLedger),
    summary: ledgerSummary(staff.id, staff.salary),
  });
});

router.post('/:id/ledger', requireModule('staff', 'edit'), (req, res) => {
  const staff = db.prepare('SELECT id FROM staff WHERE id = ?').get(req.params.id);
  if (!staff) return res.status(404).json({ error: 'کارمند یافت نشد.' });
  const b = req.body || {};
  const kind = LEDGER_KINDS.includes(b.kind) ? b.kind : null;
  if (!kind) return res.status(400).json({ error: 'نوع رکورد نامعتبر است.' });

  let amount = 0;
  let days = 0;
  if (kind === 'leave') {
    days = Number(b.days) || 0;
    if (days <= 0) return res.status(400).json({ error: 'تعداد روز مرخصی را وارد کنید.' });
  } else {
    amount = Math.round(Number(b.amount) || 0);
    if (amount <= 0) return res.status(400).json({ error: 'مبلغ را وارد کنید.' });
  }
  // The client's DateField sends an ISO date; default to today if absent/invalid.
  const entryIso = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? b.date : todayIso();

  const info = db
    .prepare('INSERT INTO staff_ledger (staff_id, kind, amount, days, note, entry_date) VALUES (?, ?, ?, ?, ?, ?)')
    .run(staff.id, kind, amount, days, (b.note || '').trim() || null, entryIso);
  logActivity(req, `رکورد «${kind}» برای پرسنل ثبت کرد`, 'account_balance_wallet');
  res.status(201).json(serializeLedger(db.prepare('SELECT * FROM staff_ledger WHERE id = ?').get(info.lastInsertRowid)));
});

router.delete('/ledger/:recordId', requireModule('staff', 'full'), (req, res) => {
  // AUDIT-01 (S13): a missing ledger id used to answer {ok:true} — a false
  // success. ok is only honest after a real delete, and the delete leaves its
  // trail (kind only — amounts stay off the activity log).
  const row = db.prepare('SELECT * FROM staff_ledger WHERE id = ?').get(req.params.recordId);
  if (!row) return res.status(404).json({ error: 'رکورد یافت نشد.' });
  db.prepare('DELETE FROM staff_ledger WHERE id = ?').run(row.id);
  logActivity(req, `رکورد «${row.kind}» دفتر پرسنل را حذف کرد`, 'account_balance_wallet');
  res.json({ ok: true });
});

export default router;
