import { useCallback, useEffect, useRef, useState } from 'react';
import { problemsApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import Icon from '../../common/Icon.jsx';
import Modal from '../../common/Modal.jsx';
import FormField from '../../common/FormField.jsx';
import DateField from '../../common/DateField.jsx';
import { displayDate, jalaliOf, todayIso } from '../../../utils/jalaliClient.js';

// «فهرست مسائل و سیر بیماری» — the POMR problem list inside the patient
// record: each «مسئله» is a clinical problem the DOCTOR stated (a diagnosis,
// symptom or state, in their own words), and the visits linked to it
// reconstruct its course (سیر بیماری). Doctrine: software never creates or
// infers a problem and never picks its status — the physician asserts and
// transitions (including reopening a resolved one). Problems are append-only:
// there is no delete button; a finished problem is set «برطرف‌شده» or
// «غیرفعال». Chaining a visit to a problem happens in the visit form — that
// UI is a later round; this tab shows the course columns the links produce.

const PROBLEM_STATUS = {
  active: { label: 'فعال', tone: 'info' },
  controlled: { label: 'کنترل‌شده', tone: 'purple' },
  resolved: { label: 'برطرف‌شده', tone: 'success' },
  inactive: { label: 'غیرفعال', tone: 'muted' },
};

const FILTERS = [
  { key: 'all', label: 'همه' },
  { key: 'active', label: 'فعال' },
  { key: 'controlled', label: 'کنترل‌شده' },
  { key: 'resolved', label: 'برطرف‌شده' },
  { key: 'inactive', label: 'غیرفعال' },
];

export default function ProblemsTab({ patient, canEdit }) {
  const { showError, showToast } = useToast();
  const [problems, setProblems] = useState(null); // null = loading
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null); // null | 'new' | a problem row

  // Stale-guard: a slow response for the previous patient must not land on
  // the one now on screen (same pattern as the other patient tabs).
  const liveId = useRef(patient?.id);
  liveId.current = patient?.id;

  const load = useCallback(() => {
    problemsApi
      .list(patient.id)
      .then((body) => {
        if (String(patient.id) !== String(liveId.current)) return;
        setProblems(body.problems || []);
      })
      .catch(showError);
  }, [patient.id, showError]);

  useEffect(() => { load(); }, [load]);

  if (problems === null) return <p className="dc-empty">در حال بارگذاری…</p>;

  const visible = filter === 'all' ? problems : problems.filter((p) => p.status === filter);

  return (
    <div className="dc-visits">
      <div className="dc-visits-toolbar">
        {canEdit && (
          <button className="dc-btn dc-btn--primary" onClick={() => setEditing('new')}>
            <Icon name="add" /> افزودن مسئله
          </button>
        )}
        {FILTERS.map((f) => (
          <button
            key={f.key}
            className={`dc-btn${filter === f.key ? ' dc-btn--primary' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <p className="dc-visits-hint">
        هر «مسئله» را پزشک به قول خودش ثبت می‌کند و نرم‌افزار خودش مسئله‌ای نمی‌سازد؛ حذف هم نمی‌شود — برای پایان سیر، وضعیت را «برطرف‌شده» یا «غیرفعال» کنید. ویزیت‌ها به مسئله زنجیر می‌شوند تا سیر بیماری بازسازی شود.
      </p>

      {problems.length === 0 ? (
        <p className="dc-empty">
          هنوز مسئله‌ای ثبت نشده — اولین مسئله (مثلاً «دیابت نوع ۲») را اضافه کنید تا ویزیت‌ها به آن زنجیر شوند.
        </p>
      ) : visible.length === 0 ? (
        <p className="dc-empty">مسئله‌ای با این وضعیت نیست.</p>
      ) : (
        <ul className="dc-visits-list">
          {visible.map((p) => {
            const st = PROBLEM_STATUS[p.status] || { label: p.statusDisplay || p.status, tone: 'muted' };
            return (
              <li key={p.id} className="dc-visits-item dc-visits-item--col">
                <div className="dc-visits-item-row">
                  <div className="dc-visits-main">
                    <strong>{p.title}</strong>
                    <small>
                      شروع: {p.onsetDateDisplay ? displayDate(p.onsetDateDisplay) : '—'}
                      {' · '}
                      {p.encounterCount > 0
                        ? `${p.encounterCount} ویزیت پیوندی${p.lastEncounterDate ? ` · آخرین ${displayDate(p.lastEncounterDate)}` : ''}`
                        : 'بدون ویزیت پیوندی'}
                    </small>
                  </div>
                  <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                  {canEdit && (
                    <button className="dc-btn-icon" title="ویرایش مسئله" onClick={() => setEditing(p)}>
                      <Icon name="edit" />
                    </button>
                  )}
                </div>
                {p.note && <small className="dc-visits-res-text" style={{ padding: '0 2px' }}>{p.note}</small>}
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <ProblemFormModal
          patient={patient}
          problem={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            showToast('مسئله ذخیره شد.', 'success');
            load();
          }}
        />
      )}
    </div>
  );
}

// Add/edit one clinician-asserted problem. The patient is fixed (this tab
// belongs to one record); status is the doctor's call, including reopening a
// resolved problem — no state machine is imposed client-side either.
function ProblemFormModal({ patient, problem, onClose, onSaved }) {
  const { showError } = useToast();
  const [title, setTitle] = useState(problem?.title || '');
  const [status, setStatus] = useState(problem?.status || 'active');
  const [onsetDate, setOnsetDate] = useState(problem?.onsetDate || '');
  const [note, setNote] = useState(problem?.note || '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  const submit = async () => {
    if (!title.trim()) { setError('عنوان مسئله الزامی است.'); return; }
    setBusy(true);
    try {
      const payload = { title: title.trim(), status, onsetDate: onsetDate || null, note: note.trim() };
      if (problem) await problemsApi.update(problem.id, payload);
      else await problemsApi.create({ patientId: patient.id, ...payload });
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={problem ? `ویرایش مسئله — ${patient.name}` : `افزودن مسئله — ${patient.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>
            {problem ? 'ذخیرهٔ تغییرات' : 'ثبت مسئله'}
          </button>
        </>
      }
    >
      <p className="dc-visits-hint">
        مسئله را پزشک به قول خودش ثبت می‌کند (تشخیص، علامت یا وضعیت)؛ حذف نمی‌شود — برای بستن سیر، وضعیت را «برطرف‌شده» یا «غیرفعال» کنید.
      </p>
      <FormField label="عنوان مسئله" error={error}>
        <input
          className="dc-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="مثلاً: دیابت نوع ۲"
          autoFocus
        />
      </FormField>
      <FormField label="وضعیت">
        <select className="dc-select" value={status} onChange={(e) => setStatus(e.target.value)}>
          {Object.entries(PROBLEM_STATUS).map(([key, cfg]) => (
            <option key={key} value={key}>{cfg.label}</option>
          ))}
        </select>
      </FormField>
      <FormField label="تاریخ شروع (اختیاری)">
        <DateField value={onsetDate} onChange={(iso) => setOnsetDate(iso || '')} fromYear={jy - 10} toYear={jy + 1} />
      </FormField>
      <FormField label="یادداشت (اختیاری)">
        <textarea className="dc-textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
    </Modal>
  );
}
