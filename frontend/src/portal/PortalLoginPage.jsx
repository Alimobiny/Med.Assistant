import { useState } from 'react';
import Icon from '../components/common/Icon.jsx';
import { APP_ICON } from '../utils/branding.js';
import { toEnDigits } from '../utils/format.js';
import { usePortalAuth } from './PortalApp.jsx';
import { clinicDisplayName } from './PortalLayout.jsx';

// «ورود بیمار» — phone + the one-time access code from the clinic. Patients
// type on phones with Persian keyboards, so both fields accept Persian digits
// and are normalized to Latin before being sent (the server normalizes too,
// but the payload is clean from here). The server's generic 401 message shows
// inline under the form — a toast alone is easy to miss on a phone.

const PHONE_PLACEHOLDER = '09123456789';
const CODE_PLACEHOLDER = '12345678';

export default function PortalLoginPage() {
  const { login } = usePortalAuth();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const normalizedPhone = toEnDigits(phone).replace(/[^\d]/g, '');
    const normalizedCode = toEnDigits(code).replace(/[^\d]/g, '');
    if (!normalizedPhone || !normalizedCode) {
      setError('شماره موبایل و کد دسترسی را وارد کنید.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(normalizedPhone, normalizedCode);
      // login() set the patient → PortalApp's guard redirects to home.
    } catch (err) {
      setError(err?.message || 'ورود انجام نشد؛ دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-portal-login">
      <form className="dc-portal-login-card" onSubmit={submit}>
        <div className="dc-portal-login-brand">
          <Icon name={APP_ICON} />
          <div>
            <h1>پرتال بیمار</h1>
            <p>{clinicDisplayName()}</p>
          </div>
        </div>

        <div className="dc-field">
          <label>شماره موبایل</label>
          <input
            className="dc-input dc-portal-ltr"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={PHONE_PLACEHOLDER}
            autoFocus
          />
          <span className="dc-portal-help">شماره موبایلی که در مطب ثبت کرده‌اید.</span>
        </div>

        <div className="dc-field">
          <label>کد دسترسی</label>
          <input
            className="dc-input dc-portal-ltr"
            dir="ltr"
            inputMode="numeric"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={CODE_PLACEHOLDER}
          />
          <span className="dc-portal-help">کد دسترسی روی برگه‌ای است که از مطب گرفته‌اید.</span>
        </div>

        {error && (
          <div className="dc-portal-error" role="alert">
            {error}
          </div>
        )}

        <button
          className="dc-btn dc-btn--primary"
          type="submit"
          disabled={busy}
          style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}
        >
          {busy ? 'در حال ورود…' : 'ورود'}
        </button>
      </form>
    </div>
  );
}
