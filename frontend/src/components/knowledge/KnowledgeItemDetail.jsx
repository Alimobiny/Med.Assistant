import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { knowledgeApi, assistantApi, patientsApi, educationApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import Modal from '../common/Modal.jsx';
import { stampLabel } from './KnowledgeScreen.jsx';
import VersionsModal from './VersionsModal.jsx';
import FlowchartNavigator from './FlowchartNavigator.jsx';
import { useAssistantStatus } from '../assistant/useAssistantStatus.js';
import { KNOWLEDGE_TYPES, KNOWLEDGE_SECTIONS, KNOWLEDGE_SOURCE_KINDS } from '../../utils/constants.js';
import { displayDate, dateInfo } from '../../utils/jalaliClient.js';
import './Knowledge.css';
import './KnowledgeItemDetail.css';

// Read-only view of one knowledge item's CURRENT version: structured workflow
// sections rendered by kind, cited sources, review date and the version
// history (view / compare / restore) via the versions modal — plus the
// optional AI verification report (صحت‌سنجی) in the aside: preliminary
// verdicts on the item's claims with live PubMed/Scholar/DailyMed links,
// always behind a permanent «not a final source» disclaimer and never
// printed (decision support, like warnings).

function SectionView({ section }) {
  const cfg = KNOWLEDGE_SECTIONS[section.kind] || { label: section.kind };
  if (section.kind === 'flowchart') {
    return (
      <section className="dc-know-view-sec">
        <h4>
          <span className="dc-badge dc-badge--info">{cfg.label}</span>
          {section.title && <span className="dc-know-view-sec-title">{section.title}</span>}
        </h4>
        <FlowchartNavigator section={section} />
      </section>
    );
  }
  return (
    <section className="dc-know-view-sec">
      <h4>
        <span className="dc-badge dc-badge--info">{cfg.label}</span>
        {section.title && <span className="dc-know-view-sec-title">{section.title}</span>}
      </h4>
      {section.text !== undefined && <p className="dc-know-view-text">{section.text}</p>}
      {section.items && (
        <ol className="dc-know-view-items">
          {section.items.map((it, i) => (
            <li key={i}>
              <span className="dc-know-view-item-label">{it.label}</span>
              {it.detail && <small className="dc-know-view-item-detail">{it.detail}</small>}
            </li>
          ))}
        </ol>
      )}
      {section.branches && (
        <div className="dc-know-view-branches">
          {section.branches.map((b, i) => (
            <div key={i} className="dc-know-view-branch">
              <span className="dc-know-view-when">{b.when}</span>
              <Icon name="arrow_back" />
              <span className="dc-know-view-then">{b.then}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// Preliminary verdicts of the verification report — the same badge tones the
// rest of the app uses for severity (ChecklistGapsModal's SEVERITY map).
const VERDICTS = {
  supported: { label: 'تأیید اولیه', tone: 'success' },
  uncertain: { label: 'نامطمئن', tone: 'warn' },
  conflicting: { label: 'مغایر با اجماع', tone: 'danger' },
};

// One judged claim: verdict badge, the claim text, the model's (muted)
// reasoning, live article chips and the reference links row. An unknown
// verdict from the model is shown honestly as a muted badge with its raw text
// rather than being forced into a category it isn't.
function VerifyClaim({ claim }) {
  const v = VERDICTS[claim.verdict] || { label: claim.verdict, tone: 'muted' };
  const articles = Array.isArray(claim.articles) ? claim.articles : null;
  const links = claim.links || {};
  const fdaLabels = Array.isArray(links.fdaLabels) ? links.fdaLabels : [];
  return (
    <li className="dc-know-verify-claim">
      <div className="dc-know-verify-claim-head">
        <span className={`dc-badge dc-badge--${v.tone}`}>{v.label}</span>
      </div>
      <p className="dc-know-verify-claim-text">{claim.text}</p>
      {claim.reasoning && <p className="dc-know-verify-reasoning">{claim.reasoning}</p>}
      {articles === null ? (
        <p className="dc-know-verify-noart">جستجوی مقاله در دسترس نبود — پیوندها فعال‌اند.</p>
      ) : (
        articles.length > 0 && (
          <div className="dc-know-verify-arts">
            {articles.map((a, i) => (
              <a
                key={i}
                className="dc-badge dc-badge--info"
                href={a.link}
                target="_blank"
                rel="noopener noreferrer"
                title={a.pmid ? `PMID: ${a.pmid}` : undefined}
              >
                📰 {a.title}{a.year ? ` (${a.year})` : ''}
              </a>
            ))}
          </div>
        )
      )}
      {(links.pubmed || links.scholar || links.nice || links.who || links.statpearls || fdaLabels.length > 0) && (
        <div className="dc-know-verify-links">
          {links.pubmed && (
            <a href={links.pubmed} target="_blank" rel="noopener noreferrer">PubMed</a>
          )}
          {links.scholar && (
            <a href={links.scholar} target="_blank" rel="noopener noreferrer">Scholar</a>
          )}
          {links.nice && (
            <a href={links.nice} target="_blank" rel="noopener noreferrer" title="راهنماهای بالینی NICE">NICE</a>
          )}
          {links.who && (
            <a href={links.who} target="_blank" rel="noopener noreferrer" title="مخزن نشریات سازمان جهانی بهداشت (WHO IRIS)">WHO</a>
          )}
          {links.statpearls && (
            <a href={links.statpearls} target="_blank" rel="noopener noreferrer" title="جستجوی StatPearls در کتابخانهٔ NCBI">StatPearls</a>
          )}
          {fdaLabels.map((f, i) => (
            <a key={i} href={f.url} target="_blank" rel="noopener noreferrer">
              برچسب دارویی: {f.drug}
            </a>
          ))}
        </div>
      )}
    </li>
  );
}

export default function KnowledgeItemDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { showError } = useToast();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const status = useAssistantStatus();
  const [item, setItem] = useState(null);
  const [showVersions, setShowVersions] = useState(false);
  const [verify, setVerify] = useState(null); // the last verification report
  const [verifying, setVerifying] = useState(false);
  // M16 — the patient-share popover state (snapshot share, see educationApi).
  const [shareOpen, setShareOpen] = useState(false);
  const [shareQuery, setShareQuery] = useState('');
  const [shareResults, setShareResults] = useState(null);
  const shareWithPatient = () => {
    setShareOpen((v) => !v);
    setShareQuery('');
    setShareResults(null);
  };

  // House assistant gating (DictateButton idiom): unconfigured/down provider
  // disables the control with a tooltip that says why.
  const assistantOff = !status || status.loading || !status.enabled;

  useEffect(() => {
    knowledgeApi.getItem(id).then(setItem).catch((err) => {
      showError(err);
      navigate('/knowledge');
    });
  }, [id]);

  const reload = () => knowledgeApi.getItem(id).then(setItem).catch(showError);

  const pin = async () => {
    try {
      await knowledgeApi.pinItem(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const archive = async () => {
    if (!(await confirm('این مطلب آرشیو شود؟ (تاریخچه و نسخه‌ها محفوظ می‌مانند.)'))) return;
    try {
      await knowledgeApi.archiveItem(id);
      navigate('/knowledge');
    } catch (err) {
      showError(err);
    }
  };

  const remove = async () => {
    if (!(await confirm('این مطلب و همهٔ نسخه‌هایش برای همیشه حذف شود؟'))) return;
    try {
      await knowledgeApi.removeItem(id);
      navigate('/knowledge');
    } catch (err) {
      showError(err);
    }
  };

  // صحت‌سنجی — on failure the toast explains and the LAST report stays on
  // screen until a successful re-run replaces it (nothing is cleared midway).
  const verifyItem = async () => {
    setVerifying(true);
    try {
      setVerify(await assistantApi.verifyNote(item.id));
    } catch (err) {
      showError(err);
    } finally {
      setVerifying(false);
    }
  };

  const redactedCount = verify?.redaction
    ? Object.values(verify.redaction).reduce((sum, n) => sum + (Number(n) || 0), 0)
    : 0;

  if (!item) return <p className="dc-empty">در حال بارگذاری…</p>;
  const typeCfg = KNOWLEDGE_TYPES[item.type] || KNOWLEDGE_TYPES.note;

  return (
    <div>
      <PageHeader
        title={item.title}
        subtitle="مطلب کتابچهٔ دانش شخصی شما"
        actions={
          <>
            <button className="dc-btn" onClick={() => navigate('/knowledge')}>
              <Icon name="arrow_back" /> بازگشت
            </button>
            <button className="dc-btn" onClick={() => setShowVersions(true)}>
              <Icon name="history" /> نسخه‌ها
            </button>
            <button
              className="dc-btn"
              onClick={verifyItem}
              disabled={assistantOff || verifying}
              title={
                status?.loading
                  ? 'در حال بررسی وضعیت دستیار…'
                  : status && !status.enabled
                    ? 'دستیار هوشمند فعال نیست (کلید/مدل ارائه‌دهنده تنظیم نشده است).'
                    : 'ارزیابی اولیهٔ ادعاهای این مطلب توسط دستیار هوشمند'
              }
            >
              <Icon name="fact_check" /> {verifying ? 'در حال صحت‌سنجی…' : 'صحت‌سنجی'}
            </button>
            <button className="dc-btn" onClick={pin}>
              <Icon name="push_pin" /> {item.pinned ? 'برداشتن سنجاق' : 'سنجاق'}
            </button>
            {/* M16/D6 — share a SNAPSHOT with a patient (the server copies
                title/body/sources at share time; later edits never leak).
                Flowcharts are refused server-side with an honest 400. */}
            <button className="dc-btn" onClick={shareWithPatient}>
              <Icon name="school" /> اشتراک با بیمار
            </button>
            {shareOpen && (
              <div className="dc-kn-share">
                <input
                  className="dc-input"
                  placeholder="نام بیمار…"
                  value={shareQuery}
                  onChange={async (e) => {
                    setShareQuery(e.target.value);
                    if (e.target.value.trim().length >= 2) {
                      try {
                        const data = await patientsApi.list(e.target.value.trim());
                        setShareResults(data.patients ?? []);
                      } catch {
                        setShareResults([]);
                      }
                    } else {
                      setShareResults(null);
                    }
                  }}
                />
                {(shareResults ?? []).slice(0, 5).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="dc-kn-share__patient"
                    onClick={async () => {
                      try {
                        await educationApi.share(p.id, item.id);
                        showToast(`برای «${p.name}» در پرتال ارسال شد.`, 'success');
                        setShareOpen(false);
                        setShareQuery('');
                        setShareResults(null);
                      } catch (err) {
                        showError(err);
                      }
                    }}
                  >
                    <Icon name="person" /> {p.name} {p.code ? <small>کد {p.code}</small> : null}
                  </button>
                ))}
                {shareResults && shareResults.length === 0 && <small>بیماری پیدا نشد.</small>}
              </div>
            )}
            <button className="dc-btn" onClick={() => navigate(`/knowledge/${item.id}/edit`)}>
              <Icon name="edit" /> ویرایش
            </button>
            {!item.archived ? (
              <button className="dc-btn" onClick={archive}>
                <Icon name="archive" /> آرشیو
              </button>
            ) : (
              <button
                className="dc-btn"
                onClick={async () => {
                  try {
                    await knowledgeApi.unarchiveItem(id);
                    reload();
                  } catch (err) {
                    showError(err);
                  }
                }}
              >
                <Icon name="unarchive" /> خروج از آرشیو
              </button>
            )}
            <button className="dc-btn dc-btn--danger" onClick={remove}>
              <Icon name="delete" /> حذف
            </button>
          </>
        }
      />

      <div className="dc-know-detail">
        <div className="dc-know-detail-main">
          <div className="dc-know-detail-meta dc-card">
            <span className={`dc-badge dc-badge--${typeCfg.tone}`}>{typeCfg.label}</span>
            {item.category && <span className="dc-badge dc-badge--muted">{item.category}</span>}
            <span className="dc-know-ver">نسخهٔ {item.currentVersion}</span>
            {item.archived && <span className="dc-badge dc-badge--warn">آرشیوشده</span>}
            {item.lastReviewedAtDisplay && (
              <span className="dc-know-reviewed">
                <Icon name="event_available" /> آخرین بازبینی: {displayDate(item.lastReviewedAtDisplay)}
              </span>
            )}
            <span className="dc-know-updated">
              <Icon name="schedule" /> آخرین تغییر: {stampLabel(item.updatedAt)}
            </span>
          </div>

          {item.body && <p className="dc-know-detail-body">{item.body}</p>}

          {item.content.map((section, i) => (
            <SectionView key={i} section={section} />
          ))}

          {item.content.length === 0 && !item.body && (
            <p className="dc-empty">این مطلب بخش ساختاری یا متن آزاد ندارد.</p>
          )}
        </div>

        <aside className="dc-know-detail-side">
          <div className="dc-card">
            <h4 className="dc-know-side-title">
              <Icon name="library_books" /> منابع ({item.sources.length})
            </h4>
            {item.sources.length === 0 ? (
              <p className="dc-know-nosrc">
                <Icon name="warning" /> این مطلب هنوز منبع تأییدشده‌ای ندارد.
              </p>
            ) : (
              <ul className="dc-know-srclist">
                {item.sources.map((s) => (
                  <li key={s.id}>
                    <span className="dc-badge dc-badge--muted">
                      {(KNOWLEDGE_SOURCE_KINDS[s.kind] || KNOWLEDGE_SOURCE_KINDS.other).label}
                    </span>
                    <div>
                      <strong>{s.title}</strong>
                      <small>
                        {[s.authorOrg, s.year, s.publisher, s.edition && `چاپ ${s.edition}`, s.page && `ص ${s.page}`, s.identifier]
                          .filter(Boolean)
                          .join(' — ')}
                      </small>
                      {s.link && (
                        <a href={s.link} target="_blank" rel="noreferrer">
                          <Icon name="open_in_new" /> نشانی
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {verify && (
            <div className="dc-card dc-know-verify">
              <h4 className="dc-know-side-title">
                <Icon name="fact_check" /> گزارش صحت‌سنجی
              </h4>
              <div className="dc-know-verify-head">
                <span className="dc-know-verify-date">{dateInfo(new Date()).display}</span>
                {verify.meta?.model && (
                  <span className="dc-badge dc-badge--muted" title={`نسخهٔ پرامپت: ${verify.meta.promptVersion ?? '—'}`}>
                    {verify.meta.model}
                  </span>
                )}
              </div>
              <p className="dc-know-verify-disclaimer">
                <Icon name="info" />
                ارزیابی اولیهٔ هوش مصنوعی است و منبع نهایی نیست؛ ادعاهای مهم را با مقالات و پیوندهای زیر خودتان بررسی کنید.
              </p>
              {redactedCount > 0 && (
                <p className="dc-know-verify-redacted">
                  <Icon name="shield" /> پیش از ارسال، {redactedCount} شناسهٔ هویتی از داده‌ها حذف شد.
                </p>
              )}
              {verify.claims?.length > 0 ? (
                <ul className="dc-know-verify-list">
                  {verify.claims.map((c, i) => (
                    <VerifyClaim key={i} claim={c} />
                  ))}
                </ul>
              ) : (
                <p className="dc-empty">ادعای قابل داوری در این مطلب شناسایی نشد.</p>
              )}
            </div>
          )}

          {item.tags.length > 0 && (
            <div className="dc-card">
              <h4 className="dc-know-side-title"><Icon name="sell" /> برچسب‌ها</h4>
              <div className="dc-know-tags">
                {item.tags.map((tag) => (
                  <span key={tag} className="dc-know-tag">{tag}</span>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      {showVersions && <VersionsModal itemId={item.id} itemTitle={item.title} onClose={() => setShowVersions(false)} onRestored={reload} />
      }
    </div>
  );
}
