import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EncountersScreen from '../EncountersScreen.jsx';

// «ویزیت‌های بالینی» — the UI slice of the E10.1 vertical: empty state, list
// rows, create with required-field validation, detail view, draft editing.
// The API layer is mocked here; the real endpoints are covered end-to-end by
// backend/test/encounters.test.js.

const { encountersApi, toast } = vi.hoisted(() => ({
  encountersApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({
  encountersApi,
  labFollowupApi: {
    listRequests: vi.fn(() => Promise.resolve([])),
    listResults: vi.fn(() => Promise.resolve([])),
  },
  patientsApi: { list: vi.fn(() => Promise.resolve([{ id: 7, name: 'بیمار آزمایشی', code: '1207' }])) },
  staffApi: { doctors: vi.fn(() => Promise.resolve([])) },
  medicalHistoryApi: { get: vi.fn(() => Promise.resolve({ data: null })) },
}));

vi.mock('../../../context/ToastContext.jsx', () => ({
  useToast: () => toast,
}));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'آزمون' } }),
}));

// The brief row GET /api/encounters returns, plus the full detail shape.
const BRIEF = {
  id: 3,
  patientId: 7,
  patientName: 'بیمار آزمایشی',
  patientCode: '1207',
  appointmentId: null,
  date: '2026-10-15',
  dateDisplay: '1405/07/23',
  time: '11:30',
  chiefComplaint: 'درد و حساسیت دندان',
  status: 'draft',
  updatedAt: { at: '2026-10-15 10:00:00', date: '1405/07/23', time: '10:00' },
};

const FULL = {
  ...BRIEF,
  clinicalNote: 'تورم خفیف لثه در ناحیهٔ ۳۶.',
  assessment: 'پولپیت برگشت‌پذیر',
  plan: 'ترمیم کامپوزیت',
  followUp: 'کنترل یک هفته بعد',
  doctorId: null,
  doctorName: null,
  createdAt: { at: '2026-10-15 09:00:00', date: '1405/07/23', time: '09:00' },
};

const renderScreen = () =>
  render(
    <MemoryRouter>
      <EncountersScreen />
    </MemoryRouter>
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EncountersScreen', () => {
  it('renders the empty state when there are no visits', async () => {
    encountersApi.list.mockResolvedValue([]);
    renderScreen();
    expect(await screen.findByText('هنوز ویزیتی ثبت نشده است. با «ویزیت جدید» اولین ویزیت را بسازید.')).toBeTruthy();
    expect(encountersApi.list).toHaveBeenCalledWith({});
  });

  it('renders saved visits with patient, Jalali date, complaint and status', async () => {
    encountersApi.list.mockResolvedValue([BRIEF]);
    renderScreen();
    expect(await screen.findByText('بیمار آزمایشی')).toBeTruthy();
    expect(screen.getAllByText(/1405\/07\/23/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('درد و حساسیت دندان')).toBeTruthy();
    expect(screen.getAllByText('پیش‌نویس').length).toBeGreaterThanOrEqual(1);
  });

  it('shows the API error message when the list request fails', async () => {
    encountersApi.list.mockRejectedValue(new Error('ارتباط با سرور برقرار نشد.'));
    renderScreen();
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
  });

  it('opens the create form, enforces the required patient, and submits', async () => {
    encountersApi.list.mockResolvedValue([]);
    encountersApi.create.mockResolvedValue(FULL);
    renderScreen();

    fireEvent.click(await screen.findByText('ویزیت جدید'));
    expect(await screen.findByText('ثبت ویزیت جدید')).toBeTruthy();

    // Submitting with nothing selected surfaces the Persian validation error.
    fireEvent.click(screen.getByText('ثبت ویزیت'));
    expect(await screen.findByText('بیمار را انتخاب کنید.')).toBeTruthy();
    expect(encountersApi.create).not.toHaveBeenCalled();

    // Pick the patient (the select that carries the patient option), write the
    // complaint, submit.
    await waitFor(() => screen.getByText('بیمار آزمایشی — 1207'));
    const patientSelect = screen
      .getAllByRole('combobox')
      .find((el) => [...el.options].some((o) => o.textContent === 'بیمار آزمایشی — 1207'));
    fireEvent.change(patientSelect, { target: { value: '7' } });
    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), {
      target: { value: 'درد شدید هنگام جویدن' },
    });
    fireEvent.click(screen.getByText('ثبت ویزیت'));

    await waitFor(() =>
      expect(encountersApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: '7', chiefComplaint: 'درد شدید هنگام جویدن', status: 'draft' })
      )
    );
    expect(toast.showToast).toHaveBeenCalledWith('ویزیت ذخیره شد.', 'success');
  });

  it('opens the detail view with the full saved record', async () => {
    encountersApi.list.mockResolvedValue([BRIEF]);
    encountersApi.get.mockResolvedValue(FULL);
    renderScreen();

    fireEvent.click(await screen.findByTitle('جزئیات'));
    expect(await screen.findByText('تورم خفیف لثه در ناحیهٔ ۳۶.')).toBeTruthy();
    expect(screen.getByText('ترمیم کامپوزیت')).toBeTruthy();
    expect(screen.getByText(/آخرین به‌روزرسانی: 1405\/07\/23 - 10:00/)).toBeTruthy();
    expect(encountersApi.get).toHaveBeenCalledWith(3);
  });

  it('edits the draft of a saved visit and persists the change', async () => {
    encountersApi.list.mockResolvedValue([BRIEF]);
    encountersApi.get.mockResolvedValue(FULL);
    encountersApi.update.mockResolvedValue({ ...FULL, chiefComplaint: 'درد کاهش یافته' });
    renderScreen();

    fireEvent.click(await screen.findByTitle('ویرایش'));
    expect(await screen.findByText('ویرایش ویزیت')).toBeTruthy();

    const complaint = await screen.findByDisplayValue('درد و حساسیت دندان');
    fireEvent.change(complaint, { target: { value: 'درد کاهش یافته است' } });
    fireEvent.click(screen.getByText('ذخیره'));

    await waitFor(() =>
      expect(encountersApi.update).toHaveBeenCalledWith(3, expect.objectContaining({ chiefComplaint: 'درد کاهش یافته است' }))
    );
  });
});
