import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';
import { faAmount } from '../fa.js';
import { ApiError } from '../../api/client.js';

// «هزینه‌ها و پرداخت‌ها» — the patient's own ledger, display-only: balance on
// top with the settle-at-the-desk hint, rows with the date/description/method,
// the neutral هزینه vs green پرداخت badges, and amounts in Persian digits with
// Persian thousand separators (fa.js faAmount). No payment flow anywhere.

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
    // M16 — the page also reads issued invoices + the education count card
    // lives on Home; keep the mocks total so a missing method can't TypeError.
    invoices: vi.fn(),
    education: vi.fn(),
    cancelAppointment: vi.fn(),
  },
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../api/portal.js', () => ({ portalAuthApi, portalApi }));
vi.mock('../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const BILLING = {
  transactions: [
    {
      id: 1, description: 'پرکردن دندان', method: null, amount: 500000,
      type: 'out', typeLabel: 'هزینه', date: '2026-10-01', dateDisplay: '2026/07/09',
    },
    {
      id: 2, description: 'پرداخت نقدی', method: 'نقدی', amount: 200000,
      type: 'in', typeLabel: 'پرداخت', date: '2026-10-05', dateDisplay: '2026/07/13',
    },
  ],
  balance: 300000,
};

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/billing']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  portalApi.billing.mockResolvedValue(BILLING);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalBillingPage', () => {
  it('renders the balance summary and the rows with their labels and amounts', async () => {
    renderPortal();

    // Balance on top, with the settle-at-the-desk hint (no payment flow).
    expect(await screen.findByText('ماندهٔ حساب')).toBeTruthy();
    expect(screen.getByText(faAmount(300000))).toBeTruthy();
    expect(screen.getByText('برای تسویه به مطب مراجعه کنید.')).toBeTruthy();

    // Rows: description, dateDisplay (+ method when present), amounts.
    expect(screen.getByText('پرکردن دندان')).toBeTruthy();
    expect(screen.getByText(faAmount(500000))).toBeTruthy();
    expect(screen.getByText('پرداخت نقدی')).toBeTruthy();
    expect(screen.getByText(faAmount(200000))).toBeTruthy();
    expect(screen.getAllByText(/نقدی/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/۲۰۲۶\/۰۷/)).toHaveLength(2);

    // The type badges: هزینه neutral, پرداخت green.
    const cost = screen.getByText('هزینه');
    const pay = screen.getByText('پرداخت');
    expect(cost.className).toContain('dc-portal-chip--muted');
    expect(pay.className).toContain('dc-portal-chip--success');

    expect(portalApi.billing).toHaveBeenCalledTimes(1);
  });

  it('shows the warm empty state when nothing is on the ledger', async () => {
    portalApi.billing.mockResolvedValue({ transactions: [], balance: 0 });
    renderPortal();

    expect(await screen.findByText('هنوز هزینه یا پرداختی ثبت نشده است.')).toBeTruthy();
    expect(screen.getByText(faAmount(0))).toBeTruthy();
  });

  it('is undefined-safe on missing fields (— instead of a crash)', async () => {
    portalApi.billing.mockResolvedValue({ transactions: [{ id: 1 }], balance: null });
    renderPortal();

    await screen.findByRole('heading', { name: 'ردیف‌ها' });
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('shows a retryable error state when the billing read fails', async () => {
    portalApi.billing.mockRejectedValue(new ApiError('خطای سرور (500)', 500));
    renderPortal();

    expect(await screen.findByText('خطای سرور (500)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'تلاش دوباره' })).toBeTruthy();
  });
});
