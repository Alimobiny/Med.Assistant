import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../common/Icon.jsx';
import { notificationsApi } from '../../api/resources.js';
import { FOLLOWUP_PRIORITY } from '../../utils/constants.js';
import { useToast } from '../../context/ToastContext.jsx';

// «مرکز پیگیری» — the in-app follow-up center on the workstation. One
// user-scoped panel over the SAME data the board shows (never a parallel
// inbox): due-arrived work, due-soon work inside the user's own lead window,
// the physician-decision queue and unreviewed results. Every row links to
// the real patient/task; statuses refresh with the board after each action.
//
// `notified=false` on a due-arrived row means no desktop toast has actually
// been DELIVERED for that occasion yet (e.g. it came due while the app was
// closed) — an honest «جدید از آخرین اجرا» marker, not workflow state.

const LEAD_PRESETS = [
  { value: '', label: 'خاموش' },
  { value: '15', label: '۱۵ دقیقه' },
  { value: '30', label: '۳۰ دقیقه' },
  { value: '60', label: '۱ ساعت' },
  { value: '180', label: '۳ ساعت' },
  { value: '720', label: '۱۲ ساعت' },
  { value: '1440', label: '۱ روز' },
];

function dueText(t) {
  if (!t.dueDate) return 'بدون سررسید';
  return t.dueTime ? `${t.dueDateDisplay} - ${t.dueTime}` : t.dueDateDisplay;
}

