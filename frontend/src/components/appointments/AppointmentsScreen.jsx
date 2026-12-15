import { useEffect, useMemo, useState } from 'react';
import { appointmentsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import JalaliCalendar from '../common/JalaliCalendar.jsx';
import { APPT_STATUS } from '../../utils/constants.js';
import { addDays, dateInfo, isoToDate, todayIso, toFaDigits, weekDays, weekRangeLabel } from '../../utils/jalaliClient.js';
import AppointmentFormModal from './AppointmentFormModal.jsx';
import './AppointmentsScreen.css';

export default function AppointmentsScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canEdit = can('appointments', 'edit');
  const canDelete = can('appointments', 'full');

  const [selected, setSelected] = useState(todayIso());
  const [weekAppts, setWeekAppts] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [editingAppt, setEditingAppt] = useState(null);
  const [showCal, setShowCal] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const week = useMemo(() => weekDays(selected), [selected]);
  const weekStart = week[0].iso;
  const weekEnd = week[6].iso;

  const reload = () => appointmentsApi.list({ from: weekStart, to: weekEnd }).then(setWeekAppts).catch(showError);

  // Only refetch when the visible week changes, not on every same-week day click.
  useEffect(() => { reload(); }, [weekStart]);

  const countByDay = useMemo(() => {
    const map = {};
    for (const a of weekAppts) map[a.date] = (map[a.date] || 0) + 1;
    return map;
  }, [weekAppts]);

  const setStatus = async (id, status) => {
    try {
      await appointmentsApi.setStatus(id, status);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const remove = async (id) => {
    if (!(await confirm('این نوبت حذف شود؟'))) return;
    try {
      await appointmentsApi.remove(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const q = query.trim();
  const dayAppts = weekAppts
    .filter((a) => a.date === selected)
    .filter((a) => (!statusFilter || a.status === statusFilter))
    .filter((a) => (!q || [a.patientName, a.treatment, a.doctor].some((v) => v?.includes(q))));

  const selectedInfo = dateInfo(isoToDate(selected));
  const isTodaySelected = selected === todayIso();

  return (
    <div>
      <PageHeader
        title="تقویم و نوبت‌دهی"
        subtitle="مدیریت نوبت‌های روزانه"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> نوبت جدید
            </button>
          )
        }
      />

      <div className="dc-week-nav">
        <button className="dc-week-arrow" onClick={() => setSelected(addDays(selected, -7))} title="هفته قبل">
          <Icon name="chevron_right" />
        </button>
        <div className="dc-week-label-wrap">
          <button className="dc-week-label" onClick={() => setShowCal((s) => !s)} title="باز کردن تقویم">
            <Icon name="calendar_month" />
            {weekRangeLabel(week)}
            <Icon name="expand_more" className="dc-week-label-caret" />
          </button>
          {showCal && (
            <JalaliCalendar
              value={selected}
              onSelect={(iso) => setSelected(iso)}
              onClose={() => setShowCal(false)}
            />
          )}
        </div>
        <button className="dc-week-arrow" onClick={() => setSelected(addDays(selected, 7))} title="هفته بعد">
          <Icon name="chevron_left" />
        </button>
        {!isTodaySelected && (
          <button className="dc-btn dc-week-today" onClick={() => setSelected(todayIso())}>
            بازگشت به امروز
          </button>
        )}
      </div>

      <div className="dc-day-tabs">
        {week.map((d) => {
          const count = countByDay[d.iso] || 0;
          const active = selected === d.iso;
          return (
            <button
              key={d.iso}
              className={`dc-day-tab${active ? ' active' : ''}${d.isToday ? ' today' : ''}`}
              onClick={() => setSelected(d.iso)}
            >
              <span className="dc-day-weekday">{d.weekday}</span>
              <span className="dc-day-num">{d.dayNum} {d.isToday ? '(امروز)' : ''}</span>
              {count > 0 && <span className="dc-day-count">{toFaDigits(count)}</span>}
            </button>
          );
        })}
      </div>

      <div className="dc-filter-row">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی بیمار، نوع درمان یا پزشک…" />
        <select className="dc-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">همه وضعیت‌ها</option>
          {Object.entries(APPT_STATUS).map(([key, cfg]) => (
            <option key={key} value={key}>{cfg.label}</option>
          ))}
        </select>
      </div>

      <div className="dc-card dc-appt-panel">
        <div className="dc-appt-day-head">
          <div>
            <strong>{selectedInfo.weekday}</strong>
            <span>{selectedInfo.display}</span>
          </div>
          <span className="dc-appt-day-count">
            {dayAppts.length > 0 ? `${toFaDigits(dayAppts.length)} نوبت` : 'بدون نوبت'}
          </span>
        </div>

        {dayAppts.length === 0 ? (
          <p className="dc-empty">
            {weekAppts.filter((a) => a.date === selected).length === 0
              ? 'برای این روز نوبتی ثبت نشده است.'
              : 'نوبتی مطابق این جستجو یافت نشد.'}
          </p>
        ) : (
          <div className="dc-table-scroll">
            <table className="dc-table dc-table--cards">
              <thead>
                <tr>
                  <th>ساعت</th>
                  <th>بیمار</th>
                  <th>نوع درمان</th>
                  <th>پزشک</th>
                  <th>وضعیت</th>
                  {(canEdit || canDelete) && <th></th>}
                </tr>
              </thead>
              <tbody>
                {dayAppts.map((a) => {
                  const st = APPT_STATUS[a.status] || { label: a.status, tone: 'muted' };
                  return (
                    <tr key={a.id} className={`dc-appt-row dc-appt-row--${st.tone}`}>
                      <td className="dc-appt-time" data-label="ساعت">{a.time}</td>
                      <td data-label="بیمار">{a.patientName}</td>
                      <td data-label="نوع درمان">{a.treatment}</td>
                      <td data-label="پزشک">{a.doctor || '—'}</td>
                      <td data-label="وضعیت">
                        {canEdit ? (
                          <select
                            className={`dc-select dc-status-select dc-badge--${st.tone}`}
                            value={a.status}
                            onChange={(e) => setStatus(a.id, e.target.value)}
                            style={{ border: 0, fontWeight: 700 }}
                          >
                            {Object.entries(APPT_STATUS).map(([key, cfg]) => (
                              <option key={key} value={key}>{cfg.label}</option>
                            ))}
                          </select>
                        ) : (
                          <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                        )}
                      </td>
                      {(canEdit || canDelete) && (
                        <td data-label="">
                          <div style={{ display: 'flex', gap: 4 }}>
                            {canEdit && (
                              <button className="dc-btn-icon" onClick={() => setEditingAppt(a)} title="ویرایش">
                                <Icon name="edit" />
                              </button>
                            )}
                            {canDelete && (
                              <button className="dc-btn-icon" onClick={() => remove(a.id)} title="حذف">
                                <Icon name="delete" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(showForm || editingAppt) && (
        <AppointmentFormModal
          appt={editingAppt}
          defaultDate={selected}
          onClose={() => { setShowForm(false); setEditingAppt(null); }}
          onSaved={() => {
            setShowForm(false);
            setEditingAppt(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
