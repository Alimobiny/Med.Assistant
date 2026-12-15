import { NavLink } from 'react-router-dom';
import Icon from '../components/common/Icon.jsx';
import { APP_ICON, APP_NAME } from '../utils/branding.js';
import { getClinicInfo } from '../context/PreferencesContext.jsx';
import { usePortalAuth } from './PortalApp.jsx';

// The patient app's chrome: clinic name + a warm greeting, a logout button,
// and the five tabs. Rendered inside every signed-in route (see PortalApp),
// so the tab links are relative to the sibling level («../home» …).

const TABS = [
  { to: '../home', label: 'خانه', icon: 'home' },
  { to: '../messages', label: 'پیام‌ها', icon: 'chat' },
  { to: '../appointment', label: 'درخواست نوبت', icon: 'event_available' },
  { to: '../vitals', label: 'علائم', icon: 'monitor_heart' },
  { to: '../files', label: 'فایل‌ها', icon: 'attach_file' },
];

// The clinic's own name when the clinic set one in this browser's settings,
// otherwise the product name.
export function clinicDisplayName() {
  return getClinicInfo()?.clinicName || APP_NAME;
}

export function PortalLoading({ text = 'در حال بارگذاری…' }) {
  return (
    <div className="dc-portal-loading" role="status">
      <Icon name="progress_activity" /> {text}
    </div>
  );
}

export function PortalErrorBox({ error, onRetry }) {
  return (
    <div className="dc-card dc-portal-errorbox" role="alert">
      <Icon name="cloud_off" />
      <span>{error?.message || 'اطلاعات دریافت نشد.'}</span>
      {onRetry && (
        <button type="button" className="dc-btn" onClick={onRetry}>
          <Icon name="refresh" /> تلاش دوباره
        </button>
      )}
    </div>
  );
}

export default function PortalLayout({ children }) {
  const { patient, logout } = usePortalAuth();
  const firstName = String(patient?.name ?? '').trim();

  return (
    <div className="dc-portal">
      <header className="dc-portal-header">
        <div className="dc-portal-header-inner">
          <div className="dc-portal-brand">
            <Icon name={APP_ICON} />
            <div>
              <strong>{clinicDisplayName()}</strong>
              <span>پرتال بیمار</span>
            </div>
          </div>
          <div className="dc-portal-header-actions">
            {firstName && <span className="dc-portal-hello">سلام، {firstName}</span>}
            <button type="button" className="dc-portal-logout" onClick={logout}>
              <Icon name="logout" /> خروج
            </button>
          </div>
        </div>
        <nav className="dc-portal-nav" aria-label="بخش‌های پرتال">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} className={({ isActive }) => `dc-portal-tab${isActive ? ' active' : ''}`}>
              <Icon name={t.icon} /> {t.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="dc-portal-main">
        <div className="dc-portal-shell">{children}</div>
      </main>
    </div>
  );
}
