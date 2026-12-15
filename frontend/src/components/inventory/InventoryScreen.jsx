import { useEffect, useMemo, useState } from 'react';
import { inventoryApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { fmtMoney, moneyUnit } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';
import { INVENTORY_CATEGORIES } from '../../utils/constants.js';
import InventoryFormModal from './InventoryFormModal.jsx';
import StockMovementModal from './StockMovementModal.jsx';
import InventoryHistoryModal from './InventoryHistoryModal.jsx';
import './InventoryScreen.css';

export default function InventoryScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canEdit = can('inventory', 'edit');
  const canDelete = can('inventory', 'full');
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [movement, setMovement] = useState(null);
  const [historyItem, setHistoryItem] = useState(null);
  const [query, setQuery] = useState('');

  const reload = () => {
    inventoryApi.list().then(setItems).catch(showError);
    inventoryApi.summary().then(setSummary).catch(showError);
  };
  useEffect(() => { reload(); }, []);

  const remove = async (id) => {
    if (!(await confirm('این کالا از انبار حذف شود؟'))) return;
    try {
      await inventoryApi.remove(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const q = query.trim();
  const filtered = items.filter((it) => {
    if (categoryFilter && it.category !== categoryFilter) return false;
    if (q && !`${it.name} ${it.brand} ${it.supplier} ${it.lot}`.includes(q)) return false;
    return true;
  });
  const grouped = useMemo(() => {
    const map = new Map();
    for (const it of filtered) {
      if (!map.has(it.category)) map.set(it.category, []);
      map.get(it.category).push(it);
    }
    return map;
  }, [filtered]);

  return (
    <div>
      <PageHeader
        title="انبارداری مطب"
        subtitle="موجودی مواد و تجهیزات مطب"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> کالای جدید
            </button>
          )
        }
      />

      <div className="dc-grid dc-stat-grid" style={{ marginBottom: 20 }}>
        <div className="dc-card" style={{ padding: 16 }}>
          <div className="dc-stat-label">تعداد اقلام</div>
          <div className="dc-stat-value">{summary?.totalItems ?? '—'}</div>
        </div>
        <div className="dc-card" style={{ padding: 16 }}>
          <div className="dc-stat-label">ارزش کل انبار ({moneyUnit()})</div>
          <div className="dc-stat-value">{summary ? fmtMoney(summary.totalValue) : '—'}</div>
        </div>
        <div className="dc-card" style={{ padding: 16 }}>
          <div className="dc-stat-label">رو به اتمام</div>
          <div className="dc-stat-value" style={{ color: 'var(--danger)' }}>{summary?.lowStockCount ?? '—'}</div>
        </div>
        <div className="dc-card" style={{ padding: 16 }}>
          <div className="dc-stat-label">نزدیک انقضا / منقضی</div>
          <div className="dc-stat-value" style={{ color: 'var(--warn)' }}>{summary ? summary.expiringSoonCount + summary.expiredCount : '—'}</div>
        </div>
      </div>

      <div className="dc-filter-row">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام کالا، برند یا تأمین‌کننده…" />
      </div>

      <div className="dc-filter-group" style={{ marginBottom: 16 }}>
        <button className={`dc-filter-btn${!categoryFilter ? ' active' : ''}`} onClick={() => setCategoryFilter('')}>همه دسته‌ها</button>
        {INVENTORY_CATEGORIES.map((c) => (
          <button key={c} className={`dc-filter-btn${categoryFilter === c ? ' active' : ''}`} onClick={() => setCategoryFilter(c)}>
            {c}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="dc-empty">کالایی مطابق این جستجو یافت نشد.</p>
      ) : (
        Array.from(grouped.entries()).map(([category, rows]) => (
          <div key={category} className="dc-card dc-inventory-group">
            <h3>{category} <span>({rows.length} قلم)</span></h3>
            <div className="dc-table-scroll">
              <table className="dc-table dc-table--cards">
                <thead>
                  <tr>
                    <th>نام کالا</th>
                    <th>برند</th>
                    <th>تأمین‌کننده</th>
                    <th>بچ</th>
                    <th>انقضا</th>
                    <th>موجودی</th>
                    <th>قیمت واحد</th>
                    <th>ارزش</th>
                    {(canEdit || canDelete) && <th></th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((it) => (
                    <tr key={it.id}>
                      <td data-label="نام کالا">{it.name}</td>
                      <td data-label="برند">{it.brand}</td>
                      <td data-label="تأمین‌کننده">{it.supplier}</td>
                      <td data-label="بچ">{it.lot}</td>
                      <td data-label="انقضا" style={{ color: it.expired ? 'var(--danger)' : it.expSoon ? 'var(--warn)' : undefined, fontWeight: it.expired || it.expSoon ? 700 : undefined }}>
                        {displayDate(it.expiry) || '—'}
                        {it.expired ? ' (منقضی)' : it.expSoon ? ' (نزدیک انقضا)' : ''}
                      </td>
                      <td data-label="موجودی" style={{ color: it.low ? 'var(--danger)' : undefined, fontWeight: it.low ? 700 : undefined }}>
                        {it.qty} {it.unit}
                        {it.low && ' (کم)'}
                      </td>
                      <td data-label="قیمت واحد">{fmtMoney(it.price)}</td>
                      <td data-label="ارزش">{fmtMoney(it.value)}</td>
                      {(canEdit || canDelete) && (
                        <td data-label="" style={{ display: 'flex', gap: 4 }}>
                          {canEdit && (
                            <>
                              <button className="dc-btn-icon" onClick={() => setMovement({ item: it, type: 'in' })} title="ورود کالا">
                                <Icon name="add_box" />
                              </button>
                              <button className="dc-btn-icon" onClick={() => setMovement({ item: it, type: 'out' })} title="خروج کالا">
                                <Icon name="remove_circle" />
                              </button>
                            </>
                          )}
                          <button className="dc-btn-icon" onClick={() => setHistoryItem(it)} title="تاریخچه">
                            <Icon name="history" />
                          </button>
                          {canEdit && (
                            <button className="dc-btn-icon" onClick={() => setEditItem(it)} title="ویرایش">
                              <Icon name="edit" />
                            </button>
                          )}
                          {canDelete && (
                            <button className="dc-btn-icon" onClick={() => remove(it.id)} title="حذف">
                              <Icon name="delete" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}

      {showForm && (
        <InventoryFormModal
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            reload();
          }}
        />
      )}

      {editItem && (
        <InventoryFormModal
          item={editItem}
          onClose={() => setEditItem(null)}
          onSaved={() => {
            setEditItem(null);
            reload();
          }}
        />
      )}

      {movement && (
        <StockMovementModal
          item={movement.item}
          type={movement.type}
          onClose={() => setMovement(null)}
          onSaved={() => {
            setMovement(null);
            reload();
          }}
        />
      )}

      {historyItem && <InventoryHistoryModal item={historyItem} onClose={() => setHistoryItem(null)} />}
    </div>
  );
}
