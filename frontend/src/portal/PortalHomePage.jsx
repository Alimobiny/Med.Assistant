import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { portalApi } from '../api/portal.js';
import { useToast } from '../context/ToastContext.jsx';
import Icon from '../components/common/Icon.jsx';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits, faAmount } from './fa.js';

// «خانه» — what a patient actually comes for. The four overview cards (no
// polling): نوبت‌های آینده، نتایج آزمایش‌های آماده، داروهای فعلی، آخرین
// ویزیت‌ها — plus the M13 additions: a «لغو نوبت» self-service button on each
// upcoming scheduled appointment (the 24-hour rule is quoted in the confirm;
// inside the window the server answers 409 and the patient is told to call),
// and a «هزینه‌ها و پرداخت‌ها» summary card (balance + the last 3 rows) that
// links to the full billing page. Empty sections say so warmly; every field is
// undefined-safe.

const EMPTY_TEXT = 'فعلاً چیزی برای نمایش نیست.';
const BILLING_PREVIEW = 3;
const CANCEL_CONFIRM =
  'آیا مطمئن هستید؟ اگر تا نوبت کمتر از ۲۴ ساعت باشد، لغو ممکن نیست و باید با مطب تماس بگیرید.';

function resultValue(r) {
  if (r?.valueText) return r.valueText;
  if (r?.valueNum != null) {
    const unit = r.unit ? ` ${r.unit}` : '';
    return `${r.valueNum}${unit}`;
  }
  return '—';
}

// The usual range, when the clinic recorded one — phrased as a hint, never a
// verdict; the abnormal chip is the only signal, and it is soft on purpose.
function refHint(r) {
  if (r?.refLow == null && r?.refHigh == null) return '';
  const low = r.refLow != null ? r.refLow : '؟';
  const high = r.refHigh != null ? r.refHigh : '؟';
  return `محدودهٔ معمول: ${low} تا ${high}`;
}

