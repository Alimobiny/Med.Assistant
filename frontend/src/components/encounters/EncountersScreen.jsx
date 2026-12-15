import { useEffect, useState } from 'react';
import { encountersApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { ENCOUNTER_STATUS } from '../../utils/constants.js';
import EncounterFormModal from './EncounterFormModal.jsx';
import EncounterDetailModal from './EncounterDetailModal.jsx';
import './EncountersScreen.css';

// «ویزیت‌های بالینی» — the visit list. Server-side this is gated on the
// patients module (view/edit) exactly like the tooth chart and treatment
// plans; rows come from GET /api/encounters (minimal: no clinical note text —
// the detail modal fetches the full record).

function stampLabel(stamp) {
  if (!stamp?.at) return '—';
  return stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date;
}

export default function EncountersScreen() {
  const { showError, showToast } = useToast();
  const { can } = useAuth();
  const canEdit = can('patients', 'edit');

  const [rows, setRows] = useState(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);

  const reload = () => {
    const params = {};
    const q = query.trim();
    if (q) params.q = q;
    if (statusFilter) params.status = statusFilter;
    encountersApi
      .list(params)
      .then(setRows)
      .catch((err) => {
        showError(err);
        setRows([]);
      });
  };

  useEffect(() => { reload(); }, [query, statusFilter]);

  const setStatus = async (row, status) => {
    try {
      await encountersApi.update(row.id, { status });
      showToast('وضعیت ویزیت به‌روزرسانی شد.', 'success');
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const openDetail = (row) => encountersApi.get(row.id).then(setViewing).catch(showError);

  return (
    <div>
      <PageHeader
        title="ویزیت‌های بالینی"
        subtitle="ثبت و پیگیری جلسه‌های ویزیت بیماران — مستقل از نوبت و طرح درمان"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> ویزیت جدید
            </button>
          )
        }
      />

      <div className="dc-filter-row">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام بیمار یا شکایت اصلی…" />
        <select className="dc-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">همه وضعیت‌ها</option>
          {Object.entries(ENCOUNTER_STATUS).map(([key, cfg]) => (
            <option key={key} value={key}>{cfg.label}</option>
          ))}
        </select>
      </div>

      {rows === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : rows.length === 0 ? (
        <div className="dc-card dc-enc-empty">
          <Icon name="event_note" />
          <p>{query || statusFilter ? 'ویزیتی مطابق این جستجو یافت نشد.' : 'هنوز ویزیتی ثبت نشده است. با «ویزیت جدید» اولین ویزیت را بسازید.'}</p>
        </div>
      ) : (
        <div className="dc-card">
          <div className="dc-table-scroll">
            <table className="dc-table dc-table--cards">
              <thead>
                <tr>
                  <th>بیمار</th>
                  <th>تاریخ و ساعت</th>
                  <th>شکایت اصلی</th>
                  <th>وضعیت</th>
                  <th>آخرین به‌روزرسانی</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = ENCOUNTER_STATUS[r.status] || { label: r.status, tone: 'muted' };
                  return (
                    <tr key={r.id}>
                      <td data-label="بیمار">
                        <strong>{r.patientName}</strong>
                        <small className="dc-enc-code">کد {r.patientCode}</small>
                      </td>
                      <td data-label="تاریخ و ساعت">
                        {r.dateDisplay}{r.time ? ` — ${r.time}` : ''}
                      </td>
                      <td data-label="شکایت اصلی" className="dc-enc-complaint">
                        {r.chiefComplaint || '—'}
                      </td>
                      <td data-label="وضعیت">
                        {canEdit ? (
                          <select
                            className={`dc-select dc-status-select dc-badge--${st.tone}`}
                            value={r.status}
                            onChange={(e) => setStatus(r, e.target.value)}
                            style={{ border: 0, fontWeight: 700 }}
                          >
                            {Object.entries(ENCOUNTER_STATUS).map(([key, cfg]) => (
                              <option key={key} value={key}>{cfg.label}</option>
                            ))}
                          </select>
                        ) : (
                          <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                        )}
                      </td>
                      <td data-label="آخرین به‌روزرسانی" className="dc-enc-updated">{stampLabel(r.updatedAt)}</td>
                      <td data-label="">
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button className="dc-btn-icon" onClick={() => openDetail(r)} title="جزئیات">
                            <Icon name="visibility" />
                          </button>
                          {canEdit && (
                            <button
                              className="dc-btn-icon"
                              onClick={() => encountersApi.get(r.id).then(setEditing).catch(showError)}
                              title="ویرایش"
                            >
                              <Icon name="edit" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(showForm || editing) && (
        <EncounterFormModal
          encounter={editing}
          onClose={() => { setShowForm(false); setEditing(null); }}
          onSaved={() => {
            setShowForm(false);
            setEditing(null);
            showToast('ویزیت ذخیره شد.', 'success');
            reload();
          }}
        />
      )}
      {viewing && (
        <EncounterDetailModal
          encounter={viewing}
          canEdit={canEdit}
          onClose={() => setViewing(null)}
          onEdit={() => { setEditing(viewing); setViewing(null); }}
        />
      )}
    </div>
  );
}
