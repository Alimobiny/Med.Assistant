import { useEffect, useState } from 'react';
import Icon from '../components/common/Icon.jsx';
import { portalApi } from '../api/portal.js';
import { faDigits } from './fa.js';

// «آموزش سلامت» (M16/D6) — the patient's education shelf: knowledge items
// the clinic shared deliberately, as SNAPSHOT copies (title/body/sources at
// share time — later edits to the clinic's internal document never change
// what the patient sees). Read-only, plain Persian, sources open in new tabs.

export default function PortalEducationPage() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    let alive = true;
    portalApi
      .education()
      .then((d) => alive && setItems(d.education ?? []))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, []);

  if (error) {
    return (
      <div className="dc-portal-errorbox">
        {error?.message || 'دریافت مطالب آموزشی ناموفق بود.'}
      </div>
    );
  }
  if (items === null) return <div className="dc-portal-loading">در حال دریافت…</div>;
  if (items.length === 0) {
    return (
      <div className="dc-portal-empty">
        <Icon name="school" />
        <p>فعلاً مطلب آموزشی برای شما ارسال نشده است. پزشک شما در صورت نیاز مطالب مناسب را برایتان می‌فرستد.</p>
      </div>
    );
  }

  return (
    <div className="dc-portal-education">
      <p className="dc-portal-pagehint">
        این مطالب را مطب برای شما فرستاده است — خواندنشان به مدیریت بیماری و سلامت شما کمک می‌کند.
      </p>
      {items.map((it) => (
        <article key={it.id} className="dc-card dc-portal-eduitem">
          <button type="button" className="dc-portal-eduitem__head" onClick={() => setOpenId(openId === it.id ? null : it.id)}>
            <span className="dc-portal-eduitem__title">{it.title}</span>
            <span className="dc-portal-eduitem__date">{it.sharedAt?.date ? faDigits(it.sharedAt.date) : ''}</span>
            <Icon name={openId === it.id ? 'expand_less' : 'expand_more'} />
          </button>
          {openId === it.id && (
            <div className="dc-portal-eduitem__body">
              {it.content ? <p>{it.content}</p> : <p className="dc-portal-muted">—</p>}
              {it.sources?.length > 0 && (
                <div className="dc-portal-eduitem__sources">
                  <small>منابع بیشتر:</small>
                  {it.sources
                    .filter((s) => s.link)
                    .map((s, i) => (
                      <a key={i} href={s.link} target="_blank" rel="noreferrer">
                        <Icon name="open_in_new" /> {s.title}
                      </a>
                    ))}
                </div>
              )}
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
