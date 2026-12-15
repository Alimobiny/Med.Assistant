import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PrescriptionsScreen from '../PrescriptionsScreen.jsx';
import { patientResource } from '../../../api/patientResource.js';

// «چاپ نسخه» — same mocking idiom as PrescriptionsScreen.test.jsx: the
// patientsApi/prescriptionsApi mocks feed the real shared patientResource,
// while the AuthContext mock supplies the signed-in prescriber whose name the
// sheet's letterhead carries. The printable sheet (PrescriptionPrint) is
// print-only (.dc-print-only — the FinanceScreen/print.css convention): it is
// hidden on screen and shown on paper, so these tests assert on its DOM
// presence and content, which is exactly what window.print() serialises.

const { prescriptionsApi, patientsApi, toast } = vi.hoisted(() => ({
  prescriptionsApi: { list: vi.fn(), check: vi.fn(), create: vi.fn(), setStatus: vi.fn() },
  patientsApi: { list: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ prescriptionsApi, patientsApi }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر تجویزکننده' } }),
}));

const PATIENTS = [{ id: 7, name: 'بیمار آزمایشی', code: '1207' }];

const LIST = {
  prescriptions: [
    {
      id: 11,
      drugName: 'آموکسی‌سیلین',
      dose: '500 میلی‌گرم',
      frequency: 'هر 8 ساعت',
      durationDays: 5,
      status: 'active',
      startedAt: { date: '1405/07/23', time: '10:30', at: 1 },
    },
    {
      id: 14,
      drugName: 'کلرهگزیدین دهان‌شویه',
      dose: '0.2٪',
      frequency: 'روزی دو بار',
      durationDays: 7,
      status: 'active',
      startedAt: { date: '1405/07/24', time: '09:00', at: 2 },
    },
    {
      id: 12,
      drugName: 'لیدوکائین ژل',
      dose: '2٪',
      frequency: 'موضعی',
      durationDays: null,
      status: 'completed',
      startedAt: { date: '1405/06/01', at: 1 },
    },
    {
      id: 13,
      drugName: 'دیکلوفناک',
      dose: '25 میلی‌گرم',
      frequency: 'روزی یک بار',
      durationDays: 3,
      status: 'cancelled',
      startedAt: { date: '1405/05/10', at: 1 },
    },
  ],
  activeWarnings: [
    { severity: 'moderate', kind: 'drug-drug', title: 'هشدار جاری آزمایشی', detail: 'جزئیات', advice: 'پایش' },
  ],
  allergies: ['پنی‌سیلین'],
  conditions: ['آسم'],
};

const NO_ACTIVE = {
  ...LIST,
  prescriptions: LIST.prescriptions.filter((p) => p.status !== 'active'),
};

const renderScreen = () =>
  render(
    <MemoryRouter>
      <PrescriptionsScreen />
    </MemoryRouter>
  );

const pickPatient = async () => {
  fireEvent.change(await screen.findByLabelText('انتخاب بیمار'), { target: { value: '7' } });
};

const getSheet = () => document.querySelector('.dc-rx-sheet');

beforeEach(() => {
  // Drop whatever an earlier test cached so each mount's read is observable.
  patientResource.invalidate();
  patientsApi.list.mockResolvedValue(PATIENTS);
  prescriptionsApi.list.mockResolvedValue(LIST);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks(); // undoes the window.print spy
});

describe('PrescriptionPrint (چاپ نسخه)', () => {
  it('disables «چاپ نسخه» with an explanatory title when no patient is selected', () => {
    renderScreen();

    const btn = screen.getByRole('button', { name: 'چاپ نسخه' });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('برای چاپ نسخه ابتدا یک بیمار را انتخاب کنید');

    // No patient → no printable sheet in the DOM at all.
    expect(getSheet()).toBeNull();
  });

  it('disables «چاپ نسخه» when the patient has no ACTIVE prescriptions', async () => {
    prescriptionsApi.list.mockResolvedValue(NO_ACTIVE);
    renderScreen();
    await pickPatient();

    expect(await screen.findByText('هیچ نسخهٔ جاری برای این بیمار ثبت نشده است.')).toBeTruthy();

    const btn = screen.getByRole('button', { name: 'چاپ نسخه' });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('نسخهٔ جاری برای این بیمار ثبت نشده است');
    expect(getSheet()).toBeNull();
  });

  it('shows the printable sheet with the patient, every ACTIVE drug and the prescriber', async () => {
    renderScreen();
    await pickPatient();

    await waitFor(() => expect(getSheet()).not.toBeNull());
    const sheet = getSheet();

    // Print-only per the FinanceScreen convention (.dc-print-only + own css).
    expect(sheet.className).toContain('dc-print-only');

    // Letterhead, clinic placeholder and patient identity.
    expect(sheet.textContent).toContain('نسخهٔ پزشکی');
    expect(sheet.textContent).toContain('درمانگاه — [نام مطب]');
    expect(sheet.textContent).toContain('بیمار آزمایشی');
    expect(sheet.textContent).toContain('1207');

    // EVERY active drug row.
    expect(sheet.textContent).toContain('آموکسی‌سیلین');
    expect(sheet.textContent).toContain('کلرهگزیدین دهان‌شویه');

    // The signed-in prescriber (useAuth) + stamp box + footer.
    expect(sheet.textContent).toContain('دکتر تجویزکننده');
    expect(sheet.textContent).toContain('مهر و امضا');
    expect(sheet.textContent).toContain('تاریخ چاپ:');
    expect(sheet.textContent).toContain('این نسخه توسط نرم‌افزار مدیریت مطب صادر شده است');
  });

  it('calls window.print() when «چاپ نسخه» is clicked', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderScreen();
    await pickPatient();

    await waitFor(() => expect(getSheet()).not.toBeNull());
    const btn = screen.getByRole('button', { name: 'چاپ نسخه' });
    expect(btn.disabled).toBe(false);

    fireEvent.click(btn);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('never puts cancelled/completed drugs or decision-support PHI on the sheet', async () => {
    renderScreen();
    await pickPatient();

    await waitFor(() => expect(getSheet()).not.toBeNull());
    const sheet = getSheet();

    // Completed and cancelled drugs stay off the formal document.
    expect(sheet.textContent).toContain('آموکسی‌سیلین');
    expect(sheet.textContent).not.toContain('لیدوکائین ژل'); // completed
    expect(sheet.textContent).not.toContain('دیکلوفناک'); // cancelled

    // Warnings/allergies/conditions are on-screen decision support only —
    // they never reach the printed prescription.
    expect(sheet.textContent).not.toContain('هشدار جاری آزمایشی');
    expect(sheet.textContent).not.toContain('پنی‌سیلین');
    expect(sheet.textContent).not.toContain('آسم');
  });
});
