import { useEffect, useState } from 'react';
import { permissionsApi, rolesApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { ACCESS_LEVELS, ACCESS_LEVEL_ORDER, NAV_ITEMS } from '../../utils/constants.js';
import Icon from '../common/Icon.jsx';

// Permission modules that own no navigation item (no page of their own) but
// ARE real grantable modules registered by the server. S03: `clinical` is the
// shared decision capability (record/review a result + physician decision —
// doctor holds it by default); `clinical_override` is the audited break-glass
// module (nobody holds it by default). Both stay fail-closed until granted.
const MODULE_LABELS = {
  clinical: 'تصمیم و بازبینی بالینی',
  clinical_override: 'اقدام اضطراری بالینی (Override)',
  assistant: 'دستیار هوشمند',
};

// S05: the clinical capability modules demand a stated reason server-side
// (structured grant ledger, migration 031). The grid asks for it inline and
// aborts the toggle when the admin declines to state one.
const CLINICAL_MODULES = new Set(['clinical', 'clinical_override']);

// تصمیم مالک ۲۰۲۶-۱۱-۰۶ — دورهٔ ارزیابی محصول: the admin column is visible
// again, but its cells open ONLY on the three capability modules; the 10
// regular modules stay locked at «ثابت» (admin already holds full on them).
// Every open/change/revoke goes through the normal governed flow — reason
// required, ledgered server-side, reversible.
const ADMIN_OPENABLE_MODULES = new Set(['clinical', 'clinical_override', 'assistant']);

// Row labels fall back to the navigation label for page-backed modules.
const navLabel = (m) => NAV_ITEMS.find((it) => it.module === m)?.label;

export default function PermissionsGrid({ canEdit }) {
  const { showToast, showError } = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [roleMeta, setRoleMeta] = useState([]); // {key,label,protected,userCount}
  const [busyKey, setBusyKey] = useState(null);
  const [newRole, setNewRole] = useState('');
  const [adding, setAdding] = useState(false);

  const reload = () => {
    permissionsApi.get().then(setData).catch(showError);
    rolesApi.list().then(setRoleMeta).catch(showError);
  };
  useEffect(() => { reload(); }, []);

  if (!data) return <p className="dc-empty">در حال بارگذاری…</p>;

  const metaByKey = Object.fromEntries(roleMeta.map((r) => [r.key, r]));
  // Policy 2026-11-06: the admin column is shown too — its regular-module
  // cells are locked (see ADMIN_OPENABLE_MODULES), the three capability
  // modules cycle normally.
  const roles = data.roles;
  const labelOf = (key) => data.roleLabels[key] || key;
  // The grid mirrors the SERVER's module registry (data.modules from
  // GET /api/permissions) so every grantable module has a row — including the
  // clinical modules that deliberately own no navigation entry.
  const rows = (data.modules || []).map((m) => ({ module: m, label: MODULE_LABELS[m] || navLabel(m) || m }));

  const cycle = async (role, module) => {
    if (!canEdit) return;
    const current = data.matrix[role]?.[module] || 'none';
    const next = ACCESS_LEVEL_ORDER[(ACCESS_LEVEL_ORDER.indexOf(current) + 1) % ACCESS_LEVEL_ORDER.length];
    let reason = '';
    // Policy 2026-11-06: admin's assistant self-edit is reason-gated exactly
    // like the clinical modules (server enforces the same ≥3-char rule).
    const reasonRequired = CLINICAL_MODULES.has(module) || (role === 'admin' && ADMIN_OPENABLE_MODULES.has(module));
    if (reasonRequired) {
      reason = window.prompt(`تغییر دسترسی «${MODULE_LABELS[module] || module}» از «${current}» به «${next}»\nثبت دلیل الزامی است:`) || '';
      reason = reason.trim();
      if (reason.length < 3) {
        showToast(module === 'clinical' || module === 'clinical_override'
          ? 'برای تغییر دسترسی‌های بالینی، ثبت دلیل الزامی است.'
          : 'برای تغییر دسترسی «دستیار هوشمند»، ثبت دلیل الزامی است.');
        return;
      }
    }
    const key = `${role}:${module}`;
    setBusyKey(key);
    try {
      const res = await permissionsApi.set(role, module, next, reason);
      setData((d) => ({ ...d, matrix: res.matrix }));
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const addRole = async () => {
    if (!newRole.trim()) return;
    try {
      await rolesApi.create(newRole.trim());
      setNewRole('');
      setAdding(false);
      reload();
      showToast('نقش جدید ساخته شد');
    } catch (err) {
      showError(err);
    }
  };

  const renameRole = async (key) => {
    const current = labelOf(key);
    const next = window.prompt('نام جدید نقش:', current);
    if (next == null || !next.trim() || next.trim() === current) return;
    try {
      await rolesApi.rename(key, next.trim());
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const removeRole = async (key) => {
    const meta = metaByKey[key];
    if (meta?.userCount > 0) {
      showError({ message: 'این نقش به کاربرانی اختصاص دارد؛ ابتدا نقش آن‌ها را تغییر دهید.' });
      return;
    }
    if (!(await confirm(`نقش «${labelOf(key)}» حذف شود؟`))) return;
    try {
      await rolesApi.remove(key);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      {canEdit && (
        <div className="dc-roles-toolbar">
          {adding ? (
            <div className="dc-role-add">
              <input
                className="dc-input"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value)}
                placeholder="نام نقش / پروفایل دسترسی جدید…"
                autoFocus
                onKeyDown={(e) => e.key === 'Enter' && addRole()}
              />
              <button className="dc-btn dc-btn--primary" onClick={addRole}>افزودن</button>
              <button className="dc-btn" onClick={() => { setAdding(false); setNewRole(''); }}>انصراف</button>
            </div>
          ) : (
            <button className="dc-btn" onClick={() => setAdding(true)}>
              <Icon name="add" /> نقش / پروفایل دسترسی جدید
            </button>
          )}
        </div>
      )}

      <div className="dc-table-scroll">
        <table className="dc-table dc-permissions-table">
          <thead>
            <tr>
              <th>ماژول</th>
              {roles.map((role) => {
                const meta = metaByKey[role];
                const isAdmin = role === 'admin';
                return (
                  <th key={role}>
                    <div className="dc-role-head">
                      <span>{labelOf(role)}</span>
                      {meta && <span className="dc-role-usercount">{meta.userCount.toLocaleString('en-US')} کاربر</span>}
                      {canEdit && !isAdmin && (
                        <div className="dc-role-head-actions">
                          <button className="dc-role-head-btn" onClick={() => renameRole(role)} title="تغییر نام">
                            <Icon name="edit" />
                          </button>
                          <button className="dc-role-head-btn" onClick={() => removeRole(role)} title="حذف نقش">
                            <Icon name="delete" />
                          </button>
                        </div>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.module}>
                <td>{item.label}</td>
                {roles.map((role) => {
                  const access = data.matrix[role]?.[item.module] || 'none';
                  const cfg = ACCESS_LEVELS[access] || ACCESS_LEVELS.none;
                  const key = `${role}:${item.module}`;
                  // Policy 2026-11-06: admin's regular modules are fixed at
                  // full («ثابت»); only the three capability modules cycle.
                  const locked = role === 'admin' && !ADMIN_OPENABLE_MODULES.has(item.module);
                  return (
                    <td key={role}>
                      <button
                        className="dc-permission-toggle"
                        style={{ color: cfg.color, borderColor: cfg.color }}
                        onClick={() => cycle(role, item.module)}
                        disabled={!canEdit || busyKey === key || locked}
                        title={locked ? 'ثابت' : undefined}
                      >
                        {cfg.label}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="dc-settings-hint" style={{ margin: '12px 0 0' }}>
        روی هر دکمه کلیک کنید تا بین «بدون دسترسی»، «فقط مشاهده»، «ثبت و ویرایش» و «کامل (+ حذف)» جابه‌جا شود.
        دسترسی «ثبت و ویرایش» اجازهٔ افزودن و اصلاح می‌دهد ولی حذف رکوردها فقط با «کامل» ممکن است.
        «تصمیم و بازبینی بالینی» جدا از دسترسی بیماران است: ثبت/بازبینی نتیجه و تصمیم پزشک فقط با همین ردیف ممکن می‌شود (پیش‌فرض: فقط پزشک).
        «اقدام اضطراری بالینی» مسیر شکستن قفل ممیزی‌شده است و به‌طور پیش‌فرض به هیچ نقشی (حتی مدیر) داده نمی‌شود.
        «دستیار هوشمند» قابلیت‌های دستیار هوش مصنوعی بالینی است (پیش‌فرض: فقط پزشک).
        می‌توانید نقش‌های سفارشی (پروفایل دسترسی) دلخواه بسازید؛ دسترسی‌های معمولی نقش «مدیر مطب» کامل و ثابت است (سلول‌های «ثابت»)،
        اما «تصمیم و بازبینی بالینی»، «اقدام اضطراری بالینی» و «دستیار هوشمند» برای این نقش هم با ثبت دلیل قابل فعال/غیرفعال شدن است
        (تصمیم مالک ۲۰۲۶-۱۱-۰۶، دورهٔ ارزیابی محصول؛ همهٔ تغییرها ثبت و قابل بازگشت است).
      </p>
    </div>
  );
}
