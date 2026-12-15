import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ReferralLetterPrint from '../ReferralLetterPrint.jsx';
import { fmtMoneyUnit } from '../../../../utils/format.js';

// «برگ ارجاع» — inline editor + paper preview + the .dc-print-only sheet that
// window.print() serialises (tests assert on the sheet's DOM, exactly what
// reaches paper). Clinic identity comes from mocked Preferences; the default
// referring doctor is the signed-in user (mocked AuthContext).

const { CLINIC } = vi.hoisted(() => ({
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران، خیابان آزادی' },
}));

vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر ارجاع‌دهنده' } }),
}));

const PATIENT = {
  id: 7,
  name: 'بیمار آزمایشی',
  code: '1207',
  sex: 'زن',
  age: 41,
  nationalId: '0012345678',
  phone: '09121112233',
  address: 'نشانی خصوصی بیمار',
  balance: 1500000,
  conditions: [{ id: 1, value: 'دیابت نوع ۲' }],
  allergies: [{ id: 2, value: 'پنی‌سیلین' }],
  medications: [{ id: 3, value: 'متفورمین' }],
};

const getSheet = () => document.querySelector('.dc-doc-sheet');
const renderReferral = (onClose = vi.fn()) => render(<ReferralLetterPrint patient={PATIENT} onClose={onClose} />);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ReferralLetterPrint (برگ ارجاع)', () => {
  it('has nothing to print until the referral text is written', () => {
    renderReferral();
    const btn = screen.getByRole('button', { name: 'چاپ برگ ارجاع' });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('برای چاپ، متن یا دلیل ارجاع را بنویسید');
    expect(getSheet()).toBeNull();
  });

  it('prints letterhead, patient identity, destination, reason and doctor on the print-only sheet', () => {
    renderReferral();
    fireEvent.change(screen.getByLabelText('مقصد ارجاع'), { target: { value: 'متخصص غدد — درمانگاه تخصصی' } });
    fireEvent.change(screen.getByLabelText('متن ارجاع'), { target: { value: 'قند خون ناشتای بالا در دو نوبت؛ ارزیابی تخصصی درخواست می‌شود.' } });

    const sheet = getSheet();
    expect(sheet.className).toContain('dc-print-only');
    const text = sheet.textContent;
    // Letterhead from Preferences.
    expect(text).toContain('برگ ارجاع');
    expect(text).toContain('مطب دکتر سپهری');
    expect(text).toContain('021-22223333');
    expect(text).toContain('تهران، خیابان آزادی');
    // Patient identity.
    expect(text).toContain('بیمار آزمایشی');
    expect(text).toContain('1207');
    expect(text).toContain('0012345678');
    // What the physician typed.
    expect(text).toContain('به: متخصص غدد — درمانگاه تخصصی');
    expect(text).toContain('قند خون ناشتای بالا در دو نوبت؛ ارزیابی تخصصی درخواست می‌شود.');
    // Signed by the signed-in doctor by default.
    expect(sheet.querySelector('.dc-doc-signer-name').textContent).toBe('دکتر ارجاع‌دهنده');
    expect(text).toContain('مهر و امضا');
  });

  it('the referring doctor is editable', () => {
    renderReferral();
    fireEvent.change(screen.getByLabelText('متن ارجاع'), { target: { value: 'ارزیابی' } });
    fireEvent.change(screen.getByLabelText('پزشک ارجاع‌دهنده'), { target: { value: 'دکتر جایگزین' } });
    expect(getSheet().querySelector('.dc-doc-signer-name').textContent).toBe('دکتر جایگزین');
  });

  it('calls window.print() from the panel, and «بستن» closes it', () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const onClose = vi.fn();
    renderReferral(onClose);
    fireEvent.change(screen.getByLabelText('متن ارجاع'), { target: { value: 'ارزیابی' } });

    fireEvent.click(screen.getByRole('button', { name: 'چاپ برگ ارجاع' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('PHI: no contact details, balance or clinical lists of the record reach the letter', () => {
    renderReferral();
    fireEvent.change(screen.getByLabelText('متن ارجاع'), { target: { value: 'ارزیابی' } });
    const text = getSheet().textContent;
    expect(text).not.toContain('09121112233');
    expect(text).not.toContain('نشانی خصوصی بیمار');
    expect(text).not.toContain(fmtMoneyUnit(1500000));
    expect(text).not.toContain('دیابت نوع ۲');
    expect(text).not.toContain('پنی‌سیلین');
    expect(text).not.toContain('متفورمین');
  });

  it('leaves a blank line for an unspecified destination', () => {
    renderReferral();
    fireEvent.change(screen.getByLabelText('متن ارجاع'), { target: { value: 'ارزیابی' } });
    expect(getSheet().textContent).toMatch(/به: \.{10,}/);
  });
});
