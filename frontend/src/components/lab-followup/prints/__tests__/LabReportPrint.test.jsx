import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LabFollowupScreen from '../../LabFollowupScreen.jsx';
import { patientResource } from '../../../../api/patientResource.js';

// «جواب آزمایش» — the per-patient view of «پیگیری نتایج» (its own tab): pick a
// patient, preview ALL their results, print the sheet. DOCTRINE pin: the
// only «غیرطبیعی» on paper is the clinician's manual isAbnormal flag — an
// out-of-range valueNum without it prints unflagged. Same mocking idiom as
// LabFollowupScreen.test.jsx; the roster runs through the REAL shared
// patientResource against the mocked patientsApi.

const { labFollowupApi, patientsApi, toast, CLINIC } = vi.hoisted(() => ({
  labFollowupApi: { summary: vi.fn(), listResults: vi.fn(), listRequests: vi.fn(), listTasks: vi.fn() },
  patientsApi: { list: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران، خیابان آزادی' },
}));

vi.mock('../../../../api/resources.js', () => ({ labFollowupApi, patientsApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر آزمایشگاه' } }),
}));

const PATIENTS = [
  { id: 9, name: 'بیمار آزمایشی', code: '1207', sex: 'زن', age: 47 },
  { id: 10, name: 'بیمار دیگر', code: '1310', sex: 'مرد', age: 30 },
];

const PATIENT_RESULTS = [
  {
    // Far above refHigh — but NOT flagged by the clinician.
    id: 21, requestId: 2, requestTitle: 'شمارش گلبول سفید', patientId: 9, patientName: 'بیمار آزمایشی',
    valueText: 'WBC 14.2', valueNum: 14.2, unit: '×10^9/L', refLow: 4, refHigh: 10, isAbnormal: false,
    receivedAt: { at: 'x', date: '1405/07/23', time: '09:30' },
  },
  {
    // Inside its range — but flagged manually.
    id: 22, requestId: 3, requestTitle: 'هموگلوبین', patientId: 9, patientName: 'بیمار آزمایشی',
    valueText: 'Hb 13.1', valueNum: 13.1, unit: 'g/dL', refLow: 12, refHigh: 16, isAbnormal: true,
    receivedAt: { at: 'y', date: '1405/07/24', time: '' },
  },
  {
    // Text-only result: no number, no range.
    id: 23, requestId: 4, requestTitle: 'سونوگرافی شکم', patientId: 9, patientName: 'بیمار آزمایشی',
    valueText: 'کبد چرب درجهٔ یک', valueNum: null, unit: '', refLow: null, refHigh: null, isAbnormal: false,
    receivedAt: { at: 'z', date: '1405/07/25', time: '' },
  },
  {
    // A row of ANOTHER patient slipping into the response must never print.
    id: 99, requestId: 9, requestTitle: 'آزمایش بیمار دیگر', patientId: 10, patientName: 'بیمار دیگر',
    valueText: 'محرمانه', valueNum: 1, unit: '', refLow: null, refHigh: null, isAbnormal: true,
    receivedAt: { at: 'w', date: '1405/07/26', time: '' },
  },
];

const getSheet = () => document.querySelector('.dc-doc-sheet');
const sheetRow = (id) => getSheet().querySelector(`[data-result-id="${id}"]`);

const renderScreen = () =>
  render(
    <MemoryRouter>
      <LabFollowupScreen />
    </MemoryRouter>
  );

const openReport = async (patientId = '9') => {
  renderScreen();
  fireEvent.click(await screen.findByRole('button', { name: 'جواب آزمایش' }));
  const picker = await screen.findByLabelText('انتخاب بیمار برای جواب آزمایش');
  await waitFor(() => expect(picker.textContent).toContain('بیمار آزمایشی — 1207'));
  fireEvent.change(picker, { target: { value: patientId } });
};

beforeEach(() => {
  patientResource.invalidate();
  patientsApi.list.mockResolvedValue(PATIENTS);
  labFollowupApi.summary.mockResolvedValue({ unreviewedResults: 0, abnormalOpen: 0, overdueRequests: 0, overdueTasks: 0 });
  labFollowupApi.listRequests.mockResolvedValue([]);
  labFollowupApi.listTasks.mockResolvedValue([]);
  // The queue reads state=unreviewed; the report reads one patient, state=all.
  labFollowupApi.listResults.mockImplementation((params) =>
    Promise.resolve(params?.patientId ? PATIENT_RESULTS : [])
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('LabReportPrint (جواب آزمایش)', () => {
  it('is its own tab: scopes the screen root for print and swaps the queue search for a patient picker', async () => {
    renderScreen();
    const root = document.querySelector('.dc-lf-screen');
    expect(root.className).not.toContain('dc-lf-screen--report');
    expect(screen.getByPlaceholderText('جستجوی بیمار یا عنوان…')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'جواب آزمایش' }));
    expect(root.className).toContain('dc-lf-screen--report');
    expect(screen.queryByPlaceholderText('جستجوی بیمار یا عنوان…')).toBeNull();
    expect(await screen.findByLabelText('انتخاب بیمار برای جواب آزمایش')).toBeTruthy();
    // Nothing to print before a patient is chosen.
    expect(getSheet()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'نتایج' }));
    expect(root.className).not.toContain('dc-lf-screen--report');
  });

  it("reads the chosen patient's results (state=all) and prints letterhead, patient and the results table", async () => {
    await openReport();
    await waitFor(() =>
      expect(labFollowupApi.listResults).toHaveBeenCalledWith({ patientId: '9', state: 'all' })
    );
    await waitFor(() => expect(getSheet()).not.toBeNull());

    const sheet = getSheet();
    expect(sheet.className).toContain('dc-print-only');
    const text = sheet.textContent;
    expect(text).toContain('جواب آزمایش');
    expect(text).toContain('مطب دکتر سپهری');
    expect(text).toContain('021-22223333');
    expect(text).toContain('بیمار آزمایشی');
    expect(text).toContain('1207');
    expect(text).toContain('47 سال');

    const wbc = sheetRow(21).textContent;
    expect(wbc).toContain('شمارش گلبول سفید');
    expect(wbc).toContain('WBC 14.2');
    expect(wbc).toContain('14.2 ×10^9/L');
    expect(wbc).toContain('4 تا 10');
    expect(wbc).toContain('1405/07/23');
    // A text-only result keeps its text and dashes for number/range.
    expect(sheetRow(23).textContent).toContain('کبد چرب درجهٔ یک');
  });

  it('DOCTRINE: the manual isAbnormal flag only — an out-of-range number is never auto-flagged', async () => {
    await openReport();
    await waitFor(() => expect(getSheet()).not.toBeNull());

    // 14.2 > refHigh 10 but unflagged → no flag, no «غیرطبیعی».
    expect(sheetRow(21).querySelector('.dc-doc-flag')).toBeNull();
    expect(sheetRow(21).textContent).not.toContain('غیرطبیعی');
    // 13.1 inside 12–16 but flagged by the clinician → flagged.
    expect(sheetRow(22).querySelector('.dc-doc-flag').textContent).toBe('غیرطبیعی');
    expect(getSheet().querySelectorAll('.dc-doc-flag')).toHaveLength(1);
    // The sheet states the doctrine on paper.
    expect(getSheet().textContent).toContain('علامت «غیرطبیعی» فقط علامت‌گذاری دستی پزشک است');
  });

  it("PHI: another patient's row never reaches the sheet", async () => {
    await openReport();
    await waitFor(() => expect(getSheet()).not.toBeNull());
    expect(sheetRow(99)).toBeNull();
    expect(getSheet().textContent).not.toContain('آزمایش بیمار دیگر');
    expect(getSheet().textContent).not.toContain('محرمانه');
  });

  it('isolation basics: the sheet sits outside every denied container; window.print() fires', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    await openReport();
    await waitFor(() => expect(getSheet()).not.toBeNull());

    const sheet = getSheet();
    for (const sel of ['.dc-page-header', '.dc-lf-alert', '.dc-lf-report-empty', '.dc-filter-row', '.dc-tabs', '.dc-doc-panel']) {
      expect(sheet.closest(sel)).toBeNull();
    }
    expect(sheet.closest('.dc-lf-screen--report')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'چاپ جواب آزمایش' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('a patient without results has nothing to print', async () => {
    labFollowupApi.listResults.mockImplementation(() => Promise.resolve([]));
    await openReport();
    expect(await screen.findByText('برای این بیمار نتیجه‌ای ثبت نشده است.')).toBeTruthy();
    const btn = screen.getByRole('button', { name: 'چاپ جواب آزمایش' });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('برای این بیمار نتیجه‌ای ثبت نشده است');
    expect(getSheet()).toBeNull();
  });
});
