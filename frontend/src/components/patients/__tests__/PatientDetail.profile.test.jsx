import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PatientDetail from '../PatientDetail.jsx';
import { GENERAL_PROFILE, DENTAL_PROFILE, withProfile } from '../../../test/clinicProfileTesting.jsx';

// M17 — the specialty tabs of the patient record. The dental chart and the
// treatment plans belong to a DENTAL clinic only: the clinic profile decides
// whether the tabs exist. No provider = the GENERAL default production shows.

const { patientsApi, staffApi, toast } = vi.hoisted(() => ({
  patientsApi: {
    get: vi.fn(),
    treatmentPlans: vi.fn(),
    updateTreatmentPlan: vi.fn(),
    cycleTreatmentStatus: vi.fn(),
    removeTreatmentPlan: vi.fn(),
    toothChart: vi.fn(),
    setTooth: vi.fn(),
  },
  staffApi: { doctors: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ patientsApi, staffApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => vi.fn() }));
vi.mock('../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => ({}) }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'دکتر پرونده' } }),
}));

const PATIENT = { id: 7, name: 'بیمار پرونده', code: '1207', sex: 'زن', age: 41, balance: 0, history: [], conditions: [], allergies: [], medications: [] };
const GENERAL_TABS = ['اطلاعات', 'ویزیت‌ها و پیگیری‌ها', 'مسائل و سیر', 'سوابق پزشکی', 'شرح حال پزشکی', 'ارجاع‌ها', 'فایل‌ها'];
const DENTAL_TABS = ['نمودار دندان', 'طرح درمان'];

const renderDetail = (profile = null) =>
  render(
    <MemoryRouter>
      {profile ? withProfile(profile, <PatientDetail patientId="7" />) : <PatientDetail patientId="7" />}
    </MemoryRouter>
  );
const tab = (label) => screen.queryByRole('button', { name: label });

beforeEach(() => {
  patientsApi.get.mockResolvedValue(PATIENT);
  patientsApi.treatmentPlans.mockResolvedValue([]);
  patientsApi.toothChart.mockResolvedValue({});
  staffApi.doctors.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PatientDetail — specialty tabs by clinic profile (M17)', () => {
  it('a GENERAL clinic (the default) has the seven general tabs and no dental tab', async () => {
    renderDetail();
    await screen.findByText('بیمار پرونده');
    for (const label of GENERAL_TABS) expect(tab(label), label).toBeTruthy();
    for (const label of DENTAL_TABS) expect(tab(label), label).toBeNull();
  });

  it('a DENTAL clinic gets «نمودار دندان» and «طرح درمان» — the treatment tab was never mounted before M17', async () => {
    renderDetail(DENTAL_PROFILE);
    await screen.findByText('بیمار پرونده');
    for (const label of DENTAL_TABS) expect(tab(label), label).toBeTruthy();

    fireEvent.click(tab('طرح درمان'));
    // patient.id arrives as a number from the server; the tab forwards it as is.
    await waitFor(() => expect(patientsApi.treatmentPlans).toHaveBeenCalledWith(7));
    expect(screen.getByText('افزودن درمان')).toBeTruthy();
    expect(tab('طرح درمان').className).toContain('active');
  });

  it('the chart tab reads the tooth chart of THIS patient', async () => {
    renderDetail(DENTAL_PROFILE);
    await screen.findByText('بیمار پرونده');
    fireEvent.click(tab('نمودار دندان'));
    await waitFor(() => expect(patientsApi.toothChart).toHaveBeenCalledWith(7));
  });

  it('in a general clinic the chart and plan endpoints are never asked for', async () => {
    renderDetail();
    await screen.findByText('بیمار پرونده');
    // No eager prefetch either: a general clinic never talks to the dental API.
    expect(patientsApi.toothChart).not.toHaveBeenCalled();
    expect(patientsApi.treatmentPlans).not.toHaveBeenCalled();
  });

  it('the profile flipping while the record is open never leaves an empty panel', async () => {
    const view = renderDetail(DENTAL_PROFILE);
    await screen.findByText('بیمار پرونده');
    fireEvent.click(tab('نمودار دندان'));
    await waitFor(() => expect(patientsApi.toothChart).toHaveBeenCalledWith(7));

    // The admin switched the clinic to GENERAL in another tab.
    view.rerender(
      withProfile(GENERAL_PROFILE, (
        <MemoryRouter>
          <PatientDetail patientId="7" />
        </MemoryRouter>
      ))
    );
    await screen.findByText('بیمار پرونده');
    expect(tab('نمودار دندان')).toBeNull();
    expect(tab('اطلاعات').className).toContain('active');
    expect(document.querySelector('.dc-tab-panel').textContent.trim().length).toBeGreaterThan(0);
  });
});