export default function PortalHomePage() {
  const { showToast, showError } = useToast();
  const { onAuthError } = usePortalAuth();
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [reloadKey, setReloadKey] = useState(0);
  // The billing summary is a second read beside the overview — it must not
  // block the page when it fails (the full billing page has its own retry).
  const [billing, setBilling] = useState(null);
  const [billingError, setBillingError] = useState(null);
  // M16 — the education count for the shelf card (null while loading or on
  // failure → the card simply shows the warm empty state; never blocks).
  const [educationCount, setEducationCount] = useState(null);
  const [confirmId, setConfirmId] = useState(null); // appointment id awaiting «بله، لغو شود»
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let alive = true;
    setState((s) => (s.loading ? s : { ...s, loading: true, error: null }));
    portalApi
      .overview()
      .then((data) => alive && setState({ data: data ?? {}, error: null, loading: false }))
      .catch((error) => {
        if (!alive || onAuthError(error)) return;
        setState({ data: null, error, loading: false });
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  useEffect(() => {
    let alive = true;
    setBillingError(null);
    portalApi
      .billing()
      .then((data) => alive && setBilling(data ?? {}))
      .catch((err) => {
        if (!alive || onAuthError(err)) return;
        setBillingError(err);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  // M16 — the education shelf count (failure → 0: the card shows the warm
  // empty state and never blocks the page).
  useEffect(() => {
    let alive = true;
    // Promise.resolve wraps a possibly non-promise return (a bare mock) so
    // .then/.catch are always legal; failure degrades to the warm empty card.
    Promise.resolve(typeof portalApi.education === 'function' ? portalApi.education() : null)
      .then((data) => alive && setEducationCount((data?.education ?? []).length))
      .catch(() => alive && setEducationCount(0));
    return () => {
      alive = false;
    };
  }, []);

  const cancelAppointment = async (id) => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await portalApi.cancelAppointment(id);
      showToast('نوبت شما لغو شد.', 'success');
      setConfirmId(null);
      // The overview (and the billing card with it) reloads from the server —
      // the cancelled slot disappears or shows its new state, whatever the
      // clinic's list serves next.
      setReloadKey((k) => k + 1);
    } catch (err) {
      // 409 = the 24-hour rule («تا نوبت شما کمتر از ۲۴ ساعت است؛ …») or the
      // row is no longer 'scheduled' — a toast so the server's guidance to
      // call the clinic is always seen.
      if (!onAuthError(err)) showError(err);
      setConfirmId(null);
    } finally {
      setCancelling(false);
    }
  };

  if (state.loading) return <PortalLoading />;
  if (state.error) return <PortalErrorBox error={state.error} onRetry={() => setReloadKey((k) => k + 1)} />;

  const { appointments = [], results = [], prescriptions = [], visits = [] } = state.data || {};
  const billingRows = billing && Array.isArray(billing.transactions) ? billing.transactions.slice(0, BILLING_PREVIEW) : [];

  return (
    <div className="dc-portal-grid">
      <section className="dc-card dc-portal-card" aria-label="نوبت‌های آینده">
        <h3 className="dc-portal-card-title"><Icon name="event_available" /> نوبت‌های آینده</h3>
        {appointments.length === 0 ? (
          <p className="dc-portal-empty">{EMPTY_TEXT}</p>
        ) : (
          <ul className="dc-portal-list">
            {appointments.map((a) => (
              <li key={a?.id}>
                <div className="dc-portal-row">
                  <div className="dc-portal-req-head">
                    <strong>{a?.treatment || 'ویزیت'}</strong>
                    {a?.status === 'scheduled' && confirmId !== a?.id && (
                      <button type="button" className="dc-btn" onClick={() => setConfirmId(a.id)}>
                        <Icon name="event_busy" /> لغو نوبت
                      </button>
                    )}
                  </div>
                  <span className="dc-portal-row-sub">
                    <bdi>{faDigits(a?.dateDisplay ?? '—')}</bdi> · ساعت <bdi>{faDigits(a?.time ?? '—')}</bdi>
                  </span>
                  {a?.doctor ? <span className="dc-portal-row-sub">{a.doctor}</span> : null}
                  {a?.status === 'scheduled' && confirmId === a?.id && (
                    <div className="dc-portal-confirm" role="alert">
                      <span>{CANCEL_CONFIRM}</span>
                      <div className="dc-portal-inline-actions">
                        <button
                          type="button"
                          className="dc-btn dc-btn--danger"
                          onClick={() => cancelAppointment(a.id)}
                          disabled={cancelling}
                        >
                          <Icon name="event_busy" /> بله، لغو شود
                        </button>
                        <button type="button" className="dc-btn" onClick={() => setConfirmId(null)}>
                          انصراف
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dc-card dc-portal-card" aria-label="نتایج آزمایش‌های آماده">
        <h3 className="dc-portal-card-title"><Icon name="lab_profile" /> نتایج آزمایش‌های آماده</h3>
        {results.length === 0 ? (
          <p className="dc-portal-empty">{EMPTY_TEXT}</p>
        ) : (
          <ul className="dc-portal-list">
            {results.map((r) => (
              <li key={r?.id}>
                <div className="dc-portal-row">
                  <div className="dc-portal-req-head">
                    <strong>{r?.requestTitle || 'آزمایش'}</strong>
                    {r?.isAbnormal && <span className="dc-portal-chip dc-portal-chip--warn">خارج از محدودهٔ معمول</span>}
                  </div>
                  <span className="dc-portal-bp"><bdi>{faDigits(resultValue(r))}</bdi></span>
                  {refHint(r) && <span className="dc-portal-row-sub">{faDigits(refHint(r))}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dc-card dc-portal-card" aria-label="داروهای فعلی">
        <h3 className="dc-portal-card-title"><Icon name="medication" /> داروهای فعلی</h3>
        {prescriptions.length === 0 ? (
          <p className="dc-portal-empty">{EMPTY_TEXT}</p>
        ) : (
          <ul className="dc-portal-list">
            {prescriptions.map((p) => (
              <li key={p?.id}>
                <div className="dc-portal-row">
                  <strong>{p?.drugName || 'دارو'}</strong>
                  <span className="dc-portal-row-sub">
                    {[p?.dose, p?.frequency].filter(Boolean).join(' · ') || '—'}
                  </span>
                  {p?.startedAtDisplay ? (
                    <span className="dc-portal-row-sub">شروع: <bdi>{faDigits(p.startedAtDisplay)}</bdi></span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dc-card dc-portal-card" aria-label="آخرین ویزیت‌ها">
        <h3 className="dc-portal-card-title"><Icon name="history" /> آخرین ویزیت‌ها</h3>
        {visits.length === 0 ? (
          <p className="dc-portal-empty">{EMPTY_TEXT}</p>
        ) : (
          <ul className="dc-portal-list">
            {visits.map((v) => (
              <li key={v?.id}>
                <div className="dc-portal-row">
                  <strong>{v?.chiefComplaint || 'ویزیت'}</strong>
                  <span className="dc-portal-row-sub">
                    <bdi>{faDigits(v?.dateDisplay ?? '—')}</bdi>
                    {v?.doctorName ? ` · ${v.doctorName}` : ''}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dc-card dc-portal-card" aria-label="هزینه‌ها و پرداخت‌ها">
        <h3 className="dc-portal-card-title"><Icon name="account_balance_wallet" /> هزینه‌ها و پرداخت‌ها</h3>
        {billingError && billing === null ? (
          <p className="dc-portal-empty">فعلاً اطلاعات هزینه در دسترس نیست.</p>
        ) : (
          <>
            <span className="dc-portal-row-sub">
              ماندهٔ حساب: <bdi>{faAmount(billing?.balance ?? 0)}</bdi> ریال
            </span>
            {billingRows.length === 0 ? (
              <p className="dc-portal-empty">هنوز هزینه یا پرداختی ثبت نشده است.</p>
            ) : (
              <ul className="dc-portal-list">
                {billingRows.map((t) => (
                  <li key={t?.id}>
                    <div className="dc-portal-row">
                      <div className="dc-portal-req-head">
                        <strong>{t?.description || '—'}</strong>
                        <span
                          className={`dc-portal-chip ${t?.type === 'in' ? 'dc-portal-chip--success' : 'dc-portal-chip--muted'}`}
                        >
                          {t?.typeLabel || '—'}
                        </span>
                      </div>
                      <span className="dc-portal-row-sub">
                        <bdi>{faDigits(t?.dateDisplay ?? '—')}</bdi>
                        {t?.method ? ` · ${t.method}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Link className="dc-btn" to="../billing">مشاهدهٔ همه</Link>
          </>
        )}
      </section>

      {/* M16/D6 — the education shelf card: what the clinic has shared. */}
      <section className="dc-card dc-portal-card" aria-label="آموزش سلامت">
        <h3 className="dc-portal-card-title"><Icon name="school" /> آموزش سلامت</h3>
        {educationCount === null ? (
          <p className="dc-portal-empty">فعلاً مطلب آموزشی برای شما ارسال نشده است.</p>
        ) : (
          <>
            <span className="dc-portal-row-sub">
              {educationCount === 0 ? 'هنوز مطلبی ارسال نشده است؛ پزشک شما در صورت نیاز می‌فرستد.' : `${faDigits(educationCount)} مطلب آموزشی برای شما ارسال شده است.`}
            </span>
            <Link className="dc-btn" to="../education">مشاهدهٔ مطالب</Link>
          </>
        )}
      </section>
    </div>
  );
}
