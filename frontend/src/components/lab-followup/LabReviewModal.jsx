import { useState } from 'react';
import { assistantApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import AssistantStatusBanner from '../assistant/AssistantStatusBanner.jsx';
import { useAssistantStatus } from '../assistant/useAssistantStatus.js';

// «دستیار: تحلیل روند آزمایش‌ها» — the assistant reads THIS patient's numeric
// lab trends (redacted server-side before any outbound call) and returns a
// summary, findings, suggestions and what is missing. Exactly like the other
// assistant capabilities: it ORGANIZES and SUGGESTS — «پیشنهاد است، تصمیم با
// پزشک» — and never writes anything to the record. Unconfigured provider →
// the banner explains and the action stays disabled.

const SEVERITY = {
  high: { label: 'مهم', tone: 'danger' },
  medium: { label: 'متوسط', tone: 'warn' },
  low: { label: 'کم', tone: 'muted' },
};

export default function LabReviewModal({ patient, onClose }) {
  const { showError } = useToast();
  const status = useAssistantStatus();
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);

  const disabled = !status || status.loading || !status.enabled;

  const run = async () => {
    setBusy(true);
    try {
      const out = await assistantApi.labReview(patient.id);
      setReview(out);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const findings = review?.findings || [];
  const suggestions = review?.suggestions || [];
  const missing = review?.missing || [];
  const nothing = review && !review.summary && findings.length === 0 && suggestions.length === 0 && missing.length === 0;
  const redaction = review?.redaction;
  const redactedCount = redaction
    ? (redaction.nationalCode || 0) + (redaction.phone || 0) + (redaction.name || 0)
    : 0;

  return (
    <Modal
      title={`دستیار: تحلیل روند آزمایش‌ها — ${patient.name}`}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>بستن</button>
          <button className="dc-btn dc-btn--primary" onClick={run} disabled={disabled || busy}>
            {busy ? 'در حال تحلیل…' : review ? 'تحلیل دوباره' : 'تحلیل روند آزمایش‌ها'}
          </button>
        </>
      }
    >
      <AssistantStatusBanner />

      {!review ? (
        <p className="dc-visits-hint">
          دستیار روند مقادیر عددی آزمایش‌های این بیمار را می‌خواند و خلاصه، موارد قابل توجه، پیشنهادها و
          داده‌های جای‌خالی را فهرست می‌کند. هویت بیمار پیش از ارسال حذف می‌شود؛ نتیجه «پیشنهاد است، تصمیم با پزشک».
        </p>
      ) : nothing ? (
        <p className="dc-empty">دستیار مورد قابل‌گزارشی در روند آزمایش‌های این بیمار نیافت.</p>
      ) : (
        <>
          {review.summary && <p className="dc-lf-review-value">{review.summary}</p>}

          {findings.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 8px' }}>
              {findings.map((f, i) => {
                const sv = SEVERITY[f.severity] || SEVERITY.low;
                return (
                  <li key={i} className="dc-card" style={{ padding: 10, marginBottom: 8 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span className={`dc-badge dc-badge--${sv.tone}`}>{sv.label}</span>
                      <strong>{f.item}</strong>
                    </div>
                    {f.why && <p style={{ margin: '6px 0 0' }}>{f.why}</p>}
                  </li>
                );
              })}
            </ul>
          )}

          {suggestions.length > 0 && (
            <div className="dc-card" style={{ padding: 10, marginBottom: 8 }}>
              <strong><Icon name="lightbulb" /> پیشنهادها:</strong>
              <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
                {suggestions.map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
          )}

          {missing.length > 0 && (
            <div className="dc-card" style={{ padding: 10, marginBottom: 8 }}>
              <strong><Icon name="rule" /> داده‌های جای‌خالی:</strong>
              <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
                {missing.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
          )}

          {redactedCount > 0 && (
            <p className="dc-visits-hint">
              <Icon name="shield" /> پیش از ارسال، {redactedCount} شناسهٔ هویتی از داده‌ها حذف شد.
            </p>
          )}
          <p className="dc-visits-hint">
            این تحلیل ساختهٔ مدل است و ممکن است نادرست یا ناقص باشد؛ پیشنهاد است، تصمیم با پزشک.
          </p>
        </>
      )}
    </Modal>
  );
}
