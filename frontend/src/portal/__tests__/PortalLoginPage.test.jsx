import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';
import { ApiError } from '../../api/client.js';

// «ورود بیمار» — the portal login page, tested through the real PortalApp
// (its PortalAuthContext is part of the behavior): a 401 from /me lands on
// the form, Persian digits are normalized to Latin before the call, and the
// server's generic failure text shows INLINE under the form.

const { portalAuthApi, portalApi, toast } = vi.hoisted(() => ({
  portalAuthApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn() },
  portalApi: {
    overview: vi.fn(),
    messages: vi.fn(),
    sendMessage: vi.fn(),
    appointmentRequests: vi.fn(),
    requestAppointment: vi.fn(),
    vitals: vi.fn(),
    saveVitals: vi.fn(),
    uploads: vi.fn(),
    uploadFile: vi.fn(),
    uploadContentUrl: vi.fn(),
    deleteUpload: vi.fn(),
    billing: vi.fn(),
    cancelAppointment: vi.fn(),
  },
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../api/portal.js', () => ({ portalAuthApi, portalApi }));
vi.mock('../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENT = { id: 7, name: 'مریم احمدی', code: '1207' };
const BAD_LOGIN = 'شماره موبایل یا کد دسترسی درست نیست.';

const renderPortal = (path = '/portal') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

const submitLogin = (phone, code) => {
  fireEvent.change(screen.getByPlaceholderText('09123456789'), { target: { value: phone } });
  fireEvent.change(screen.getByPlaceholderText('12345678'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
};

beforeEach(() => {
  portalAuthApi.me.mockRejectedValue(new ApiError('ورود بیمار انجام نشده است.', 401));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalLoginPage', () => {
  it('renders the two fields with their plain-language help lines', async () => {
    renderPortal();

    expect(await screen.findByPlaceholderText('09123456789')).toBeTruthy();
    expect(screen.getByPlaceholderText('12345678')).toBeTruthy();
    expect(screen.getByText('شماره موبایلی که در مطب ثبت کرده‌اید.')).toBeTruthy();
    expect(screen.getByText('کد دسترسی روی برگه‌ای است که از مطب گرفته‌اید.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ورود' })).toBeTruthy();
    expect(portalAuthApi.me).toHaveBeenCalledTimes(1);
  });

  it('normalizes Persian digits to Latin before calling login, then lands on home', async () => {
    portalAuthApi.login.mockResolvedValue({ ok: true, patient: PATIENT });
    portalApi.overview.mockResolvedValue({ appointments: [], results: [], prescriptions: [], visits: [] });
    portalApi.billing.mockResolvedValue({ transactions: [], balance: 0 });
    renderPortal();

    await screen.findByPlaceholderText('09123456789');
    submitLogin('۰۹۱۲۱۲۳۴۵۶۷', '۱۲۳۴۵۶۷۸');

    await waitFor(() => expect(portalAuthApi.login).toHaveBeenCalledWith('09121234567', '12345678'));
    // The guard redirects the now-signed-in patient to home (overview fires).
    await waitFor(() => expect(portalApi.overview).toHaveBeenCalledTimes(1));
  });

  it('shows the server error inline (not only a toast) and stays on the form', async () => {
    portalAuthApi.login.mockRejectedValue(new ApiError(BAD_LOGIN, 401));
    renderPortal();

    await screen.findByPlaceholderText('09123456789');
    submitLogin('09121234567', '00000000');

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(BAD_LOGIN)).toBeTruthy();
    expect(portalApi.overview).not.toHaveBeenCalled();
    // The form is still there for a corrected retry.
    expect(screen.getByPlaceholderText('12345678')).toBeTruthy();
  });

  it('requires both fields before calling the server', async () => {
    renderPortal();

    await screen.findByPlaceholderText('09123456789');
    submitLogin('', '12345678');

    expect(portalAuthApi.login).not.toHaveBeenCalled();
    expect(screen.getByText('شماره موبایل و کد دسترسی را وارد کنید.')).toBeTruthy();
  });
});