export default function AttentionPanel({ attention, onOpenPatient, defaultOpen = false }) {
  const { showError } = useToast();
  const [open, setOpen] = useState(defaultOpen);
  const [lead, setLead] = useState(attention?.settings?.dueSoonMinutes ?? '');
  const [busy, setBusy] = useState(false);

  const hasSomething =
    (attention?.dueArrived?.length || 0) +
      (attention?.dueSoon?.length || 0) +
      (attention?.awaitingReview?.length || 0) +
      (attention?.unreviewedResults?.length || 0) >
    0;

  // Looking at the center marks its feed items seen — seeing is its own
  // state, distinct from delivered/failed and from the work's own status.
  useEffect(() => {
    if (!open) return;
    notificationsApi
      .feed()
      .then((feed) => {
        const ids = (feed.recent || []).filter((e) => !e.seenAt && e.status !== 'pending' && e.status !== 'superseded').map((e) => e.id);
        if (feed.unseenCount > 0 && ids.length > 0) notificationsApi.markSeen(ids).catch(() => {});
      })
      .catch(() => {});
  }, [open, attention]);

  const saveLead = (value) => {
    setLead(value);
    setBusy(true);
    notificationsApi
      .saveSettings(value === '' ? null : Number(value))
      .catch((err) => {
        showError(err);
        setLead(attention?.settings?.dueSoonMinutes ?? '');
      })
      .finally(() => setBusy(false));
  };

  const counts = [
    attention?.dueArrived?.length ? `${attention.dueArrived.length} سررسیدرسیده` : null,
    attention?.dueSoon?.length ? `${attention.dueSoon.length} نزدیک سررسید` : null,
    attention?.awaitingReview?.length ? `${attention.awaitingReview.length} در انتظار تصمیم پزشک` : null,
    attention?.unreviewedResults?.length ? `${attention.unreviewedResults.length} نتیجهٔ بررسی‌نشده` : null,
  ].filter(Boolean);

  return (
    <section className="dc-card dc-attention" data-testid="attention-panel">
      <header className="dc-attention__head">
        <button type="button" className="dc-attention__toggle" onClick={() => setOpen(!open)}>
          <Icon name="notifications_active" />
          <strong>مرکز پیگیری</strong>
          {counts.length > 0 ? <span className="dc-attention__counts">{counts.join(' · ')}</span> : <span className="dc-attention__counts dc-attention__counts--ok">مورد نیازمند توجه ثبت نشده</span>}
          <Icon name={open ? 'expand_less' : 'expand_more'} />
        </button>
        <label className="dc-attention__lead">
          یادآوری «نزدیک سررسید»:
          <select value={lead ?? ''} disabled={busy} onChange={(e) => saveLead(e.target.value)} title="فقط اگر خودتان بازه تعیین کنید، پیش از سررسید یادآوری می‌گیرید">
            {LEAD_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      </header>

      {open && (
        <div className="dc-attention__body">
          {!hasSomething && <p className="dc-empty">هیچ مورد نیازمند توجهی در برد شما نیست.</p>}

          {attention?.dueArrived?.length > 0 && (
            <>
              <h4 className="dc-attention__sec dc-attention__sec--hot">
                <Icon name="running_with_errors" /> سررسیدرسیده و انجام‌نشده
              </h4>
              <ul className="dc-attention__list">
                {attention.dueArrived.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="dc-attention__row" onClick={() => onOpenPatient(t.patientId, t.id)}>
                      <strong>{t.title}</strong>
                      <small>
                        {t.patientName} · سررسید: {dueText(t)} · مسئول اجرا: {t.assignedToName || 'تعیین‌نشده'}
                      </small>
                      <span className="dc-attention__badges">
                        {t.overdue && <span className="dc-badge dc-badge--danger">عقب‌افتاده</span>}
                        {!t.notified && <span className="dc-badge dc-badge--warn">جدید از آخرین اجرا</span>}
                        {t.reviewRequired && t.reviewStatus === 'pending' && <span className="dc-badge dc-badge--purple">در انتظار تصمیم پزشک</span>}
                        <span className={`dc-badge dc-badge--${FOLLOWUP_PRIORITY[t.priority]?.tone || 'muted'}`}>{FOLLOWUP_PRIORITY[t.priority]?.label || t.priority}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {attention?.dueSoon?.length > 0 && (
            <>
              <h4 className="dc-attention__sec">
                <Icon name="schedule" /> نزدیک سررسید (بازهٔ انتخابی شما)
              </h4>
              <ul className="dc-attention__list">
                {attention.dueSoon.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="dc-attention__row" onClick={() => onOpenPatient(t.patientId, t.id)}>
                      <strong>{t.title}</strong>
                      <small>
                        {t.patientName} · سررسید: {dueText(t)} · مسئول اجرا: {t.assignedToName || 'تعیین‌نشده'}
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {attention?.awaitingReview?.length > 0 && (
            <>
              <h4 className="dc-attention__sec dc-attention__sec--review">
                <Icon name="rate_review" /> در انتظار تصمیم پزشک
              </h4>
              <ul className="dc-attention__list">
                {attention.awaitingReview.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="dc-attention__row" onClick={() => onOpenPatient(t.patientId, t.id)}>
                      <strong>{t.title}</strong>
                      <small>
                        {t.patientName} · {t.status === 'done' ? `اجرا: ${t.doneByName || '—'}` : 'هنوز اجرا نشده'}
                      </small>
                      <span className="dc-attention__badges">
                        {t.status !== 'done' && <span className="dc-badge dc-badge--warn">اجرا نشده</span>}
                        {t.status === 'done' && <span className="dc-badge dc-badge--muted">اجرا شده — تصمیم باقی است</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {attention?.unreviewedResults?.length > 0 && (
            <>
              <h4 className="dc-attention__sec dc-attention__sec--hot">
                <Icon name="lab_profile" /> نتیجهٔ ثبت‌شده و بررسی‌نشده
              </h4>
              <ul className="dc-attention__list">
                {attention.unreviewedResults.map((r) => (
                  <li key={r.id}>
                    <Link className="dc-attention__row" to={`/lab-followup?focus=result-${r.id}`}>
                      <strong>{r.requestTitle}</strong>
                      <small>
                        {r.patientName} · ثبت: {r.receivedAt ? `${r.receivedAt.date} - ${r.receivedAt.time}` : '—'}
                      </small>
                      <span className="dc-attention__badges">
                        {r.isAbnormal && <span className="dc-badge dc-badge--danger">غیرطبیعی (پرچم دستی)</span>}
                        <span className="dc-badge dc-badge--info">{r.category === 'imaging' ? 'تصویری' : r.category === 'other' ? 'سایر' : 'آزمایش'}</span>
                        {r.overrideAt && (
                          <span
                            className="dc-badge dc-badge--purple"
                            title={r.overrideByName ? `بسته با ریزالوی مدیریتی توسط ${r.overrideByName} — بازبینی پزشک همچنان لازم است` : 'بسته با ریزالوی مدیریتی — بازبینی پزشک همچنان لازم است'}
                          >
                            بسته با ریزالوی مدیریتی
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
