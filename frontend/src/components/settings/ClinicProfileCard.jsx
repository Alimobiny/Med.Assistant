import { useEffect, useState } from 'react';
import Icon from '../common/Icon.jsx';
import { clinicProfileApi } from '../../api/resources.js';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import './ClinicProfileCard.css';

// «پروفایل مطب» (M17) — which specialty this clinic works in. The one switch
// that decides whether the dental surfaces (tooth chart, treatment plans, the
// insurance claim that hangs off a plan) are shown at all. Admin-only on the
// server too (PUT /api/clinic-profile).
//
// Honesty rules (the ClinicLanCard doctrine): the «فعلی» badge shows what the
// SERVER said, never what the form holds; while loading, or after a failed
// read, there is no form to submit blind; the options are the server's own
// list, so the card can never offer a value the server would reject.
//
// The question every admin asks is «does this delete anything?» — so the card
// answers it: nothing is deleted. Flipping the profile back shows every
// record exactly where it was.

// What each choice changes, in plain words.
const EFFECT = {
  general: 'نمودار دندان، طرح درمان، انتخابگر درمان در فرم دریافت وجه و ثبتِ مطالبهٔ بیمه پنهان می‌شود.',
  dental: 'تب‌های «نمودار دندان» و «طرح درمان»، انتخابگر درمان در فرم دریافت وجه و «ثبت مطالبه» نمایش داده می‌شود.',
};

export default function ClinicProfileCard() {
  const { showToast, showError } = useToast();
  const profile = useClinicProfile();
  const [choice, setChoice] = useState(profile.specialty);
  const [busy, setBusy] = useState(false);

  // The form follows the SERVER's answer, never the other way round: a failed
  // save leaves the saved value on screen.
  useEffect(() => {
    setChoice(profile.specialty);
  }, [profile.specialty]);

  const labelOf = (value) => profile.options.find((o) => o.value === value)?.label ?? value;
  const changed = choice !== profile.specialty;

  const save = async (e) => {
    e.preventDefault();
    if (busy || !changed) return;
    setBusy(true);
    try {
      await clinicProfileApi.save({ specialty: choice });
      showToast(`پروفایل مطب ذخیره شد: «${labelOf(choice)}».`, 'success');
      profile.refresh();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dc-card dc-settings-card dc-cp-card">
      <div className="dc-cp-head">
        <h3>پروفایل مطب (تخصص)</h3>
        {profile.loaded && <span className="dc-badge dc-badge--success">فعلی: {profile.label}</span>}
      </div>
      <p className="dc-settings-hint">
        تخصصی که این مطب در آن کار می‌کند را انتخاب کنید. این تنظیم فقط مشخص می‌کند کدام بخش‌های تخصصی
        نمایش داده شوند؛ هیچ داده‌ای حذف نمی‌شود و با برگرداندن تنظیم، همه‌چیز سرِ جای خودش برمی‌گردد.
      </p>

      {profile.error && (
        <p className="dc-cp-note" role="status">
          <Icon name="warning" />
          پروفایل مطب در دسترس نیست؛ وضعیت سرور را بررسی کنید. تا آن زمان، مطب «عمومی» در نظر گرفته می‌شود.
        </p>
      )}
      {!profile.loaded && !profile.error && <p className="dc-cp-note">در حال بارگذاری…</p>}

      {profile.loaded && (
        <form className="dc-cp-form" onSubmit={save}>
          <label className="dc-cp-field">
            <span>تخصص مطب</span>
            <select
              className="dc-select"
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
              disabled={busy}
              aria-label="تخصص مطب"
            >
              {profile.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          {EFFECT[choice] && (
            <p className="dc-cp-effect" role="status">
              <Icon name="info" /> {EFFECT[choice]}
            </p>
          )}
          <button type="submit" className="dc-btn dc-btn--primary" disabled={busy || !changed}>
            ذخیرهٔ پروفایل مطب
          </button>
        </form>
      )}
    </section>
  );
}
