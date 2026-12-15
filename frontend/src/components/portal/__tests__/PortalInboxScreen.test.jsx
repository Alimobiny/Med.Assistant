import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import PortalInboxScreen from '../PortalInboxScreen.jsx';
import { patientResource } from '../../../api/patientResource.js';
import { doctorResource } from '../../../api/staffResource.js';

// «پرتال بیمار» (staff inbox) — four tabs, the conversation list → thread →
// reply flow, the request queue's accept PATCH payload (date/time/doctor),
// the required decline reason, and the M13 patient-files tab (picker → the
// uploaded reference files with the «دیدن» content link). The patient/doctor
// rosters run through the REAL shared resources (RULES.md #6) against the
// mocked API layer, so the reads are observable through fetcher call counts —
// the InpatientScreen idiom.

const { portalStaffApi, patientsApi, staffApi, toast, auth } = vi.hoisted(() => ({
  portalStaffApi: {
    conversations: vi.fn(),
    reply: vi.fn(),
    requests: vi.fn(),
    patchRequest: vi.fn(),
    vitals: vi.fn(),
    uploads: vi.fn(),
    uploadContentUrl: (id) => `/api/portal-staff/uploads/${id}/content`,
  },
  patientsApi: { list: vi.fn() },
  staffApi: { doctors: vi.fn() },
  toast: { showToast: vi.fn(), showError: vi.fn() },
  auth: { can: () => true },
}));

vi.mock('../../../api/resources.js', () => ({ portalStaffApi, patientsApi, staffApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: (m, l) => auth.can(m, l), user: { role: 'doctor', name: 'دکتر آزمون' } }),
}));

const PATIENTS = [
  { id: 7, name: 'مریم احمدی', code: '1207' },
  { id: 9, name: 'رضا کریمی', code: '1309' },
];
const DOCTORS = [{ id: 3, name: 'دکتر احمدی', role: 'دندانپزشک' }];

const STAMP = { at: '2026-11-09 08:00:00', date: '2026/08/18', time: '11:30' };
const CONVERSATIONS = [
  {
    patientId: 7,
    patientName: 'مریم احمدی',
    lastMessageBody: 'سلام، نوبت فردا ساعت چند است؟',
    lastAt: STAMP,
    unreadCount: 2,
  },
  {
    patientId: 9,
    patientName: 'رضا کریمی',
    lastMessageBody: 'ممنون از پیگیری.',
    lastAt: { at: '2026-11-08 08:00:00', date: '2026/08/17', time: '10:00' },
    unreadCount: 0,
  },
];
const THREAD = [
  { id: 1, sender: 'patient', body: 'سلام، نوبت فردا ساعت چند است؟', createdAt: STAMP, readByStaff: true, readByPatient: true },
  { id: 2, sender: 'staff', body: 'سلام، ساعت ۱۰:۳۰ است.', createdAt: { ...STAMP, time: '11:45' }, readByStaff: true, readByPatient: true },
];
const PENDING_REQUEST = {
  id: 21,
  patientId: 7,
  patientName: 'مریم احمدی',
  patientCode: '1207',
  preferredDate: '2026-11-20',
  preferredDateDisplay: '2026/08/29',
  preferredTime: 'صبح (۹ تا ۱۱)',
  note: 'اگر ممکن است اوایل هفته',
  status: 'pending',
  createdAt: STAMP,
  handledAt: null,
  appointment: null,
};
const VITALS_ROWS = [
  {
    id: 11,
    patientName: 'مریم احمدی',
    measuredAt: '2026-11-01',
    measuredAtDisplay: '2026/07/10',
    bpSys: 120,
    bpDia: 80,
    hr: 72,
    weight: 78,
    glucose: 105,
    note: 'قبل از صبحانه',
  },
];
const UPLOADS = [
  {
    id: 31,
    patientName: 'مریم احمدی',
    name: 'عکس رادیوگرافی',
    note: 'از مطب قبلی',
    mime: 'image/png',
    size: 2200000,
    sizeLabel: '2.1 مگابایت',
    createdAt: { at: '2026-11-09 08:00:00', date: '2026/08/18', time: '11:30' },
  },
  {
    id: 32,
    patientName: 'مریم احمدی',
    name: 'فرم بیمه',
    note: '',
    mime: 'application/pdf',
    size: 140000,
    sizeLabel: '137 کیلوبایت',
    createdAt: { at: '2026-11-10 08:00:00', date: '2026/08/19', time: '09:10' },
  },
];

