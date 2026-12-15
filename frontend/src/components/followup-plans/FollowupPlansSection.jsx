import { useEffect, useState } from 'react';
import { followupPlansApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Icon from '../common/Icon.jsx';
import FormField from '../common/FormField.jsx';

// «برنامه‌های چکاپ دوره‌ای» — the standing-intent side of recurring checkups
// inside the patient record. Each plan says «این بیمار هر N روز چکاپ شود»;
// the occasions themselves are ordinary follow-up tasks: the first one is
// created WITH the plan (سررسید = امروز + بازه), the next only when no open
// task remains («ایجاد نوبت الان» here, or the server's scheduler on its
// tick). Deactivating stops generation and leaves existing tasks untouched.
// Actions are canEdit-gated like the rest of the tab; the list is view-level.

const PRESETS = [
  { days: 7, label: 'هر ۷ روز' },
  { days: 30, label: 'هر ۳۰ روز' },
  { days: 90, label: 'هر ۹۰ روز' },
  { days: 180, label: 'هر ۱۸۰ روز' },
  { days: 365, label: 'هر ۳۶۵ روز' },
];
const CUSTOM = 'custom';

// «قالب سریع» — one-tap recall templates from the research pass (ADA 2026 /
// ESC 2024 / ATA hypothyroidism). Doctrine: قالب ≠ تصمیم — a template only
// PREFILLS the form as a guideline-derived sample; the physician adapts it
// to the patient before saving. Intervals off the preset ladder (e.g. ۶۰ و ۵۶)
// land on «سفارشی» with the days filled in.
const TEMPLATES = [
  { key: 't2dm', title: 'چکاپ دیابت نوع ۲', intervalDays: 90, note: 'HbA1c هر ۳-۶ ماه؛ سالانه: uACR/eGFR، چربی، معاینهٔ پا و چشم (ADA 2026 — نمونه؛ بازبینی پزشک)' },
  { key: 'htn', title: 'پیگیری فشار خون', intervalDays: 60, note: 'ویزیت ۱-۳ ماه پس از تغییر درمان؛ K/Cr دو-چهار هفته پس از شروع ACEi/ARB (ESC 2024 — نمونه)' },
  { key: 'thyroid', title: 'کنترل تیروئید (لووتیروکسین)', intervalDays: 56, note: 'TSH چهار تا هشت هفته پس از تغییر دوز؛ سپس سالانه (ATA — نمونه)' },
  { key: 'general', title: 'ویزیت عمومی پیگیری', intervalDays: 30, note: '' },
];
const TEMPLATE_CUSTOM = 'custom';

export default function FollowupPlansSection({ patient, canEdit }) {
  const { showError, showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState(null); // null = not fetched yet (loaded on first expand)
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState(TEMPLATE_CUSTOM);
  const [preset, setPreset] = useState(String(PRESETS[1].days));
  const [customDays, setCustomDays] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const reload = () =>
    followupPlansApi
      .list(patient.id)
      .then((body) => setPlans(body?.plans || []))
      .catch((err) => {
        setPlans([]);
        showError(err);
      });

  // Plans belong to the open patient; collapse and drop them on switch.
  useEffect(() => {
    setPlans(null);
    setOpen(false);
  }, [patient.id]);

  // Lazy like the trends section: fetch on the first expand, not on render.
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && plans === null) reload();
  };

  // A quick template PREFILLS the form — nothing is locked; «سفارشی» leaves
  // whatever the physician has typed alone.
  const applyTemplate = (key) => {
    setTemplate(key);
    const t = TEMPLATES.find((x) => x.key === key);
    if (!t) return;
    setTitle(t.title);
    setNote(t.note);
    if (PRESETS.some((o) => o.days === t.intervalDays)) {
      setPreset(String(t.intervalDays));
      setCustomDays('');
    } else {
      setPreset(CUSTOM);
      setCustomDays(String(t.intervalDays));
    }
  };

  const chosenDays = () => (preset === CUSTOM ? Number(customDays) : Number(preset));

  const create = async () => {
    if (!title.trim()) { setError('عنوان برنامه الزامی است.'); return; }
    const days = chosenDays();
    if (!Number.isInteger(days) || days < 1 || days > 3650) { setError('بازهٔ چکاپ باید عددی بین ۱ و ۳۶۵۰ روز باشد.'); return; }
    setBusy(true);
    setError(null);
    try {
      await followupPlansApi.create({ patientId: patient.id, title: title.trim(), intervalDays: days, note: note.trim() });
      showToast('برنامهٔ چکاپ دوره‌ای ایجاد شد و نخستین نوبت آن ساخته شد.', 'success');
      setTitle('');
      setNote('');
      setTemplate(TEMPLATE_CUSTOM);
      setPreset(String(PRESETS[1].days));
      setCustomDays('');
      reload();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const run = async (plan) => {
    setBusy(true);
    try {
      await followupPlansApi.run(plan.id);
      showToast('نوبت چکاپ دوره‌ای ایجاد شد.', 'success');
      reload();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const setActive = async (plan, active) => {
    setBusy(true);
    try {
      await followupPlansApi.update(plan.id, { active });
      showToast(active ? 'برنامه فعال شد.' : 'برنامه غیرفعال شد؛ کارهای موجود دست‌نخورده می‌مانند.', 'success');
      reload();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h4 className="dc-visits-trends-bar" style={{ marginTop: 16 }}>
        <button type="button" className="dc-visits-collapse" onClick={toggle} aria-expanded={open}>
          <Icon name={open ? 'expand_less' : 'expand_more'} /> برنامه‌های چکاپ دوره‌ای
        </button>
      </h4>
      {open &&
        (plans === null ? (
          <p className="dc-empty">در حال بارگذاری…</p>
        ) : (
          <>
            {plans.length === 0 ? (
              <p className="dc-empty">برنامهٔ چکاپ دوره‌ای برای این بیمار ثبت نشده است.</p>
            ) : (
              <ul className="dc-visits-list">
                {plans.map((p) => (
                  <li key={p.id} className="dc-visits-item" style={p.active ? undefined : { opacity: 0.6 }}>
                    <div className="dc-visits-main">
                      <strong>{p.title}</strong>
                      <small>
                        هر {p.intervalDays} روز{p.note ? ` — ${p.note}` : ''}
                      </small>
                    </div>
                    {!p.active ? (
                      <span className="dc-badge dc-badge--muted">غیرفعال</span>
                    ) : p.openTaskCount > 0 ? (
                      <span className="dc-badge dc-badge--info">کارِ باز: {p.openTaskCount}</span>
                    ) : (
                      <span className="dc-badge dc-badge--muted">بدون کار باز</span>
                    )}
                    {p.active && p.nextDueDateDisplay && (
                      <span className={`dc-badge dc-badge--${p.openTaskCount > 0 ? 'warn' : 'success'}`}>
                        نوبت بعدی: {p.nextDueDateDisplay}
                      </span>
                    )}
                    {canEdit && p.active && (
                      <>
                        <button className="dc-btn-icon" title="ایجاد نوبت الان" onClick={() => run(p)} disabled={busy}>
                          <Icon name="autorenew" />
                        </button>
                        <button className="dc-btn-icon" title="غیرفعال‌سازی برنامه" onClick={() => setActive(p, false)} disabled={busy}>
                          <Icon name="pause_circle" />
                        </button>
                      </>
                    )}
                    {canEdit && !p.active && (
                      <button className="dc-btn-icon" title="فعال‌سازی برنامه" onClick={() => setActive(p, true)} disabled={busy}>
                        <Icon name="play_circle" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <div className="dc-visits-item dc-visits-item--col" style={{ marginTop: 8 }}>
                <FormField label="قالب سریع">
                  <select className="dc-select" value={template} onChange={(e) => applyTemplate(e.target.value)}>
                    {TEMPLATES.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.title}
                      </option>
                    ))}
                    <option value={TEMPLATE_CUSTOM}>سفارشی</option>
                  </select>
                </FormField>
                <p className="dc-visits-hint">قالب‌ها نمونه‌های مبتنی بر گایدلاین‌اند؛ پیش از ثبت، با شرایط بیمار تطبیق دهید.</p>
                <FormField label="عنوان برنامه" error={error}>
                  <input
                    className="dc-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="مثلاً: کنترل دوره‌ای لثه"
                  />
                </FormField>
                <div className="dc-enc-form-row">
                  <FormField label="بازهٔ چکاپ">
                    <select className="dc-select" value={preset} onChange={(e) => setPreset(e.target.value)}>
                      {PRESETS.map((o) => (
                        <option key={o.days} value={String(o.days)}>
                          {o.label}
                        </option>
                      ))}
                      <option value={CUSTOM}>سفارشی</option>
                    </select>
                  </FormField>
                  {preset === CUSTOM && (
                    <FormField label="بازهٔ سفارشی (روز)">
                      <input
                        className="dc-input"
                        type="number"
                        min={1}
                        max={3650}
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                      />
                    </FormField>
                  )}
                </div>
                <FormField label="توضیح (اختیاری)">
                  <input className="dc-input" value={note} onChange={(e) => setNote(e.target.value)} />
                </FormField>
                <div>
                  <button className="dc-btn dc-btn--primary" onClick={create} disabled={busy}>
                    <Icon name="add" /> ایجاد برنامه و نخستین نوبت
                  </button>
                </div>
                <p className="dc-visits-hint">
                  با ایجاد برنامه، نخستین نوبت چکاپ همین‌جا ساخته می‌شود (سررسید = امروز + بازه). نوبت بعدی تنها وقتی ساخته می‌شود
                  که کارِ بازی برای برنامه نباشد.
                </p>
              </div>
            )}
          </>
        ))}
    </>
  );
}
