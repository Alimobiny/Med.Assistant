import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';
import { ApiError } from '../../api/client.js';

// «درخواست نوبت» — the wish form sends {preferredDate (ISO), preferredTime
// (the Persian slot label itself), note}; the list below carries the status
// badges and, for accepted requests, the booked appointment. The 3-open-requests
// cap (409) is toasted with the server's message.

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

const CAP_MESSAGE = 'شما ۳ درخواست باز دارید؛ ابتدا باید آنها تعیین تکلیف شوند.';

const REQUESTS = [
  {
    id: 21, patientId: 7, preferredDate: '2026-11-20', preferredDateDisplay: '2026/08/29',
    preferredTime: 'صبح (۹ تا ۱۱)', note: 'اگر ممکن است اوایل هفته', status: 'pending',
    createdAt: { at: '2026-11-09 06:00:00', date: '2026/08/18', time: '09:30' }, handledAt: null, appointment: null,
  },
  {
    id: 22, patientId: 7, preferredDate: '2026-11-02', preferredDateDisplay: '2026/07/11',
    preferredTime: 'عصر (۱۵ تا ۱۸)', note: '', status: 'accepted',
    createdAt: { at: '2026-11-01 06:00:00', date: '2026/07/10', time: '09:30' },
    handledAt: { at: '2026-11-01 08:00:00', date: '2026/07/10', time: '12:00' },
    appointment: { id: 90, date: '2026-11-03', dateDisplay: '2026/07/12', time: '16:00', doctor: 'دکتر احمدی' },
  },
  {
    id: 23, patientId: 7, preferredDate: '2026-10-20', preferredDateDisplay: '2026/06/28',
    preferredTime: 'شب (۱۸ تا ۲۰)', note: '', status: 'declined',
    createdAt: { at: '2026-10-18 06:00:00', date: '2026/06/26', time: '09:30' },
    handledAt: { at: '2026-10-18 08:00:00', date: '2026/06/26', time: '11:00' },
    appointment: null,
  },
];

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/appointment']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  portalApi.appointmentRequests.mockResolvedValue(REQUESTS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalAppointmentPage', () => {
  it('renders the wish form and the request list with status badges', async () => {
    renderPortal();

    expect(await screen.findByRole('heading', { name: 'درخواست‌های من' })).toBeTruthy();
    // The three statuses.
    expect(await screen.findByText('در انتظار')).toBeTruthy();
    expect(screen.getByText('تأیید شد')).toBeTruthy();
    expect(screen.getByText('رد شد')).toBeTruthy();
    // The accepted request shows the booked appointment.
    expect(screen.getByText(/نوبت شما:/)).toBeTruthy();
    expect(screen.getByText(/۱۶:۰۰/)).toBeTruthy();
    expect(screen.getByText(/دکتر احمدی/)).toBeTruthy();
  });

  it('submits {preferredDate ISO, preferredTime = the Persian slot label, note}', async () => {
    portalApi.requestAppointment.mockResolvedValue(REQUESTS[0]);
    renderPortal();

    await screen.findByRole('heading', { name: 'درخواست‌های من' });
    // Pick the evening slot — the LABEL itself is the payload.
    fireEvent.change(screen.getByDisplayValue('صبح (۹ تا ۱۱)'), { target: { value: 'عصر (۱۵ تا ۱۸)' } });
    fireEvent.change(screen.getByLabelText('توضیح درخواست'), { target: { value: 'لطفاً اوایل هفته باشد.' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت درخواست' }));

    await waitFor(() => expect(portalApi.requestAppointment).toHaveBeenCalledTimes(1));
    const [payload] = portalApi.requestAppointment.mock.calls[0];
    expect(payload).toEqual({
      preferredDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      preferredTime: 'عصر (۱۵ تا ۱۸)',
      note: 'لطفاً اوایل هفته باشد.',
    });
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    // The list refreshes after the successful submit.
    await waitFor(() => expect(portalApi.appointmentRequests).toHaveBeenCalledTimes(2));
  });

  it('toasts the server message on the 3-open-requests cap (409)', async () => {
    portalApi.requestAppointment.mockRejectedValue(new ApiError(CAP_MESSAGE, 409));
    renderPortal();

    await screen.findByRole('heading', { name: 'درخواست‌های من' });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت درخواست' }));

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showError.mock.calls[0][0]?.message || toast.showError.mock.calls[0][0]).toBe(CAP_MESSAGE);
    // Not duplicated inline — the cap is a toast, not a form error.
    expect(screen.queryByText(CAP_MESSAGE)).toBeNull();
  });

  it('other failures show inline on the form', async () => {
    portalApi.requestAppointment.mockRejectedValue(new ApiError('تاریخ پیشنهادی نمی‌تواند در گذشته باشد.', 400));
    renderPortal();

    await screen.findByRole('heading', { name: 'درخواست‌های من' });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت درخواست' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(toast.showError).not.toHaveBeenCalled();
  });
});
