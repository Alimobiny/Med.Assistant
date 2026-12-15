import { useEffect, useMemo, useState } from 'react';
import PageHeader from '../common/PageHeader.jsx';
import SearchInput from '../common/SearchInput.jsx';
import Icon from '../common/Icon.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { useResource } from '../../api/useResource.js';
import { drugResource } from '../../api/drugResource.js';
import { prescriptionsApi } from '../../api/resources.js';
import './PharmacopoeiaScreen.css';

// «دارونامه» — the browsable drug reference (M15). The SAME datasets the
// prescribing warning engine reasons on, presented read-only for staff:
// search + class filter over the 255-drug catalog, then one drug's full
// picture (standard dose, indication, class side effects with provenance,
// every interaction rule ordered X → minor, the class's allergy/condition
// patterns, reference-search links). Login-only reference material — no
// patient data anywhere — so any staff role may look a drug up.
//
// Doctrine, pinned on screen: این صفحه مرجع آموزشی است — نسخه را پزشک
// می‌نویسد؛ نرم‌افزار آگاه می‌کند، هرگز تجویز نمی‌کند (the S03 doctrine
// the warning engine itself carries).
const SEVERITY_LABELS = {
  contraindicated: 'ممنوع هم‌زمان (X)',
  major: 'شدید',
  moderate: 'متوسط',
  minor: 'خفیف',
};
const SEVERITY_TONES = {
  contraindicated: 'dc-pharm-sev--x',
  major: 'dc-pharm-sev--major',
  moderate: 'dc-pharm-sev--moderate',
  minor: 'dc-pharm-sev--minor',
};

