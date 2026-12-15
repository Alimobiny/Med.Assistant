import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';

// «علائم» — home measurements: Persian digits normalize to numbers
// («۱۲۰» → 120), the client mirrors the server's typo-guard ranges (an
// out-of-range value blocks the POST), the payload carries null for the
// untaken fields, and a successful save toasts + prepends to the history.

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
  },
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../api/portal.js', () => ({ portalAuthApi, portalApi }));
vi.mock('../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const HISTORY_ROW = {
  id: 11, measuredAt: '2026-11-01', measuredAtDisplay: '2026/07/10',
  bpSys: 118, bpDia: 76, hr: 70, weight: 80, glucose: 96, note: 'قبل از صبحانه',
};
const SAVED_ROW = {
  id: 12, measuredAt: '2026-11-09', measuredAtDisplay: '2026/08/18',
  bpSys: 120, bpDia: 80, hr: null, weight: null, glucose: null, note: '',
};

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/vitals']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  portalApi.vitals.mockResolvedValue([HISTORY_ROW]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalVitalsPage', () => {
  it('renders the history with the compact value format', async () => {
    renderPortal();

    await screen.findByText('قبل از صبحانه');
    const values = document.querySelector('.dc-portal-vitals-values');
    expect(values.textContent).toContain('۱۱۸/۷۶');
    expect(values.textContent).toContain('نبض ۷۰');
    expect(values.textContent).toContain('وزن ۸۰');
    expect(values.textContent).toContain('قند ۹۶');
    expect(screen.getByText('قبل از صبحانه')).toBeTruthy();
  });

  it('normalizes Persian digits and sends numbers (null for untaken fields)', async () => {
    portalApi.saveVitals.mockResolvedValue(SAVED_ROW);
    renderPortal();

    await screen.findByRole('heading', { name: 'سابقه' });
    fireEvent.change(screen.getByLabelText('فشار خون بالا'), { target: { value: '۱۲۰' } });
    fireEvent.change(screen.getByLabelText('فشار خون پایین'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('نبض'), { target: { value: '۷۲' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت' }));

    await waitFor(() => expect(portalApi.saveVitals).toHaveBeenCalledTimes(1));
    const [payload] = portalApi.saveVitals.mock.calls[0];
    expect(payload).toEqual({
      measuredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      bpSys: 120,
      bpDia: 80,
      hr: 72,
      weight: null,
      glucose: null,
      note: '',
    });
    // Success toast + the saved row prepends to the history.
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.querySelector('.dc-portal-vitals-values').textContent).toContain('۱۲۰/۸۰'));
  });

  it('blocks an out-of-range value before the POST (server range mirror)', async () => {
    renderPortal();

    await screen.findByRole('heading', { name: 'سابقه' });
    fireEvent.change(screen.getByLabelText('فشار خون بالا'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('فشار خون بالا باید عددی بین 40 تا 300 باشد.')).toBeTruthy();
    expect(portalApi.saveVitals).not.toHaveBeenCalled();
  });

  it('blocks an impossible cuff pair (dp ≥ sp) and an all-empty submit', async () => {
    renderPortal();

    await screen.findByRole('heading', { name: 'سابقه' });
    fireEvent.change(screen.getByLabelText('فشار خون بالا'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('فشار خون پایین'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت' }));

    expect(await screen.findByText('فشار خون پایین باید کمتر از فشار خون بالا باشد.')).toBeTruthy();
    expect(portalApi.saveVitals).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('فشار خون بالا'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('فشار خون پایین'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت' }));

    expect(await screen.findByText('حداقل یک مقدار را وارد کنید.')).toBeTruthy();
    expect(portalApi.saveVitals).not.toHaveBeenCalled();
  });
});
