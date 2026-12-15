import { useTheme } from '../../context/ThemeContext.jsx';
import Icon from '../common/Icon.jsx';
import UserMenu from './UserMenu.jsx';
import NotificationBell from './NotificationBell.jsx';
import ClinicalAttentionBell from './ClinicalAttentionBell.jsx';
import { dateInfo } from '../../utils/jalaliClient.js';
import { APP_NAME, APP_ICON } from '../../utils/branding.js';

export default function Topbar({ onMenu, onOpenSearch = () => {} }) {
  const { theme, toggleTheme } = useTheme();
  const today = dateInfo(new Date());

  return (
    <header className="dc-topbar">
      <button className="dc-topbar-menu" onClick={onMenu} aria-label="باز کردن منو">
        <Icon name="menu" />
      </button>
      <span className="dc-topbar-brand">
        <Icon name={APP_ICON} /> {APP_NAME}
      </span>

      <div className="dc-topbar-date" title="امروز">
        <Icon name="calendar_today" />
        <span>{today.weekday} · {today.display}</span>
      </div>

      <div className="dc-topbar-spacer" />

      {/* آغازگر پالت فرمان (M11/WS4) — همان جستجوی Ctrl+K، با دسترس‌پذیری
          کامل از خود دکمه. پیش‌فرض no-op تا مصرف‌کننده‌های بدون prop بی‌خطر بمانند. */}
      <button type="button" className="dc-topbar-search" onClick={onOpenSearch} aria-label="جستجو (Ctrl+K)" title="جستجو (Ctrl+K)">
        <Icon name="search" />
        <span className="dc-topbar-search-label">جستجو</span>
        <kbd className="dc-topbar-search-kbd">Ctrl K</kbd>
      </button>

      <NotificationBell />

      <ClinicalAttentionBell />

      <button className="dc-topbar-icon" onClick={toggleTheme} title={theme === 'dark' ? 'حالت روز' : 'حالت شب'} aria-label="تغییر حالت روز/شب">
        <Icon name={theme === 'dark' ? 'light_mode' : 'dark_mode'} />
      </button>

      <UserMenu />
    </header>
  );
}