// Normalize Persian text for matching (Arabic ي/ك folding + ZWNJ strip — the
// same normalization ideas the dataset's own key mapping uses).
function norm(s) {
  return String(s ?? '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .trim()
    .toLowerCase();
}

export default function PharmacopoeiaScreen() {
  const { showToast } = useToast();
  const { data, error, loading } = useResource(drugResource);
  const drugs = data?.drugs ?? [];

  const [query, setQuery] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [detailKey, setDetailKey] = useState(null);

  // The class chips, derived from whatever actually loaded (grouped by the
  // Persian label, most-populated first — the clinically common classes float).
  const classes = useMemo(() => {
    const counts = new Map();
    for (const d of drugs) counts.set(d.classLabel || d.class, (counts.get(d.classLabel || d.class) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fa'));
  }, [drugs]);

  const filtered = useMemo(() => {
    const q = norm(query);
    return drugs.filter((d) => {
      if (classFilter && (d.classLabel || d.class) !== classFilter) return false;
      if (!q) return true;
      return (
        d.names?.some((n) => norm(n).includes(q)) ||
        norm(d.classLabel).includes(q) ||
        norm(d.indication).includes(q)
      );
    });
  }, [drugs, query, classFilter]);

  // ---- detail view ----------------------------------------------------------
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);

  useEffect(() => {
    if (!detailKey) {
      setDetail(null);
      setDetailError(null);
      return undefined;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError(null);
    prescriptionsApi
      .drugDetail(detailKey)
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setDetailError(e))
      .finally(() => alive && setDetailLoading(false));
    return () => {
      alive = false;
    };
  }, [detailKey]);

  // ---- render ---------------------------------------------------------------
  if (detailKey) {
    return (
      <div className="dc-pharm">
        <PageHeader
          title="دارونامه"
          subtitle={detail ? `${detail.names?.[0] ?? detail.key}${detail.classLabel ? ` — ${detail.classLabel}` : ''}` : 'در حال بارگذاری…'}
          actions={
            <button className="dc-btn" onClick={() => setDetailKey(null)}>
              <Icon name="arrow_forward" /> بازگشت به فهرست
            </button>
          }
        />
        {detailLoading && <div className="dc-pharm-empty">در حال بارگذاری…</div>}
        {detailError && (
          <div className="dc-pharm-empty dc-pharm-empty--error">
            {detailError?.message || 'دریافت اطلاعات دارو ناموفق بود.'}
          </div>
        )}
        {detail && <DrugDetail drug={detail} showToast={showToast} />}
      </div>
    );
  }

  return (
    <div className="dc-pharm">
      <PageHeader
        title="دارونامه"
        subtitle={`مرجع داروهای برنامه — ${drugs.length || '…'} دارو با دوز استاندارد، تداخل‌ها و عوارض${drugs.length ? '' : ' (در حال دریافت…)'}`}
      />
      <p className="dc-pharm-note">
        <Icon name="info" /> این صفحه مرجع آموزشی است؛ تصمیم نهایی همیشه با پزشک است و هشدارهای نسخه جای خود را دارند.
      </p>

      <div className="dc-pharm-tools">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام دارو، کلاس یا کاربرد…" />
        {classes.length > 0 && (
          <div className="dc-pharm-classes" role="group" aria-label="فیلتر کلاس دارویی">
            <button
              type="button"
              className={`dc-pharm-chip ${classFilter === '' ? 'dc-pharm-chip--active' : ''}`}
              onClick={() => setClassFilter('')}
            >
              همه ({drugs.length})
            </button>
            {classes.map(([label, n]) => (
              <button
                type="button"
                key={label}
                className={`dc-pharm-chip ${classFilter === label ? 'dc-pharm-chip--active' : ''}`}
                onClick={() => setClassFilter(classFilter === label ? '' : label)}
              >
                {label} ({n})
              </button>
            ))}
          </div>
        )}
      </div>

      {loading && <div className="dc-pharm-empty">در حال دریافت فهرست داروها…</div>}
      {error && <div className="dc-pharm-empty dc-pharm-empty--error">{error?.message || 'دریافت فهرست داروها ناموفق بود.'}</div>}
      {!loading && !error && filtered.length === 0 && (
        <div className="dc-pharm-empty">دارویی با این جستجو پیدا نشد.</div>
      )}

      <div className="dc-pharm-grid">
        {filtered.map((d) => (
          <button type="button" key={d.key} className="dc-pharm-card" onClick={() => setDetailKey(d.key)}>
            <div className="dc-pharm-card__head">
              <span className="dc-pharm-card__name">{d.names?.[0] ?? d.key}</span>
              <span className="dc-pharm-card__class">{d.classLabel || d.class}</span>
            </div>
            {d.indication ? <div className="dc-pharm-card__ind">{d.indication}</div> : null}
            <div className="dc-pharm-card__badges">
              {d.interactionCount?.contraindicated > 0 && (
                <span className="dc-pharm-badge dc-pharm-badge--x">X: {d.interactionCount.contraindicated}</span>
              )}
              {d.interactionCount?.major > 0 && (
                <span className="dc-pharm-badge dc-pharm-badge--major">شدید: {d.interactionCount.major}</span>
              )}
              {d.interactionCount?.total > 0 && (
                <span className="dc-pharm-badge">مجموع تداخل: {d.interactionCount.total}</span>
              )}
              {d.classEffects ? <span className="dc-pharm-badge dc-pharm-badge--fx">عوارض کلاس</span> : null}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function DrugDetail({ drug, showToast }) {
  const interactions = drug.interactions ?? [];
  const links = drug.links ?? [];
  return (
    <div className="dc-pharm-detail">
      <section className="dc-card dc-pharm-section">
        <h3>دوز استاندارد بزرگسال</h3>
        <p>{drug.commonDose || '—'}</p>
        {drug.indication ? (
          <>
            <h3>کاربرد</h3>
            <p>{drug.indication}</p>
          </>
        ) : null}
      </section>

      <section className="dc-card dc-pharm-section">
        <h3>عوارض کلاس دارویی{drug.classLabel ? ` (${drug.classLabel})` : ''}</h3>
        {drug.classEffects ? (
          <>
            <div className="dc-pharm-fx">
              <strong>شایع:</strong> <span>{drug.classEffects.common || '—'}</span>
            </div>
            <div className="dc-pharm-fx dc-pharm-fx--serious">
              <strong>جدی:</strong> <span>{drug.classEffects.serious || '—'}</span>
            </div>
            {drug.classEffects.sourceNote ? <p className="dc-pharm-src">منبع: {drug.classEffects.sourceNote}</p> : null}
          </>
        ) : (
          <p className="dc-pharm-src">برای این کلاس خلاصهٔ عوارض ثبت نشده است.</p>
        )}
      </section>

      <section className="dc-card dc-pharm-section">
        <h3>تداخل‌ها ({interactions.length})</h3>
        {interactions.length === 0 && <p className="dc-pharm-src">تداخلی برای این دارو در مجموعهٔ داده‌ها ثبت نشده است.</p>}
        <ul className="dc-pharm-inters">
          {interactions.map((it, i) => (
            <li key={`${it.other?.key}-${i}`} className={`dc-pharm-inter ${SEVERITY_TONES[it.severity] || ''}`}>
              <div className="dc-pharm-inter__head">
                <span className="dc-pharm-sev">{SEVERITY_LABELS[it.severity] || it.severity}</span>
                <span className="dc-pharm-other">
                  {it.other?.label || it.other?.key || '—'}
                  {it.other?.type === 'class' ? <small> (کلاس دارویی)</small> : null}
                </span>
              </div>
              {it.mechanism ? <p>{it.mechanism}</p> : null}
              {it.advice ? <p className="dc-pharm-advice">{it.advice}</p> : null}
              {it.evidence ? <p className="dc-pharm-src">شاهد: {it.evidence}</p> : null}
            </li>
          ))}
        </ul>
      </section>

      {(drug.allergyRules?.length > 0 || drug.conditionRules?.length > 0) && (
        <section className="dc-card dc-pharm-section">
          <h3>هشدارهای حساسیت / شرایط خاص</h3>
          <ul className="dc-pharm-inters">
            {drug.allergyRules?.map((r, i) => (
              <li key={`al-${i}`} className="dc-pharm-inter dc-pharm-sev--moderate">
                <div className="dc-pharm-inter__head">
                  <span className="dc-pharm-sev">حساسیت: {r.severity || ''}</span>
                  <span className="dc-pharm-other">{r.drugClass}</span>
                </div>
                {r.advice ? <p className="dc-pharm-advice">{r.advice}</p> : null}
              </li>
            ))}
            {drug.conditionRules?.map((r, i) => (
              <li key={`cd-${i}`} className="dc-pharm-inter dc-pharm-sev--moderate">
                <div className="dc-pharm-inter__head">
                  <span className="dc-pharm-sev">شرط بیماری: {r.severity || ''}</span>
                  <span className="dc-pharm-other">{r.drugClass}</span>
                </div>
                {r.advice ? <p className="dc-pharm-advice">{r.advice}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {links.length > 0 && (
        <section className="dc-card dc-pharm-section">
          <h3>منابع بیشتر</h3>
          <p className="dc-pharm-src">جستجو در منابع معتبر (در صورت اتصال اینترنت باز می‌شوند):</p>
          <div className="dc-pharm-links">
            {links.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="dc-pharm-link">
                <Icon name="open_in_new" /> {l.label}
              </a>
            ))}
          </div>
        </section>
      )}

      <p className="dc-pharm-note dc-pharm-note--foot">
        این خلاصه‌ها از برچسب‌های عمومی FDA و اجماع‌های استاندارد بازنویسی شده‌اند و جایگزین تجربهٔ بالینی و نظر پزشک نیستند.
        <button
          type="button"
          className="dc-pharm-copy"
          onClick={() => {
            const text = `${drug.names?.[0] ?? drug.key} — ${drug.commonDose || ''}`;
            if (navigator.clipboard?.writeText) {
              navigator.clipboard.writeText(text).then(
                () => showToast('نام و دوز دارو کپی شد.', 'success'),
                () => showToast('کپی ناموفق بود.', 'error'),
              );
            }
          }}
        >
          <Icon name="content_copy" /> کپی نام و دوز
        </button>
      </p>
    </div>
  );
}
