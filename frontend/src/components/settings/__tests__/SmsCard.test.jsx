import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import SmsCard from '../SmsCard.jsx';
import SettingsScreen from '../SettingsScreen.jsx';
import { PreferencesProvider } from '../../../context/PreferencesContext.jsx';

// «پیامک (بیمار)» — the Settings card of the DORMANT SMS seam (owner
// directive: plumbing only, no provider, no messaging feature):
//   • visibly dormant: the «غیرفعال — آمادهٔ اتصال» badge + the one honest
//     paragraph, and the empty-state line when the outbox is empty;
//   • outbox rows render read-only (full phone — admin-only surface);
//   • a failed probe is a neutral «در دسترس نیست» note — never the empty
//     state and never an "active" claim;
//   • admin gating: only the admin persona gets the card, and a doctor's
//     Settings never even fires the probe (the API's 403 is the backstop).

const { smsApi, auth, toast, clinicLanApi } = vi.hoisted(() => ({
  smsApi: { status: vi.fn(), outbox: vi.fn() },
  auth: { user: null },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  // SettingsScreen renders ClinicLanCard for the admin too — its probe must
  // stay silent here (this file is about the SMS card).
  clinicLanApi: { get: vi.fn().mockResolvedValue(null), save: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ smsApi, clinicLanApi, authApi: {}, backupApi: {}, reportExportApi: {} }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => vi.fn() }));
vi.mock('../../../context/ThemeContext.jsx', () => ({ useTheme: () => ({ theme: 'light', setTheme: vi.fn() }) }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  // No reports access: keeps ReportExportCard (and its own fetch) out of the way.
  useAuth: () => ({ user: auth.user, can: () => false, updateUser: vi.fn() }),
}));

const DORMANT = { provider: 'none', enabled: false, queued: 0, sent: 0, failed: 0, skipped: 0 };
const HONEST =
  'زیرساخت صف و حسابرسی آماده است؛ اتصال ارائه‌دهنده (مانند کاوه‌نگار/SMS.ir) در آینده با تنظیم SMS_PROVIDER انجام می‌شود. فعلاً هیچ پیامی ارسال نمی‌شود.';
const BADGE = 'غیرفعال — آمادهٔ اتصال';
const EMPTY = 'هنوز پیامی صف نشده است.';
const TITLE = 'پیامک (بیمار)';

const card = () => document.querySelector('.dc-sms-card');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.user = null;
  localStorage.clear();
});

describe('SmsCard — dormant SMS seam', () => {
  it('renders the title, the dormant badge, the honest paragraph and the empty state', async () => {
    smsApi.status.mockResolvedValue(DORMANT);
    smsApi.outbox.mockResolvedValue([]);
    render(<SmsCard />);

    expect(screen.getByRole('heading', { name: TITLE })).toBeTruthy();
    expect(screen.getByText(BADGE)).toBeTruthy();
    expect(card().querySelector('.dc-settings-hint').textContent).toBe(HONEST);
    await waitFor(() => expect(screen.getByText(EMPTY)).toBeTruthy());
    expect(smsApi.status).toHaveBeenCalledTimes(1);
    expect(smsApi.outbox).toHaveBeenCalledWith(20);
    // Read-only by construction: no control that could send/retry/delete.
    expect(card().querySelectorAll('button, input, textarea, select, form')).toHaveLength(0);
    expect(card().querySelector('.dc-badge--success')).toBeNull();
  });

  it('lists outbox rows (full phone, status label) instead of the empty state', async () => {
    smsApi.status.mockResolvedValue({ ...DORMANT, skipped: 1 });
    smsApi.outbox.mockResolvedValue([
      {
        id: 7,
        patientId: 3,
        phone: '09121234567',
        template: 'appointment.reminder',
        body: 'یادآوری نوبت فردا',
        status: 'skipped',
        provider: 'none',
        error: '',
        createdAt: { at: '2026-11-09 08:00:00', date: '1405/08/18', time: '11:30' },
        sentAt: null,
      },
    ]);
    render(<SmsCard />);

    await waitFor(() => expect(screen.getByText('09121234567')).toBeTruthy());
    expect(screen.getByText('appointment.reminder')).toBeTruthy();
    expect(screen.getByText('یادآوری نوبت فردا')).toBeTruthy();
    expect(screen.getByText('ارسال‌نشده')).toBeTruthy();
    expect(screen.getByText('1405/08/18 11:30')).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.getByText(BADGE)).toBeTruthy();
  });

  it.each([
    ['rejected probe', () => smsApi.status.mockRejectedValue(new Error('network down'))],
    ['malformed status', () => smsApi.status.mockResolvedValue({ provider: 'none' })],
    ['malformed outbox', () => smsApi.outbox.mockResolvedValue({ rows: [] })],
  ])('a %s is a neutral unknown note — not the empty state, not an active claim', async (_name, arrange) => {
    smsApi.status.mockResolvedValue(DORMANT);
    smsApi.outbox.mockResolvedValue([]);
    arrange();
    render(<SmsCard />);

    const note = await waitFor(() => screen.getByRole('status'));
    expect(note.textContent).toContain('در دسترس نیست');
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.getByText(BADGE)).toBeTruthy();
    expect(card().querySelector('.dc-badge--success')).toBeNull();
  });
});

describe('SettingsScreen — SMS card admin gating', () => {
  const renderSettings = () =>
    render(
      <PreferencesProvider>
        <SettingsScreen />
      </PreferencesProvider>
    );

  it('the admin gets the card (and its probe)', async () => {
    smsApi.status.mockResolvedValue(DORMANT);
    smsApi.outbox.mockResolvedValue([]);
    auth.user = { id: 1, role: 'admin', name: 'مدیر', username: 'admin' };
    renderSettings();

    expect(screen.getByRole('heading', { name: TITLE })).toBeTruthy();
    await waitFor(() => expect(screen.getByText(EMPTY)).toBeTruthy());
    expect(smsApi.status).toHaveBeenCalledTimes(1);
  });

  it('a doctor never sees the card and never fires the probe', () => {
    auth.user = { id: 2, role: 'doctor', name: 'پزشک', username: 'dr' };
    renderSettings();

    expect(screen.getByText('مشخصات مطب')).toBeTruthy(); // the screen itself rendered
    expect(screen.queryByRole('heading', { name: TITLE })).toBeNull();
    expect(card()).toBeNull();
    expect(smsApi.status).not.toHaveBeenCalled();
    expect(smsApi.outbox).not.toHaveBeenCalled();
  });
});
