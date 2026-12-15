import crypto from 'node:crypto';
import db from './db/index.js';

// The module list is fixed by the app's design. Roles ("permission profiles")
// are data: stored in the `roles` table and editable by an admin, and each
// role's access per module lives in `role_permissions`.
export const MODULES = [
  'dashboard',
  'patients',
  'appointments',
  'finance',
  'insurance',
  'services',
  'inventory',
  'staff',
  'users',
  'reports',
  // S03 clinical authorization: `clinical` is the shared capability for the
  // three decision writes (record a result, review/close a result, physician
  // decision on a task). Seeded for doctor only — every other role (admin
  // included) starts without it and can only receive it via an explicit
  // runtime grant. `clinical_override` is the audited break-glass module
  // (Agent C's override-close path): no default grant for ANY role, not even
  // admin — the owner grants it deliberately when needed. An absent module
  // row in role_permissions is denied by can() below, so both modules stay
  // fail-closed until explicitly granted.
  'clinical',
  'clinical_override',
  // M1 assistant core (032): the AI clinical-assistant surface (hp drafts,
  // checklist-gap suggestions, knowledge Q&A). Doctor-only by default —
  // decision-support for the physician, so it follows the S03 doctrine:
  // admin is NOT seeded and every other role starts fail-closed at 'none';
  // 'edit' here means "may call the assistant" (the module performs no
  // clinic writes of its own — drafts are saved by the doctor through the
  // existing validated endpoints).
  'assistant',
];

// none < view < edit < full. "edit" grants create/update but not delete or
// other irreversible actions — those still require "full".
export const ACCESS_LEVELS = ['none', 'view', 'edit', 'full'];
const RANK = Object.fromEntries(ACCESS_LEVELS.map((lvl, i) => [lvl, i]));

// Default per-module access seeded for the built-in roles. Custom roles created
// at runtime start from "dashboard: full" and everything else "none".
export const DEFAULT_MATRIX = {
  admin: { dashboard: 'full', patients: 'full', appointments: 'full', finance: 'full', insurance: 'full', services: 'full', inventory: 'full', staff: 'full', users: 'full', reports: 'full' },
  // doctor is the definitively authorized clinical role (S03 owner decision):
  // it keeps the shared decision capability. `clinical_override` is absent for
  // everyone — never seeded, granted only at runtime.
  doctor: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'view', insurance: 'view', services: 'view', inventory: 'view', staff: 'view', users: 'none', reports: 'view', clinical: 'edit', assistant: 'edit' },
  hygienist: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'none', insurance: 'none', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'view' },
  assistant: { dashboard: 'full', patients: 'view', appointments: 'view', finance: 'none', insurance: 'none', services: 'none', inventory: 'edit', staff: 'none', users: 'none', reports: 'none' },
  reception: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'edit', insurance: 'edit', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'view' },
  accountant: { dashboard: 'full', patients: 'view', appointments: 'view', finance: 'full', insurance: 'edit', services: 'view', inventory: 'view', staff: 'none', users: 'none', reports: 'full' },
  inventory_manager: { dashboard: 'full', patients: 'none', appointments: 'none', finance: 'none', insurance: 'none', services: 'view', inventory: 'full', staff: 'none', users: 'none', reports: 'view' },
  office_manager: { dashboard: 'full', patients: 'edit', appointments: 'edit', finance: 'edit', insurance: 'edit', services: 'edit', inventory: 'edit', staff: 'view', users: 'none', reports: 'view' },
};

const NEW_ROLE_DEFAULT = { dashboard: 'full' };

// --- role registry ---
export function getRoles() {
  return db.prepare('SELECT key, label, protected, sort FROM roles ORDER BY sort, label').all().map((r) => ({
    key: r.key,
    label: r.label,
    protected: !!r.protected,
  }));
}

export function getRoleLabels() {
  const map = {};
  for (const r of db.prepare('SELECT key, label FROM roles').all()) map[r.key] = r.label;
  return map;
}

export function roleLabel(key) {
  return db.prepare('SELECT label FROM roles WHERE key = ?').get(key)?.label || key;
}

