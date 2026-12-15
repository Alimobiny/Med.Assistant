import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import PrescriptionPrint from '../PrescriptionPrint.jsx';
import { CLINIC_NAME_PLACEHOLDER } from '../../common/PrintLetterhead.jsx';
import { displayDate, isoToJalaliInput } from '../../../utils/jalaliClient.js';

// «نسخهٔ پزشکی» retrofit: the shared letterhead (clinic identity from
// Preferences), the Jalali start date from startedAtDisplay (started_at is a
// plain ISO date that would print Gregorian), and the prescriber of record
// taken from the rows' prescribedByName instead of whoever is printing.

const { CLINIC } = vi.hoisted(() => ({
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران، خیابان آزادی' },
}));

vi.mock('../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'reception', name: 'کاربر چاپ‌کننده' } }),
}));

const PATIENT = { id: 7, name: 'بیمار آزمایشی', code: '1207' };

const ROW = {
  id: 11,
  drugName: 'آموکسی‌سیلین',
  dose: '500 میلی‌گرم',
  frequency: 'هر 8 ساعت',
  durationDays: 5,
  status: 'active',
  prescribedByName: 'دکتر نیکو',
  startedAt: '2026-10-14',
  startedAtDisplay: '1405/07/22',
};

const renderSheet = (rows) => {
  const { container } = render(<PrescriptionPrint patient={PATIENT} rows={rows} />);
  return container.querySelector('.dc-rx-sheet');
};
const headers = (sheet) => [...sheet.querySelectorAll('thead th')].map((th) => th.textContent);

afterEach(() => {
  cleanup();
});

describe('PrescriptionPrint — letterhead, dates and prescriber', () => {
  it('carries the shared letterhead with the clinic identity from Preferences', () => {
    const sheet = renderSheet([ROW]);
    const head = sheet.querySelector('.dc-letterhead');
    expect(head.textContent).toContain('نسخهٔ پزشکی');
    expect(head.textContent).toContain('مطب دکتر سپهری');
    expect(head.textContent).toContain('021-22223333');
    expect(head.textContent).toContain('تهران، خیابان آزادی');
    expect(sheet.textContent).not.toContain(CLINIC_NAME_PLACEHOLDER);
  });

  it('prints the Jalali startedAtDisplay, never the raw ISO started_at', () => {
    const sheet = renderSheet([ROW]);
    const cells = [...sheet.querySelectorAll('tbody td')].map((td) => td.textContent);
    expect(cells).toContain(displayDate('1405/07/22'));
    expect(sheet.textContent).not.toContain('2026-10-14');
  });

  it('legacy rows: an ISO-only startedAt is converted to Jalali; a stamp prints its date', () => {
    const { startedAtDisplay, ...isoOnly } = ROW;
    const stampOnly = { ...isoOnly, id: 12, startedAt: { date: '1405/06/01', time: '10:00', at: 1 } };
    const sheet = renderSheet([isoOnly, stampOnly]);
    const rows = [...sheet.querySelectorAll('tbody tr')].map((tr) => tr.textContent);
    expect(rows[0]).toContain(displayDate(isoToJalaliInput('2026-10-14')));
    expect(rows[0]).not.toContain('2026-10-14');
    expect(rows[1]).toContain('1405/06/01');
    expect(rows[1]).not.toContain('10:00');
  });

  it('one prescriber of record: named on the signer line (not the user printing), no per-row column', () => {
    const sheet = renderSheet([ROW, { ...ROW, id: 14, drugName: 'کلرهگزیدین' }]);
    expect(sheet.querySelector('.dc-rx-sheet-prescriber-name').textContent).toBe('دکتر نیکو');
    expect(sheet.textContent).not.toContain('کاربر چاپ‌کننده');
    expect(headers(sheet)).not.toContain('تجویزکننده');
  });

  it('mixed prescribers: a per-row column, and every prescriber on the signer line', () => {
    const sheet = renderSheet([ROW, { ...ROW, id: 14, drugName: 'کلرهگزیدین', prescribedByName: 'دکتر کاویانی' }]);
    expect(headers(sheet)).toContain('تجویزکننده');
    const rows = [...sheet.querySelectorAll('tbody tr')].map((tr) => tr.textContent);
    expect(rows[0]).toContain('دکتر نیکو');
    expect(rows[1]).toContain('دکتر کاویانی');
    expect(sheet.querySelector('.dc-rx-sheet-prescriber-name').textContent).toBe('دکتر نیکو، دکتر کاویانی');
  });

  it('rows without a recorded prescriber fall back to the signed-in clinician', () => {
    const { prescribedByName, ...legacy } = ROW;
    const sheet = renderSheet([legacy]);
    expect(sheet.querySelector('.dc-rx-sheet-prescriber-name').textContent).toBe('کاربر چاپ‌کننده');
  });
});
