import { useEffect, useState } from 'react';
import { knowledgeApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import { stampLabel } from './KnowledgeScreen.jsx';
import { KNOWLEDGE_TYPES, KNOWLEDGE_SECTIONS } from '../../utils/constants.js';
import './Knowledge.css';

// Version history of one knowledge item, newest first. Old versions are
// read-only by design; restoring one COPIES it into a new version on the
// server. Two versions can be picked for a side-by-side comparison.

const compareFields = [
  { key: 'title', label: 'عنوان' },
  { key: 'type', label: 'نوع', format: (v) => KNOWLEDGE_TYPES[v]?.label || v },
  { key: 'category', label: 'دسته' },
  { key: 'lastReviewedAt', label: 'آخرین بازبینی' },
  { key: 'changeNote', label: 'یادداشت تغییر' },
  { key: 'body', label: 'متن آزاد' },
  { key: 'tags', label: 'برچسب‌ها', format: (v) => (Array.isArray(v) ? v.join('، ') : '') },
  {
    key: 'content',
    label: 'محتوای ساختاری',
    format: (v) =>
      Array.isArray(v)
        ? v.map((s) => KNOWLEDGE_SECTIONS[s.kind]?.label || s.kind).join(' + ') || '—'
        : '',
  },
];

function VersionView({ version }) {
  return (
    <div className="dc-know-ver-view">
      <div className="dc-know-ver-view-meta">
        <span className="dc-badge dc-badge--info">نسخهٔ {version.version}</span>
        {version.isCurrent && <span className="dc-badge dc-badge--success">نسخهٔ فعلی</span>}
        <span className="dc-know-ver-date">{stampLabel(version.createdAt)}</span>
      </div>
      <strong className="dc-know-ver-view-title">{version.title}</strong>
      {version.changeNote && <p className="dc-know-ver-note">{version.changeNote}</p>}
      {version.tags.length > 0 && (
        <div className="dc-know-tags">
          {version.tags.map((tag) => (
            <span key={tag} className="dc-know-tag">{tag}</span>
          ))}
        </div>
      )}
      <p className="dc-know-ver-view-body">{version.body || '—'}</p>
    </div>
  );
}

function CompareView({ left, right }) {
  return (
    <div className="dc-know-compare">
      <div className="dc-know-compare-head">
        <span className="dc-badge dc-badge--info">نسخهٔ {left.version}</span>
        <Icon name="compare_arrows" />
        <span className="dc-badge dc-badge--purple">نسخهٔ {right.version}</span>
      </div>
      {compareFields.map((f) => {
        const lv = f.format ? f.format(left[f.key]) : (left[f.key] ?? '');
        const rv = f.format ? f.format(right[f.key]) : (right[f.key] ?? '');
        const same = String(lv ?? '') === String(rv ?? '');
        return (
          <div key={f.key} className={`dc-know-compare-row${same ? '' : ' diff'}`}>
            <span className="dc-know-compare-label">{f.label}</span>
            <div className="dc-know-compare-cell">{lv || '—'}</div>
            <div className="dc-know-compare-cell">{rv || '—'}</div>
          </div>
        );
      })}
    </div>
  );
}

export default function VersionsModal({ itemId, itemTitle, onClose, onRestored }) {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [versions, setVersions] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [picked, setPicked] = useState([]);
  const [comparing, setComparing] = useState(null);

  useEffect(() => {
    knowledgeApi.itemVersions(itemId).then(setVersions).catch(showError);
  }, [itemId]);

  const togglePick = (v) => {
    setPicked((cur) => {
      if (cur.some((x) => x.version === v.version)) return cur.filter((x) => x.version !== v.version);
      return [...cur.slice(-1), v];
    });
  };

  const openVersion = async (v) => {
    try {
      const full = await knowledgeApi.itemVersion(itemId, v.version);
      setViewing(full);
    } catch (err) {
      showError(err);
    }
  };

  const restore = async (v) => {
    if (v.isCurrent) return;
    if (!(await confirm(`محتوای نسخهٔ ${v.version} به‌عنوان نسخهٔ جدید بازگردانی شود؟`))) return;
    try {
      await knowledgeApi.restoreVersion(itemId, v.version);
      const fresh = await knowledgeApi.itemVersions(itemId);
      setVersions(fresh);
      setViewing(null);
      setComparing(null);
      setPicked([]);
      onRestored?.();
    } catch (err) {
      showError(err);
    }
  };

  const title = comparing
    ? `مقایسهٔ نسخه‌های «${itemTitle}»`
    : viewing
      ? `نسخهٔ ${viewing.version} از «${itemTitle}»`
      : `نسخه‌های «${itemTitle}»`;

  return (
    <Modal
      title={title}
      onClose={onClose}
      width={comparing ? 760 : 560}
      footer={
        comparing ? (
          <button className="dc-btn" onClick={() => setComparing(null)}>
            <Icon name="arrow_back" /> بازگشت به فهرست نسخه‌ها
          </button>
        ) : viewing ? (
          <div className="dc-know-ver-footer">
            {!viewing.isCurrent && (
              <button className="dc-btn dc-btn--primary" onClick={() => restore(viewing)}>
                <Icon name="settings_backup_restore" /> بازگردانی این نسخه
              </button>
            )}
            <button className="dc-btn" onClick={() => setViewing(null)}>
              <Icon name="arrow_back" /> بازگشت به فهرست
            </button>
          </div>
        ) : (
          picked.length === 2 && (
            <button className="dc-btn dc-btn--primary" onClick={() => setComparing({ left: picked[0], right: picked[1] })}>
              <Icon name="compare_arrows" /> مقایسهٔ نسخه‌های انتخابی
            </button>
          )
        )
      }
    >
      {comparing ? (
        <CompareView left={comparing.left} right={comparing.right} />
      ) : viewing ? (
        <VersionView version={viewing} />
      ) : versions === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : versions.length === 0 ? (
        <p className="dc-empty">نسخه‌ای ثبت نشده است.</p>
      ) : (
        <>
          <p className="dc-know-compare-hint">برای مقایسه، دو نسخه را انتخاب کنید.</p>
          <div className="dc-know-ver-list">
            {versions.map((v) => {
              const isPicked = picked.some((x) => x.version === v.version);
              return (
                <div key={v.version} className={`dc-know-ver-row${isPicked ? ' picked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={isPicked}
                    onChange={() => togglePick(v)}
                    disabled={v.isCurrent ? false : false}
                    title="انتخاب برای مقایسه"
                  />
                  <div className="dc-know-ver-row-main">
                    <b>نسخهٔ {v.version}</b>
                    <small>{v.title}</small>
                    {v.changeNote && <small className="dc-know-ver-rownote">{v.changeNote}</small>}
                  </div>
                  {v.isCurrent && <span className="dc-badge dc-badge--success">فعلی</span>}
                  <span className="dc-know-ver-date">{stampLabel(v.createdAt)}</span>
                  <button className="dc-btn" onClick={() => openVersion(v)}>مشاهده</button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
