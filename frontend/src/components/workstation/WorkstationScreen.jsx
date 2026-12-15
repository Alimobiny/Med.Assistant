import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { workstationApi, labFollowupApi, patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import Modal from '../common/Modal.jsx';
import TaskFormModal from './TaskFormModal.jsx';
import AttentionPanel from './AttentionPanel.jsx';
import HpDraftModal from '../assistant/HpDraftModal.jsx';
import EncounterFormModal from '../encounters/EncounterFormModal.jsx';
import { FOLLOWUP_PRIORITY } from '../../utils/constants.js';
import './WorkstationScreen.css';

// «میز کار بالینی» — the multi-patient board. Everything shown is a real DB
// row: counts of open/overdue/awaiting-review work per patient, the patient's
// own location label, and the last time anything was recorded for them. No
// severity score is computed — time facts only; clinical judgement stays with
// the clinician. Selecting a card opens that patient's task panel with the
// execution/review responsibility split.

function stampLabel(stamp) {
  return stamp?.date ? (stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date) : '—';
}

function dueLabel(task) {
  if (!task.dueDate) return 'بدون سررسید';
  return task.dueTime ? `${task.dueDateDisplay} - ${task.dueTime}` : task.dueDateDisplay;
}

const TASK_FILTERS = [
  { id: 'open', label: 'باز' },
  { id: 'overdue', label: 'عقب‌افتاده' },
  { id: 'done', label: 'بسته‌شده' },
  { id: 'all', label: 'همه' },
];

export default function WorkstationScreen() {
  const { showError, showToast } = useToast();
  const { can, user } = useAuth();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canEdit = can('patients', 'edit');
  // S03: the physician decisions (task review) need the clinical capability —
  // exactly as wide as the backend gate, independent of patients:edit.
  const canDecide = can('clinical', 'edit');

  const [board, setBoard] = useState(null);
  const [summary, setSummary] = useState(null);
  const [attention, setAttention] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [taskFilter, setTaskFilter] = useState('open');
  const [mineOnly, setMineOnly] = useState(false);
  const [showAddPatient, setShowAddPatient] = useState(false);
  const [patientQuery, setPatientQuery] = useState('');
  const [patientHits, setPatientHits] = useState(null);
  const [taskFormFor, setTaskFormFor] = useState(null); // null | { patientId, patientName }
  const [reviewing, setReviewing] = useState(null); // task awaiting physician note
  const [highlightedTaskId, setHighlightedTaskId] = useState(null);
  const [hpDraftOpen, setHpDraftOpen] = useState(false); // assistant: H&P from a hospital document
  const [draftEncounter, setDraftEncounter] = useState(null); // prefilled visit form from a draft
  const focusHandled = useRef(false);

  const reloadBoard = () => workstationApi.board().then(setBoard).catch(showError);
  const reloadSummary = () => labFollowupApi.summary().then(setSummary).catch(showError);
  const reloadAttention = () => workstationApi.attention().then(setAttention).catch(showError);

  const reloadTasks = () => {
    if (!selectedId) return;
    const params = { state: taskFilter, patientId: selectedId };
    if (mineOnly) params.assignedTo = 'me';
    labFollowupApi
      .listTasks(params)
      .then(setTasks)
      .catch(showError);
  };

  useEffect(() => {
    reloadBoard();
    reloadSummary();
    reloadAttention();
  }, []);

  // Deep links from desktop notifications: ?focus=task-<id> lands on the
  // patient's task panel when the patient is on this user's board, and falls
  // back to the module-level task queue otherwise; ?attention=1 opens the
  // follow-up center.
  useEffect(() => {
    if (focusHandled.current) return;
    focusHandled.current = true;
    const focus = searchParams.get('focus');
    if (focus && focus.startsWith('task-')) {
      const taskId = focus.slice(5);
      Promise.all([labFollowupApi.getTask(taskId), workstationApi.board()])
        .then(([task, boardRows]) => {
          setSearchParams({}, { replace: true });
          if (boardRows.some((p) => p.id === task.patientId)) {
            setSelectedId(task.patientId);
            setHighlightedTaskId(task.id);
          } else {
            showToast('این کار در برد شما نیست — از صف پیگیری باز می‌شود.', 'info');
            navigate(`/lab-followup?focus=task-${task.id}`, { replace: true });
          }
        })
        .catch((err) => showError(err));
    }
  }, [searchParams]);

  // Once the focused task's row is rendered, make sure it is actually seen.
  useEffect(() => {
    if (highlightedTaskId == null) return;
    const el = document.querySelector(`[data-task-id="${highlightedTaskId}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const t = setTimeout(() => setHighlightedTaskId(null), 6000);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [highlightedTaskId, tasks, selectedId]);

  // Open a patient's task panel from the follow-up center and highlight the
  // exact task the clinician clicked through from.
  const openPatientOnTask = (patientId, taskId) => {
    setSelectedId(patientId);
    setTaskFilter('open');
    setHighlightedTaskId(taskId ?? null);
  };


  useEffect(() => {
    reloadTasks();
  }, [selectedId, taskFilter, mineOnly]);

  const selected = useMemo(() => board?.find((p) => p.id === selectedId) || null, [board, selectedId]);

  const searchPatients = (q) => {
    setPatientQuery(q);
    if (!q.trim()) return setPatientHits(null);
    patientsApi
      .list(q.trim())
      .then((rows) => setPatientHits(rows.slice(0, 8)))
      .catch(showError);
  };

  const addToBoard = async (patient) => {
    try {
      await workstationApi.watch(patient.id, '');
      showToast(`«${patient.name}» به میز کار اضافه شد.`, 'success');
      setShowAddPatient(false);
      setPatientQuery('');
      setPatientHits(null);
      reloadBoard();
    } catch (err) {
      showError(err);
    }
  };

  const removeFromBoard = async (patient) => {
    const ok = await confirm({ message: `«${patient.name}» از میز کار شما حذف شود؟ (پرونده و کارهای او حذف نمی‌شود)` });
    if (!ok) return;
    try {
      await workstationApi.unwatch(patient.id);
      showToast('از میز کار حذف شد.', 'success');
      if (selectedId === patient.id) setSelectedId(null);
      reloadBoard();
    } catch (err) {
      showError(err);
    }
  };

  const completeTask = async (task) => {
    try {
      const res = await labFollowupApi.completeTask(task.id);
      if (res.spawnedNext) {
        showToast(`انجام ثبت شد؛ نوبت بعدی: ${dueLabel(res.spawnedNext)}`, 'success');
      } else if (res.task.reviewStatus === 'pending') {
        showToast('انجام ثبت شد — منتظر بازبینی و تصمیم پزشک است.', 'success');
      } else {
        showToast('انجام کار ثبت شد.', 'success');
      }
      reloadTasks();
      reloadBoard();
      reloadSummary();
      reloadAttention();
    } catch (err) {
      showError(err);
    }
  };

  const submitReview = async (note) => {
    try {
      await labFollowupApi.reviewTask(reviewing.id, note);
      showToast('تصمیم پزشک ثبت شد.', 'success');
      setReviewing(null);
      reloadTasks();
      reloadBoard();
      reloadSummary();
      reloadAttention();
    } catch (err) {
      showError(err);
    }
  };

  const cancelTask = async (task) => {
    const reason = window.prompt('علت لغو این کار:');
    if (!reason) return;
    try {
      await labFollowupApi.cancelTask(task.id, reason);
      showToast('کار لغو شد.', 'success');
      reloadTasks();
      reloadBoard();
      reloadSummary();
      reloadAttention();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="میز کار بالینی"
        subtitle="همهٔ بیماران تحت مسئولیت شما — کارهای زمان‌دار، نتایج و بازبینی‌ها در یک نگاه"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setTaskFormFor({})}>
              <Icon name="add_task" /> اقدام جدید
            </button>
          )
        }
      />

      {summary && (
        <div className="dc-card dc-ws-strip">
          <span className={summary.overdueTasks > 0 ? 'dc-ws-strip__hot' : ''}>
            <Icon name="running_with_errors" /> {summary.overdueTasks} کار عقب‌افتاده
          </span>
          <span className={summary.unreviewedResults > 0 ? 'dc-ws-strip__hot' : ''}>
            <Icon name="lab_profile" /> {summary.unreviewedResults} نتیجهٔ بررسی‌نشده
          </span>
          <span className={summary.awaitingReviewTasks > 0 ? 'dc-ws-strip__hot' : ''}>
            <Icon name="rate_review" /> {summary.awaitingReviewTasks} در انتظار تصمیم پزشک
          </span>
          <Link to="/lab-followup" className="dc-ws-strip__link">
            صف پیگیری نتایج <Icon name="arrow_back" />
          </Link>
        </div>
      )}

      <AttentionPanel
        attention={attention}
        onOpenPatient={openPatientOnTask}
        defaultOpen={searchParams.get('attention') === '1'}
      />

      <div className="dc-filter-row">
        <SearchInput value="" onChange={searchPatients} placeholder="افزودن بیمار به میز کار (جستجو)…" />
        {canEdit && (
          <button className="dc-btn" onClick={() => setHpDraftOpen(true)} title="تبدیل سند بیمارستان به پیش‌نویس شرح‌حال">
            <Icon name="auto_awesome" /> دستیار: شرح‌حال از سند
          </button>
        )}
        {canEdit && (
          <button className="dc-btn" onClick={() => setShowAddPatient(true)}>
            <Icon name="person_add" /> بیمار از فهرست
          </button>
        )}
      </div>

      {board === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : board.length === 0 ? (
        <div className="dc-card dc-ws-empty">
          <Icon name="monitor_heart" />
          <p>هیچ بیماری روی میز کار شما نیست.</p>
          <p className="dc-ws-empty__hint">
            بیماران را با جستجو بالا اضافه کنید؛ بیمارانی که کار یا نتیجه‌ای به شما ارجاع شده باشد خودکار ظاهر می‌شوند.
          </p>
        </div>
      ) : (
        <div className="dc-ws-grid">
          {board.map((p) => (
            <article
              key={p.id}
              className={`dc-card dc-ws-card${selectedId === p.id ? ' dc-ws-card--selected' : ''}${p.overdueTasks > 0 ? ' dc-ws-card--hot' : ''}`}
            >
              <header className="dc-ws-card__head">
                <button type="button" className="dc-ws-card__name" onClick={() => setSelectedId(selectedId === p.id ? null : p.id)}>
                  <strong>{p.name}</strong>
                  <small>کد {p.code}{p.location ? ` · ${p.location}` : ''}</small>
                </button>
                {p.watched && canEdit && (
                  <button type="button" className="dc-ws-card__unwatch" title="حذف از میز کار من" onClick={() => removeFromBoard(p)}>
                    <Icon name="close" />
                  </button>
                )}
              </header>

              <div className="dc-ws-card__badges">
                {p.overdueTasks > 0 && <span className="dc-badge dc-badge--danger">{p.overdueTasks} عقب‌افتاده</span>}
                {p.dueSoonTasks > 0 && <span className="dc-badge dc-badge--warn">{p.dueSoonTasks} نزدیک سررسید</span>}
                {p.awaitingReviewTasks > 0 && <span className="dc-badge dc-badge--purple">{p.awaitingReviewTasks} در انتظار تصمیم پزشک</span>}
                {p.unreviewedResults > 0 && <span className="dc-badge dc-badge--danger">{p.unreviewedResults} نتیجهٔ بررسی‌نشده</span>}
                {p.pendingRequests > 0 && <span className="dc-badge dc-badge--info">{p.pendingRequests} درخواست در جریان</span>}
                {p.openTasks - p.overdueTasks - p.dueSoonTasks > 0 && (
                  <span className="dc-badge dc-badge--muted">{p.openTasks - p.overdueTasks - p.dueSoonTasks} کار باز</span>
                )}
                {p.openTasks + p.unreviewedResults + p.pendingRequests === 0 && (
                  <span className="dc-badge dc-badge--muted">کار بازی ثبت نشده</span>
                )}
              </div>

              <footer className="dc-ws-card__foot">
                <small>{p.lastActivity ? `آخرین ثبت: ${stampLabel(p.lastActivity)}` : 'هنوز چیزی ثبت نشده'}</small>
                <span className="dc-ws-card__links">
                  <Link to={`/patients/${p.id}`}>پرونده</Link>
                  <Link to="/lab-followup">پیگیری</Link>
                </span>
              </footer>
            </article>
          ))}
        </div>
      )}

      {selected && (
        <section className="dc-card dc-ws-panel" data-testid="ws-panel">
          <header className="dc-ws-panel__head">
            <h3>
              کارهای «{selected.name}»
              {selected.location ? ` — ${selected.location}` : ''}
            </h3>
            {canEdit && (
              <button className="dc-btn dc-btn--primary" onClick={() => setTaskFormFor({ patientId: selected.id, patientName: selected.name })}>
                <Icon name="add_task" /> اقدام برای این بیمار
              </button>
            )}
          </header>

          <div className="dc-tabs dc-ws-panel__tabs">
            {TASK_FILTERS.map((f) => (
              <button key={f.id} className={`dc-tab${taskFilter === f.id ? ' active' : ''}`} onClick={() => setTaskFilter(f.id)}>
                {f.label}
              </button>
            ))}
            <label className="dc-ws-panel__mine">
              <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
              فقط کارهای من
            </label>
          </div>

          {selected.unreviewedResults > 0 && (
            <p className="dc-ws-panel__hint">
              <Icon name="lab_profile" /> {selected.unreviewedResults} نتیجهٔ بررسی‌نشده — از <Link to="/lab-followup">صف پیگیری نتایج</Link> بازبینی شود.
            </p>
          )}

          {tasks === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : tasks.length === 0 ? (
            <p className="dc-empty">کاری در این وضعیت نیست.</p>
          ) : (
            <div className="dc-ws-tasks">
              {tasks.map((t) => (
                <div
                  key={t.id}
                  data-task-id={t.id}
                  className={`dc-ws-task${t.overdue ? ' dc-ws-task--overdue' : ''}${highlightedTaskId === t.id ? ' dc-ws-task--highlight' : ''}`}
                >
                  <div className="dc-ws-task__main">
                    <strong>{t.title}</strong>
                    <small>
                      سررسید: {dueLabel(t)}
                      {t.overdue && <span className="dc-badge dc-badge--danger">عقب‌افتاده</span>}
                      {t.repeatMinutes && <span className="dc-badge dc-badge--info">تکرارشونده</span>}
                      {t.reviewRequired && (
                        <span className={`dc-badge dc-badge--${t.reviewStatus === 'pending' ? 'purple' : 'muted'}`}>
                          {t.reviewStatus === 'pending' ? 'در انتظار تصمیم پزشک' : 'بازبینی‌شده'}
                        </span>
                      )}
                      <span className={`dc-badge dc-badge--${FOLLOWUP_PRIORITY[t.priority]?.tone || 'muted'}`}>
                        {FOLLOWUP_PRIORITY[t.priority]?.label || t.priority}
                      </span>
                    </small>
                    <small>
                      مسئول اجرا: {t.assignedToName || 'تعیین‌نشده'}
                      {t.status === 'done' && t.doneByName && ` · انجام: ${t.doneByName} (${stampLabel(t.doneAt)})`}
                      {t.reviewedAt && ` · تصمیم پزشک: ${stampLabel(t.reviewedAt)}`}
                    </small>
                    {t.reviewedAt && t.reviewNote && <small className="dc-ws-task__note">«{t.reviewNote}»</small>}
                  </div>
                  {(canEdit || canDecide) && (
                    <div className="dc-ws-task__actions">
                      {canEdit && t.status === 'open' && (
                        <button className="dc-btn dc-btn--primary" onClick={() => completeTask(t)}>
                          <Icon name="check_circle" /> انجام شد
                        </button>
                      )}
                      {canDecide && t.reviewRequired && t.reviewStatus === 'pending' && (
                        <button className="dc-btn" onClick={() => setReviewing(t)}>
                          <Icon name="rate_review" /> ثبت تصمیم پزشک
                        </button>
                      )}
                      {canEdit && t.status === 'open' && (
                        <button className="dc-btn dc-ws-task__cancel" onClick={() => cancelTask(t)}>
                          لغو
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showAddPatient && (
        <Modal title="افزودن بیمار به میز کار" onClose={() => setShowAddPatient(false)}>
          <SearchInput value={patientQuery} onChange={searchPatients} placeholder="جستجوی نام یا کد بیمار…" autoFocus />
          <div className="dc-ws-addlist">
            {patientHits === null ? (
              <p className="dc-empty">برای یافتن بیمار تایپ کنید.</p>
            ) : patientHits.length === 0 ? (
              <p className="dc-empty">بیماری یافت نشد.</p>
            ) : (
              patientHits.map((p) => (
                <button key={p.id} type="button" className="dc-ws-addlist__item" onClick={() => addToBoard(p)}>
                  <strong>{p.name}</strong>
                  <small>کد {p.code}{p.location ? ` · ${p.location}` : ''}</small>
                  {board?.some((b) => b.id === p.id) && <span className="dc-badge dc-badge--muted">روی میز کار</span>}
                </button>
              ))
            )}
          </div>
        </Modal>
      )}

      {taskFormFor && (
        <TaskFormModal
          fixedPatient={taskFormFor.patientId ? taskFormFor : null}
          assigneesLoaded={null}
          onClose={() => setTaskFormFor(null)}
          onSaved={() => {
            setTaskFormFor(null);
            reloadBoard();
            reloadSummary();
            reloadAttention();
            if (selectedId) reloadTasks();
          }}
          defaultAssignee={user?.id}
        />
      )}

      {reviewing && (
        <Modal
          title={`ثبت تصمیم پزشک — «${reviewing.title}»`}
          onClose={() => setReviewing(null)}
          width={520}
        >
          <ReviewForm task={reviewing} onSubmit={submitReview} onCancel={() => setReviewing(null)} />
        </Modal>
      )}

      {hpDraftOpen && (
        <HpDraftModal
          onClose={() => setHpDraftOpen(false)}
          onDraft={(values) => {
            // بدون بیمارِ ثابت: فرم ویزیت خودش فهرست بیماران را می‌گیرد و
            // پزشک پروندهٔ مقصد را انتخاب می‌کند؛ ثبت از اندپوینت معتبر.
            setHpDraftOpen(false);
            setDraftEncounter(values);
          }}
        />
      )}
      {draftEncounter && (
        <EncounterFormModal
          encounter={draftEncounter}
          onClose={() => setDraftEncounter(null)}
          onSaved={() => {
            setDraftEncounter(null);
            showToast('ویزیت از پیش‌نویس دستیار ذخیره شد.', 'success');
            reloadBoard();
          }}
        />
      )}
    </div>
  );
}

function ReviewForm({ task, onSubmit, onCancel }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!note.trim() || busy) return;
        setBusy(true);
        onSubmit(note.trim()).finally(() => setBusy(false));
      }}
    >
      <p className="dc-ws-review__ctx">
        {task.status === 'done'
          ? `اجراشده توسط ${task.doneByName || '—'} — تصمیم شما جدا از اجرا ثبت می‌شود.`
          : 'این کار هنوز اجرا نشده است؛ می‌توانید هم‌اکنون تصمیم را ثبت کنید.'}
      </p>
      <div className="dc-field">
        <label>متن تصمیم / یادداشت پزشک (الزامی)</label>
        <textarea
          className="dc-input"
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="مثلاً: تکرار نوبت عصر؛ کنترل مجدد قند"
          autoFocus
        />
      </div>
      <div className="dc-modal-foot-inline">
        <button type="button" className="dc-btn" onClick={onCancel}>انصراف</button>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={!note.trim() || busy}>
          <Icon name="verified" /> ثبت تصمیم
        </button>
      </div>
    </form>
  );
}