beforeEach(() => {
  patientResource.invalidate();
  doctorResource.invalidate();
  auth.can = () => true;
  patientsApi.list.mockResolvedValue(PATIENTS);
  staffApi.doctors.mockResolvedValue(DOCTORS);
  portalStaffApi.conversations.mockReset();
  portalStaffApi.conversations.mockResolvedValue(CONVERSATIONS);
  portalStaffApi.reply.mockReset();
  portalStaffApi.requests.mockReset();
  portalStaffApi.requests.mockResolvedValue([PENDING_REQUEST]);
  portalStaffApi.patchRequest.mockReset();
  portalStaffApi.patchRequest.mockResolvedValue({ request: { ...PENDING_REQUEST, status: 'accepted' }, appointmentId: 91 });
  portalStaffApi.vitals.mockReset();
  portalStaffApi.vitals.mockResolvedValue(VITALS_ROWS);
  portalStaffApi.uploads.mockReset();
  portalStaffApi.uploads.mockResolvedValue(UPLOADS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const goTab = async (name) => {
  fireEvent.click(screen.getByRole('tab', { name }));
};

describe('PortalInboxScreen — tabs', () => {
  it('renders the four tabs; پیام‌ها is the initial one', async () => {
    render(<PortalInboxScreen />);

    expect(screen.getByRole('heading', { name: 'پرتال بیمار' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'پیام‌ها' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'درخواست‌های نوبت' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'علائم بیمار' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'فایل‌های بیمار' })).toBeTruthy();

    // The conversation list loaded: name, unread badge, last message.
    expect(await screen.findByText('مریم احمدی')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('سلام، نوبت فردا ساعت چند است؟')).toBeTruthy();
    expect(portalStaffApi.conversations).toHaveBeenCalledWith();
  });

  it('درخواست‌های نوبت lists pending requests by default', async () => {
    render(<PortalInboxScreen />);

    await goTab('درخواست‌های نوبت');
    expect(await screen.findByText('مریم احمدی')).toBeTruthy();
    expect(portalStaffApi.requests).toHaveBeenCalledWith('pending');
    expect(screen.getByText(/کد 1207/)).toBeTruthy();
    expect(screen.getByText('2026/08/29')).toBeTruthy();
    expect(screen.getByText('صبح (۹ تا ۱۱)')).toBeTruthy();
    expect(screen.getByText('اگر ممکن است اوایل هفته')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'پذیرش و ثبت نوبت' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'رد درخواست' })).toBeTruthy();
  });

  it('علائم بیمار picks a patient (shared roster) and shows the read-only table', async () => {
    render(<PortalInboxScreen />);

    await goTab('علائم بیمار');
    const select = await screen.findByLabelText('انتخاب بیمار');
    expect(patientsApi.list).toHaveBeenCalledTimes(1);
    expect(screen.getByText('برای دیدن علائم، یک بیمار را انتخاب کنید.')).toBeTruthy();

    fireEvent.change(select, { target: { value: '7' } });
    expect(await screen.findByText('120/80')).toBeTruthy();
    expect(portalStaffApi.vitals).toHaveBeenCalledWith(7);
    expect(screen.getByText('72')).toBeTruthy();
    expect(screen.getByText('78')).toBeTruthy();
    expect(screen.getByText('105')).toBeTruthy();
    expect(screen.getByText('قبل از صبحانه')).toBeTruthy();
  });

  it('فایل‌های بیمار picks a patient and lists the uploaded files with the content link', async () => {
    render(<PortalInboxScreen />);

    await goTab('فایل‌های بیمار');
    const select = await screen.findByLabelText('انتخاب بیمار');
    expect(screen.getByText('برای دیدن فایل‌ها، یک بیمار را انتخاب کنید.')).toBeTruthy();
    expect(portalStaffApi.uploads).not.toHaveBeenCalled();

    fireEvent.change(select, { target: { value: '7' } });
    expect(await screen.findByText('عکس رادیوگرافی')).toBeTruthy();
    expect(portalStaffApi.uploads).toHaveBeenCalledWith(7);
    expect(screen.getByText('فرم بیمه')).toBeTruthy();
    expect(screen.getByText(/از مطب قبلی/)).toBeTruthy();
    expect(screen.getByText('2.1 مگابایت')).toBeTruthy();
    expect(screen.getByText('2026/08/18')).toBeTruthy();
    expect(screen.getAllByText('مریم احمدی')).toHaveLength(2);

    // «دیدن» opens the cookie-authed content URL in a new tab.
    const links = screen.getAllByRole('link', { name: 'دیدن' });
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute('href')).toBe('/api/portal-staff/uploads/31/content');
    expect(links[1].getAttribute('href')).toBe('/api/portal-staff/uploads/32/content');
    expect(links[0].getAttribute('target')).toBe('_blank');
  });

  it('فایل‌های بیمار shows the empty state for a patient with no uploads', async () => {
    portalStaffApi.uploads.mockResolvedValue([]);
    render(<PortalInboxScreen />);

    await goTab('فایل‌های بیمار');
    fireEvent.change(await screen.findByLabelText('انتخاب بیمار'), { target: { value: '9' } });

    expect(await screen.findByText('این بیمار هنوز فایلی نفرستاده است.')).toBeTruthy();
    expect(portalStaffApi.uploads).toHaveBeenCalledWith(9);
  });
});

