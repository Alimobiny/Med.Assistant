import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import CertificatePrint, { defaultCertificateText } from '../CertificatePrint.jsx';
import { dateInfo } from '../../../../utils/jalaliClient.js';

// «گواهی» — the standard wording is prefilled (honorific by sex, national id,
// today's date) and stays editable; the sheet is what reaches paper.

const { CLINIC } = vi.hoisted(() => ({
  CLINIC: { clinicName: 'درمانگاه شفا', clinicPhone: '021-44445555', clinicAddress: '' },
}));

vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر گواهی‌دهنده' } }),
}));

const PATIENT = {
  id: 7,
  name: 'مریم آزمایشی',
  code: '1207',
  sex: 'زن',
  age: 34,
  nationalId: '0012345678',
  phone: '09121112233',
  conditions: [{ id: 1, value: 'میگرن' }],
  allergies: [{ id: 2, value: 'آسپرین' }],
  medications: [],
};

const getSheet = () => document.querySelector('.dc-doc-sheet');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CertificatePrint (گواهی)', () => {
  it('prefills the standard wording: honorific, name, national id, today, «جهت ارائه به مراجع مربوطه»', () => {
    render(<CertificatePrint patient={PATIENT} onClose={vi.fn()} />);
    const today = dateInfo(new Date());
    const area = screen.getByLabelText('متن گواهی');
    expect(area.value).toContain(`گواهی می‌شود خانم مریم آزمایشی به کد ملی 0012345678 به تاریخ ${today.display}`);
    expect(area.value).toContain('جهت ارائه به مراجع مربوطه');

    expect(defaultCertificateText({ ...PATIENT, sex: 'مرد', name: 'علی آزمایشی' })).toContain('گواهی می‌شود آقای علی آزمایشی');
    // An unrecorded national id (the backend's «—») is left out of the wording.
    expect(defaultCertificateText({ ...PATIENT, nationalId: '—' })).not.toContain('کد ملی');
  });

  it('prints letterhead, patient, the (edited) text and the doctor on the print-only sheet', () => {
    render(<CertificatePrint patient={PATIENT} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('متن گواهی'), {
      target: { value: 'گواهی می‌شود خانم مریم آزمایشی جهت استراحت پزشکی به مدت سه روز معرفی می‌گردد.' },
    });

    const sheet = getSheet();
    expect(sheet.className).toContain('dc-print-only');
    const text = sheet.textContent;
    expect(text).toContain('گواهی پزشکی');
    expect(text).toContain('درمانگاه شفا');
    expect(text).toContain('021-44445555');
    expect(text).toContain('مریم آزمایشی');
    expect(text).toContain('0012345678');
    expect(text).toContain('جهت استراحت پزشکی به مدت سه روز معرفی می‌گردد.');
    expect(sheet.querySelector('.dc-doc-signer-name').textContent).toBe('دکتر گواهی‌دهنده');
  });

  it('an emptied text cannot be printed; window.print() fires once text exists', () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<CertificatePrint patient={PATIENT} onClose={vi.fn()} />);
    const btn = screen.getByRole('button', { name: 'چاپ گواهی' });

    fireEvent.change(screen.getByLabelText('متن گواهی'), { target: { value: '   ' } });
    expect(btn.disabled).toBe(true);
    expect(getSheet()).toBeNull();

    fireEvent.change(screen.getByLabelText('متن گواهی'), { target: { value: 'متن گواهی' } });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('PHI: the certificate carries no contact details or clinical lists', () => {
    render(<CertificatePrint patient={PATIENT} onClose={vi.fn()} />);
    const text = getSheet().textContent;
    expect(text).not.toContain('09121112233');
    expect(text).not.toContain('میگرن');
    expect(text).not.toContain('آسپرین');
    // Identity allow-list for a certificate: no age/sex line either.
    expect(text).not.toContain('سن:');
  });
});
