import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import LoginScreen from '../LoginScreen.jsx';
import { AuthProvider } from '../../../context/AuthContext.jsx';

// S03 (SEC-002): an account still on its one-time temp password is locked to
// the self-service auth APIs — everything else answers 428. The login flow
// must land such users directly on /settings (where the password card lives)
// instead of a dashboard that can only toast 428s at them.
//
// The real AuthProvider is used (its login() setUser dance is part of the
// behavior under test); only the API layer is mocked.

const { authApi } = vi.hoisted(() => ({
  authApi: {
    me: vi.fn().mockResolvedValue({ user: null }),
    login: vi.fn(),
    refresh: vi.fn().mockResolvedValue({}),
    logout: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

vi.mock('../../../api/resources.js', () => ({ authApi }));

function renderAtLogin() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/login']}>
        {/* 'from' is unset: a clean login defaults to the dashboard. */}
        <Routes>
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/settings" element={<div>SETTINGS_PAGE</div>} />
          <Route path="/" element={<div>DASHBOARD_PAGE</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

async function submitForm(username, password) {
  const inputs = document.querySelectorAll('input');
  fireEvent.change(inputs[0], { target: { value: username } });
  fireEvent.change(inputs[1], { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
}

beforeEach(() => {
  authApi.me.mockResolvedValue({ user: null });
  authApi.login.mockReset();
});

afterEach(cleanup);

describe('LoginScreen — forced password change (S03)', () => {
  it('navigates a mustChangePassword user to /settings, not the dashboard', async () => {
    authApi.login.mockResolvedValue({ user: { id: 7, name: 'رمز موقت', mustChangePassword: true } });
    renderAtLogin();

    await submitForm('tempuser', 'one-time-secret');
    await waitFor(() => expect(screen.getByText('SETTINGS_PAGE')).toBeTruthy());
    expect(screen.queryByText('DASHBOARD_PAGE')).toBeNull();
  });

  it('navigates a normal user to the dashboard as before', async () => {
    authApi.login.mockResolvedValue({ user: { id: 8, name: 'عادی', mustChangePassword: false } });
    renderAtLogin();

    await submitForm('normaluser', 'their-own-password');
    await waitFor(() => expect(screen.getByText('DASHBOARD_PAGE')).toBeTruthy());
  });

  it('stays on the form and shows the server message when login fails', async () => {
    authApi.login.mockRejectedValue(new Error('نام کاربری یا رمز عبور اشتباه است.'));
    renderAtLogin();

    await submitForm('who', 'what');
    await waitFor(() => expect(screen.getByText('نام کاربری یا رمز عبور اشتباه است.')).toBeTruthy());
    expect(screen.queryByText('SETTINGS_PAGE')).toBeNull();
    expect(screen.queryByText('DASHBOARD_PAGE')).toBeNull();
  });
});
