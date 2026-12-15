import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import AppLayout from '../AppLayout.jsx';
import { AuthProvider } from '../../../context/AuthContext.jsx';

// S03 (SEC-002): while the session's user is still on the one-time temp
// password (every non-auth API answers 428), AppLayout must keep a visible
// banner pointing at Settings — and drop it once the flag clears in the DB.
//
// The real AuthProvider drives the flag (its /auth/me result is the banner's
// input); the API layer and the sidebar/topbar chrome are mocked away.

const { authApi, patientsApi } = vi.hoisted(() => ({
  authApi: {
    me: vi.fn(),
    refresh: vi.fn().mockResolvedValue({}),
    logout: vi.fn().mockResolvedValue({ ok: true }),
  },
  // M11/WS4: AppLayout اکنون CommandPalette را رندر می‌کند که patientsApi را
  // از همین ماژول می‌گیرد — mock باید آن را هم تأمین کند (این تست‌ها پالت را
  // باز نمی‌کنند، پس هرگز صدا زده نمی‌شود).
  patientsApi: { list: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ authApi, patientsApi }));
vi.mock('../Sidebar.jsx', () => ({ default: () => <div>SIDEBAR</div> }));
vi.mock('../Topbar.jsx', () => ({ default: () => <div>TOPBAR</div> }));

const flaggedUser = { id: 7, name: 'رمز موقت', mustChangePassword: true, permissions: {} };
const cleanUser = { id: 7, name: 'رمز خودش', mustChangePassword: false, permissions: {} };

function renderApp(at = '/') {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/" element={<div>DASHBOARD_PAGE</div>} />
            <Route path="/settings" element={<div>SETTINGS_PAGE</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

beforeEach(() => {
  authApi.me.mockReset();
});

afterEach(cleanup);

describe('AppLayout — forced password-change banner (S03)', () => {
  it('shows the banner with a Settings link while mustChangePassword holds', async () => {
    authApi.me.mockResolvedValue({ user: flaggedUser });
    renderApp();

    const banner = await waitFor(() => screen.getByRole('alert'));
    expect(banner.textContent).toContain('رمز عبور شما موقتی است');
    const link = screen.getByRole('link', { name: 'تغییر رمز عبور در تنظیمات' });
    expect(link.getAttribute('href')).toBe('/settings');
  });

  it('shows no banner for a user who already owns their password', async () => {
    authApi.me.mockResolvedValue({ user: cleanUser });
    renderApp();

    await act(async () => {});
    expect(screen.getByText('DASHBOARD_PAGE')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops the banner after the user changes their password and navigates (re-check on nav)', async () => {
    // Mount flagged; the navigation-triggered re-check then reports the flag
    // cleared (change-password already happened in Settings).
    authApi.me.mockResolvedValueOnce({ user: flaggedUser }).mockResolvedValue({ user: cleanUser });
    renderApp();

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    fireEvent.click(screen.getByRole('link', { name: 'تغییر رمز عبور در تنظیمات' }));
    expect(screen.getByText('SETTINGS_PAGE')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
