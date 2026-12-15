import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PatientDetail from '../PatientDetail.jsx';

// M17 — the delete confirmation repeats what the SERVER says the delete would
// do (chapters that block it, what goes with the patient, what stays
// detached — each with its count). A blocked record is never offered a
// «تأیید»; a deletable one is described precisely, never with a generic list.

const { patientsApi, toast, confirmFn } = vi.hoisted(() => ({
  patientsApi: { get: vi.fn(), deletionImpact: vi.fn(), remove: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  confirmFn: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('../../../api/resources.js', () => ({ patientsApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => confirmFn }));
vi.mock('../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => ({}) }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'admin', name: 'مدیر' } }),
}));

const PATIENT = { id: 7, name: 'بیمار پرونده', code: '1007', sex: 'زن', age: 41, balance: 0, history: [], conditions: [], allergies: [], medications: [] };

const renderDetail = () =>
  render(
    <MemoryRouter>
      <PatientDetail patientId="7" />
    </MemoryRouter>
  );
const clickDelete = async () => fireEvent.click(await screen.findByRole('button', { name: 'حذف' }));

beforeEach(() => {
  patientsApi.get.mockResolvedValue(PATIENT);
  patientsApi.remove.mockResolvedValue({ ok: true });
  confirmFn.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PatientDetail — delete (M17: the server describes the delete)', () => {
  it('a record with clinical chapters is refused BEFORE any dialog: the reason is shown, nothing is asked', async () => {
    patientsApi.deletionImpact.mockResolvedValue({
      blocked: [
        { key: 'prescriptions', label: 'نسخه', count: 2 },
        { key: 'history', label: 'شرح حال پزشکی', count: 1 },
      ],
      removed: [],
      kept: [],
    });
    renderDetail();
    await clickDelete();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showError.mock.calls[0][0]).toBe(
      'این پرونده قابل حذف نیست: 2 نسخه، 1 شرح حال پزشکی ثبت‌شده دارد. سابقهٔ بالینی بدون بررسی از بین نمی‌رود.'
    );
    expect(confirmFn).not.toHaveBeenCalled();
    expect(patientsApi.remove).not.toHaveBeenCalled();
  });

  it('a deletable record is described exactly: what goes, what stays — then deleted on confirmation', async () => {
    patientsApi.deletionImpact.mockResolvedValue({
      blocked: [],
      removed: [
        { key: 'appointments', label: 'نوبت', count: 3 },
        { key: 'portal_messages', label: 'پیام پرتال', count: 2 },
      ],
      kept: [{ key: 'transactions', label: 'تراکنش مالی', count: 1 }],
    });
    renderDetail();
    await clickDelete();

    await waitFor(() => expect(patientsApi.remove).toHaveBeenCalledWith(7));
    expect(confirmFn).toHaveBeenCalledTimes(1);
    const [message, title] = confirmFn.mock.calls[0];
    expect(title).toBe('حذف پروندهٔ بیمار');
    expect(message).toBe(
      'پروندهٔ «بیمار پرونده» برای همیشه حذف شود؟ 3 نوبت، 2 پیام پرتال هم با آن پاک می‌شود. ' +
      '1 تراکنش مالی برای حفظ سوابق مالی و حسابرسی می‌ماند ولی دیگر به بیماری متصل نیست. این کار قابل بازگشت نیست.'
    );
    expect(toast.showToast).toHaveBeenCalledWith('پروندهٔ «بیمار پرونده» حذف شد.');
  });

  it('answering «انصراف» deletes nothing', async () => {
    confirmFn.mockResolvedValue(false);
    patientsApi.deletionImpact.mockResolvedValue({ blocked: [], removed: [], kept: [] });
    renderDetail();
    await clickDelete();

    await waitFor(() => expect(confirmFn).toHaveBeenCalledTimes(1));
    expect(confirmFn.mock.calls[0][0]).toBe('پروندهٔ «بیمار پرونده» برای همیشه حذف شود؟ این کار قابل بازگشت نیست.');
    expect(patientsApi.remove).not.toHaveBeenCalled();
  });

  it('if the preview itself fails, nothing is asked and the error is shown', async () => {
    patientsApi.deletionImpact.mockRejectedValue(new Error('خطای شبکه'));
    renderDetail();
    await clickDelete();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showError.mock.calls[0][0].message).toBe('خطای شبکه');
    expect(confirmFn).not.toHaveBeenCalled();
    expect(patientsApi.remove).not.toHaveBeenCalled();
  });
});
