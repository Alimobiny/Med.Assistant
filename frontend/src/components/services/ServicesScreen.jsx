import { useEffect, useState } from 'react';
import { servicesApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { fmtMoney } from '../../utils/format.js';
import ServiceFormModal from './ServiceFormModal.jsx';

export default function ServicesScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canEdit = can('services', 'edit');
  const canDelete = can('services', 'full');
  const [services, setServices] = useState([]);
  const [editing, setEditing] = useState(undefined);
  const [showInactive, setShowInactive] = useState(false);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  const reload = () => servicesApi.list().then(setServices).catch(showError);
  useEffect(() => { reload(); }, []);

  const insurerCols = services.length ? Object.keys(services[0].shares) : [];
  const categories = [...new Set(services.map((s) => s.category))];
  const q = query.trim();
  const rows = services.filter((s) => {
    if (!showInactive && !s.active) return false;
    if (categoryFilter && s.category !== categoryFilter) return false;
    if (q && !s.name.includes(q)) return false;
    return true;
  });

  const remove = async (id) => {
    if (!(await confirm('این خدمت برای همیشه حذف شود؟ به‌جای حذف می‌توانید آن را غیرفعال کنید.'))) return;
    try {
      await servicesApi.remove(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const toggleActive = async (s) => {
    try {
      await servicesApi.setActive(s.id, !s.active);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="خدمات و تعرفه‌ها"
        subtitle="تعریف نوع درمان، قیمت و سهم بیمار به تفکیک بیمه"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setEditing(null)}>
              <Icon name="add" /> خدمت جدید
            </button>
          )
        }
      />

      <div className="dc-filter-row">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام خدمت…" />
        <select className="dc-select" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">همه دسته‌ها</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-soft)' }}>
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          نمایش خدمات غیرفعال
        </label>
      </div>

      <div className="dc-card" style={{ padding: 8, overflowX: 'auto' }}>
        {rows.length === 0 ? (
          <p className="dc-empty" style={{ padding: 16 }}>خدمتی مطابق این جستجو یافت نشد.</p>
        ) : (
          <table className="dc-table dc-table--cards">
            <thead>
              <tr>
                <th>نام خدمت</th>
                <th>دسته</th>
                <th>قیمت آزاد</th>
                {insurerCols.map((c) => (
                  <th key={c}>{c}</th>
                ))}
                <th>وضعیت</th>
                {(canEdit || canDelete) && <th></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} style={{ opacity: s.active ? 1 : 0.55 }}>
                  <td data-label="نام خدمت">{s.name}</td>
                  <td data-label="دسته">{s.category}</td>
                  <td data-label="قیمت آزاد">{fmtMoney(s.price)}</td>
                  {insurerCols.map((c) => (
                    <td key={c} data-label={`سهم بیمار — ${c}`}>{fmtMoney(s.shares[c])}</td>
                  ))}
                  <td data-label="وضعیت">
                    <button
                      className="dc-badge"
                      style={{ background: s.active ? 'var(--success-bg)' : 'var(--border-soft)', color: s.active ? 'var(--success)' : 'var(--text-mute)', border: 0, cursor: canEdit ? 'pointer' : 'default' }}
                      onClick={() => canEdit && toggleActive(s)}
                    >
                      {s.active ? 'فعال' : 'غیرفعال'}
                    </button>
                  </td>
                  {(canEdit || canDelete) && (
                    <td data-label="" style={{ display: 'flex', gap: 4 }}>
                      {canEdit && (
                        <button className="dc-btn-icon" onClick={() => setEditing(s)}>
                          <Icon name="edit" />
                        </button>
                      )}
                      {canDelete && (
                        <button className="dc-btn-icon" onClick={() => remove(s.id)}>
                          <Icon name="delete" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing !== undefined && (
        <ServiceFormModal
          service={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}
