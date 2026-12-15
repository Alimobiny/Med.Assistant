import { useEffect, useState } from 'react';
import { portalApi } from '../api/portal.js';
import { useToast } from '../context/ToastContext.jsx';
import Icon from '../components/common/Icon.jsx';
import DateField from '../components/common/DateField.jsx';
import { todayIso } from '../utils/jalaliClient.js';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits } from './fa.js';

// «درخواست نوبت» — a plain wish, not a booking: the patient picks a day, a
// part of the day and may add a short note; the clinic confirms or declines
// (the answer arrives in پیام‌ها and in the request list below). The
// preferredTime sent to the server is the Persian slot label itself.

const SLOTS = ['صبح (۹ تا ۱۱)', 'ظهر (۱۱ تا ۱۳)', 'عصر (۱۵ تا ۱۸)', 'شب (۱۸ تا ۲۰)'];
const NOTE_MAX = 300;

const STATUS = {
  pending: { label: 'در انتظار', tone: 'warn' },
  accepted: { label: 'تأیید شد', tone: 'success' },
  declined: { label: 'رد شد', tone: 'danger' },
};

export default function PortalAppointmentPage() {
  const { showToast, showError } = useToast();
  const { onAuthError } = usePortalAuth();
  const [preferredDate, setPreferredDate] = useState(todayIso());
  const [preferredTime, setPreferredTime] = useState(SLOTS[0]);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState(null);
  const [requestsError, setRequestsError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setRequestsError(null);
    portalApi
      .appointmentRequests()
      .then((rows) => alive && setRequests(Array.isArray(rows) ? rows : []))
      .catch((err) => {
        if (!alive || onAuthError(err)) return;
        setRequestsError(err);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!preferredDate) {
      setFormError('تاریخ پیشنهادی را انتخاب کنید.');
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await portalApi.requestAppointment({ preferredDate, preferredTime, note: note.trim() });
      showToast('درخواست شما ثبت شد؛ پاسخ را از همین صفحه و از بخش پیام‌ها دنبال کنید.', 'success');
      setNote('');
      setReloadKey((k) => k + 1);
    } catch (err) {
      // 409 = the open-request cap («شما ۳ درخواست باز دارید…») — a toast so
      // it is seen even with the list scrolled away. Other errors stay inline.
      if (onAuthError(err)) return;
      if (err?.status === 409) showError(err);
      else setFormError(err?.message || 'ثبت درخواست انجام نشد؛ دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2 className="dc-portal-page-title">درخواست نوبت</h2>

      <form className="dc-card dc-portal-form" onSubmit={submit}>
        <h3><Icon name="edit_calendar" /> چه زمانی به شما می‌رسد؟</h3>
        <div className="dc-portal-form-grid">
          <div className="dc-field">
            <label>تاریخ پیشنهادی</label>
            <DateField value={preferredDate} onChange={setPreferredDate} />
          </div>
          <div className="dc-field">
            <label>بخشی از روز</label>
            <select className="dc-select" value={preferredTime} onChange={(e) => setPreferredTime(e.target.value)}>
              {SLOTS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="dc-field">
          <label>توضیح (اختیاری)</label>
          <textarea
            className="dc-textarea"
            aria-label="توضیح درخواست"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={2}
            placeholder="مثلاً: فقط بعد از ساعت ۱۶ می‌توانم بیایم."
          />
        </div>
        {formError && <div className="dc-portal-error" role="alert">{formError}</div>}
        <div className="dc-portal-form-actions">
          <button type="submit" className="dc-btn dc-btn--primary" disabled={busy}>
            <Icon name="send" /> {busy ? 'در حال ثبت…' : 'ثبت درخواست'}
          </button>
          <span className="dc-portal-hint">درخواست‌ها ظرف روزهای کاری بررسی می‌شوند و پاسخ در پیام‌ها می‌آید.</span>
        </div>
      </form>

      <section className="dc-card dc-portal-card" aria-label="درخواست‌های من">
        <h3 className="dc-portal-card-title"><Icon name="pending_actions" /> درخواست‌های من</h3>
        {requestsError && requests === null ? (
          <PortalErrorBox error={requestsError} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : requests === null ? (
          <PortalLoading />
        ) : requests.length === 0 ? (
          <p className="dc-portal-empty">فعلاً درخواستی ثبت نکرده‌اید.</p>
        ) : (
          <ul className="dc-portal-list">
            {requests.map((r) => {
              const st = STATUS[r?.status] || STATUS.pending;
              return (
                <li key={r?.id}>
                  <div className="dc-portal-req">
                    <div className="dc-portal-req-head">
                      <strong>
                        <bdi>{faDigits(r?.preferredDateDisplay ?? '—')}</bdi> · {r?.preferredTime || '—'}
                      </strong>
                      <span className={`dc-portal-chip dc-portal-chip--${st.tone}`}>{st.label}</span>
                    </div>
                    {r?.note ? <p className="dc-portal-req-note">{r.note}</p> : null}
                    {r?.status === 'accepted' && r?.appointment && (
                      <span className="dc-portal-req-appt">
                        <Icon name="event_available" />
                        نوبت شما: <bdi>{faDigits(r.appointment.dateDisplay ?? '—')}</bdi> ساعت{' '}
                        <bdi>{faDigits(r.appointment.time ?? '—')}</bdi>
                        {r.appointment.doctor ? ` — ${r.appointment.doctor}` : ''}
                      </span>
                    )}
                    {r?.status === 'declined' && r?.handledAt?.date && (
                      <span className="dc-portal-row-sub"> پاسخ مطب: <bdi>{faDigits(r.handledAt.date)}</bdi></span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
