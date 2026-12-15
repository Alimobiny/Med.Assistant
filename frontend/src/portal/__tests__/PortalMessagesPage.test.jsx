import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';
import { ApiError } from '../../api/client.js';

// «پیام‌ها» — the chat thread: the patient's bubbles sit on the near side
// (dc-portal-msg--me), the clinic's on the other; sending calls the mocked
// API and the sent bubble appears (the thread mock carries it, mirroring the
// component's append + refresh); the live counter appears past 1900 chars.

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

const STAMP = { at: '2026-11-09 08:00:00', date: '2026/08/18', time: '11:30' };
// The mock thread is mutable: sendMessage pushes into it, so the post-send
// refresh (and the append before it) both see the new bubble — like the server.
let thread = [];

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/messages']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  thread = [
    { id: 1, sender: 'staff', body: 'سلام، وقت بخیر. نتیجهٔ آزمایش‌تان آماده شد.', createdAt: STAMP, readByStaff: true, readByPatient: true },
    { id: 2, sender: 'patient', body: 'ممنون، دیدم.', createdAt: STAMP, readByStaff: true, readByPatient: true },
  ];
  portalApi.messages.mockImplementation(() => Promise.resolve([...thread]));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalMessagesPage', () => {
  it('renders the thread: clinic bubble on the far side, own bubble with --me', async () => {
    renderPortal();

    expect(await screen.findByText('سلام، وقت بخیر. نتیجهٔ آزمایش‌تان آماده شد.')).toBeTruthy();
    const mine = document.querySelector('.dc-portal-msg--me');
    expect(mine).toBeTruthy();
    expect(mine.textContent).toContain('ممنون، دیدم.');
    // Both bubbles carry the small date+time stamp.
    expect(document.querySelectorAll('.dc-portal-msg').length).toBe(2);
  });

  it('send calls the API and appends the sent bubble', async () => {
    portalApi.sendMessage.mockImplementation(async (body) => {
      const sent = { id: 3, sender: 'patient', body, createdAt: { ...STAMP, time: '12:00' }, readByStaff: false, readByPatient: true };
      thread.push(sent);
      return sent;
    });
    renderPortal();

    await screen.findByText('ممنون، دیدم.');
    fireEvent.change(screen.getByLabelText('متن پیام'), { target: { value: 'لطفاً نوبت را جابه‌جا کنید.' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال' }));

    await waitFor(() => expect(portalApi.sendMessage).toHaveBeenCalledWith('لطفاً نوبت را جابه‌جا کنید.'));
    expect(await screen.findByText('لطفاً نوبت را جابه‌جا کنید.')).toBeTruthy();
    // The compose box cleared after the send.
    expect(screen.getByLabelText('متن پیام').value).toBe('');
  });

  it('shows a live remaining-characters counter past 1900 characters', async () => {
    renderPortal();

    await screen.findByText('ممنون، دیدم.');
    expect(screen.queryByText(/نویسه باقی مانده/)).toBeNull();
    fireEvent.change(screen.getByLabelText('متن پیام'), { target: { value: 'آ'.repeat(1901) } });
    expect(screen.getByText('۹۹ نویسه باقی مانده')).toBeTruthy();
    // The textarea is hard-capped at 2000.
    expect(screen.getByLabelText('متن پیام').maxLength).toBe(2000);
  });

  it('a failed send keeps the text and surfaces the error', async () => {
    portalApi.sendMessage.mockRejectedValue(new ApiError('متن پیام طولانی است.', 400));
    renderPortal();

    await screen.findByText('ممنون، دیدم.');
    fireEvent.change(screen.getByLabelText('متن پیام'), { target: { value: 'پیام تست' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال' }));

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('متن پیام').value).toBe('پیام تست');
  });
});
