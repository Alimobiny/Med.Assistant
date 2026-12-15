import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PrintLetterhead, {
  CLINIC_NAME_PLACEHOLDER, PrintDocPanel, PrintPatientFields, PrintSignature,
} from '../PrintLetterhead.jsx';
import { PreferencesProvider, getClinicInfo, setClinicInfoPref, useClinicInfo } from '../../../context/PreferencesContext.jsx';
import { dateInfo } from '../../../utils/jalaliClient.js';
import { APP_NAME } from '../../../utils/branding.js';

// «سربرگ» — the shared print kit. The letterhead reads the clinic identity
// («مشخصات مطب») from Preferences: the REAL provider here, seeded through the
// same module-level setter the Settings card uses (localStorage-persisted
// like the currency preference).

const EMPTY = { clinicName: '', clinicPhone: '', clinicAddress: '' };

afterEach(() => {
  cleanup();
  setClinicInfoPref(EMPTY);
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('PrintLetterhead', () => {
  it('prints the clinic identity from Preferences, the app name, the title and today', () => {
    setClinicInfoPref({ clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران، خیابان آزادی' });
    const { container } = render(
      <PreferencesProvider>
        <PrintLetterhead title="برگ ارجاع" />
      </PreferencesProvider>
    );

    const head = container.querySelector('.dc-letterhead');
    const today = dateInfo(new Date());
    expect(head.textContent).toContain('مطب دکتر سپهری');
    expect(head.textContent).toContain('تلفن: 021-22223333');
    expect(head.textContent).toContain('نشانی: تهران، خیابان آزادی');
    expect(head.textContent).toContain(APP_NAME);
    expect(head.textContent).toContain('برگ ارجاع');
    expect(head.textContent).toContain(`تاریخ: ${today.weekday} ${today.dayNum} ${today.monthName} ${today.year}`);
    // A configured clinic never prints the placeholder.
    expect(head.textContent).not.toContain(CLINIC_NAME_PLACEHOLDER);
  });

  it('persists the clinic info in localStorage (trimmed, empty by default)', () => {
    expect(getClinicInfo()).toEqual(EMPTY);
    setClinicInfoPref({ clinicName: '  درمانگاه شفا  ' });
    expect(getClinicInfo()).toEqual({ ...EMPTY, clinicName: 'درمانگاه شفا' });
    expect(JSON.parse(localStorage.getItem('dentclinic_clinic_info'))).toEqual({ ...EMPTY, clinicName: 'درمانگاه شفا' });
  });

  it('falls back to the placeholder, without contact lines, when nothing is configured', () => {
    const { container } = render(<PrintLetterhead title="گواهی پزشکی" />);
    const head = container.querySelector('.dc-letterhead');
    expect(head.textContent).toContain(CLINIC_NAME_PLACEHOLDER);
    expect(head.textContent).not.toContain('تلفن:');
    expect(head.textContent).not.toContain('نشانی:');
  });

  it('useClinicInfo is tolerant outside a PreferencesProvider (reads the saved value)', () => {
    setClinicInfoPref({ clinicName: 'مطب بیرون از Provider' });
    function Probe() {
      return <span>{useClinicInfo().clinicName}</span>;
    }
    render(<Probe />);
    expect(screen.getByText('مطب بیرون از Provider')).toBeTruthy();
  });
});

describe('PrintPatientFields', () => {
  const PATIENT = {
    name: 'بیمار آزمایشی', code: '1207', sex: 'زن', age: 41, nationalId: '—',
    phone: '09120000000', address: 'نشانی محرمانه', balance: 990000,
  };

  it('is an allow-list: contact details and balances have no field to leak through', () => {
    const { container } = render(
      <PrintPatientFields patient={PATIENT} fields={['name', 'code', 'sex', 'age', 'nationalId', 'phone', 'address', 'balance']} />
    );
    const text = container.textContent;
    expect(text).toContain('نام بیمار: بیمار آزمایشی');
    expect(text).toContain('کد بیمار: 1207');
    expect(text).toContain('سن: 41 سال');
    // The backend's «—» for an unrecorded national id stays a dash.
    expect(text).toContain('کد ملی: —');
    expect(text).not.toContain('09120000000');
    expect(text).not.toContain('نشانی محرمانه');
    expect(text).not.toContain('990000');
  });
});

describe('PrintSignature', () => {
  it('names the signer, or leaves a blank line to sign by hand', () => {
    const { container, rerender } = render(<PrintSignature label="پزشک:" name="دکتر امضاکننده" />);
    expect(container.querySelector('.dc-doc-signer-name').textContent).toBe('دکتر امضاکننده');
    expect(container.textContent).toContain('مهر و امضا');

    rerender(<PrintSignature label="پزشک:" />);
    expect(container.querySelector('.dc-doc-signer-name')).toBeNull();
    expect(container.querySelector('.dc-doc-signer-blank')).not.toBeNull();
  });
});

describe('PrintDocPanel', () => {
  const renderPanel = (props) =>
    render(
      <PrintDocPanel title="پیش‌نمایش آزمایشی" printLabel="چاپ آزمایشی" onClose={props.onClose || (() => {})} {...props}>
        <p>متن برگه</p>
      </PrintDocPanel>
    );

  it('renders an on-screen preview plus a .dc-print-only sheet, and prints with window.print()', () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const onClose = vi.fn();
    const { container } = renderPanel({ onClose, sheetClassName: 'dc-test-sheet' });

    const sheet = container.querySelector('.dc-doc-sheet');
    expect(sheet.className).toContain('dc-print-only');
    expect(sheet.className).toContain('dc-test-sheet');
    expect(sheet.textContent).toBe('متن برگه');
    // The sheet is a sibling of the panel, never inside it: the panel is
    // hidden on paper (.dc-doc-panel), the sheet must survive.
    expect(sheet.closest('.dc-doc-panel')).toBeNull();
    expect(container.querySelector('.dc-doc-panel .dc-doc-paper').textContent).toBe('متن برگه');

    fireEvent.click(screen.getByRole('button', { name: 'چاپ آزمایشی' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('without canPrint: the button is disabled with its hint and NO sheet exists to print', () => {
    const { container } = renderPanel({ canPrint: false, printHint: 'ابتدا متن را بنویسید' });
    const btn = screen.getByRole('button', { name: 'چاپ آزمایشی' });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('ابتدا متن را بنویسید');
    expect(container.querySelector('.dc-doc-sheet')).toBeNull();
    // The preview still shows the draft.
    expect(container.querySelector('.dc-doc-paper').textContent).toBe('متن برگه');
  });
});
