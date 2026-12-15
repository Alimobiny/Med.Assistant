import { useEffect, useState } from 'react';
import { smsApi } from '../../api/resources.js';

// «پیامک (بیمار)» — the admin's window onto the DORMANT SMS seam (owner
// directive: plumbing only — no provider is connected and no messaging
// feature is built on it). Read-only by construction: the server exposes two
// admin-only GETs (status + outbox) and nothing else, so this card has no
// send/retry/delete control anywhere.
//
// Honesty rules (the GrantWarningsBanner doctrine):
//   * the badge reads «غیرفعال — آمادهٔ اتصال» unless the SERVER positively
//     reports enabled:true — loading or a failed probe never become an
//     "active" claim;
//   * a failed/malformed probe shows a neutral «در دسترس نیست» note, never
//     the empty state — "nothing queued" is a claim only a successful read
//     can make.

const OUTBOX_LIMIT = 20;

const STATUS_VIEW = {
  queued: { label: 'در صف', tone: 'info' },
  sent: { label: 'ارسال‌شده', tone: 'success' },
  failed: { label: 'ناموفق', tone: 'danger' },
  skipped: { label: 'ارسال‌نشده', tone: 'muted' },
};

// createdAt is the backend's utcStamp shape: { at, date (Jalali), time }.
function stampText(stamp) {
  if (!stamp?.date) return '—';
  return `${stamp.date} ${stamp.time || ''}`.trim();
}

export default function SmsCard() {
  const [view, setView] = useState({ phase: 'loading', status: null, rows: [] });

  useEffect(() => {
    let cancelled = false;
    Promise.all([smsApi.status(), smsApi.outbox(OUTBOX_LIMIT)])
      .then(([status, rows]) => {
        if (cancelled) return;
        const shaped = status && typeof status === 'object' && typeof status.enabled === 'boolean' && Array.isArray(rows);
        setView(shaped ? { phase: 'ready', status, rows } : { phase: 'unknown', status: null, rows: [] });
      })
      .catch(() => {
        if (!cancelled) setView({ phase: 'unknown', status: null, rows: [] });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const enabled = view.phase === 'ready' && view.status.enabled === true;

  return (
    <section className="dc-card dc-settings-card dc-sms-card">
      <div className="dc-sms-head">
        <h3>پیامک (بیمار)</h3>
        {enabled ? (
          <span className="dc-badge dc-badge--success">
            فعال — <bdi>{view.status.provider}</bdi>
          </span>
        ) : (
          <span className="dc-badge dc-badge--muted">غیرفعال — آمادهٔ اتصال</span>
        )}
      </div>
      <p className="dc-settings-hint">
        زیرساخت صف و حسابرسی آماده است؛ اتصال ارائه‌دهنده (مانند کاوه‌نگار/<bdi>SMS.ir</bdi>) در آینده با تنظیم{' '}
        <bdi>SMS_PROVIDER</bdi> انجام می‌شود. فعلاً هیچ پیامی ارسال نمی‌شود.
      </p>

      {view.phase === 'loading' && <p className="dc-sms-note">در حال بارگذاری…</p>}
      {view.phase === 'unknown' && (
        <p className="dc-sms-note" role="status">
          وضعیت صف پیامک در دسترس نیست؛ وضعیت سرور را بررسی کنید.
        </p>
      )}
      {view.phase === 'ready' && view.rows.length === 0 && <p className="dc-sms-note">هنوز پیامی صف نشده است.</p>}
      {view.phase === 'ready' && view.rows.length > 0 && (
        <div className="dc-table-scroll">
          <table className="dc-table dc-table--dense">
            <thead>
              <tr>
                <th>زمان</th>
                <th>گیرنده</th>
                <th>قالب</th>
                <th>متن</th>
                <th>وضعیت</th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => {
                const s = STATUS_VIEW[r.status] || { label: r.status, tone: 'muted' };
                return (
                  <tr key={r.id}>
                    <td>{stampText(r.createdAt)}</td>
                    <td>
                      <bdi>{r.phone}</bdi>
                    </td>
                    <td>{r.template ? <bdi>{r.template}</bdi> : '—'}</td>
                    <td className="dc-cell-clip" title={r.body}>
                      {r.body}
                    </td>
                    <td>
                      <span className={`dc-badge dc-badge--${s.tone}`}>{s.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
