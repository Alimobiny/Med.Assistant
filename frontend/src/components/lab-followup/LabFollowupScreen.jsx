import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { labFollowupApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import DateField from '../common/DateField.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { jalaliOf, todayIso } from '../../utils/jalaliClient.js';
import { toEnDigits } from '../../utils/format.js';
import {
  LAB_REQUEST_STATUS, LAB_CATEGORY, LAB_REVIEW_ACTION, FOLLOWUP_PRIORITY,
} from '../../utils/constants.js';
import LabReportPrint from './prints/LabReportPrint.jsx';
import './LabFollowupScreen.css';

// «پیگیری نتایج» — blueprint stage 2. Three queues: requests, results
// (review-first: an abnormal result is not done until reviewed with a
// recorded action), and follow-up tasks. The app ORGANIZES; it never infers
// abnormality or suggests treatment (is_abnormal is the clinician's flag).

const TABS = [
  { id: 'results', label: 'نتایج' },
  { id: 'requests', label: 'درخواست‌ها' },
  { id: 'tasks', label: 'کارهای پیگیری' },
  // «جواب آزمایش» — the per-patient view: one patient's results on a
  // printable sheet (prints/LabReportPrint).
  { id: 'report', label: 'جواب آزمایش' },
];

function stampLabel(stamp) {
  return stamp?.date ? (stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date) : '—';
}

export default function LabFollowupScreen() {
  const { showError, showToast } = useToast();
  const { can } = useAuth();
  const canEdit = can('patients', 'edit');
  // S03: recording/reviewing results share the clinical capability with the
  // physician decision — one gate, exactly as wide as the backend.
  const canDecide = can('clinical', 'edit');
  const [searchParams] = useSearchParams();

  const [tab, setTab] = useState('results');
  const [summary, setSummary] = useState(null);
  const [results, setResults] = useState(null);
  const [requests, setRequests] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [query, setQuery] = useState('');
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [reviewing, setReviewing] = useState(null);
  const [recordingFor, setRecordingFor] = useState(null);
  const [closingFor, setClosingFor] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const pendingFocus = useRef(null);

  // Deep links from desktop notifications / the attention center:
  // ?focus=result-<id> lands on the unreviewed result (review modal when the
  // user may edit), ?focus=task-<id> on the task row.
  useEffect(() => {
    const focus = searchParams.get('focus');
    if (focus) pendingFocus.current = focus;
  }, [searchParams]);

  useEffect(() => {
    const focus = pendingFocus.current;
    if (!focus || results === null) return;
    if (focus.startsWith('result-')) {
      const id = Number(focus.slice(7));
      const row = results.find((r) => r.id === id);
      if (row) {
        pendingFocus.current = null;
        setTab('results');
        setHighlightId(id);
        if (canDecide) setReviewing(row);
        setTimeout(() => document.querySelector(`[data-row-id="result-${id}"]`)?.scrollIntoView({ block: 'center' }), 50);
      }
    }
  }, [results, canDecide]);

  useEffect(() => {
    const focus = pendingFocus.current;
    if (!focus || tasks === null || !focus.startsWith('task-')) return;
    const id = Number(focus.slice(5));
    if (tasks.some((t) => t.id === id)) {
      pendingFocus.current = null;
      setTab('tasks');
      setHighlightId(id);
      setTimeout(() => document.querySelector(`[data-row-id="task-${id}"]`)?.scrollIntoView({ block: 'center' }), 50);
    }
  }, [tasks]);


  const reloadSummary = () => labFollowupApi.summary().then(setSummary).catch(showError);
  const reloadResults = () => labFollowupApi.listResults({ state: 'unreviewed' }).then(setResults).catch(showError);
  const reloadRequests = () => labFollowupApi.listRequests({}).then(setRequests).catch(showError);
  const reloadTasks = () => labFollowupApi.listTasks({ state: 'open' }).then(setTasks).catch(showError);

  useEffect(() => {
    reloadSummary();
    reloadResults();
    reloadRequests();
    reloadTasks();
  }, []);

  const reloadAll = () => {
    reloadSummary();
    reloadResults();
    reloadRequests();
    reloadTasks();
  };

  const setStatus = async (row, status) => {
    try {
      await labFollowupApi.updateRequest(row.id, { status });
      showToast('وضعیت درخواست به‌روزرسانی شد.', 'success');
      reloadRequests();
      reloadSummary();
    } catch (err) {
      showError(err);
    }
  };

  const completeTask = async (t) => {
    try {
      await labFollowupApi.completeTask(t.id);
      showToast('کار انجام‌شده علامت خورد.', 'success');
      reloadTasks();
      reloadSummary();
    } catch (err) {
      showError(err);
    }
  };

  const q = query.trim();
  const filterRows = (rows) => (rows || []).filter((r) => !q || [r.patientName, r.title, r.requestTitle].some((v) => v?.includes(q)));

  return (
    // dc-lf-screen--report scopes the lab report's @media print deny-list
    // (prints/LabReportPrint.css) to the report tab.
    <div className={`dc-lf-screen${tab === 'report' ? ' dc-lf-screen--report' : ''}`}>
      <PageHeader
        title="پیگیری نتایج"
        subtitle="آزمایش و تصویربرداری — از درخواست تا بازبینی و بستن"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowRequestForm(true)}>
              <Icon name="add" /> درخواست جدید
            </button>
          )
        }
      />

      {summary && (summary.unreviewedResults > 0 || summary.overdueRequests > 0 || summary.overdueTasks > 0) && (
        <div className="dc-card dc-lf-alert">
          <Icon name="notification_important" />
          <span>
            {summary.unreviewedResults > 0 && `${summary.unreviewedResults} نتیجهٔ بررسی‌نشده`}
            {summary.abnormalOpen > 0 && ` (${summary.abnormalOpen} غیرطبیعی)`}
            {summary.unreviewedResults > 0 && summary.overdueRequests + summary.overdueTasks > 0 && ' · '}
            {summary.overdueRequests > 0 && `${summary.overdueRequests} درخواست عقب‌افتاده`}
            {summary.overdueRequests > 0 && summary.overdueTasks > 0 && ' · '}
            {summary.overdueTasks > 0 && `${summary.overdueTasks} کار عقب‌افتاده`}
          </span>
        </div>
      )}

      <div className="dc-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`dc-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'results' && results?.length > 0 && <span className="dc-badge dc-badge--danger">{results.length}</span>}
          </button>
        ))}
      </div>

      {tab !== 'report' && (
        <div className="dc-filter-row">
          <SearchInput value={query} onChange={setQuery} placeholder="جستجوی بیمار یا عنوان…" />
        </div>
      )}

      {tab === 'report' && <LabReportPrint />}

      {tab === 'results' && (
        <div className="dc-card">
          {results === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : filterRows(results).length === 0 ? (
            <p className="dc-empty">نتیجهٔ بررسی‌نشده‌ای نیست — همه‌چیز دیده شده است.</p>
          ) : (
            <div className="dc-table-scroll">
              <table className="dc-table dc-table--cards">
                <thead>
                  <tr>
                    <th>بیمار</th>
                    <th>درخواست</th>
                    <th>نتیجه</th>
                    <th>دریافت</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filterRows(results).map((r) => (
                    <tr key={r.id} data-row-id={`result-${r.id}`} className={`${r.isAbnormal ? 'dc-lf-row--abnormal' : ''}${highlightId === r.id ? ' dc-lf-row--highlight' : ''}`}>
                      <td data-label="بیمار"><strong>{r.patientName}</strong></td>
                      <td data-label="درخواست">{r.requestTitle}</td>
                      <td data-label="نتیجه">
                        {r.valueText}
                        {r.isAbnormal && <span className="dc-badge dc-badge--danger">غیرطبیعی</span>}
                        {r.overrideAt && (
                          <span className="dc-badge dc-badge--purple" title={r.overrideByName ? `ریزالو توسط ${r.overrideByName} — بازبینی پزشک همچنان لازم است` : 'بازبینی پزشک همچنان لازم است'}>
                            بسته با ریزالوی مدیریتی
                          </span>
                        )}
                      </td>
                      <td data-label="دریافت">{stampLabel(r.receivedAt)}</td>
                      <td data-label="">
                        {canDecide && (
                          <button className="dc-btn dc-btn--primary" onClick={() => setReviewing(r)}>
                            <Icon name="rate_review" /> بازبینی
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'requests' && (
        <div className="dc-card">
          {requests === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : filterRows(requests).length === 0 ? (
            <p className="dc-empty">درخواستی ثبت نشده است.</p>
          ) : (
            <div className="dc-table-scroll">
              <table className="dc-table dc-table--cards">
                <thead>
                  <tr>
                    <th>بیمار</th>
                    <th>عنوان</th>
                    <th>نوع</th>
                    <th>تاریخ درخواست</th>
                    <th>موعد</th>
                    <th>وضعیت</th>
                    <th></th>
                  </tr>
                </thead>
                  <tbody>
                    {filterRows(requests).map((r) => {
                      const st = LAB_REQUEST_STATUS[r.status] || { label: r.status, tone: 'muted' };
                      // S03: closure is an audited action of its own (reason
                      // + warning modal), so the quick status dropdown never
                      // offers 'closed' — the dedicated button below does.
                      const hasUnreviewed = (results || []).some((x) => x.requestId === r.id);
                      return (
                        <tr key={r.id}>
                        <td data-label="بیمار"><strong>{r.patientName}</strong></td>
                        <td data-label="عنوان">{r.title}{r.overdue && <span className="dc-badge dc-badge--warn">عقب‌افتاده</span>}</td>
                        <td data-label="نوع">{LAB_CATEGORY[r.category]?.label || r.category}</td>
                        <td data-label="تاریخ درخواست">{r.orderedDateDisplay}</td>
                        <td data-label="موعد">{r.expectedDateDisplay || '—'}</td>
                        <td data-label="وضعیت">
                          {canEdit && r.status !== 'closed' ? (
                            <select
                              className={`dc-select dc-status-select dc-badge--${st.tone}`}
                              value={r.status}
                              onChange={(e) => setStatus(r, e.target.value)}
                              style={{ border: 0, fontWeight: 700 }}
                            >
                              {Object.entries(LAB_REQUEST_STATUS).filter(([key]) => key !== 'closed').map(([key, cfg]) => (
                                <option key={key} value={key}>{cfg.label}</option>
                              ))}
                            </select>
                          ) : (
                            <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                          )}
                        </td>
                        <td data-label="">
                          {canDecide && r.status !== 'result_ready' && r.status !== 'closed' && (
                            <button className="dc-btn" onClick={() => setRecordingFor(r)}>
                              <Icon name="add_circle" /> ثبت نتیجه
                            </button>
                          )}
                          {canEdit && r.status === 'result_ready' && (
                            <button className="dc-btn" onClick={() => setClosingFor({ request: r, hasUnreviewed })}>
                              <Icon name="lock" /> بستن درخواست
                            </button>
                          )}
                        </td>
                        </tr>
                      );
                    })}
                  </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'tasks' && (
        <div className="dc-card">
          {tasks === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : filterRows(tasks).length === 0 ? (
            <p className="dc-empty">کار پیگیری بازی نیست.</p>
          ) : (
            <div className="dc-lf-tasks">
              {filterRows(tasks).map((t) => {
                const pr = FOLLOWUP_PRIORITY[t.priority] || FOLLOWUP_PRIORITY.normal;
                return (
                  <div key={t.id} data-row-id={`task-${t.id}`} className={`dc-lf-task${t.overdue ? ' overdue' : ''}${highlightId === t.id ? ' dc-lf-row--highlight' : ''}`}>
                    <div className="dc-lf-task-main">
                      <strong>{t.title}</strong>
                      <small>{t.patientName}{t.dueDateDisplay ? ` · سررسید ${t.dueDateDisplay}` : ''}</small>
                      {t.overdue && <span className="dc-badge dc-badge--danger">عقب‌افتاده</span>}
                    </div>
                    <span className={`dc-badge dc-badge--${pr.tone}`}>{pr.label}</span>
                    {canEdit && (
                      <button className="dc-btn dc-btn--primary" onClick={() => completeTask(t)}>
                        <Icon name="check" /> انجام شد
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showRequestForm && (
        <RequestFormModal
          onClose={() => setShowRequestForm(false)}
          onSaved={() => { setShowRequestForm(false); showToast('درخواست ثبت شد.', 'success'); reloadAll(); }}
        />
      )}
      {recordingFor && (
        <ResultFormModal
          request={recordingFor}
          onClose={() => setRecordingFor(null)}
          onSaved={() => { setRecordingFor(null); showToast('نتیجه ثبت و به صف بررسی رفت.', 'success'); reloadAll(); }}
        />
      )}
      {closingFor && (
        <CloseRequestModal
          request={closingFor.request}
          hasUnreviewed={closingFor.hasUnreviewed}
          onClose={() => setClosingFor(null)}
          onSaved={(unreviewedLeft) => {
            setClosingFor(null);
            showToast(
              unreviewedLeft > 0
                ? `درخواست بسته شد؛ ${unreviewedLeft.toLocaleString('en-US')} نتیجهٔ بازبینی‌نشده همچنان در صف بررسی است.`
                : 'درخواست بسته شد.',
              'success'
            );
            reloadAll();
          }}
        />
      )}
      {reviewing && (
        <ReviewModal
          result={reviewing}
          onClose={() => setReviewing(null)}
          onSaved={() => { setReviewing(null); showToast('بازبینی ثبت شد.', 'success'); reloadAll(); }}
        />
      )}
    </div>
  );
}

function RequestFormModal({ onClose, onSaved }) {
  const { showError } = useToast();
  // RULES.md #6: the picker roster comes from the shared patient query cache;
  // the error is toasted here, the hook only surfaces it.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  const [patientId, setPatientId] = useState('');
  const [category, setCategory] = useState('lab');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [orderedDate, setOrderedDate] = useState(todayIso());
  const [expectedDate, setExpectedDate] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError]);

  const submit = async () => {
    if (!patientId) { setError('بیمار را انتخاب کنید.'); return; }
    if (!title.trim()) { setError('عنوان درخواست الزامی است.'); return; }
    setBusy(true);
    try {
      await labFollowupApi.createRequest({ patientId, category, title: title.trim(), note: note.trim(), orderedDate, expectedDate: expectedDate || null });
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title="درخواست آزمایش/تصویربرداری"
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت درخواست</button>
        </>
      }
    >
      <FormField label="بیمار" error={error}>
        <select className="dc-select" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
          <option value="">— انتخاب بیمار —</option>
          {patients.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.code}</option>)}
        </select>
      </FormField>
      <FormField label="نوع">
        <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(LAB_CATEGORY).map(([key, cfg]) => <option key={key} value={key}>{cfg.label}</option>)}
        </select>
      </FormField>
      <FormField label="عنوان درخواست">
        <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً: CBC و CRP" autoFocus />
      </FormField>
      <div className="dc-enc-form-row">
        <FormField label="تاریخ درخواست">
          <DateField value={orderedDate} onChange={(iso) => setOrderedDate(iso || '')} fromYear={jy - 2} toYear={jy + 1} />
        </FormField>
        <FormField label="موعد مورد انتظار نتیجه (اختیاری)">
          <DateField value={expectedDate} onChange={(iso) => setExpectedDate(iso || '')} fromYear={jy - 2} toYear={jy + 1} />
        </FormField>
      </div>
      <FormField label="توضیح (اختیاری)">
        <textarea className="dc-textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
    </Modal>
  );
}

// S03 owner decision 5 — the audited closure modal. When the request still
// has an unreviewed result the warning is explicit and the reason becomes
// mandatory (also enforced by the backend — this validation is UX, not the
// security boundary). The response says how many unreviewed items REMAIN
// tracked, which the screen turns into the honest post-close toast.
function CloseRequestModal({ request, hasUnreviewed, onClose, onSaved }) {
  const { showError } = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (hasUnreviewed && !reason.trim()) {
      setError('این درخواست نتیجهٔ بازبینی‌نشده دارد؛ ثبت دلیل بستن الزامی است.');
      return;
    }
    setBusy(true);
    try {
      const body = await labFollowupApi.closeRequest(request.id, { reason: reason.trim() });
      onSaved(body?.unreviewedResults ?? 0);
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`بستن درخواست — ${request.title} (${request.patientName})`}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>بستن درخواست</button>
        </>
      }
    >
      {hasUnreviewed && (
        <div className="dc-lf-alert" role="alert">
          <Icon name="notification_important" />
          <span>
            هشدار: این درخواست نتیجهٔ بازبینی‌نشده دارد. بستن آن جایگزین بازبینی پزشک نیست؛ مورد در صف بررسی و مرکز پیگیری می‌ماند و دلیل بستن در سوابق ثبت می‌شود.
          </span>
        </div>
      )}
      <FormField label={hasUnreviewed ? 'دلیل بستن (الزامی)' : 'دلیل بستن (اختیاری)'} error={error}>
        <textarea
          className="dc-textarea"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={hasUnreviewed ? 'مثلاً: آزمایشگاه نمونه را باطل کرد؛ پزشک فردا نتیجهٔ جدید را بررسی می‌کند.' : ''}
          autoFocus
        />
      </FormField>
    </Modal>
  );
}

// Numeric result fields (مقدار عددی/واحد/محدودهٔ مرجع) accept Persian or Latin
// digits and decimals. Empty stays empty (nothing is sent); a non-empty value
// that is not a number is refused client-side like every other form here.
function parseLabNumber(raw) {
  const s = toEnDigits(raw).trim().replace(/٫/g, '.').replace(/,/g, '.');
  if (!s) return { empty: true };
  const n = Number(s);
  return Number.isFinite(n) ? { value: n } : { invalid: true };
}

function ResultFormModal({ request, onClose, onSaved }) {
  const { showError } = useToast();
  const [valueText, setValueText] = useState('');
  const [isAbnormal, setIsAbnormal] = useState(false);
  const [source, setSource] = useState('external');
  const [valueNum, setValueNum] = useState('');
  const [unit, setUnit] = useState('');
  const [refLow, setRefLow] = useState('');
  const [refHigh, setRefHigh] = useState('');
  const [error, setError] = useState(null);
  const [numError, setNumError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!valueText.trim()) { setError('متن نتیجه الزامی است.'); return; }
    const parsedNum = parseLabNumber(valueNum);
    const parsedLow = parseLabNumber(refLow);
    const parsedHigh = parseLabNumber(refHigh);
    const badNum = parsedNum.invalid ? 'مقدار عددی باید عدد باشد (مثلاً 14.2).'
      : parsedLow.invalid ? 'کف مرجع باید عدد باشد.'
      : parsedHigh.invalid ? 'سقف مرجع باید عدد باشد.' : null;
    if (badNum) { setNumError(badNum); return; }
    setNumError(null);
    setBusy(true);
    try {
      // Only the non-empty numeric fields ride along; value_text stays the
      // mandatory record exactly as before.
      const body = { valueText: valueText.trim(), isAbnormal, source };
      if (parsedNum.value !== undefined) body.valueNum = parsedNum.value;
      if (unit.trim()) body.unit = unit.trim();
      if (parsedLow.value !== undefined) body.refLow = parsedLow.value;
      if (parsedHigh.value !== undefined) body.refHigh = parsedHigh.value;
      await labFollowupApi.recordResult(request.id, body);
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`ثبت نتیجه — ${request.title} (${request.patientName})`}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت نتیجه</button>
        </>
      }
    >
      <FormField label="متن نتیجه (مقدار، واحد، محدودهٔ مرجع)" error={error}>
        <textarea className="dc-textarea" rows={4} value={valueText} onChange={(e) => setValueText(e.target.value)} placeholder="مثلاً: WBC 14.2 (مرجع 4-10) · CRP 48 (مرجع <5)" autoFocus />
      </FormField>
      <div className="dc-enc-form-row">
        <FormField label="مقدار عددی (اختیاری)" error={numError}>
          <input
            className="dc-input"
            inputMode="decimal"
            value={valueNum}
            onChange={(e) => setValueNum(e.target.value)}
            placeholder="مثلاً: 14.2"
          />
        </FormField>
        <FormField label="واحد (اختیاری)">
          <input
            className="dc-input"
            value={unit}
            maxLength={40}
            onChange={(e) => setUnit(e.target.value)}
            placeholder="مثلاً: mg/dL"
          />
        </FormField>
      </div>
      <div className="dc-enc-form-row">
        <FormField label="کف مرجع (اختیاری)">
          <input
            className="dc-input"
            inputMode="decimal"
            value={refLow}
            onChange={(e) => setRefLow(e.target.value)}
            placeholder="مثلاً: 4"
          />
        </FormField>
        <FormField label="سقف مرجع (اختیاری)">
          <input
            className="dc-input"
            inputMode="decimal"
            value={refHigh}
            onChange={(e) => setRefHigh(e.target.value)}
            placeholder="مثلاً: 10"
          />
        </FormField>
      </div>
      <p className="dc-lf-hint">
        اگر مقدار عددی را ثبت کنید، این شاخص در «روند آزمایش‌ها» پروندهٔ بیمار به‌صورت نمودار دیده می‌شود.
      </p>
      <FormField label="منبع">
        <select className="dc-select" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="external">سامانه/آزمایشگاه بیرونی</option>
          <option value="internal">داخل مطب</option>
        </select>
      </FormField>
      <FormField label="علامت‌گذاری">
        <label className="dc-mh-check dc-check" style={{ display: 'inline-flex' }}>
          <input type="checkbox" checked={isAbnormal} onChange={(e) => setIsAbnormal(e.target.checked)} />
          این نتیجه غیرطبیعی است (تشخیص خودکار انجام نمی‌شود؛ علامت‌گذاری با پزشک است)
        </label>
      </FormField>
    </Modal>
  );
}

function ReviewModal({ result, onClose, onSaved }) {
  const { showError } = useToast();
  const [action, setAction] = useState('');
  const [note, setNote] = useState('');
  const [followupDate, setFollowupDate] = useState('');
  const [createTask, setCreateTask] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  const submit = async () => {
    if (!action) { setError('یک اقدام را انتخاب کنید.'); return; }
    if (action === 'no_action' && !note.trim()) { setError('برای «عدم نیاز به اقدام»، ثبت دلیل الزامی است.'); return; }
    if (action === 'followup' && !followupDate) { setError('تاریخ پیگیری را انتخاب کنید.'); return; }
    setBusy(true);
    try {
      await labFollowupApi.reviewResult(result.id, {
        action,
        note: note.trim(),
        followupDate: followupDate || null,
        createTask: createTask || action === 'followup',
      });
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`بازبینی نتیجه — ${result.patientName}`}
      onClose={onClose}
      width={600}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت بازبینی و بستن</button>
        </>
      }
    >
      <div className="dc-lf-review-meta">
        <strong>{result.requestTitle}</strong>
        {result.isAbnormal && <span className="dc-badge dc-badge--danger">غیرطبیعی</span>}
        <span className="dc-lf-updated">دریافت: {stampLabel(result.receivedAt)}</span>
      </div>
      <p className="dc-lf-review-value">{result.valueText}</p>
      <FormField label="اقدام" error={error}>
        <div className="dc-mh-choices">
          {Object.entries(LAB_REVIEW_ACTION).map(([key, cfg]) => (
            <button
              key={key}
              type="button"
              className={`dc-mh-choice${action === key ? ' on' : ''}`}
              onClick={() => { setAction(key); setError(null); }}
            >
              {cfg.label}
            </button>
          ))}
        </div>
      </FormField>
      {(action === 'followup' || createTask) && (
        <FormField label="تاریخ پیگیری">
          <DateField value={followupDate} onChange={(iso) => setFollowupDate(iso || '')} fromYear={jy - 1} toYear={jy + 2} />
        </FormField>
      )}
      <FormField label={action === 'no_action' ? 'دلیل عدم نیاز به اقدام (الزامی)' : 'یادداشت بازبینی (اختیاری)'}>
        <textarea className="dc-textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
      <FormField label="کار پیگیری">
        <label className="dc-check" style={{ display: 'inline-flex' }}>
          <input type="checkbox" checked={createTask} disabled={action === 'followup'} onChange={(e) => setCreateTask(e.target.checked)} />
          برای این نتیجه کار پیگیری بساز
        </label>
      </FormField>
    </Modal>
  );
}
