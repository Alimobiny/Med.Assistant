import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { knowledgeApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';
import SectionEditor from './SectionEditor.jsx';
import { KNOWLEDGE_TYPES, KNOWLEDGE_CATEGORIES, KNOWLEDGE_SOURCE_KINDS } from '../../utils/constants.js';
import { validateFlowchartClient } from '../../utils/flowchartValidation.js';
import { jalaliOf, todayIso } from '../../utils/jalaliClient.js';
import './Knowledge.css';

// Create (/knowledge/new) or edit (/knowledge/:id/edit) one knowledge item.
// Saving never overwrites on the server: each save becomes the next immutable
// version, which the hint below reminds the editor of.

// Starter sections per item type — each type opens with the sections its
// clinical form usually needs; anything can be added or removed afterwards.
const STARTERS = {
  note: [{ kind: 'notes', text: '' }],
  chart: [
    { kind: 'goal', text: '' },
    { kind: 'findings', items: [{ label: '', detail: '' }] },
    { kind: 'tests', items: [{ label: '', detail: '' }] },
  ],
  checklist: [{ kind: 'checklist', items: [{ label: '', detail: '' }] }],
  algorithm: [
    { kind: 'goal', text: '' },
    { kind: 'screening', items: [{ label: '', detail: '' }] },
    { kind: 'tests', items: [{ label: '', detail: '' }] },
    { kind: 'branches', branches: [{ when: '', then: '' }] },
    { kind: 'exceptions', items: [{ label: '', detail: '' }] },
    { kind: 'referrals', items: [{ label: '', detail: '' }] },
  ],
  flowchart: [
    {
      kind: 'flowchart',
      title: '',
      nodes: [
        { id: 'start', type: 'start', label: 'شروع' },
        { id: 'finish', type: 'end', label: 'پایان' },
      ],
      edges: [{ from: 'start', to: 'finish' }],
    },
  ],
};

// The tags box accepts Latin or Persian commas; the API takes/returns an array.
function parseTags(text) {
  return String(text || '')
    .split(/[,،]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

export default function KnowledgeItemEditor() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const { showError } = useToast();

  const [title, setTitle] = useState('');
  const [type, setType] = useState('note');
  const [category, setCategory] = useState('');
  const [body, setBody] = useState('');
  const [sections, setSections] = useState(STARTERS.note);
  const [tagsText, setTagsText] = useState('');
  const [lastReviewedAt, setLastReviewedAt] = useState('');
  const [changeNote, setChangeNote] = useState('');
  const [sourceIds, setSourceIds] = useState([]);
  const [sources, setSources] = useState([]);
  // 040 — دامنهٔ مطلب: «شخصی» (پیش‌فرض، فقط خودِ کاربر) یا «مطب» (قابل
  // مشاهده برای همهٔ کاربران مطب؛ ویرایش بعدی فقط توسط سازنده یا مدیر).
  const [scope, setScope] = useState('personal');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loadedFor, setLoadedFor] = useState(null);
  const jy = jalaliOf(todayIso()).jy;

  useEffect(() => {
    knowledgeApi.listSources().then(setSources).catch(showError);
  }, []);

  useEffect(() => {
    if (isNew) return;
    knowledgeApi
      .getItem(id)
      .then((item) => {
        setTitle(item.title);
        setType(item.type);
        setCategory(item.category || '');
        setScope(item.scope === 'clinic' ? 'clinic' : 'personal');
        setBody(item.body || '');
        setSections(Array.isArray(item.content) && item.content.length > 0 ? item.content : []);
        setTagsText(item.tags.join('، '));
        setLastReviewedAt(item.lastReviewedAt || '');
        setSourceIds(item.sources.map((s) => s.id));
        setLoadedFor(item.id);
      })
      .catch((err) => {
        showError(err);
        navigate('/knowledge');
      });
  }, [id]);

  // Switching the type of a brand-new item re-seeds the starter sections (an
  // already-saved item keeps whatever sections it has).
  const onTypeChange = (next) => {
    setType(next);
    if (isNew) setSections(STARTERS[next] || STARTERS.note);
  };

  const toggleSource = (sid) => {
    setSourceIds((cur) => (cur.includes(sid) ? cur.filter((x) => x !== sid) : [...cur, sid]));
  };

  const save = async () => {
    if (!title.trim()) {
      setError('عنوان مطلب الزامی است.');
      return;
    }
    // Client-side mirror of the backend validation: drop fully-empty entries
    // so the user does not round-trip a 400 for a forgotten blank row.
    const cleanSections = sections
      .map((s) => {
        if (s.kind === 'flowchart') {
          // The graph is structural — kept as-is (the flowchart editor
          // manages its own shape) and gated by the R1–R9 mirror below.
          const out = { kind: s.kind };
          if (s.title && s.title.trim()) out.title = s.title.trim();
          out.nodes = Array.isArray(s.nodes) ? s.nodes : [];
          out.edges = Array.isArray(s.edges) ? s.edges : [];
          return out;
        }
        const out = { kind: s.kind };
        if (s.title && s.title.trim()) out.title = s.title.trim();
        if (s.text !== undefined && String(s.text).trim()) out.text = s.text;
        if (s.items) out.items = s.items.filter((it) => String(it.label || '').trim());
        if (s.branches) out.branches = s.branches.filter((b) => String(b.when || '').trim() && String(b.then || '').trim());
        return out;
      })
      .filter((s) => s.kind === 'flowchart' || s.text !== undefined || (s.items && s.items.length > 0) || (s.branches && s.branches.length > 0));

    // Pre-save UX gate for graphs (the server re-validates regardless — this
    // only avoids a pointless 400 round-trip with a friendlier message).
    for (const s of cleanSections) {
      if (s.kind !== 'flowchart') continue;
      const check = validateFlowchartClient(s);
      if (!check.ok) {
        setError(check.error);
        return;
      }
    }
    setError('');

    const data = {
      title: title.trim(),
      type,
      category: category.trim(),
      body,
      content: cleanSections,
      tags: parseTags(tagsText),
      lastReviewedAt: lastReviewedAt || null,
      sourceIds,
      scope,
      changeNote: changeNote.trim(),
    };
    setSaving(true);
    try {
      const saved = isNew ? await knowledgeApi.createItem(data) : await knowledgeApi.updateItem(id, data);
      navigate(`/knowledge/${saved.id}`);
    } catch (err) {
      setSaving(false);
      showError(err);
    }
  };

  const ready = isNew || loadedFor === Number(id);
  if (!ready) return <p className="dc-empty">در حال بارگذاری…</p>;

  return (
    <div>
      <PageHeader
        title={isNew ? 'مطلب جدید' : `ویرایش «${title || '…'}»`}
        subtitle={isNew ? 'دانش بالینی خود را ثبت کنید' : 'ذخیرهٔ تغییرات نسخهٔ جدیدی می‌سازد؛ نسخه‌های قبلی محفوظ می‌مانند'}
        actions={
          <>
            <button className="dc-btn" onClick={() => navigate(isNew ? '/knowledge' : `/knowledge/${id}`)}>
              انصراف
            </button>
            <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>
              <Icon name="save" /> ذخیره
            </button>
          </>
        }
      />

      <div className="dc-know-editor">
        <div className="dc-card dc-know-editor-main">
          <FormField label="عنوان" error={error}>
            <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </FormField>
          <div className="dc-know-editor-row">
            <FormField label="نوع مطلب">
              <select className="dc-select" value={type} onChange={(e) => onTypeChange(e.target.value)}>
                {Object.entries(KNOWLEDGE_TYPES).map(([key, cfg]) => (
                  <option key={key} value={key}>{cfg.label}</option>
                ))}
              </select>
            </FormField>
            <FormField label="دامنهٔ مطلب">
              <div className="dc-know-views">
                <button type="button" className={`dc-btn${scope === 'personal' ? ' dc-btn--primary' : ''}`} onClick={() => setScope('personal')}>شخصی</button>
                <button type="button" className={`dc-btn${scope === 'clinic' ? ' dc-btn--primary' : ''}`} onClick={() => setScope('clinic')}>مطب (مشترک)</button>
              </div>
              <small className="dc-know-scope-hint">
                {scope === 'clinic' ? 'برای همهٔ کاربران مطب قابل مشاهده است؛ ویرایش‌های بعدی فقط توسط شما یا مدیر.' : 'فقط خودتان آن را می‌بینید (رفتار پیش‌فرض کتابخانه).'}
              </small>
            </FormField>
            <FormField label="دسته (اختیاری)">
              <input
                className="dc-input"
                list="dc-know-categories"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="مثلاً: اورژانس"
              />
              <datalist id="dc-know-categories">
                {KNOWLEDGE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </FormField>
            <FormField label="تاریخ آخرین بازبینی (اختیاری)">
              <DateField value={lastReviewedAt} onChange={setLastReviewedAt} fromYear={jy - 20} toYear={jy + 1} />
            </FormField>
          </div>
          <FormField label="متن آزاد (خلاصه یا متن کامل — اختیاری)">
            <textarea className="dc-textarea" rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          </FormField>
          <FormField label="برچسب‌ها (اختیاری — با ویرگول جدا کنید)">
            <input
              className="dc-input"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="مثلاً: اورولوژی، اورژانس، پروتکل مطب"
            />
          </FormField>

          <div className="dc-know-editor-sectitle">
            <span>محتوای ساختاری</span>
            <small>اجزای گردش کار بالینی — مسئله، غربالگری، آزمایش‌ها، شاخه‌های تصمیم…</small>
          </div>
          <SectionEditor sections={sections} onChange={setSections} />
        </div>

        <div className="dc-know-editor-side">
          <div className="dc-card">
            <div className="dc-know-editor-sectitle">
              <span>منابع</span>
              <small>مطلب بدون منبع در فهرست با نشان «بدون منبع» دیده می‌شود.</small>
            </div>
            {sources.length === 0 ? (
              <p className="dc-empty">هنوز منبعی ثبت نشده است.</p>
            ) : (
              <div className="dc-know-source-picker">
                {sources.map((s) => (
                  <label key={s.id} className="dc-know-source-opt">
                    <input
                      type="checkbox"
                      checked={sourceIds.includes(s.id)}
                      onChange={() => toggleSource(s.id)}
                    />
                    <span className="dc-badge dc-badge--muted">
                      {(KNOWLEDGE_SOURCE_KINDS[s.kind] || KNOWLEDGE_SOURCE_KINDS.other).label}
                    </span>
                    <span className="dc-know-source-opt-title">{s.title}</span>
                    {s.year && <small>{s.year}</small>}
                  </label>
                ))}
              </div>
            )}
          </div>
          {!isNew && (
            <div className="dc-card">
              <FormField label="یادداشت این تغییر (اختیاری)">
                <input
                  className="dc-input"
                  value={changeNote}
                  onChange={(e) => setChangeNote(e.target.value)}
                  placeholder="مثلاً: افزودن پرسش آلرژی"
                />
              </FormField>
              <p className="dc-know-form-hint">
                ذخیرهٔ تغییرات نسخهٔ جدیدی از مطلب می‌سازد؛ نسخه‌های قبلی از بخش «نسخه‌ها» قابل مشاهده و بازگردانی‌اند.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
