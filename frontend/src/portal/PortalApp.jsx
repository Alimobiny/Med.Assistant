import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { portalAuthApi } from '../api/portal.js';
import PortalLayout from './PortalLayout.jsx';
import PortalLoginPage from './PortalLoginPage.jsx';
import PortalHomePage from './PortalHomePage.jsx';
import PortalMessagesPage from './PortalMessagesPage.jsx';
import PortalAppointmentPage from './PortalAppointmentPage.jsx';
import PortalVitalsPage from './PortalVitalsPage.jsx';
import PortalFilesPage from './PortalFilesPage.jsx';
import PortalBillingPage from './PortalBillingPage.jsx';
// M16/D6 — the staff-shared education shelf (snapshot copies).
import PortalEducationPage from './PortalEducationPage.jsx';
import './Portal.css';

// «پرتال بیمار» — the patient app. Standalone chrome (never inside the staff
// AppLayout) and its own auth state: the patient session is the dc_pat cookie
// (see api/portal.js), probed once on mount with GET /portal/me — a 401 just
// means "show the login page". There is no refresh token and no polling.
//
// Mounted by the orchestrator as <Route path="/portal/*" element={<PortalApp />} />
// — every path below is RELATIVE to that mount:
//   index → login or home · login · home · messages · appointment · vitals

const PortalAuthContext = createContext(null);

export function usePortalAuth() {
  const ctx = useContext(PortalAuthContext);
  if (!ctx) throw new Error('usePortalAuth must be used within PortalApp');
  return ctx;
}

function RequirePatient({ children }) {
  const { patient } = usePortalAuth();
  if (!patient) return <Navigate to="../login" replace />;
  return <PortalLayout>{children}</PortalLayout>;
}

export default function PortalApp() {
  const [patient, setPatient] = useState(null);
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    let alive = true;
    portalAuthApi
      .me()
      .then((p) => {
        if (alive) setPatient(p && typeof p === 'object' && p.id ? p : null);
      })
      .catch(() => {
        // 401 (not signed in / expired) or a network blip: the login page is
        // the honest place to land either way.
        if (alive) setPatient(null);
      })
      .finally(() => {
        if (alive) setBooting(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const login = useCallback(async (phone, code) => {
    const data = await portalAuthApi.login(phone, code);
    const next = data?.patient ?? null;
    setPatient(next);
    return next;
  }, []);

  const logout = useCallback(async () => {
    try {
      await portalAuthApi.logout();
    } catch {
      // An already-expired session answers 401 — the patient is out either way.
    }
    setPatient(null);
  }, []);

  // A page whose call answers 401 mid-session (the 12h cookie lapsed) hands
  // the error here: the session is dropped and the guard shows the login
  // page. Returns true when it handled the error (the page then stays quiet).
  const onAuthError = useCallback((err) => {
    if (err?.status !== 401) return false;
    setPatient(null);
    return true;
  }, []);

  const value = useMemo(() => ({ patient, login, logout, onAuthError }), [patient, login, logout, onAuthError]);

  if (booting) {
    return <div className="dc-loading-screen">در حال بارگذاری…</div>;
  }

  const home = patient ? 'home' : 'login';

  return (
    <PortalAuthContext.Provider value={value}>
      <Routes>
        <Route index element={<Navigate to={home} replace />} />
        <Route path="login" element={patient ? <Navigate to="../home" replace /> : <PortalLoginPage />} />
        <Route path="home" element={<RequirePatient><PortalHomePage /></RequirePatient>} />
        <Route path="messages" element={<RequirePatient><PortalMessagesPage /></RequirePatient>} />
        <Route path="appointment" element={<RequirePatient><PortalAppointmentPage /></RequirePatient>} />
        <Route path="vitals" element={<RequirePatient><PortalVitalsPage /></RequirePatient>} />
        <Route path="files" element={<RequirePatient><PortalFilesPage /></RequirePatient>} />
        <Route path="billing" element={<RequirePatient><PortalBillingPage /></RequirePatient>} />
        <Route path="education" element={<RequirePatient><PortalEducationPage /></RequirePatient>} />
        <Route path="*" element={<Navigate to={home} replace />} />
      </Routes>
    </PortalAuthContext.Provider>
  );
}
