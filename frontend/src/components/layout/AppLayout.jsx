import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar.jsx';
import Topbar from './Topbar.jsx';
import GrantWarningsBanner from './GrantWarningsBanner.jsx';
import CommandPalette from './CommandPalette.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { authApi } from '../../api/resources.js';
import './AppLayout.css';

// SEC-002/S03: while the session's user is still on the one-time temp
// password, every non-auth API answers 428 and the backend's contract comment
// expects the UI to steer them to Settings. LoginScreen lands fresh logins
// there directly; this banner covers everyone already inside the app — e.g. a
// user whose password an admin reset mid-session (the refresh timer re-flags
// them on the next rotation).
function MustChangePasswordBanner() {
  const { user, updateUser } = useAuth();
  const location = useLocation();
  const locked = !!user?.mustChangePassword;

  // The flag is cached in the client's user state, but change-password clears
  // it only in the DB. While locked, re-check /auth/me after any navigation so
  // the banner disappears right after the user picks their own password —
  // instead of waiting for the 20-minute refresh rotation.
  useEffect(() => {
    if (!locked) return;
    authApi
      .me()
      .then((d) => d?.user && updateUser(d.user))
      .catch(() => {});
    // Deliberately keyed on navigation only: the re-check is a UI freshness
    // concern, not a reaction to `locked` flipping (render already handles
    // that).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  if (!locked) return null;
  return (
    <div className="dc-must-change-banner" role="alert">
      <span>رمز عبور شما موقتی است و پیش از ادامهٔ کار باید تغییر کند.</span>
      <Link className="dc-must-change-banner__link" to="/settings">
        تغییر رمز عبور در تنظیمات
      </Link>
    </div>
  );
}

export default function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setSidebarOpen(false), [location.pathname]);

  // میان‌بر سراسری پالت فرمان (M11/WS4): یک شنوندهٔ keydown روی document.
  // e.code هم عمداً بررسی می‌شود — با چیدمان کیبورد فارسی e.key دیگر «k» نیست
  // اما code فیزیکی کلید همان KeyK می‌ماند. باز/بسته‌شدن toggle است و در
  // unmount شنونده برداشته می‌شود.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key?.toLowerCase() === 'k' || e.code === 'KeyK')) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="dc-app">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="dc-main">
        <Topbar onMenu={() => setSidebarOpen(true)} onOpenSearch={() => setPaletteOpen(true)} />
        <MustChangePasswordBanner />
        {/* S09 (Wave A): admin-only — renders nothing for non-admins or when
            there is nothing to report. */}
        <GrantWarningsBanner />
        <main className="dc-content">
          <Outlet />
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
