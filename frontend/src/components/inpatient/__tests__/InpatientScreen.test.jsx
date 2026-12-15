import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import InpatientScreen from '../InpatientScreen.jsx';
import { patientResource } from '../../../api/patientResource.js';

// «بستری و تحویل شیفت» — the board renders from the mocked inpatient API
// (tabs, cards, handover timeline, discharge summary); the admit form's
// patient picker runs through the REAL shared resource (patientResource,
// RULES.md #6) against the mocked patientsApi, so the roster read is
// observable through call counts — the PrescriptionsScreen/InsuranceScreen
// test idiom. The Jalali-on-the-wire bridge is exercised for real: a DateField
// ISO date must leave the screen as a 'YYYY/MM/DD' Jalali string.

const { inpatientApi, patientsApi, toast, auth } = vi.hoisted(() => ({
  inpatientApi: { list: vi.fn(), admit: vi.fn(), handovers: vi.fn(), addHandover: vi.fn(), discharge: vi.fn() },
  patientsApi: { list: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  auth: { can: () => true },
}));

vi.mock('../../../api/resources.js', () => ({ inpatientApi, patientsApi }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: auth.can, user: { role: 'doctor', name: 'آزمون' } }),
}));

const PATIENTS = [{ id: 7, name: 'بیمار بستری الف', code: '1207' }, { id: 9, name: 'بیمار دوم', code: '1309' }];

// The real serializer's shape (backend modules/inpatient/queries.js): raw ISO +
// Jalali display strings, utcStamp objects for the audit stamps.
const ACTIVE_ROW = {
  id: 11,
  patientId: 7,
  patientName: 'بیمار بستری الف',
  patientCode: '1207',
  ward: 'تحت نظر',
  reason: 'درد و تورم پس از بیوپسی — پایش شبانه',
  admittingDoctorName: 'دکتر نیکو',
  admittedAt: '2026-11-04',
  admittedAtDisplay: '1405/08/13',
  status: 'active',
  statusDisplay: 'بستری',
  dischargedAt: null,
  dischargedAtDisplay: null,
  dischargeSummary: '',
  handoverCount: 2,
  handoverLastAt: { at: '2026-11-05 20:45:00', date: '1405/08/14', time: '23:10' },
  createdAt: { at: '2026-11-04 06:00:00', date: '1405/08/13', time: '09:30' },
  updatedAt: { at: '2026-11-05 20:45:00', date: '1405/08/14', time: '23:10' },
};

const HISTORY_ROW = {
  ...ACTIVE_ROW,
  id: 5,
  patientName: 'بیمار قبلی',
  patientCode: '1188',
  ward: '',
  status: 'discharged',
  statusDisplay: 'ترخیص‌شده',
  dischargedAt: '2026-10-11',
  dischargedAtDisplay: '1405/07/19',
  dischargeSummary: 'وضعیت پایدار؛ خروج با دارو و قرار ویزرت فردا.',
  handoverCount: 1,
};

const HANDOVERS = [
  {
    id: 2,
    admissionId: 11,
    shift: 'night',
    shiftDisplay: 'شب',
    note: 'تب ۳۸ درجه؛ سرم تر سویه شد.',
    authorName: 'دکتر کاویانی',
    createdAt: { at: '2026-11-05 20:45:00', date: '1405/08/14', time: '23:10' },
  },
  {
    id: 1,
    admissionId: 11,
    shift: 'morning',
    shiftDisplay: 'صبح',
    note: 'آرام و پایدار؛ درد با مسکن کنترل شد.',
    authorName: 'دکتر نیکو',
    createdAt: { at: '2026-11-05 04:15:00', date: '1405/08/14', time: '07:45' },
  },
];

const renderScreen = () =>
  render(
    <MemoryRouter>
      <InpatientScreen />
    </MemoryRouter>
  );

