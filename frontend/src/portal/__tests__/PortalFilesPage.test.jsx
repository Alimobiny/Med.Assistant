import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PortalApp from '../PortalApp.jsx';

// «فایل‌ها» — the patient's own reference files: the whitelist/size hint fires
// client-side before any byte leaves, a good pick goes up through the mocked
// portal api with the file + the trimmed name, the saved row prepends, and the
// delete flow is confirm-first (forever). The «دیدن» link targets the cookie-
// authed content URL.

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
    uploadContentUrl: (id) => `/api/portal/me/uploads/${id}/content`,
    deleteUpload: vi.fn(),
    billing: vi.fn(),
    cancelAppointment: vi.fn(),
  },
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../api/portal.js', () => ({ portalAuthApi, portalApi }));
vi.mock('../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const ROW = {
  id: 5,
  name: 'رادیوگرافی پانورامیک',
  note: 'ماه پیش در مطب دیگری',
  mime: 'image/png',
  size: 2200000,
  sizeLabel: '2.1 مگابایت',
  createdAt: { at: '2026-11-09 08:00:00', date: '2026/08/18', time: '11:30' },
};
const SAVED = {
  id: 9,
  name: 'عکس دندان',
  note: '',
  mime: 'image/jpeg',
  size: 90000,
  sizeLabel: '88 کیلوبایت',
  createdAt: { at: '2026-11-12 08:00:00', date: '2026/08/21', time: '09:00' },
};

const renderPortal = () =>
  render(
    <MemoryRouter initialEntries={['/portal/files']}>
      <Routes>
        <Route path="/portal/*" element={<PortalApp />} />
      </Routes>
    </MemoryRouter>
  );

const pickFile = (file) =>
  fireEvent.change(screen.getByLabelText('انتخاب فایل'), { target: { files: [file] } });

beforeEach(() => {
  portalAuthApi.me.mockResolvedValue({ id: 7, name: 'مریم احمدی', code: '1207' });
  portalApi.uploads.mockResolvedValue([ROW]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalFilesPage', () => {
  it('renders the sent files with the view link pointing at the content URL', async () => {
    renderPortal();

    expect(await screen.findByText('رادیوگرافی پانورامیک')).toBeTruthy();
    expect(screen.getByText('ماه پیش در مطب دیگری')).toBeTruthy();
    // sizeLabel + createdAt.date, Persian digits for what the patient reads.
    expect(screen.getByText(/۲\.۱ مگابایت/)).toBeTruthy();
    expect(screen.getByText(/۲۰۲۶\/۰۸\/۱۸/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'دیدن' });
    expect(link.getAttribute('href')).toBe('/api/portal/me/uploads/5/content');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(portalApi.uploads).toHaveBeenCalledTimes(1);
  });

  it('shows the warm empty state when nothing was sent yet', async () => {
    portalApi.uploads.mockResolvedValue([]);
    renderPortal();

    expect(await screen.findByText('هنوز فایلی نفرستاده‌اید.')).toBeTruthy();
  });

  it('uploads a good pick with the file and the edited name, then prepends the saved row', async () => {
    portalApi.uploadFile.mockResolvedValue(SAVED);
    renderPortal();

    await screen.findByText('رادیوگرافی پانورامیک');
    const file = new File(['bytes'], 'panorama.png', { type: 'image/png' });
    pickFile(file);
    // Picking pre-fills the name from the filename; the patient edits it.
    expect(screen.getByLabelText('نام فایل').value).toBe('panorama');
    fireEvent.change(screen.getByLabelText('نام فایل'), { target: { value: 'عکس دندان' } });
    fireEvent.change(screen.getByLabelText('توضیح فایل'), { target: { value: 'از روبرو' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال فایل' }));

    await waitFor(() => expect(portalApi.uploadFile).toHaveBeenCalledTimes(1));
    const [sentFile, fields] = portalApi.uploadFile.mock.calls[0];
    expect(sentFile).toBe(file);
    expect(fields).toEqual({ name: 'عکس دندان', note: 'از روبرو' });
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    // The saved row prepends without waiting for a refetch.
    expect(await screen.findByText('عکس دندان')).toBeTruthy();
    expect(screen.getByText(/۸۸ کیلوبایت/)).toBeTruthy();
  });

  it('blocks a wrong extension client-side (no upload call)', async () => {
    renderPortal();

    await screen.findByText('رادیوگرافی پانورامیک');
    pickFile(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    fireEvent.click(screen.getByRole('button', { name: 'ارسال فایل' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('فرمت مجاز: تصویر PNG/JPEG/WebP یا PDF.')).toBeTruthy();
    expect(portalApi.uploadFile).not.toHaveBeenCalled();
  });

  it('blocks an oversized file client-side (>12MB)', async () => {
    renderPortal();

    await screen.findByText('رادیوگرافی پانورامیک');
    pickFile(new File([new ArrayBuffer(12 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }));
    fireEvent.click(screen.getByRole('button', { name: 'ارسال فایل' }));

    expect(await screen.findByText('حجم فایل باید کمتر از ۱۲ مگابایت باشد.')).toBeTruthy();
    expect(portalApi.uploadFile).not.toHaveBeenCalled();
  });

  it('deletes only after the forever-confirm; the row disappears', async () => {
    portalApi.deleteUpload.mockResolvedValue({ ok: true });
    renderPortal();

    await screen.findByText('رادیوگرافی پانورامیک');
    fireEvent.click(screen.getByRole('button', { name: 'حذف' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('این فایل برای همیشه حذف می‌شود.')).toBeTruthy();
    expect(portalApi.deleteUpload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'بله، حذف شود' }));

    await waitFor(() => expect(portalApi.deleteUpload).toHaveBeenCalledWith(5));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('رادیوگرافی پانورامیک')).toBeNull());
  });

  it('a confirm can still be walked away from (انصراف)', async () => {
    renderPortal();

    await screen.findByText('رادیوگرافی پانورامیک');
    fireEvent.click(screen.getByRole('button', { name: 'حذف' }));
    fireEvent.click(await screen.findByRole('button', { name: 'انصراف' }));

    expect(screen.queryByText('این فایل برای همیشه حذف می‌شود.')).toBeNull();
    expect(screen.getByRole('button', { name: 'حذف' })).toBeTruthy();
    expect(portalApi.deleteUpload).not.toHaveBeenCalled();
  });
});
