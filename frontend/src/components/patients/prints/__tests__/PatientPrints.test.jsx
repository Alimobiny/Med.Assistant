import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PatientDetail from '../../PatientDetail.jsx';
import { PATIENT_DOC_SCOPE } from '../PatientPrints.jsx';

// «برگه‌های چاپی» inside the patient record (PatientDetail): the three sheets
// open INLINE (never in a modal — print.css hides .dc-modal-overlay on
// paper), one at a time, and while one is open <body> carries the print
// scope that PatientPrints.css keys its deny-list on (the page header and
// the roster column live in PatientsScreen, outside PatientDetail).

const { patientsApi, encountersApi, labFollowupApi, toast, CLINIC } = vi.hoisted(() => ({
  patientsApi: { get: vi.fn() },
  encountersApi: { list: vi.fn() },
  labFollowupApi: { trends: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران' },
}));

vi.mock('../../../../api/resources.js', () => ({ patientsApi, encountersApi, labFollowupApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => vi.fn() }));
vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر پرونده' } }),
}));

const PATIENT = {
  id: 7,
  name: 'بیمار پرونده',
  code: '1207',
  sex: 'زن',
  age: 41,
  nationalId: '0012345678',
  birthDate: '1364/01/01',
  phone: '09121112233',
  job: '—',
  insurance: 'آزاد / بدون بیمه',
  referrer: '—',
  address: '—',
  balance: 0,
  doctors: [],
  history: [],
  conditions: [{ id: 1, value: 'آسم' }],
  allergies: [],
  medications: [],
};

// The containers PatientPrints.css hides on paper while a sheet is open.
const DENIED = ['.dc-page-header', '.dc-patient-list', '.dc-patient-header', '.dc-tab-panel', '.dc-doc-panel', '.dc-pt-doc-bar'];

const renderDetail = () =>
  render(
    <MemoryRouter>
      <PatientDetail patientId="7" />
    </MemoryRouter>
  );

const openSheet = async (label) => {
  fireEvent.click(await screen.findByRole('button', { name: label }));
};

beforeEach(() => {
  patientsApi.get.mockResolvedValue(PATIENT);
  encountersApi.list.mockResolvedValue([]);
  labFollowupApi.trends.mockResolvedValue({ trends: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  document.body.className = '';
});

describe('PatientDetail — «برگه‌های چاپی»', () => {
  it('offers the three sheets; one opens inline (no modal) and scopes <body> for print', async () => {
    renderDetail();
    for (const label of ['برگ ارجاع', 'گواهی', 'خلاصهٔ پرونده']) {
      expect(await screen.findByRole('button', { name: label })).toBeTruthy();
    }
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(false);

    await openSheet('برگ ارجاع');
    expect(screen.getByRole('region', { name: 'برگ ارجاع' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'برگ ارجاع' }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.dc-modal-overlay')).toBeNull();
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(true);
  });

  it('one sheet at a time; «بستن» closes it and lifts the print scope', async () => {
    renderDetail();
    await openSheet('برگ ارجاع');
    await openSheet('گواهی');
    expect(document.querySelectorAll('.dc-doc-panel')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'گواهی' })).toBeTruthy();
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(document.querySelector('.dc-doc-panel')).toBeNull();
    expect(document.querySelector('.dc-doc-sheet')).toBeNull();
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(false);
  });

  it('isolation basics: the print-only sheet sits outside every denied container, which stay on screen', async () => {
    renderDetail();
    await openSheet('گواهی'); // prefilled text → printable at once
    const sheet = document.querySelector('.dc-doc-sheet');
    expect(sheet.className).toContain('dc-print-only');
    for (const sel of DENIED) expect(sheet.closest(sel)).toBeNull();
    // The deny-list is print-only: the record stays fully usable on screen.
    expect(document.querySelector('.dc-patient-header')).not.toBeNull();
    expect(document.querySelector('.dc-tab-panel')).not.toBeNull();
    expect(sheet.textContent).toContain('بیمار پرونده');
    expect(sheet.textContent).toContain('مطب دکتر سپهری');
  });

  it('leaving the record with a sheet open never leaks the print scope to other screens', async () => {
    const view = renderDetail();
    await openSheet('خلاصهٔ پرونده');
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(true);
    view.unmount();
    expect(document.body.classList.contains(PATIENT_DOC_SCOPE)).toBe(false);
  });

  it('«خلاصهٔ پرونده» reads the record endpoints and prints via window.print()', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderDetail();
    await openSheet('خلاصهٔ پرونده');

    await waitFor(() => expect(document.querySelector('.dc-doc-sheet')).not.toBeNull());
    expect(encountersApi.list).toHaveBeenCalledWith({ patientId: 7 });
    expect(labFollowupApi.trends).toHaveBeenCalledWith(7);
    expect(document.querySelector('.dc-doc-sheet').textContent).toContain('آسم');

    fireEvent.click(screen.getByRole('button', { name: 'چاپ خلاصهٔ پرونده' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });
});