export function roleExists(key) {
  return !!db.prepare('SELECT 1 FROM roles WHERE key = ?').get(key);
}

const upsertPerm = db.prepare(
  `INSERT INTO role_permissions (role, module, access) VALUES (?, ?, ?)
   ON CONFLICT(role, module) DO UPDATE SET access = excluded.access`
);

function seedRolePermissions(roleKey, matrix) {
  for (const module of MODULES) upsertPerm.run(roleKey, module, matrix[module] || 'none');
}

export function createRole(label) {
  const trimmed = String(label || '').trim();
  if (!trimmed) throw new Error('نام نقش را وارد کنید.');
  if (db.prepare('SELECT 1 FROM roles WHERE label = ?').get(trimmed)) throw new Error('نقشی با این نام وجود دارد.');
  const key = `role_${crypto.randomBytes(4).toString('hex')}`;
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM roles').get().m;
  db.prepare('INSERT INTO roles (key, label, protected, sort) VALUES (?, ?, 0, ?)').run(key, trimmed, maxSort + 10);
  seedRolePermissions(key, NEW_ROLE_DEFAULT);
  return { key, label: trimmed, protected: false };
}

export function renameRole(key, label) {
  const row = db.prepare('SELECT * FROM roles WHERE key = ?').get(key);
  if (!row) throw new Error('نقش یافت نشد.');
  if (row.protected) throw new Error('نام این نقش قابل تغییر نیست.');
  const trimmed = String(label || '').trim();
  if (!trimmed) throw new Error('نام نقش را وارد کنید.');
  if (db.prepare('SELECT 1 FROM roles WHERE label = ? AND key != ?').get(trimmed, key)) throw new Error('نقشی با این نام وجود دارد.');
  db.prepare('UPDATE roles SET label = ? WHERE key = ?').run(trimmed, key);
  return { key, label: trimmed, protected: false };
}

export function deleteRole(key) {
  const row = db.prepare('SELECT * FROM roles WHERE key = ?').get(key);
  if (!row) throw new Error('نقش یافت نشد.');
  if (row.protected) throw new Error('این نقش قابل حذف نیست.');
  const inUse = db.prepare('SELECT COUNT(*) AS n FROM users WHERE role = ?').get(key).n;
  if (inUse > 0) throw new Error(`این نقش به ${inUse.toLocaleString('en-US')} کاربر اختصاص داده شده است؛ ابتدا نقش آن‌ها را تغییر دهید.`);
  db.prepare('DELETE FROM role_permissions WHERE role = ?').run(key);
  db.prepare('DELETE FROM roles WHERE key = ?').run(key);
}

// --- access checks ---
const selectRoleStmt = db.prepare('SELECT module, access FROM role_permissions WHERE role = ?');

export function permissionsFor(role) {
  const rows = selectRoleStmt.all(role);
  const map = {};
  for (const r of rows) map[r.module] = r.access;
  return map;
}

export function allPermissions() {
  const map = {};
  for (const r of getRoles()) map[r.key] = permissionsFor(r.key);
  return map;
}

export function setPermission(role, module, access) {
  if (!roleExists(role)) throw new Error('نقش نامعتبر است.');
  if (!MODULES.includes(module)) throw new Error('ماژول نامعتبر است.');
  if (!ACCESS_LEVELS.includes(access)) throw new Error('سطح دسترسی نامعتبر است.');
  upsertPerm.run(role, module, access);
}

export function can(role, module, level = 'view') {
  const access = permissionsFor(role)[module];
  if (!access || !(access in RANK)) return false;
  return RANK[access] >= RANK[level];
}

// S05 (Path C): assigning one of these roles is an indirect capability
// transfer — `admin` is the persona every sensitive gate checks, and a role
// whose clinical/clinical_override access is above none carries physician
// decisions or break-glass. Only the admin persona may assign them, mirroring
// the S04 gate on direct matrix writes (routes/permissions.js). Live check on
// purpose: a role edited at runtime changes sensitivity immediately.
export function roleIsSensitive(role) {
  if (role === 'admin') return true;
  const p = permissionsFor(role);
  return (p.clinical && p.clinical !== 'none') || (p.clinical_override && p.clinical_override !== 'none');
}
