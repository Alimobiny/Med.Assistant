import { useEffect, useState } from 'react';
import { portalApi } from '../api/portal.js';
import Icon from '../components/common/Icon.jsx';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits, faAmount } from './fa.js';

// «هزینه‌ها و پرداخت‌ها» (M13) — the patient's own ledger in plain Persian:
// each cost and each payment with its date, plus the running balance on top.
// There is deliberately NO payment flow here — settling happens at the front
// desk; the page only answers «چقدر مانده؟». Amounts are ریال integers off
// the wire, shown display-only with Persian thousand separators (fa.js).

export default function PortalBillingPage() {
  const { onAuthError } = usePortalAuth();
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setState((s) => (s.loading ? s : { ...s, loading: true, error: null }));
    // The invoice read rides along but never blocks the ledger: a missing or
    // failing read degrades to «no invoices shown». Promise.resolve wraps a
    // possibly non-promise return (a bare mock) so .catch is always legal.
    Promise.all([
      Promise.resolve(portalApi.billing()).catch((e) => e),
      Promise.resolve(portalApi.invoices ? portalApi.invoices() : null).catch(() => null),
    ])
      .then(([billingRes, invoicesRes]) => {
        if (!alive) return;
        if (billingRes instanceof Error) {
          if (onAuthError(billingRes)) return;
          setState({ data: null, error: billingRes, loading: false });
          return;
        }
        setState({
          data: {
            ...(billingRes ?? {}),
            invoices: invoicesRes?.invoices ?? [],
          },
          error: null,
          loading: false,
        });
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  if (state.loading) return <PortalLoading />;
  if (state.error) return <PortalErrorBox error={state.error} onRetry={() => setReloadKey((k) => k + 1)} />;

  const { transactions = [], balance = 0, invoices = [] } = state.data || {};

  return (
    <>
      <h2 className="dc-portal-page-title">هزینه‌ها و پرداخت‌ها</h2>

      <section className="dc-card dc-portal-card" aria-label="ماندهٔ حساب">
        <h3 className="dc-portal-card-title"><Icon name="account_balance_wallet" /> ماندهٔ حساب</h3>
        <span className="dc-portal-bp"><bdi>{faAmount(balance)}</bdi> ریال</span>
        <span className="dc-portal-hint">برای تسویه به مطب مراجعه کنید.</span>
      </section>

      <section className="dc-card dc-portal-card" aria-label="ردیف‌های هزینه و پرداخت">
        <h3 className="dc-portal-card-title"><Icon name="receipt_long" /> ردیف‌ها</h3>
        {transactions.length === 0 ? (
          <p className="dc-portal-empty">هنوز هزینه یا پرداختی ثبت نشده است.</p>
        ) : (
          <ul className="dc-portal-list">
            {transactions.map((t) => (
              <li key={t?.id}>
                <div className="dc-portal-row">
                  <div className="dc-portal-req-head">
                    <strong>{t?.description || '—'}</strong>
                    {/* هزینه is neutral, پرداخت is the good news (green). */}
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
                  <span className="dc-portal-bp"><bdi>{faAmount(t?.amount)}</bdi> ریال</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* M16/E10.4 — issued invoices only (a draft is the clinic's internal
          document until released); read-only line items in plain Persian. */}
      {invoices.length > 0 && (
        <section className="dc-card dc-portal-card" aria-label="فاکتورها">
          <h3 className="dc-portal-card-title"><Icon name="receipt_long" /> فاکتورها</h3>
          <ul className="dc-portal-list">
            {invoices.map((inv) => (
              <li key={inv?.id}>
                <details className="dc-portal-invoice">
                  <summary>
                    <strong>
                      فاکتور <bdi>{inv?.invoiceNo ?? '—'}</bdi>
                    </strong>
                    <span className="dc-portal-row-sub">
                      <bdi>{faDigits(inv?.issueDateDisplay ?? '—')}</bdi>
                    </span>
                    <span className="dc-portal-bp"><bdi>{faAmount(inv?.total ?? 0)}</bdi> ریال</span>
                  </summary>
                  {(inv?.lines ?? []).length > 0 && (
                    <ul className="dc-portal-invoice-lines">
                      {inv.lines.map((l, i) => (
                        <li key={i}>
                          {l?.description} × <bdi>{faDigits(l?.qty ?? 1)}</bdi>
                          <span className="dc-portal-row-sub"> — <bdi>{faAmount(l?.lineTotal ?? 0)}</bdi> ریال</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {inv?.note ? <p className="dc-portal-row-sub">{inv.note}</p> : null}
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