describe('PortalInboxScreen — پیام‌ها', () => {
  it('opens a thread (marks read server-side via the GET) and replies', async () => {
    portalStaffApi.conversations.mockImplementation((patientId) =>
      Promise.resolve(patientId ? THREAD : CONVERSATIONS)
    );
    portalStaffApi.reply.mockImplementation(async (_patientId, body) => ({
      id: 8,
      sender: 'staff',
      body,
      createdAt: { ...STAMP, time: '12:00' },
      readByStaff: true,
      readByPatient: false,
    }));
    render(<PortalInboxScreen />);

    fireEvent.click(await screen.findByText('مریم احمدی'));
    // The thread fetch is per-patient — that GET is what marks it read.
    await waitFor(() => expect(portalStaffApi.conversations).toHaveBeenCalledWith(7));
    expect(await screen.findByText('سلام، ساعت ۱۰:۳۰ است.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('متن پاسخ'), { target: { value: 'تا ساعت ۱۲ بیایید.' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال پاسخ' }));

    await waitFor(() => expect(portalStaffApi.reply).toHaveBeenCalledWith(7, 'تا ساعت ۱۲ بیایید.'));
    expect(await screen.findByText('تا ساعت ۱۲ بیایید.')).toBeTruthy();
    // Sending refreshes the conversation list (last message / badge).
    await waitFor(() => expect(portalStaffApi.conversations.mock.calls.filter(([id]) => !id).length).toBeGreaterThanOrEqual(2));
  });
});

describe('PortalInboxScreen — درخواست‌های نوبت', () => {
  it('accept sends the PATCH payload {action:accept, date, time, doctorId}', async () => {
    render(<PortalInboxScreen />);

    await goTab('درخواست‌های نوبت');
    fireEvent.click(await screen.findByRole('button', { name: 'پذیرش و ثبت نوبت' }));

    // The inline form defaults the date to the requested date (2026-11-20).
    fireEvent.change(await screen.findByLabelText('ساعت نوبت'), { target: { value: '10:30' } });
    fireEvent.change(await screen.findByLabelText('پزشک'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت نوبت' }));

    await waitFor(() =>
      expect(portalStaffApi.patchRequest).toHaveBeenCalledWith(
        21,
        expect.objectContaining({ action: 'accept', date: '2026-11-20', time: '10:30', doctorId: 3 })
      )
    );
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
    // The list refreshes after the action.
    await waitFor(() => expect(portalStaffApi.requests.mock.calls.filter(([s]) => s === 'pending').length).toBeGreaterThanOrEqual(2));
  });

  it('a 409 slot clash keeps the form open with the server message', async () => {
    portalStaffApi.patchRequest.mockRejectedValue(new Error('این ساعت برای این پزشک قبلاً رزرو شده است.'));
    render(<PortalInboxScreen />);

    await goTab('درخواست‌های نوبت');
    fireEvent.click(await screen.findByRole('button', { name: 'پذیرش و ثبت نوبت' }));
    fireEvent.change(await screen.findByLabelText('ساعت نوبت'), { target: { value: '10:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت نوبت' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('این ساعت برای این پزشک قبلاً رزرو شده است.')).toBeTruthy();
    // Still open — the staff member picks another time.
    expect(screen.getByLabelText('ساعت نوبت')).toBeTruthy();
  });

  it('decline requires a reason before the PATCH', async () => {
    render(<PortalInboxScreen />);

    await goTab('درخواست‌های نوبت');
    fireEvent.click(await screen.findByRole('button', { name: 'رد درخواست' }));

    // Empty reason → client-side block, no PATCH.
    fireEvent.click(await screen.getByRole('button', { name: 'ثبت رد' }));
    expect(await screen.findByText('دلیل رد درخواست را بنویسید.')).toBeTruthy();
    expect(portalStaffApi.patchRequest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('دلیل رد درخواست'), { target: { value: 'آن هفته مطب تعطیل است.' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت رد' }));

    await waitFor(() =>
      expect(portalStaffApi.patchRequest).toHaveBeenCalledWith(21, { action: 'decline', reason: 'آن هفته مطب تعطیل است.' })
    );
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(1));
  });

  it('hides the accept/decline actions without patients:edit', async () => {
    auth.can = (m, l) => !(m === 'patients' && l === 'edit');
    render(<PortalInboxScreen />);

    await goTab('درخواست‌های نوبت');
    await screen.findByText('مریم احمدی');

    expect(screen.queryByRole('button', { name: 'پذیرش و ثبت نوبت' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'رد درخواست' })).toBeNull();
  });
});