beforeEach(() => {
  // Drop whatever an earlier test cached so each mount's read is observable.
  patientResource.invalidate();
  auth.can = () => true;
  patientsApi.list.mockResolvedValue(PATIENTS);
  inpatientApi.list.mockResolvedValue([ACTIVE_ROW]);
  inpatientApi.handovers.mockResolvedValue(HANDOVERS);
  inpatientApi.admit.mockResolvedValue(ACTIVE_ROW);
  inpatientApi.addHandover.mockResolvedValue(HANDOVERS[0]);
  inpatientApi.discharge.mockResolvedValue({ ...HISTORY_ROW, id: 11 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('InpatientScreen', () => {
  it('renders the active board from the API: card, ward, reason, doctor, Jalali date, handover count', async () => {
    renderScreen();

    expect(await screen.findByText('بیمار بستری الف')).toBeTruthy();
    expect(inpatientApi.list).toHaveBeenCalledWith('active');
    // The ward chip, the reason, the doctor and the Jalali admission date.
    expect(screen.getByText('تحت نظر').closest('.dc-badge')).toBeTruthy();
    expect(screen.getByText(/درد و تورم پس از بیوپسی/)).toBeTruthy();
    expect(screen.getByText('دکتر نیکو', { exact: false })).toBeTruthy();
    expect(screen.getByText('پذیرش: 1405/08/13', { exact: false })).toBeTruthy();
    expect(screen.getByText('2 یادداشت شیفت')).toBeTruthy();
    // The two clinician actions exist for an editor.
    expect(screen.getByText('تحویل‌گفت')).toBeTruthy();
    expect(screen.getByText('ترخیص')).toBeTruthy();
  });

  it('switches to the history tab: discharged rows with their summary, read-only timeline button', async () => {
    renderScreen();
    await screen.findByText('بیمار بستری الف');

    inpatientApi.list.mockResolvedValue([HISTORY_ROW]);
    fireEvent.click(screen.getByRole('tab', { name: 'سوابق ترخیص' }));
    await waitFor(() => expect(inpatientApi.list).toHaveBeenCalledWith('discharged'));

    expect(await screen.findByText('بیمار قبلی')).toBeTruthy();
    expect(screen.getByText(/وضعیت پایدار؛ خروج با دارو/)).toBeTruthy();
    expect(screen.getByText('ترخیص: 1405/07/19', { exact: false })).toBeTruthy();
    // A discharged episode never offers a discharge button — only the timeline.
    expect(screen.queryByText('ترخیص')).toBeNull();
    expect(screen.getByText('یادداشت‌های شیفت')).toBeTruthy();
  });

  it('reads the admit-form roster through the shared patient cache (RULES.md #6)', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('ثبت بستری جدید'));

    const picker = await screen.findByLabelText('انتخاب بیمار');
    expect(picker.textContent).toContain('بیمار بستری الف — 1207');
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledTimes(1));
  });

  it('admit form validation: patient and reason are required — no API call until both are set', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('ثبت بستری جدید'));

    fireEvent.click(screen.getByText('ثبت بستری'));
    expect(screen.getByText('بیمار را انتخاب کنید.')).toBeTruthy();
    expect(inpatientApi.admit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('انتخاب بیمار'), { target: { value: '7' } });
    fireEvent.click(screen.getByText('ثبت بستری'));
    expect(screen.getByText('علت بستری را بنویسید.')).toBeTruthy();
    expect(inpatientApi.admit).not.toHaveBeenCalled();
  });

  it('admits: payload carries patient/reason/ward; an empty date sends NO admittedDate (server stamps today)', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('ثبت بستری جدید'));

    fireEvent.change(await screen.findByLabelText('انتخاب بیمار'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('علت بستری'), { target: { value: 'درد شدید پس از جراحی' } });
    fireEvent.change(screen.getByLabelText('بخش'), { target: { value: 'تحت نظر' } });
    fireEvent.click(screen.getByText('ثبت بستری'));

    await waitFor(() =>
      expect(inpatientApi.admit).toHaveBeenCalledWith({ patientId: 7, reason: 'درد شدید پس از جراحی', ward: 'تحت نظر' })
    );
    expect(toast.showToast).toHaveBeenCalledWith('بستری ثبت شد.', 'success');
    // A successful admit refreshes the board.
    await waitFor(() => expect(inpatientApi.list).toHaveBeenCalledTimes(2));
  });

  it('admits with a picked date: the ISO DateField value leaves the screen as a Jalali string', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('ثبت بستری جدید'));

    fireEvent.change(await screen.findByLabelText('انتخاب بیمار'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('علت بستری'), { target: { value: 'پیگیری عفونت' } });
    // DateField: year 1405 / month آبان (8) / day 13 → ISO 2026-11-04 → the
    // wire's Jalali '1405/08/13' (the real isoToJalaliInput bridge).
    fireEvent.change(screen.getByDisplayValue('سال'), { target: { value: '1405' } });
    fireEvent.change(screen.getByDisplayValue('ماه'), { target: { value: '8' } });
    fireEvent.change(screen.getByDisplayValue('روز'), { target: { value: '13' } });
    fireEvent.click(screen.getByText('ثبت بستری'));

    await waitFor(() =>
      expect(inpatientApi.admit).toHaveBeenCalledWith({
        patientId: 7,
        reason: 'پیگیری عفونت',
        ward: '',
        admittedDate: '1405/08/13',
      })
    );
  });

  it('handover panel: timeline renders (shift label, author, Jalali stamp) and appending reloads both layers', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('تحویل‌گفت'));

    const modal = await screen.findByText('تحویل شیفت — بیمار بستری الف');
    expect(modal).toBeTruthy();
    expect(inpatientApi.handovers).toHaveBeenCalledWith(11);

    // Newest first: the timeline's shift BADGES are [شب, صبح] (the night note
    // rides above the morning one); the label also appears in the new-note
    // shift selector, so the assertion scopes to the badge spans.
    const shiftBadges = screen
      .getAllByText(/^(صبح|عصر|شب)$/)
      .filter((el) => el.classList.contains('dc-badge'));
    expect(shiftBadges.map((el) => el.textContent)).toEqual(['شب', 'صبح']);
    expect(screen.getByText('دکتر کاویانی')).toBeTruthy();
    expect(screen.getByText(/تب ۳۸ درجه/)).toBeTruthy();
    expect(screen.getByText('1405/08/14 23:10')).toBeTruthy();

    // Append: shift selector + note, then the timeline AND the board refresh.
    fireEvent.change(screen.getByLabelText('شیفت'), { target: { value: 'evening' } });
    fireEvent.change(screen.getByLabelText('یادداشت تحویل'), { target: { value: 'تب پایین آمد؛ خواب راحت.' } });
    fireEvent.click(screen.getByText('ثبت یادداشت'));

    await waitFor(() => expect(inpatientApi.addHandover).toHaveBeenCalledWith(11, { shift: 'evening', note: 'تب پایین آمد؛ خواب راحت.' }));
    expect(toast.showToast).toHaveBeenCalledWith('یادداشت تحویل شیفت ثبت شد.', 'success');
    await waitFor(() => expect(inpatientApi.handovers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(inpatientApi.list).toHaveBeenCalledTimes(2));
  });

  it('handover note validation: an empty note never reaches the API', async () => {
    renderScreen();
    fireEvent.click(await screen.findByText('تحویل‌گفت'));
    await screen.findByText('تحویل شیفت — بیمار بستری الف');

    fireEvent.click(screen.getByText('ثبت یادداشت'));
    expect(screen.getByText('یادداشت تحویل شیفت را بنویسید.')).toBeTruthy();
    expect(inpatientApi.addHandover).not.toHaveBeenCalled();
  });

  it('discharge flow: summary + confirm → discharge() called, board refreshed, modal closed', async () => {
    // After the discharge the active board is empty — the card must vanish.
    inpatientApi.list.mockResolvedValueOnce([ACTIVE_ROW]).mockResolvedValueOnce([]);
    renderScreen();
    fireEvent.click(await screen.findByText('ترخیص'));

    expect(await screen.findByText('ترخیص — بیمار بستری الف')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('خلاصهٔ ترخیص'), { target: { value: 'پایدار؛ خروج با دارو.' } });
    fireEvent.click(screen.getByText('ثبت ترخیص'));

    await waitFor(() => expect(inpatientApi.discharge).toHaveBeenCalledWith(11, { dischargeSummary: 'پایدار؛ خروج با دارو.' }));
    expect(toast.showToast).toHaveBeenCalledWith('ترخیص ثبت شد.', 'success');
    await waitFor(() => expect(screen.queryByText('بیمار بستری الف')).toBeNull());
    await waitFor(() => expect(screen.getByText(/هیچ بستری فعالی/)).toBeTruthy());
  });

  it('a discharged episode opens its timeline READ-ONLY — no note form, explicit caption', async () => {
    inpatientApi.list.mockResolvedValue([HISTORY_ROW]);
    renderScreen();
    fireEvent.click(await screen.findByText('یادداشت‌های شیفت'));

    await screen.findByText('تحویل شیفت — بیمار قبلی');
    expect(screen.queryByLabelText('یادداشت تحویل')).toBeNull();
    expect(screen.queryByText('ثبت یادداشت')).toBeNull();
    expect(screen.getByText('این بستری ترخیص شده است؛ سابقهٔ شیفت‌ها فقط خواندنی است.')).toBeTruthy();
  });

  it('a view-only user sees the board but no admit form and no discharge action', async () => {
    auth.can = (m, l) => !(m === 'patients' && l === 'edit');
    renderScreen();

    expect(await screen.findByText('بیمار بستری الف')).toBeTruthy();
    expect(screen.queryByText('ثبت بستری جدید')).toBeNull();
    expect(screen.queryByText('ترخیص')).toBeNull();
    // Reading the shift trail stays available — and read-only for them too
    // (the truthful no-edit-reason caption, not the discharged one).
    fireEvent.click(screen.getByText('تحویل‌گفت'));
    await screen.findByText('تحویل شیفت — بیمار بستری الف');
    expect(screen.getByText('ثبت یادداشت شیفت نیازمند دسترسی ویرایش پروندهٔ این بیمار است.')).toBeTruthy();
  });
});
