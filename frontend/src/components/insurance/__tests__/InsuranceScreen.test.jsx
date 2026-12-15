import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import InsuranceScreen from '../InsuranceScreen.jsx';
import { DENTAL_PROFILE, withProfile } from '../../../test/clinicProfileTesting.jsx';
import { patientResource } from '../../../api/patientResource.js';

// RULES.md #6 migration slice: the patient roster that feeds the claim-form
// picker now comes from the shared query cache (patientResource) instead of a
// screen-local patientsApi.list() fetch, while insurers/claims stay the
// screen's own reload() data. The resource module runs REAL (createResource/
// useResource) against the mocked patientsApi below, so cache reads are
// observable through patientsApi.list call counts. Render + data only — the
// write flows (insurer form, claim submit) are covered by their own modals.

const { insurersApi, insuranceClaimsApi, patientsApi, toast, confirmFn } = vi.hoisted(() => ({
  insurersApi: { list: vi.fn(), remove: vi.fn(), setActive: vi.fn() },
  insuranceClaimsApi: { list: vi.fn(), create: vi.fn(), setStatus: vi.fn(), remove: vi.fn() },
  patientsApi: { list: vi.fn(), get: vi.fn(), treatmentPlans: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  confirmFn: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('../../../api/resources.js', () => ({ insurersApi, insuranceClaimsApi, patientsApi }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'آزمون' } }),
}));

vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => confirmFn }));

const INSURERS = [
  {
    id: 1,
    name: 'بیمه پایهٔ آزمایشی',
    type: 'basic',
    active: true,
    color: '#1b7f9e',
    icon: 'shield',
    coveragePercent: 70,
    annualCeiling: 50000000,
    ceilingUsedPercent: 25,
    patients: 12,
    pendingClaimsCount: 2,
    pending: 1500000,
    yearCoverage: 20000000,
  },
  {
    id: 2,
    name: 'بیمه تکمیلی آزمایشی',
    type: 'supplementary',
    active: false,
    color: '#7a5cbf',
    icon: 'health_and_safety',
    coveragePercent: 90,
    annualCeiling: 0,
    ceilingUsedPercent: 0,
    patients: 4,
    pendingClaimsCount: 0,
    pending: 0,
    yearCoverage: 8000000,
  },
];

const CLAIMS = [
  {
    id: 5,
    patientName: 'بیمار آزمایشی',
    // Distinct from the card name so the two never collide in text queries.
    insurerName: 'بیمه‌گر آزمایشی',
    treatmentName: 'عصب‌کشی',
    amount: 4500000,
    submittedDate: '1405/07/23',
    status: 'pending',
  },
];

// The roster the shared cache serves — one insured patient plus one «آزاد»
// patient the claim picker must filter out (ClaimFormModal shows insured only).
const PATIENTS = [
  { id: 7, name: 'بیمار آزمایشی', code: '1207', insurance: 'بیمه پایهٔ آزمایشی' },
  { id: 9, name: 'بیمار آزاد', code: '1309', insurance: 'آزاد / بدون بیمه' },
];

// M17: no provider → the GENERAL default, what production shows a general
// clinic. The claim-form tests pin the dental profile through the raw
// provider: a claim is a claim for a treatment plan, a dental surface.
const renderScreen = (profile = null) =>
  render(
    <MemoryRouter>
      {profile ? withProfile(profile, <InsuranceScreen />) : <InsuranceScreen />}
    </MemoryRouter>
  );

beforeEach(() => {
  insurersApi.list.mockResolvedValue(INSURERS);
  insuranceClaimsApi.list.mockResolvedValue(CLAIMS);
  patientsApi.list.mockResolvedValue(PATIENTS);
  patientsApi.get.mockResolvedValue(PATIENTS[0]);
  patientsApi.treatmentPlans.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('InsuranceScreen — shared patient roster (RULES.md #6)', () => {
  it('renders screen-local insurers/claims and reads the roster through the shared resource', async () => {
    renderScreen();

    expect(await screen.findByText('بیمه پایهٔ آزمایشی')).toBeTruthy();
    expect(screen.getByText('بیمه تکمیلی آزمایشی')).toBeTruthy();
    expect(screen.getByText('بیمار آزمایشی', { exact: false })).toBeTruthy(); // claims table row

    // The roster arrived via patientResource, once — not a per-screen fetch loop.
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledTimes(1));
  });

  it('feeds the claim-form picker from the cached roster (insured patients only)', async () => {
    patientResource.invalidate();
    renderScreen(DENTAL_PROFILE);

    fireEvent.click(await screen.findByText('ثبت مطالبه'));
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledTimes(1));

    const modal = await screen.findByText('ثبت مطالبه بیمه');
    expect(modal).toBeTruthy();
    expect(await screen.findByText('بیمار آزمایشی — بیمه پایهٔ آزمایشی')).toBeTruthy();
    // The «آزاد / بدون بیمه» patient never reaches the insured picker.
    expect(screen.queryByText(/بیمار آزاد/)).toBeNull();
  });

  it('does not crash while the roster is still undefined (pending fetch)', async () => {
    // Drop any cache warmed by the earlier tests so the pending promise below
    // really is the read this mount waits on.
    patientResource.invalidate();
    patientsApi.list.mockReturnValue(new Promise(() => {}));
    renderScreen(DENTAL_PROFILE);

    // Screen-local data renders; the picker-bearing modal opens with an empty
    // roster and no crash — the undefined-data guard (`|| []`).
    expect(await screen.findByText('بیمه پایهٔ آزمایشی')).toBeTruthy();
    fireEvent.click(screen.getByText('ثبت مطالبه'));
    expect(await screen.findByText('ثبت مطالبه بیمه')).toBeTruthy();
    expect(screen.queryByText(/بیمار آزمایشی — بیمه/)).toBeNull();
  });
});

// M17 — a GENERAL clinic (the default): creating a claim needs a treatment
// plan, so it is a dental surface. The ledger of EXISTING claims stays reachable.
describe('InsuranceScreen — clinic profile (M17)', () => {
  it('a general clinic with existing claims still sees the ledger — and no way to add one', async () => {
    renderScreen();

    expect(await screen.findByText('مطالبات بیمه')).toBeTruthy();
    expect(screen.getByText('بیمار آزمایشی', { exact: false })).toBeTruthy();
    expect(screen.queryByText('ثبت مطالبه')).toBeNull();
  });

  it('a general clinic with no claims never sees a section it cannot add to', async () => {
    insuranceClaimsApi.list.mockResolvedValue([]);
    renderScreen();

    expect(await screen.findByText('بیمه پایهٔ آزمایشی')).toBeTruthy();
    expect(screen.queryByText('مطالبات بیمه')).toBeNull();
    expect(screen.queryByText('ثبت مطالبه')).toBeNull();
  });

  it('a dental clinic has the claim action back', async () => {
    insuranceClaimsApi.list.mockResolvedValue([]);
    renderScreen(DENTAL_PROFILE);

    expect(await screen.findByText('ثبت مطالبه')).toBeTruthy();
  });
});
