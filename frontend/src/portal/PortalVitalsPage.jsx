import { useEffect, useState } from 'react';
import { portalApi } from '../api/portal.js';
import { useToast } from '../context/ToastContext.jsx';
import Icon from '../components/common/Icon.jsx';
import DateField from '../components/common/DateField.jsx';
import { todayIso, addDays } from '../utils/jalaliClient.js';
import { toEnDigits } from '../utils/format.js';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits } from './fa.js';

// «علائم» — the patient's own home measurements. Patients type on phones, so
// Persian digits are accepted and normalized to numbers before sending. The
// client mirrors the server's typo-guard ranges (nothing clinical is judged
// here — the doctor reads the values). History shows the newest 20.

const FIELDS = [
  { key: 'bpSys', label: 'فشار خون بالا', min: 40, max: 300 },
  { key: 'bpDia', label: 'فشار خون پایین', min: 20, max: 200 },
  { key: 'hr', label: 'نبض', min: 20, max: 250 },
  { key: 'weight', label: 'وزن (کیلوگرم)', min: 1, max: 300 },
  { key: 'glucose', label: 'قند خون (mg/dL)', min: 20, max: 1000 },
];
const NOTE_MAX = 300;
const HISTORY_LIMIT = 20;

const EMPTY_FORM = { bpSys: '', bpDia: '', hr: '', weight: '', glucose: '' };

// Persian/Arabic digits → a finite number, or null when empty. A non-numeric
// string returns NaN (the caller turns that into a message).
function parseNumber(raw) {
  const s = toEnDigits(raw).trim();
  if (!s) return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

function vitalBits(v) {
  const bits = [];
  if (v?.bpSys != null || v?.bpDia != null) bits.push(`${v.bpSys ?? '—'}/${v.bpDia ?? '—'}`);
  if (v?.hr != null) bits.push(`نبض ${v.hr}`);
  if (v?.weight != null) bits.push(`وزن ${v.weight}`);
  if (v?.glucose != null) bits.push(`قند ${v.glucose}`);
  return bits.join(' · ') || '—';
}

export default function PortalVitalsPage() {
  const { showToast, showError } = useToast();
  const { onAuthError } = usePortalAuth();
  const [measuredAt, setMeasuredAt] = useState(todayIso());
  const [form, setForm] = useState(EMPTY_FORM);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setHistoryError(null);
    portalApi
      .vitals()
      .then((rows) => alive && setHistory(Array.isArray(rows) ? rows : []))
      .catch((err) => {
        if (!alive || onAuthError(err)) return;
        setHistoryError(err);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!measuredAt) {
      setFormError('تاریخ اندازه‌گیری را انتخاب کنید.');
      return;
    }
    if (measuredAt > addDays(todayIso(), 1)) {
      setFormError('تاریخ اندازه‌گیری نمی‌تواند بعد از فردا باشد.');
      return;
    }
    // Soft validation mirroring the server's typo guards.
    const values = {};
    let firstError = null;
    for (const f of FIELDS) {
      const n = parseNumber(form[f.key]);
      if (Number.isNaN(n)) firstError = firstError || `${f.label} را به عدد بنویسید.`;
      else if (n !== null && (n < f.min || n > f.max)) {
        firstError = firstError || `${f.label} باید عددی بین ${f.min} تا ${f.max} باشد.`;
      }
      values[f.key] = Number.isNaN(n) ? null : n;
    }
    if (values.bpSys !== null && values.bpDia !== null && values.bpDia >= values.bpSys) {
      firstError = firstError || 'فشار خون پایین باید کمتر از فشار خون بالا باشد.';
    }
    if (Object.values(values).every((v) => v === null)) {
      firstError = firstError || 'حداقل یک مقدار را وارد کنید.';
    }
    if (firstError) {
      setFormError(firstError);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const saved = await portalApi.saveVitals({ measuredAt, ...values, note: note.trim() });
      showToast('ثبت شد؛ ممنون که یادداشت می‌کنید.', 'success');
      setForm(EMPTY_FORM);
      setNote('');
      if (saved && typeof saved === 'object') setHistory((prev) => [saved, ...(prev ?? [])].slice(0, HISTORY_LIMIT));
    } catch (err) {
      if (!onAuthError(err)) showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2 className="dc-portal-page-title">علائم</h2>

      <form className="dc-card dc-portal-form" onSubmit={submit}>
        <h3><Icon name="monitor_heart" /> اندازه‌گیری امروز</h3>
        <div className="dc-field">
          <label>تاریخ اندازه‌گیری</label>
          <DateField value={measuredAt} onChange={setMeasuredAt} />
        </div>
        <div className="dc-portal-form-grid">
          {FIELDS.map((f) => (
            <div className="dc-field" key={f.key}>
              <label>{f.label}</label>
              <input
                className="dc-input dc-portal-ltr"
                dir="ltr"
                inputMode="decimal"
                aria-label={f.label}
                value={form[f.key]}
                onChange={(e) => setField(f.key, e.target.value)}
                placeholder="—"
              />
            </div>
          ))}
        </div>
        <div className="dc-field">
          <label>یادداشت (اختیاری)</label>
          <textarea
            className="dc-textarea"
            aria-label="یادداشت علائم"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={2}
            placeholder="مثلاً: بعد از پیاده‌روی اندازه گرفتم."
          />
        </div>
        {formError && <div className="dc-portal-error" role="alert">{formError}</div>}
        <div className="dc-portal-form-actions">
          <button type="submit" className="dc-btn dc-btn--primary" disabled={busy}>
            <Icon name="check" /> {busy ? 'در حال ثبت…' : 'ثبت'}
          </button>
          <span className="dc-portal-hint">این اعداد فقط برای اطلاع پزشک شما ثبت می‌شوند.</span>
        </div>
      </form>

      <section className="dc-card dc-portal-card" aria-label="سابقهٔ اندازه‌گیری‌ها">
        <h3 className="dc-portal-card-title"><Icon name="history" /> سابقه</h3>
        {historyError && history === null ? (
          <PortalErrorBox error={historyError} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : history === null ? (
          <PortalLoading />
        ) : history.length === 0 ? (
          <p className="dc-portal-empty">فعلاً اندازه‌گیری‌ای ثبت نشده است.</p>
        ) : (
          <ul className="dc-portal-list">
            {history.slice(0, HISTORY_LIMIT).map((v) => (
              <li key={v?.id}>
                <div className="dc-portal-vitals-row">
                  <div className="dc-portal-vitals-row-head">
                    <b><bdi>{faDigits(v?.measuredAtDisplay ?? '—')}</bdi></b>
                  </div>
                  <span className="dc-portal-vitals-values"><bdi>{faDigits(vitalBits(v))}</bdi></span>
                  {v?.note ? <span className="dc-portal-vitals-note">{v.note}</span> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
