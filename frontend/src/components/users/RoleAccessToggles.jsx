import { useEffect, useState } from 'react';
import { permissionsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { NAV_ITEMS } from '../../utils/constants.js';
import Icon from '../common/Icon.jsx';

// Only items backed by a real permission module belong here; module: null marks
// personal sections (e.g. «میز کار») that are never access-gated.
// S03: the clinical capability modules are DELIBERATELY excluded from this
// blunt on/off editor — "همه روشن/خاموش" writes full/none per module and must
// never silently grant or strip a medical decision capability. They are only
// editable in the four-level "سطح دسترسی نقش‌ها" grid (PermissionsGrid).
const BULK_EXCLUDED_MODULES = new Set(['clinical', 'clinical_override']);
// M11/WS4: «پرتال بیمار» shares the patients module with «بیماران» — one
// permission module must produce exactly ONE toggle here, so keep the first
// nav item per module (NAV_ITEMS keeps «بیماران» ahead of «پرتال بیمار»).
const MODULE_ITEMS = NAV_ITEMS.filter(
  (it) => it.module && !BULK_EXCLUDED_MODULES.has(it.module)
).filter((it, idx, all) => all.findIndex((other) => other.module === it.module) === idx);

// Simple per-position access editor: pick a role (سمت) from a dropdown, then turn
// each section on/off with a checkbox. ON grants full access to that section,
// OFF removes it. (For finer levels — view-only / no-delete — use the advanced
// "سطح دسترسی نقش‌ها" tab.)
export default function RoleAccessToggles({ canEdit }) {
  const { showToast, showError } = useToast();
  const [data, setData] = useState(null);
  const [role, setRole] = useState('');
  const [draft, setDraft] = useState({}); // module -> boolean
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    permissionsApi.get()
      .then((d) => {
        setData(d);
        const editable = d.roles.filter((r) => r !== 'admin');
        setRole((cur) => (cur && editable.includes(cur) ? cur : editable[0] || ''));
      })
      .catch(showError);
  }, []);

  // Reset the draft whenever the selected role (or freshly loaded data) changes.
  useEffect(() => {
    if (!data || !role) return;
    const next = {};
    for (const item of MODULE_ITEMS) next[item.module] = (data.matrix[role]?.[item.module] || 'none') !== 'none';
    setDraft(next);
  }, [role, data]);

  if (!data) return <p className="dc-empty">در حال بارگذاری…</p>;

  const editableRoles = data.roles.filter((r) => r !== 'admin');
  const labelOf = (k) => data.roleLabels[k] || k;
  const original = {};
  for (const item of MODULE_ITEMS) original[item.module] = (data.matrix[role]?.[item.module] || 'none') !== 'none';
  const dirty = MODULE_ITEMS.some((it) => draft[it.module] !== original[it.module]);
  const onCount = MODULE_ITEMS.filter((it) => draft[it.module]).length;

  const toggle = (module) => { if (canEdit) setDraft((d) => ({ ...d, [module]: !d[module] })); };
  const setAll = (val) => { if (canEdit) setDraft(Object.fromEntries(MODULE_ITEMS.map((it) => [it.module, val]))); };

  const save = async () => {
    setSaving(true);
    try {
      let last;
      for (const item of MODULE_ITEMS) {
        if (draft[item.module] !== original[item.module]) {
          last = await permissionsApi.set(role, item.module, draft[item.module] ? 'full' : 'none');
        }
      }
      if (last) setData((d) => ({ ...d, matrix: last.matrix }));
      showToast(`دسترسی‌های «${labelOf(role)}» ذخیره شد`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  if (editableRoles.length === 0) {
    return <p className="dc-empty">سمتی برای تنظیم دسترسی وجود ندارد.</p>;
  }

  return (
    <div className="dc-roleaccess">
      <div className="dc-roleaccess-head">
        <label className="dc-roleaccess-select">
          <span>سمت / عنوان</span>
          <select className="dc-select" value={role} onChange={(e) => setRole(e.target.value)}>
            {editableRoles.map((r) => (
              <option key={r} value={r}>{labelOf(r)}</option>
            ))}
          </select>
        </label>
        <div className="dc-roleaccess-head-actions">
          {canEdit && (
            <>
              <button className="dc-btn" onClick={() => setAll(true)}>همه روشن</button>
              <button className="dc-btn" onClick={() => setAll(false)}>همه خاموش</button>
              <button className="dc-btn dc-btn--primary" onClick={save} disabled={!dirty || saving}>
                <Icon name="save" /> ذخیره دسترسی‌ها
              </button>
            </>
          )}
        </div>
      </div>

      <div className="dc-roleaccess-summary">
        دسترسی «{labelOf(role)}» به {onCount.toLocaleString('en-US')} بخش از {MODULE_ITEMS.length.toLocaleString('en-US')} بخش
        {dirty && <em className="dc-roleaccess-dirty"> — تغییرات ذخیره‌نشده</em>}
      </div>

      <div className="dc-roleaccess-grid">
        {MODULE_ITEMS.map((item) => (
          <label key={item.module} className={`dc-roleaccess-item${draft[item.module] ? ' on' : ''}${!canEdit ? ' locked' : ''}`}>
            <span className="dc-roleaccess-item-label">
              <Icon name={item.icon} /> {item.label}
            </span>
            <input type="checkbox" checked={!!draft[item.module]} disabled={!canEdit} onChange={() => toggle(item.module)} />
          </label>
        ))}
      </div>

      <p className="dc-settings-hint" style={{ marginTop: 14 }}>
        تیک روشن = دسترسی کامل به آن بخش · تیک خاموش = بدون دسترسی. تغییرات با دکمهٔ «ذخیره دسترسی‌ها» ثبت می‌شود و برای همهٔ
        کاربرانِ آن سمت اعمال می‌گردد. «مدیر مطب» همیشه به همهٔ بخش‌ها دسترسی کامل دارد. برای تنظیم دقیق‌تر (فقط مشاهده / بدون حذف)
        از تب «سطح دسترسی نقش‌ها» استفاده کنید.
      </p>
    </div>
  );
}
