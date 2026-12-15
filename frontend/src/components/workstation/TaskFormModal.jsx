import { useEffect, useMemo, useState } from 'react';
import { patientsApi, labFollowupApi, workstationApi, deskApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import DateField from '../common/DateField.jsx';
import { FOLLOWUP_PRIORITY, TASK_REPEAT_PRESETS } from '../../utils/constants.js';
import { todayIso, addDays } from '../../utils/jalaliClient.js';

// Quick structured task entry (workstation mission §5): typing is the
// exception, not the rule — the title offers the user's OWN configurable
// personal templates as one-click chips (managed in «کارهای شخصی ← قالب‌ها»),
// the due moment is quick-day chips + a no-typing Jalali picker + a
// quarter-hour select, and responsibility/repeat/review are explicit
// structured choices. Nothing here records a clinical answer by itself: the
// form only creates the task row, with an explicit save button and a saved
// confirmation.

const TIME_OPTIONS = [];
for (let h = 0; h < 24; h += 1) {
  for (let m = 0; m < 60; m += 15) {
    TIME_OPTIONS.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  }
}

export default function TaskFormModal({ fixedPatient, onClose, onSaved, defaultAssignee }) {
  const { showError, showToast } = useToast();

  // fixedPatient comes as { patientId, patientName } from the workstation
  // panel (or opens patient-less for the generic «اقدام جدید» entry).
  const [patient, setPatient] = useState(fixedPatient ? { id: fixedPatient.patientId, name: fixedPatient.patientName } : null);
  const [patientQuery, setPatientQuery] = useState('');
  const [patientHits, setPatientHits] = useState(null);
  const [templates, setTemplates] = useState(null);
  const [assignees, setAssignees] = useState(null);

  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState(todayIso());
  const [dueTime, setDueTime] = useState('');
  const [priority, setPriority] = useState('normal');
  const [assignedTo, setAssignedTo] = useState(defaultAssignee != null ? String(defaultAssignee) : '');
  const [repeatMinutes, setRepeatMinutes] = useState('');
  const [reviewRequired, setReviewRequired] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    workstationApi.assignees().then(setAssignees).catch(() => setAssignees([]));
    // The user's personal templates double as the configurable quick-title
    // catalog — the clinician curates them themselves (no PHI inside).
    deskApi.listTemplates().then(setTemplates).catch(() => setTemplates([]));
  }, []);

  const searchPatients = (q) => {
    setPatientQuery(q);
    if (!q.trim()) return setPatientHits(null);
    patientsApi
      .list(q.trim())
      .then((rows) => setPatientHits(rows.slice(0, 6)))
      .catch(showError);
  };

  const canSave = !!patient?.id && title.trim().length > 0 && !busy;

  const submit = async (e) => {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    try {
      await labFollowupApi.createTask({
        patientId: patient.id,
        title: title.trim(),
        dueDate,
        dueTime,
        priority,
        assignedTo: assignedTo || null,
        repeatMinutes: repeatMinutes ? Number(repeatMinutes) : null,
        reviewRequired,
      });
      showToast('اقدام ثبت شد.', 'success');
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const quickDays = useMemo(
    () => [
      { label: 'امروز', iso: todayIso() },
      { label: 'فردا', iso: addDays(todayIso(), 1) },
      { label: 'پس‌فردا', iso: addDays(todayIso(), 2) },
    ],
    []
  );

  return (
    <Modal title={fixedPatient ? `اقدام جدید برای «${fixedPatient.patientName}»` : 'اقدام جدید'} onClose={onClose} width={560}>
      <form onSubmit={submit} className="dc-ws-taskform">
        {!fixedPatient && (
          <div className="dc-field">
            <label>بیمار</label>
            {patient ? (
              <div className="dc-ws-taskform__picked">
                <strong>{patient.name}</strong>
                <button type="button" className="dc-btn" onClick={() => { setPatient(null); setPatientHits(null); }}>
                  تغییر
                </button>
              </div>
            ) : (
              <>
                <SearchInput value={patientQuery} onChange={searchPatients} placeholder="جستجوی بیمار…" autoFocus />
                {patientHits && (
                  <div className="dc-ws-addlist">
                    {patientHits.length === 0 ? (
                      <p className="dc-empty">بیماری یافت نشد.</p>
                    ) : (
                      patientHits.map((p) => (
                        <button key={p.id} type="button" className="dc-ws-addlist__item" onClick={() => setPatient({ id: p.id, name: p.name })}>
                          <strong>{p.name}</strong>
                          <small>کد {p.code}</small>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <div className="dc-field">
          <label>عنوان اقدام</label>
          {templates === null ? (
            <p className="dc-empty">…</p>
          ) : templates.length > 0 ? (
            <div className="dc-ws-chips" data-testid="ws-template-chips">
              {templates.slice(0, 10).map((tpl) => (
                <button key={tpl.id} type="button" className="dc-chip" onClick={() => setTitle(tpl.title)} title={tpl.body || tpl.title}>
                  {tpl.title}
                </button>
              ))}
            </div>
          ) : (
            <p className="dc-ws-taskform__hint">
              برای پرکردن سریع عنوان، قالب‌های شخصی خود را در «کارهای شخصی ← قالب‌ها» بسازید.
            </p>
          )}
          <input
            className="dc-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="مثلاً: پایش قند خون"
            autoFocus={!!fixedPatient}
          />
        </div>

        <div className="dc-ws-taskform__row">
          <div className="dc-field">
            <label>تاریخ سررسید</label>
            <div className="dc-ws-chips">
              {quickDays.map((d) => (
                <button key={d.iso} type="button" className={`dc-chip${dueDate === d.iso ? ' dc-chip--on' : ''}`} onClick={() => setDueDate(d.iso)}>
                  {d.label}
                </button>
              ))}
            </div>
            <DateField value={dueDate} onChange={setDueDate} />
          </div>
          <div className="dc-field">
            <label>ساعت سررسید (اختیاری)</label>
            <select className="dc-select" value={dueTime} onChange={(e) => setDueTime(e.target.value)}>
              <option value="">بدون ساعت مشخص</option>
              {TIME_OPTIONS.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="dc-ws-taskform__row">
          <div className="dc-field">
            <label>اولویت</label>
            <div className="dc-ws-chips">
              {Object.entries(FOLLOWUP_PRIORITY).map(([key, cfg]) => (
                <button key={key} type="button" className={`dc-chip${priority === key ? ' dc-chip--on' : ''}`} onClick={() => setPriority(key)}>
                  {cfg.label}
                </button>
              ))}
            </div>
          </div>
          <div className="dc-field">
            <label>مسئول اجرا</label>
            <select className="dc-select" value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}>
              <option value="">تعیین‌نشده</option>
              {(assignees || []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.roleLabel})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="dc-ws-taskform__row">
          <div className="dc-field">
            <label>تکرار (اختیاری)</label>
            <select className="dc-select" value={repeatMinutes} onChange={(e) => setRepeatMinutes(e.target.value)}>
              <option value="">بدون تکرار</option>
              {TASK_REPEAT_PRESETS.map((p) => (
                <option key={p.minutes} value={p.minutes}>{p.label}</option>
              ))}
            </select>
            <small className="dc-ws-taskform__hint">نوبت بعدی فقط در لحظهٔ «انجام شد» ساخته می‌شود.</small>
          </div>
          <div className="dc-field">
            <label>بازبینی پزشک</label>
            <label className="dc-ws-taskform__check">
              <input type="checkbox" checked={reviewRequired} onChange={(e) => setReviewRequired(e.target.checked)} />
              اجرا کافی نیست؛ پس از انجام، ثبت تصمیم پزشک لازم است
            </label>
          </div>
        </div>

        <div className="dc-modal-foot-inline">
          <button type="button" className="dc-btn" onClick={onClose}>انصراف</button>
          <button type="submit" className="dc-btn dc-btn--primary" disabled={!canSave}>
            <Icon name="save" /> ثبت اقدام
          </button>
        </div>
      </form>
    </Modal>
  );
}
