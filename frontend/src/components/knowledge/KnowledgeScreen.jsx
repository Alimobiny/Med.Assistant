import { useEffect, useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { knowledgeApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import KnowledgeItemDetail from './KnowledgeItemDetail.jsx';
import KnowledgeItemEditor from './KnowledgeItemEditor.jsx';
import SourceFormModal from './SourceFormModal.jsx';
import KnowledgeAskBox from '../assistant/KnowledgeAskBox.jsx';
import { KNOWLEDGE_TYPES, KNOWLEDGE_CATEGORIES, KNOWLEDGE_SOURCE_KINDS } from '../../utils/constants.js';
import { displayDate } from '../../utils/jalaliClient.js';
import './Knowledge.css';

// «کتابخانهٔ دانش» — the logged-in user's PERSONAL clinical knowledge library:
// knowledge items (notes, charts, checklists, algorithms, flowcharts) and the
// scholarly sources they cite. No patient data lives here and nothing is
// permission-gated beyond being signed in; every API call is scoped to the
// current user server-side.

const TABS = [
  { id: 'items', label: 'مطالب' },
  { id: 'sources', label: 'منابع' },
];

const VIEWS = [
  { id: 'active', label: 'فعال' },
  { id: 'archived', label: 'آرشیو' },
];

export function stampLabel(stamp) {
  if (!stamp) return '—';
  return stamp.time ? `${displayDate(stamp.date)} - ${stamp.time}` : displayDate(stamp.date);
}

export default function KnowledgeScreen() {
  return (
    <Routes>
      <Route path="/" element={<KnowledgeIndex />} />
      <Route path="new" element={<KnowledgeItemEditor />} />
      <Route path=":id" element={<KnowledgeItemDetail />} />
      <Route path=":id/edit" element={<KnowledgeItemEditor />} />
    </Routes>
  );
}

function KnowledgeIndex() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [tab, setTab] = useState('items');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [category, setCategory] = useState('');
  const [view, setView] = useState('active');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  // 040 — «کتابخانهٔ مطب» (scope='clinic') next to the personal library.
  // Client-side filter: the list endpoint already returns both, each item
  // carrying its scope, so the toggle is instant with no extra request.
  const [lib, setLib] = useState('personal');
  const [items, setItems] = useState(null);
  const [sources, setSources] = useState(null);

  useEffect(() => {
    const params = {};
    if (q.trim()) params.q = q.trim();
    if (type) params.type = type;
    if (category) params.category = category;
    if (view === 'archived') params.archived = '1';
    if (pinnedOnly) params.pinned = '1';
    knowledgeApi.listItems(params).then(setItems).catch(showError);
  }, [q, type, category, view, pinnedOnly]);

  const reloadSources = () => knowledgeApi.listSources().then(setSources).catch(showError);
  useEffect(() => {
    reloadSources();
  }, []);

  const reload = () => {
    const params = {};
    if (q.trim()) params.q = q.trim();
    if (type) params.type = type;
    if (category) params.category = category;
    if (view === 'archived') params.archived = '1';
    if (pinnedOnly) params.pinned = '1';
    knowledgeApi.listItems(params).then(setItems).catch(showError);
  };

  const pin = async (item) => {
    try {
      await knowledgeApi.pinItem(item.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const archive = async (item) => {
    if (!(await confirm(`مطلب «${item.title}» آرشیو شود؟ (تاریخچه و نسخه‌ها محفوظ می‌مانند.)`))) return;
    try {
      await knowledgeApi.archiveItem(item.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const unarchive = async (item) => {
    try {
      await knowledgeApi.unarchiveItem(item.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const remove = async (item) => {
    if (!(await confirm(`مطلب «${item.title}» و همهٔ نسخه‌هایش برای همیشه حذف شود؟`))) return;
    try {
      await knowledgeApi.removeItem(item.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="کتابخانهٔ دانش"
        subtitle="فضای کاری شخصی شما — دانش بالینی، چارت‌ها و منابع"
        actions={
          tab === 'items' && (
            <button className="dc-btn dc-btn--primary" onClick={() => navigate('/knowledge/new')}>
              <Icon name="add" /> مطلب جدید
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

      {tab === 'items' ? (
        <>
          <KnowledgeAskBox />
          <div className="dc-card dc-know-filters">
            <SearchInput value={q} onChange={setQ} placeholder="جستجو در عنوان، متن، دسته، برچسب و منابع…" />
            <select className="dc-select" value={type} onChange={(e) => setType(e.target.value)} title="نوع">
              <option value="">همهٔ انواع</option>
              {Object.entries(KNOWLEDGE_TYPES).map(([key, cfg]) => (
                <option key={key} value={key}>{cfg.label}</option>
              ))}
            </select>
            <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value)} title="دسته">
              <option value="">همهٔ دسته‌ها</option>
              {KNOWLEDGE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
            <label className="dc-know-check">
              <input type="checkbox" checked={pinnedOnly} onChange={(e) => setPinnedOnly(e.target.checked)} />
              فقط سنجاق‌شده‌ها
            </label>
            <div className="dc-know-views" title="دامنهٔ کتابخانه">
              <button
                className={`dc-btn${lib === 'personal' ? ' dc-btn--primary' : ''}`}
                onClick={() => setLib('personal')}
              >
                شخصی
              </button>
              <button
                className={`dc-btn${lib === 'clinic' ? ' dc-btn--primary' : ''}`}
                onClick={() => setLib('clinic')}
              >
                مطب (مشترک)
              </button>
            </div>
            <div className="dc-know-views">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  className={`dc-btn${view === v.id ? ' dc-btn--primary' : ''}`}
                  onClick={() => setView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>

          {items === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : items.filter((it) => (lib === 'clinic' ? it.scope === 'clinic' : it.scope !== 'clinic')).length === 0 ? (
            <p className="dc-empty">
              {lib === 'clinic'
                ? 'کتابخانهٔ مشترک مطب خالی است — در ویرایشگر، «دامنه» را روی «مطب» بگذارید تا مطلب برای همه به اشتراک گذاشته شود.'
                : view === 'archived' ? 'آرشیو خالی است.' : 'هنوز مطلبی نساخته‌اید — با «مطلب جدید» شروع کنید.'}
            </p>
          ) : (
            <div className="dc-know-grid">
              {items.filter((it) => (lib === 'clinic' ? it.scope === 'clinic' : it.scope !== 'clinic')).map((item) => {
                const typeCfg = KNOWLEDGE_TYPES[item.type] || KNOWLEDGE_TYPES.note;
                // 040: clinic items you don't own (and aren't admin) are
                // read-only — the server already tells us via editableByMe.
                const mine = item.editableByMe !== false;
                return (
                  <div key={item.id} className={`dc-card dc-know-card${item.pinned ? ' pinned' : ''}`}>
                    <div className="dc-know-card-head">
                      <button
                        className={`dc-btn-icon dc-know-pin${item.pinned ? ' on' : ''}`}
                        onClick={() => pin(item)}
                        disabled={!mine}
                        title={mine ? (item.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن') : 'فقط سازنده یا مدیر می‌تواند'}
                      >
                        <Icon name="push_pin" />
                      </button>
                      <strong className="dc-know-card-title" onClick={() => navigate(`/knowledge/${item.id}`)}>
                        {item.title}
                      </strong>
                      {item.scope === 'clinic' && <span className="dc-badge dc-badge--info" title="قابل مشاهده برای همهٔ کاربران مطب">مطب</span>}
                      <span className={`dc-badge dc-badge--${typeCfg.tone}`}>{typeCfg.label}</span>
                    </div>
                    {item.snippet && <p className="dc-know-card-snippet">{item.snippet}</p>}
                    <div className="dc-know-card-meta">
                      {item.category && <span className="dc-badge dc-badge--muted">{item.category}</span>}
                      {item.hasSource ? (
                        <span className="dc-know-src has-source"><Icon name="verified" /> {item.sourcesCount} منبع</span>
                      ) : (
                        <span className="dc-know-src no-source"><Icon name="warning" /> بدون منبع</span>
                      )}
                      <span className="dc-know-ver">نسخهٔ {item.currentVersion}</span>
                    </div>
                    {item.tags.length > 0 && (
                      <div className="dc-know-tags">
                        {item.tags.map((tag) => (
                          <span key={tag} className="dc-know-tag">{tag}</span>
                        ))}
                      </div>
                    )}
                    <div className="dc-know-card-foot">
                      <span className="dc-know-updated"><Icon name="schedule" /> {stampLabel(item.updatedAt)}</span>
                      <div className="dc-know-actions">
                        <button className="dc-btn-icon" onClick={() => navigate(`/knowledge/${item.id}`)} title="مشاهده">
                          <Icon name="visibility" />
                        </button>
                        {mine && (view === 'archived' ? (
                          <button className="dc-btn-icon" onClick={() => unarchive(item)} title="خروج از آرشیو">
                            <Icon name="unarchive" />
                          </button>
                        ) : (
                          <button className="dc-btn-icon" onClick={() => archive(item)} title="آرشیو">
                            <Icon name="archive" />
                          </button>
                        ))}
                        {mine && (
                          <button className="dc-btn-icon" onClick={() => remove(item)} title="حذف">
                            <Icon name="delete" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <SourcesTab sources={sources} reload={reloadSources} />
      )}
    </div>
  );
}

// The personal citation library: register a source once, cite it from many
// items. A source cited by any item version refuses deletion server-side
// (409) until the citation is gone.
function SourcesTab({ sources, reload }) {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [editSource, setEditSource] = useState(null); // {} = new, source object = edit

  const remove = async (s) => {
    if (!(await confirm(`منبع «${s.title}» حذف شود؟`))) return;
    try {
      await knowledgeApi.removeSource(s.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <>
      <div className="dc-know-src-toolbar">
        <button className="dc-btn dc-btn--primary" onClick={() => setEditSource({})}>
          <Icon name="add" /> منبع جدید
        </button>
      </div>
      {sources === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : sources.length === 0 ? (
        <p className="dc-empty">هنوز منبعی ثبت نشده است.</p>
      ) : (
        <div className="dc-know-sources">
          {sources.map((s) => {
            const kind = KNOWLEDGE_SOURCE_KINDS[s.kind] || KNOWLEDGE_SOURCE_KINDS.other;
            return (
              <div key={s.id} className="dc-card dc-know-source">
                <div className="dc-know-source-head">
                  <span className="dc-badge dc-badge--info">{kind.label}</span>
                  <strong>{s.title}</strong>
                  {s.year && <span className="dc-know-year">{s.year}</span>}
                  <div className="dc-know-actions">
                    <button className="dc-btn-icon" onClick={() => setEditSource(s)} title="ویرایش">
                      <Icon name="edit" />
                    </button>
                    <button className="dc-btn-icon" onClick={() => remove(s)} title="حذف">
                      <Icon name="delete" />
                    </button>
                  </div>
                </div>
                {(s.authorOrg || s.publisher || s.edition || s.page || s.identifier) && (
                  <p className="dc-know-source-sub">
                    {[s.authorOrg, s.publisher, s.edition && `چاپ ${s.edition}`, s.page && `ص ${s.page}`, s.identifier].filter(Boolean).join(' — ')}
                  </p>
                )}
                {s.link && (
                  <a className="dc-know-source-link" href={s.link} target="_blank" rel="noreferrer">
                    <Icon name="open_in_new" /> {s.link}
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
      {editSource && (
        <SourceFormModal
          initial={editSource}
          onClose={() => setEditSource(null)}
          onSaved={() => {
            setEditSource(null);
            reload();
          }}
        />
      )}
    </>
  );
}
