import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import CaseSummaryPrint from '../CaseSummaryPrint.jsx';
import { fmtMoneyUnit } from '../../../../utils/format.js';
import { displayDate, isoToJalaliInput } from '../../../../utils/jalaliClient.js';

// «خلاصهٔ پرونده» — reads the three existing endpoints on open (patient
// detail, the visit list, the numeric lab trends) and prints demographics,
// the record's lists, the LAST visit and the latest value per lab test.
// DOCTRINE pin: a lab flag is the clinician's manual isAbnormal only — a
// value outside its reference range without that flag prints unflagged.

const { patientsApi, encountersApi, labFollowupApi, toast, CLINIC } = vi.hoisted(() => ({
  patientsApi: { get: vi.fn() },
  encountersApi: { list: vi.fn() },
  labFollowupApi: { trends: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران' },
}));

vi.mock('../../../../api/resources.js', () => ({ patientsApi, encountersApi, labFollowupApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));

const PATIENT = {
  id: 7,
  name: 'بیمار آزمایشی',
  code: '1207',
  sex: 'مرد',
  age: 58,
  birthDate: '1347/02/10',
  nationalId: '0012345678',
  phone: '09121112233',
  address: 'نشانی خصوصی بیمار',
  insurance: 'بیمه دانا',
  balance: 1500000,
  conditions: [{ id: 1, value: 'دیابت نوع ۲' }, { id: 2, value: 'فشار خون بالا' }],
  medications: [{ id: 3, value: 'متفورمین 500' }],
  allergies: [{ id: 4, value: 'پنی‌سیلین' }],
};

const ENCOUNTERS = [
  {
    id: 31, patientId: 7, date: '2026-10-20', dateDisplay: '1405/07/28', time: '09:30',
    chiefComplaint: 'سردرد مزمن', status: 'completed',
    vitals: { bpSys: 150, bpDia: 95, hr: 88, temp: 37.2, note: 'پس از استراحت' },
  },
  { id: 30, patientId: 7, date: '2026-09-01', dateDisplay: '1405/06/10', time: '', chiefComplaint: 'سرفهٔ قدیمی', status: 'completed' },
];

const TRENDS = {
  trends: [
    {
      title: 'قند خون ناشتا',
      unit: 'mg/dL',
      points: [
        { resultId: 1, date: '2026-09-01', valueNum: 110, refLow: 70, refHigh: 100, isAbnormal: false },
        // Far above refHigh, but NOT flagged by the clinician → prints unflagged.
        { resultId: 2, date: '2026-10-20', valueNum: 180, refLow: 70, refHigh: 100, isAbnormal: false },
      ],
    },
    {
      title: 'هموگلوبین',
      unit: 'g/dL',
      // Inside its range, but flagged manually → the flag prints.
      points: [{ resultId: 3, date: '2026-10-21', valueNum: 13.5, refLow: 12, refHigh: 16, isAbnormal: true }],
    },
  ],
};

const getSheet = () => document.querySelector('.dc-doc-sheet');
const sheetRow = (title) => [...getSheet().querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(title));

beforeEach(() => {
  patientsApi.get.mockResolvedValue(PATIENT);
  encountersApi.list.mockResolvedValue(ENCOUNTERS);
  labFollowupApi.trends.mockResolvedValue(TRENDS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('CaseSummaryPrint (خلاصهٔ پرونده)', () => {
  it('reads the three endpoints on open and is printable only once they settled', async () => {
    let releaseTrends;
    labFollowupApi.trends.mockReturnValue(new Promise((resolve) => { releaseTrends = resolve; }));
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);

    expect(patientsApi.get).toHaveBeenCalledWith(7);
    expect(encountersApi.list).toHaveBeenCalledWith({ patientId: 7 });
    expect(labFollowupApi.trends).toHaveBeenCalledWith(7);

    const btn = screen.getByRole('button', { name: 'چاپ خلاصهٔ پرونده' });
    expect(btn.disabled).toBe(true);
    expect(getSheet()).toBeNull();

    releaseTrends(TRENDS);
    await waitFor(() => expect(getSheet()).not.toBeNull());
    expect(btn.disabled).toBe(false);
  });

  it('prints demographics, the record lists, the LAST visit with vitals and the latest lab values', async () => {
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);
    await waitFor(() => expect(getSheet()).not.toBeNull());
    const sheet = getSheet();
    expect(sheet.className).toContain('dc-print-only');
    const text = sheet.textContent;

    expect(text).toContain('خلاصهٔ پرونده');
    expect(text).toContain('مطب دکتر سپهری');
    expect(text).toContain('بیمار آزمایشی');
    expect(text).toContain('1207');
    expect(text).toContain('58 سال');
    expect(text).toContain('1347/02/10');
    expect(text).toContain('0012345678');

    expect(text).toContain('دیابت نوع ۲');
    expect(text).toContain('فشار خون بالا');
    expect(text).toContain('متفورمین 500');
    expect(text).toContain('پنی‌سیلین');

    // The newest visit only.
    expect(text).toContain('سردرد مزمن');
    expect(text).toContain('1405/07/28');
    expect(text).not.toContain('سرفهٔ قدیمی');
    expect(text).toContain('150/95 mmHg');
    expect(text).toContain('88 در دقیقه');
    expect(text).toContain('37.2 درجهٔ سلسیوس');
    expect(text).toContain('پس از استراحت');

    // Latest point per test (180, not the older 110), with its range.
    const fbs = sheetRow('قند خون ناشتا');
    expect(fbs.textContent).toContain('180 mg/dL');
    expect(fbs.textContent).not.toContain('110');
    expect(fbs.textContent).toContain('70 تا 100');
    expect(fbs.textContent).toContain(displayDate(isoToJalaliInput('2026-10-20')));
  });

  it('DOCTRINE: only the manual isAbnormal flag prints — never a range comparison', async () => {
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);
    await waitFor(() => expect(getSheet()).not.toBeNull());

    // 180 mg/dL > refHigh 100, unflagged by the clinician → no flag.
    const fbs = sheetRow('قند خون ناشتا');
    expect(fbs.querySelector('.dc-doc-flag')).toBeNull();
    expect(fbs.textContent).not.toContain('غیرطبیعی');
    // 13.5 within 12–16, flagged manually → the flag.
    expect(sheetRow('هموگلوبین').querySelector('.dc-doc-flag').textContent).toBe('غیرطبیعی');
    expect(getSheet().querySelectorAll('.dc-doc-flag')).toHaveLength(1);
    // Vitals are recorded facts: no verdict word anywhere near them.
    expect(getSheet().querySelector('.dc-pt-summary-vitals').textContent).not.toMatch(/بالا|پایین|غیرطبیعی/);
    expect(getSheet().textContent).toContain('نرم‌افزار هیچ مقداری را با محدودهٔ مرجع مقایسه یا تفسیر نمی‌کند');
  });

  it('PHI: no contact details, insurance or balance on the summary', async () => {
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);
    await waitFor(() => expect(getSheet()).not.toBeNull());
    const text = getSheet().textContent;
    expect(text).not.toContain('09121112233');
    expect(text).not.toContain('نشانی خصوصی بیمار');
    expect(text).not.toContain('بیمه دانا');
    expect(text).not.toContain(fmtMoneyUnit(1500000));
  });

  it('a failed read is toasted and its section says so honestly; empty lists read «ثبت نشده»', async () => {
    const err = new Error('دسترسی ندارید');
    labFollowupApi.trends.mockRejectedValue(err);
    patientsApi.get.mockResolvedValue({ ...PATIENT, allergies: [], medications: [] });
    encountersApi.list.mockResolvedValue([]);
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);

    await waitFor(() => expect(getSheet()).not.toBeNull());
    expect(toast.showError).toHaveBeenCalledWith(err);
    const text = getSheet().textContent;
    expect(text).toContain('در دسترس نیست');
    expect(text).toContain('ویزیتی ثبت نشده است.');
    expect(text).toContain('ثبت نشده');
  });

  it('calls window.print() once loaded', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<CaseSummaryPrint patient={PATIENT} onClose={vi.fn()} />);
    await waitFor(() => expect(getSheet()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'چاپ خلاصهٔ پرونده' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });
});
