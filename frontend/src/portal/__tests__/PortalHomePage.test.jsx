import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';
import { faAmount } from '../fa.js';
import { ApiError } from '../../api/client.js';

// «خانه» — the overview cards render from the mocked overview read (exactly
// one call per load, no polling), every field is undefined-safe, and empty
// sections get the warm empty state. Display digits are Persian in the
// patient portal (fa.js). The M13 additions: the billing summary card
// (balance + the last 3 rows + «مشاهدهٔ همه») and the appointment
// self-cancel (confirm quoting the 24-hour rule; 409 → toast with the
// server's guidance to call the clinic).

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
    // M16 — the education shelf card + the billing page's invoice read.
    education: vi.fn(),
    invoices: vi.fn(),
    cancelAppointment: vi.fn(),
  },
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../api/portal.js', () => ({ portalAuthApi, portalApi }));
vi.mock('../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const OVERVIEW = {
  appointments: [
    { id: 1, date: '2026-11-20', dateDisplay: '2026/08/29', time: '10:30', treatment: 'معاینه دوره‌ای', doctor: 'دکتر احمدی', status: 'scheduled' },
  ],
  results: [
    {
      id: 2, requestTitle: 'آزمایش خون', category: 'lab', valueText: '', valueNum: 5.4, unit: 'g/dL',
      refLow: 4, refHigh: 6, isAbnormal: false,
      reviewedAt: { at: '2026-11-01 10:00:00', date: '2026/07/10', time: '13:30' },
    },
    {
      id: 3, requestTitle: 'آزمایش کبد', category: 'lab', valueText: '', valueNum: 70, unit: 'U/L',
      refLow: 10, refHigh: 40, isAbnormal: true,
      reviewedAt: { at: '2026-11-02 10:00:00', date: '2026/07/11', time: '09:00' },
    },
  ],
  prescriptions: [
    { id: 4, drugName: 'آموکسی‌سیلین', dose: '۵۰۰ میلی‌گرم', frequency: 'هر ۸ ساعت', durationDays: 7, status: 'active', statusDisplay: 'فعال', startedAtDisplay: '2026/08/01' },
  ],
  visits: [
    { id: 5, date: '2026-10-01', dateDisplay: '2026/07/09', chiefComplaint: 'دندان‌درد', doctorName: 'دکتر نیکو', status: 'done' },
  ],
};

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/home']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  portalApi.billing.mockResolvedValue({ transactions: [], balance: 0 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalHomePage', () => {
  it('renders the four cards from the overview (one read, no polling)', async () => {
    portalApi.overview.mockResolvedValue(OVERVIEW);
    renderPortal();

    expect(await screen.findByRole('heading', { name: 'نوبت‌های آینده' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'نتایج آزمایش‌های آماده' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'داروهای فعلی' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'آخرین ویزیت‌ها' })).toBeTruthy();

    // Appointments: treatment + doctor.
    expect(screen.getByText('معاینه دوره‌ای')).toBeTruthy();
    expect(screen.getByText('دکتر احمدی')).toBeTruthy();

    // Results: title + value (valueNum + unit, Persian digits) + the ref-range
    // hint; the abnormal one carries the SOFT badge, not an alarm.
    expect(screen.getByText('آزمایش خون')).toBeTruthy();
    expect(screen.getByText('۵.۴ g/dL')).toBeTruthy();
    expect(screen.getByText('محدودهٔ معمول: ۴ تا ۶')).toBeTruthy();
    expect(screen.getByText('خارج از محدودهٔ معمول')).toBeTruthy();

    // Prescriptions: name + dose/frequency.
    expect(screen.getByText('آموکسی‌سیلین')).toBeTruthy();
    expect(screen.getByText('۵۰۰ میلی‌گرم · هر ۸ ساعت')).toBeTruthy();

    // Visits: complaint + doctor (the doctor shares the sub-line with the date).
    expect(screen.getByText('دندان‌درد')).toBeTruthy();
    expect(screen.getByText(/دکتر نیکو/)).toBeTruthy();

    expect(portalApi.overview).toHaveBeenCalledTimes(1);
  });

  it('every empty section shows the warm empty state', async () => {
    portalApi.overview.mockResolvedValue({ appointments: [], results: [], prescriptions: [], visits: [] });
    renderPortal();

    expect(await screen.findAllByText('فعلاً چیزی برای نمایش نیست.')).toHaveLength(4);
  });

  it('is undefined-safe on missing/null fields (— instead of a crash)', async () => {
    portalApi.overview.mockResolvedValue({
      appointments: [{ id: 1, dateDisplay: null, time: null, treatment: null, doctor: null }],
      results: [{ id: 2, requestTitle: null, valueText: null, valueNum: null, unit: null, refLow: null, refHigh: null, isAbnormal: false }],
      prescriptions: [{ id: 3, drugName: null, dose: null, frequency: null, startedAtDisplay: null }],
      visits: [{ id: 4, dateDisplay: null, chiefComplaint: null, doctorName: null }],
    });
    renderPortal();

    await screen.findByRole('heading', { name: 'نوبت‌های آینده' });
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
  });

  it('shows a retryable error state when the overview read fails', async () => {
    portalApi.overview.mockRejectedValue(new ApiError('خطای سرور (500)', 500));
    renderPortal();

    expect(await screen.findByText('خطای سرور (500)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'تلاش دوباره' })).toBeTruthy();
  });
});

describe('PortalHomePage — کارت هزینه‌ها', () => {
  it('shows the balance, the last 3 items only, and the «مشاهدهٔ همه» link', async () => {
    portalApi.overview.mockResolvedValue({ appointments: [], results: [], prescriptions: [], visits: [] });
    portalApi.billing.mockResolvedValue({
      balance: 420000,
      transactions: [
        { id: 1, description: 'ردیف اول', method: null, amount: 1, type: 'out', typeLabel: 'هزینه', dateDisplay: '2026/07/09' },
        { id: 2, description: 'ردیف دوم', method: 'کارت', amount: 2, type: 'in', typeLabel: 'پرداخت', dateDisplay: '2026/07/10' },
        { id: 3, description: 'ردیف سوم', method: null, amount: 3, type: 'out', typeLabel: 'هزینه', dateDisplay: '2026/07/11' },
        { id: 4, description: 'ردیف چهارم', method: null, amount: 4, type: 'out', typeLabel: 'هزینه', dateDisplay: '2026/07/12' },
      ],
    });
    renderPortal();

    expect(await screen.findByRole('heading', { name: 'هزینه‌ها و پرداخت‌ها' })).toBeTruthy();
    expect(screen.getByText(faAmount(420000))).toBeTruthy();
    expect(screen.getByText('ردیف اول')).toBeTruthy();
    expect(screen.getByText('ردیف دوم')).toBeTruthy();
    expect(screen.getByText('ردیف سوم')).toBeTruthy();
    // Only the last 3 ride the home card…
    expect(screen.queryByText('ردیف چهارم')).toBeNull();
    // …the rest lives on the full billing page.
    const link = screen.getByRole('link', { name: 'مشاهدهٔ همه' });
    expect(link.getAttribute('href')).toBe('/portal/billing');

    // A failing billing read stays soft — the page itself must not error out.
    expect(portalApi.billing).toHaveBeenCalledTimes(1);
  });

  it('stays soft when the billing read fails (no page-level error box)', async () => {
    portalApi.overview.mockResolvedValue({ appointments: [], results: [], prescriptions: [], visits: [] });
    portalApi.billing.mockRejectedValue(new ApiError('خطای سرور (500)', 500));
    renderPortal();

    expect(await screen.findByRole('heading', { name: 'هزینه‌ها و پرداخت‌ها' })).toBeTruthy();
    expect(screen.getByText('فعلاً اطلاعات هزینه در دسترس نیست.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('PortalHomePage — لغو نوبت', () => {
  it('cancels after the 24-hour-rule confirm, then refreshes the overview', async () => {
    portalApi.overview.mockResolvedValue(OVERVIEW);
    portalApi.cancelAppointment.mockResolvedValue({ ...OVERVIEW.appointments[0], status: 'cancelled' });
    renderPortal();

    // The confirm quotes the 24-hour rule before anything is sent.
    fireEvent.click(await screen.findByRole('button', { name: 'لغو نوبت' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByText('آیا مطمئن هستید؟ اگر تا نوبت کمتر از ۲۴ ساعت باشد، لغو ممکن نیست و باید با مطب تماس بگیرید.')
    ).toBeTruthy();
    expect(portalApi.cancelAppointment).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'بله، لغو شود' }));

    await waitFor(() => expect(portalApi.cancelAppointment).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    // The overview (and the billing card with it) reloads from the server.
    await waitFor(() => expect(portalApi.overview.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('a 409 (inside the 24h window) toasts the server message to call the clinic', async () => {
    portalApi.overview.mockResolvedValue(OVERVIEW);
    portalApi.cancelAppointment.mockRejectedValue(
      new ApiError('تا نوبت شما کمتر از ۲۴ ساعت است؛ لطفاً با مطب تماس بگیرید.', 409)
    );
    renderPortal();

    fireEvent.click(await screen.findByRole('button', { name: 'لغو نوبت' }));
    fireEvent.click(await screen.findByRole('button', { name: 'بله، لغو شود' }));

    await waitFor(() => expect(portalApi.cancelAppointment).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showError.mock.calls[0][0].message).toBe('تا نوبت شما کمتر از ۲۴ ساعت است؛ لطفاً با مطب تماس بگیرید.');
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('the confirm can be walked away with (انصراف)', async () => {
    portalApi.overview.mockResolvedValue(OVERVIEW);
    renderPortal();

    fireEvent.click(await screen.findByRole('button', { name: 'لغو نوبت' }));
    fireEvent.click(await screen.findByRole('button', { name: 'انصراف' }));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'لغو نوبت' })).toBeTruthy();
    expect(portalApi.cancelAppointment).not.toHaveBeenCalled();
  });
});
