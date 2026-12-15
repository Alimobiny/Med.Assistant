import { useEffect, useState } from 'react';
import { deskApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';
import { displayDate, todayIso, jalaliOf } from '../../utils/jalaliClient.js';
import { TASK_PRIORITY } from '../../utils/constants.js';
import './ClinicalDesk.css';

// «میز کار» — the logged-in user's PERSONAL workspace: their own to-do list and
// their own reusable text templates. No patient data lives here and nothing is
// permission-gated beyond being signed in; every API call is scoped to the
// current user server-side.

const TABS = [
  { id: 'tasks', label: 'کارها' },
  { id: 'templates', label: 'قالب‌های من' },
];

const TASK_FILTERS = [
  { id: 'open', label: 'باز' },
  { id: 'done', label: 'انجام‌شده' },
  { id: 'all', label: 'همه' },
];

// The tags box accepts Latin or Persian commas; the API takes/returns an array.
function parseTags(text) {
  return String(text || '')
    .split(/[,،]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function stampLabel(stamp) {
  if (!stamp) return '—';
  return stamp.time ? `${displayDate(stamp.date)} - ${stamp.time}` : displayDate(stamp.date);
}

export default function ClinicalDeskScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState('tasks');
  const [taskFilter, setTaskFilter] = useState('open');
  const [tasks, setTasks] = useState([]);
  const [draft, setDraft] = useState({ title: '', priority: 'normal', dueDate: '' });
  const [editTask, setEditTask] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [editTemplate, setEditTemplate] = useState(null); // {} = new, template object = edit
  const [versionsTarget, setVersionsTarget] = useState(null);

  const reloadTasks = () => deskApi.listTasks(taskFilter).then(setTasks).catch(showError);
  const reloadTemplates = () => deskApi.listTemplates().then(setTemplates).catch(showError);
  useEffect(() => { reloadTasks(); }, [taskFilter]);
  useEffect(() => { reloadTemplates(); }, []);

  const addDraft = async () => {
    const title = draft.title.trim();
    if (!title) return;
    try {
      await deskApi.createTask({ title, priority: draft.priority, dueDate: draft.dueDate || null });
      setDraft((d) => ({ ...d, title: '', dueDate: '' }));
      reloadTasks();
    } catch (err) {
      showError(err);
    }
  };

  const toggleTask = async (t) => {
    try {
      await deskApi.completeTask(t.id);
      reloadTasks();
    } catch (err) {
      showError(err);
    }
  };

  const removeTask = async (t) => {
    if (!(await confirm('این کار حذف شود؟'))) return;
    try {
      await deskApi.removeTask(t.id);
      reloadTasks();
    } catch (err) {
      showError(err);
    }
  };

  const pinTemplate = async (tpl) => {
    try {
      await deskApi.pinTemplate(tpl.id);
      reloadTemplates();
    } catch (err) {
      showError(err);
    }
  };

  const removeTemplate = async (tpl) => {
    if (!(await confirm(`قالب «${tpl.title}» و همهٔ نسخه‌هایش حذف شود؟`))) return;
    try {
      await deskApi.removeTemplate(tpl.id);
      reloadTemplates();
    } catch (err) {
      showError(err);
    }
  };

  const jy = jalaliOf(todayIso()).jy;

  return (
    <div>
      <PageHeader
        title="میز کار"
        subtitle="فضای کاری شخصی شما — کارها و قالب‌های متنی"
        actions={
          tab === 'templates' && (
            <button className="dc-btn dc-btn--primary" onClick={() => setEditTemplate({})}>
              <Icon name="add" /> قالب جدید
            </button>
          )
        }
      />

      <div className="dc-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`dc-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'tasks' ? (
        <>
          <div className="dc-card dc-desk-add">
            <input
              className="dc-input"
              placeholder="کار جدید را بنویسید و Enter بزنید…"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addDraft();
              }}
            />
            <select
              className="dc-select"
              value={draft.priority}
              onChange={(e) => setDraft((d) => ({ ...d, priority: e.target.value }))}
              title="اولویت"
            >
              {Object.entries(TASK_PRIORITY).map(([key, cfg]) => (
                <option key={key} value={key}>{cfg.label}</option>
              ))}
            </select>
            <DateField
              value={draft.dueDate}
              onChange={(iso) => setDraft((d) => ({ ...d, dueDate: iso || '' }))}
              fromYear={jy - 1}
              toYear={jy + 5}
            />
            <button className="dc-btn dc-btn--primary" onClick={addDraft}>
              <Icon name="add" /> افزودن
            </button>
          </div>

          <div className="dc-desk-filters">
            {TASK_FILTERS.map((f) => (
              <button
                key={f.id}
                className={`dc-desk-filter${taskFilter === f.id ? ' active' : ''}`}
                onClick={() => setTaskFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {tasks.length === 0 && <p className="dc-empty">کاری در این وضعیت نیست.</p>}
          <div className="dc-desk-tasks">
            {tasks.map((t) => {
              const priority = TASK_PRIORITY[t.priority] || TASK_PRIORITY.normal;
              const overdue = !t.done && t.dueDate && t.dueDate < todayIso();
              return (
                <div key={t.id} className={`dc-desk-task${t.done ? ' done' : ''}`}>
                  <button
                    className="dc-desk-check"
                    onClick={() => toggleTask(t)}
                    title={t.done ? 'بازگشت به کارهای باز' : 'علامت‌گذاری به‌عنوان انجام‌شده'}
                    aria-label={t.done ? 'باز کردن کار' : 'انجام‌شده علامت‌گذاری'}
                  >
                    {t.done && <Icon name="check" />}
                  </button>
                  <div className="dc-desk-task-main">
                    <strong className="dc-desk-task-title">{t.title}</strong>
                    {t.notes && <small className="dc-desk-task-notes">{t.notes}</small>}
                    <div className="dc-desk-task-meta">
                      <span className={`dc-badge dc-badge--${priority.tone}`}>{priority.label}</span>
                      {t.dueDateDisplay && (
                        <span className={`dc-desk-due${overdue ? ' overdue' : ''}`}>
                          <Icon name="event" /> {displayDate(t.dueDateDisplay)}
                        </span>
                      )}
                      {t.done && t.completedAt && (
                        <span className="dc-desk-doneat">انجام‌شده در {displayDate(t.completedAt.date)}</span>
                      )}
                    </div>
                  </div>
                  <div className="dc-desk-task-actions">
                    <button className="dc-btn-icon" onClick={() => setEditTask(t)} title="ویرایش">
                      <Icon name="edit" />
                    </button>
                    <button className="dc-btn-icon" onClick={() => removeTask(t)} title="حذف">
                      <Icon name="delete" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          {templates.length === 0 && <p className="dc-empty">هنوز قالبی نساخته‌اید.</p>}
          <div className="dc-desk-tpls">
            {templates.map((tpl) => (
              <div key={tpl.id} className="dc-card dc-desk-tpl">
                <div className="dc-desk-tpl-head">
                  <button
                    className={`dc-btn-icon dc-desk-pin${tpl.pinned ? ' on' : ''}`}
                    onClick={() => pinTemplate(tpl)}
                    title={tpl.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}
                  >
                    <Icon name="push_pin" />
                  </button>
                  <strong className="dc-desk-tpl-title">{tpl.title}</strong>
                  <span className="dc-badge dc-badge--muted">نسخهٔ {tpl.currentVersion}</span>
                  <div className="dc-desk-tpl-actions">
                    <button className="dc-btn-icon" onClick={() => setVersionsTarget(tpl)} title="نسخه‌ها">
                      <Icon name="history" />
                    </button>
                    <button className="dc-btn-icon" onClick={() => setEditTemplate(tpl)} title="ویرایش">
                      <Icon name="edit" />
                    </button>
                    <button className="dc-btn-icon" onClick={() => removeTemplate(tpl)} title="حذف">
                      <Icon name="delete" />
                    </button>
                  </div>
                </div>
                {tpl.body && <p className="dc-desk-tpl-body">{tpl.body}</p>}
                {tpl.tags.length > 0 && (
                  <div className="dc-desk-tpl-tags">
                    {tpl.tags.map((tag) => (
                      <span key={tag} className="dc-desk-tag">{tag}</span>
                    ))}
                  </div>
                )}
                <div className="dc-desk-tpl-meta">
                  <Icon name="schedule" /> آخرین ویرایش {stampLabel(tpl.updatedAt)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {editTask && (
        <TaskFormModal
          initial={editTask}
          onClose={() => setEditTask(null)}
          onSaved={() => {
            setEditTask(null);
            reloadTasks();
          }}
        />
      )}
      {editTemplate && (
        <TemplateFormModal
          initial={editTemplate}
          onClose={() => setEditTemplate(null)}
          onSaved={() => {
            setEditTemplate(null);
            reloadTemplates();
          }}
        />
      )}
      {versionsTarget && (
        <TemplateVersionsModal template={versionsTarget} onClose={() => setVersionsTarget(null)} />
      )}
    </div>
  );
}

// Create / edit a single task. Editing sends only the four editable fields; the
// server keeps everything else as-is.
function TaskFormModal({ initial, onClose, onSaved }) {
  const { showError } = useToast();
  const [title, setTitle] = useState(initial?.title || '');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [priority, setPriority] = useState(initial?.priority || 'normal');
  const [dueDate, setDueDate] = useState(initial?.dueDate || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  const save = async () => {
    if (!title.trim()) {
      setError('عنوان کار الزامی است.');
      return;
    }
    setSaving(true);
    try {
      const data = { title: title.trim(), notes, priority, dueDate: dueDate || null };
      if (initial?.id) await deskApi.updateTask(initial.id, data);
      else await deskApi.createTask(data);
      onSaved();
    } catch (err) {
      setSaving(false);
      showError(err);
    }
  };

  return (
    <Modal
      title={initial?.id ? 'ویرایش کار' : 'کار جدید'}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>ذخیره</button>
        </>
      }
    >
      <FormField label="عنوان" error={error}>
        <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </FormField>
      <FormField label="یادداشت (اختیاری)">
        <textarea className="dc-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </FormField>
      <FormField label="اولویت">
        <select className="dc-select" value={priority} onChange={(e) => setPriority(e.target.value)}>
          {Object.entries(TASK_PRIORITY).map(([key, cfg]) => (
            <option key={key} value={key}>{cfg.label}</option>
          ))}
        </select>
      </FormField>
      <FormField label="موعد انجام (اختیاری)">
        <DateField value={dueDate} onChange={setDueDate} fromYear={jy - 1} toYear={jy + 5} />
      </FormField>
    </Modal>
  );
}

// Create a template, or edit one — editing never overwrites on the server: each
// save becomes the next immutable version.
function TemplateFormModal({ initial, onClose, onSaved }) {
  const { showError } = useToast();
  const isNew = !initial?.id;
  const [title, setTitle] = useState(initial?.title || '');
  const [body, setBody] = useState(initial?.body || '');
  const [tagsText, setTagsText] = useState(initial?.tags?.join('، ') || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const tags = parseTags(tagsText);

  const save = async () => {
    if (!title.trim()) {
      setError('عنوان قالب الزامی است.');
      return;
    }
    setSaving(true);
    try {
      const data = { title: title.trim(), body, tags };
      if (isNew) await deskApi.createTemplate(data);
      else await deskApi.updateTemplate(initial.id, data);
      onSaved();
    } catch (err) {
      setSaving(false);
      showError(err);
    }
  };

  return (
    <Modal
      title={isNew ? 'قالب جدید' : `ویرایش قالب «${initial.title}»`}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>ذخیره</button>
        </>
      }
    >
      <FormField label="عنوان" error={error}>
        <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </FormField>
      <FormField label="متن قالب">
        <textarea
          className="dc-textarea"
          rows={8}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="متنی که زیاد تایپ می‌کنید…"
        />
      </FormField>
      {!isNew && (
        <p className="dc-desk-form-hint">
          ذخیرهٔ تغییرات نسخهٔ جدیدی از قالب می‌سازد؛ نسخه‌های قبلی از بخش «نسخه‌ها» قابل مشاهده می‌مانند.
        </p>
      )}
      <FormField label="برچسب‌ها (اختیاری — با ویرگول جدا کنید)">
        <input
          className="dc-input"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          placeholder="مثلاً: پیگیری، توضیح درمان، نامهٔ معرفی"
        />
      </FormField>
      {tags.length > 0 && (
        <div className="dc-desk-tpl-tags">
          {tags.map((tag) => (
            <span key={tag} className="dc-desk-tag">{tag}</span>
          ))}
        </div>
      )}
    </Modal>
  );
}

// Version history of one template, newest first. A version opens read-only —
// old versions are never editable, by design.
function TemplateVersionsModal({ template, onClose }) {
  const { showError } = useToast();
  const [versions, setVersions] = useState(null);
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    deskApi.templateVersions(template.id).then(setVersions).catch(showError);
  }, [template.id]);

  return (
    <Modal
      title={viewing ? `نسخهٔ ${viewing.version} از «${template.title}»` : `نسخه‌های «${template.title}»`}
      onClose={onClose}
      width={560}
      footer={
        viewing ? (
          <button className="dc-btn" onClick={() => setViewing(null)}>
            <Icon name="arrow_back" /> بازگشت به فهرست نسخه‌ها
          </button>
        ) : undefined
      }
    >
      {viewing ? (
        <div className="dc-desk-ver-view">
          <div className="dc-desk-ver-view-meta">
            <span className="dc-badge dc-badge--info">نسخهٔ {viewing.version}</span>
            {viewing.version === template.currentVersion && (
              <span className="dc-badge dc-badge--success">نسخهٔ فعلی</span>
            )}
            <span className="dc-desk-ver-date">{stampLabel(viewing.createdAt)}</span>
          </div>
          <strong className="dc-desk-ver-view-title">{viewing.title}</strong>
          {viewing.tags.length > 0 && (
            <div className="dc-desk-tpl-tags">
              {viewing.tags.map((tag) => (
                <span key={tag} className="dc-desk-tag">{tag}</span>
              ))}
            </div>
          )}
          <p className="dc-desk-ver-view-body">{viewing.body || '—'}</p>
        </div>
      ) : versions === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : versions.length === 0 ? (
        <p className="dc-empty">نسخه‌ای ثبت نشده است.</p>
      ) : (
        <div className="dc-desk-ver-list">
          {versions.map((v) => (
            <div key={v.id} className="dc-desk-ver-row">
              <div className="dc-desk-ver-row-main">
                <b>نسخهٔ {v.version}</b>
                <small>{v.title}</small>
              </div>
              {v.version === template.currentVersion && (
                <span className="dc-badge dc-badge--success">فعلی</span>
              )}
              <span className="dc-desk-ver-date">{stampLabel(v.createdAt)}</span>
              <button className="dc-btn" onClick={() => setViewing(v)}>مشاهده</button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
