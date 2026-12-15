import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PaymentFormModal from '../PaymentFormModal.jsx';
import { DENTAL_PROFILE, withProfile } from '../../../test/clinicProfileTesting.jsx';
import { patientResource } from '../../../api/patientResource.js';
import { doctorResource } from '../../../api/staffResource.js';
import { fmtMoney } from '../../../utils/format.js';
import { PAYMENT_METHODS } from '../../../utils/constants.js';

// RULES.md #6 migration slice: the payment form's patient/doctor pickers now
// read the shared query-cache resources (patientResource / doctorResource)
// instead of fetching per modal open, while the per-patient treatment plans
// stay a direct patientsApi.treatmentPlans call (same exception as the `q`
// search in patientResource.js — its result is per-query, not a shared
// roster). The resource modules themselves run REAL (createResource/
// useResource) against the mocked fetchers below, so the shared cache is
// observable through fetcher call counts. The module-level caches live for
// the whole file; the data constants are stable and the cache test
// invalidates first to observe a cold → warm cycle.

const { transactionsApi, patientsApi, staffApi, toast } = vi.hoisted(() => ({
  transactionsApi: { create: vi.fn(), update: vi.fn() },
  patientsApi: { list: vi.fn(), treatmentPlans: vi.fn() },
  staffApi: { doctors: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ transactionsApi, patientsApi, staffApi }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENTS = [
  { id: 7, name: 'بیمار آزمایشی', code: '1207' },
  { id: 9, name: 'بیمار دوم', code: '1309' },
];
const DOCTORS = [{ id: 3, name: 'دکتر احمدی', role: 'دندانپزشک' }];
const PLANS = [{ id: 51, treatment: 'عصب‌کشی', patientOwed: 4500000 }];
const PLAN_OPTION = `عصب‌کشی — بر عهده بیمار: ${fmtMoney(4500000)}`;

const TXN = {
  id: 12,
  patientId: 7,
  treatmentPlanId: 51,
  doctorId: 3,
  type: 'in',
  amount: 4500000,
  method: 'نقدی',
  description: 'پیش‌پرداخت',
};

// M17: treatment plans are a DENTAL-clinic surface. The default render is
// what production shows a general clinic (no provider → the GENERAL default);
// the plan tests pin the dental profile through the raw provider.
const renderModal = (props = {}, { dental = false } = {}) => {
  const spies = { onClose: vi.fn(), onSaved: vi.fn() };
  const modal = <PaymentFormModal {...spies} {...props} />;
  const view = render(
    <MemoryRouter>
      {dental ? withProfile(DENTAL_PROFILE, modal) : modal}
    </MemoryRouter>
  );
  return { ...view, ...spies };
};

// The form's comboboxes have no linked labels — identify each by an option
// text only that select carries (same trick as the encounter form test). The
// waiter asserts, so waitFor retries until the option actually renders.
const comboWithOption = (text) => () =>
  screen.getAllByRole('combobox').find((el) => [...el.options].some((o) => o.textContent === text));

const waitForCombo = async (text) => {
  let found;
  await waitFor(() => {
    found = comboWithOption(text)();
    expect(found).toBeTruthy();
  });
  return found;
};

// FormField wraps the control in .dc-field next to its <label> text.
const fieldInput = (labelStart) => {
  const label = [...document.querySelectorAll('.dc-field label')].find((l) =>
    l.textContent.startsWith(labelStart)
  );
  return label.parentElement.querySelector('input, select, textarea');
};

beforeEach(() => {
  patientsApi.list.mockResolvedValue(PATIENTS);
  staffApi.doctors.mockResolvedValue(DOCTORS);
  patientsApi.treatmentPlans.mockResolvedValue([]);
  transactionsApi.create.mockResolvedValue({});
  transactionsApi.update.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PaymentFormModal — shared-cache pickers (RULES.md #6)', () => {
  it('renders the patient and doctor pickers from the shared resources', async () => {
    renderModal();

    expect(await screen.findByText('بیمار آزمایشی — 1207')).toBeTruthy();
    expect(screen.getByText('بیمار دوم — 1309')).toBeTruthy();
    expect(screen.getByText('دکتر احمدی (دندانپزشک)')).toBeTruthy();
    // The rosters arrived through the resources, not a fetch-per-open bypass.
    expect(patientsApi.list).toHaveBeenCalled();
    expect(staffApi.doctors).toHaveBeenCalled();
  });

  it('first mount fetches; a second consumer reuses the shared cache without refetch', async () => {
    patientResource.invalidate();
    doctorResource.invalidate();

    const first = renderModal();
    await waitFor(() => expect(first.getByText('بیمار آزمایشی — 1207')).toBeTruthy());
    expect(patientsApi.list).toHaveBeenCalledTimes(1);
    expect(staffApi.doctors).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderModal();
    await waitFor(() => expect(second.getByText('بیمار آزمایشی — 1207')).toBeTruthy());
    // Still exactly one fetch of each roster — the second mount hit the cache.
    expect(patientsApi.list).toHaveBeenCalledTimes(1);
    expect(staffApi.doctors).toHaveBeenCalledTimes(1);
  });

  it('submits a new payment with the parsed payload (patient, plan, doctor, money)', async () => {
    patientsApi.treatmentPlans.mockImplementation((id) =>
      Promise.resolve(String(id) === '7' ? PLANS : [])
    );
    const { onSaved } = renderModal({}, { dental: true });

    const patientPicker = await waitForCombo('بیمار آزمایشی — 1207');
    fireEvent.change(patientPicker, { target: { value: '7' } });
    const planPicker = await waitForCombo(PLAN_OPTION);
    fireEvent.change(planPicker, { target: { value: '51' } });
    fireEvent.change(await waitForCombo('دکتر احمدی (دندانپزشک)'), { target: { value: '3' } });
    fireEvent.change(fieldInput('مبلغ'), { target: { value: '450000' } });
    fireEvent.change(fieldInput('شرح'), { target: { value: 'پیش‌پرداخت اولیه' } });
    fireEvent.click(screen.getByText('ثبت'));

    await waitFor(() => expect(transactionsApi.create).toHaveBeenCalledTimes(1));
    expect(transactionsApi.create.mock.calls[0][0]).toEqual({
      patientId: '7',
      treatmentPlanId: '51',
      doctorId: '3',
      type: 'in',
      amount: 450000,
      method: PAYMENT_METHODS[0],
      description: 'پیش‌پرداخت اولیه',
    });
    expect(transactionsApi.update).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('reloads treatment plans per patient (direct call) and resets the plan on patient switch', async () => {
    patientsApi.treatmentPlans.mockImplementation((id) =>
      Promise.resolve(String(id) === '7' ? PLANS : [])
    );
    renderModal({}, { dental: true });

    // No patient selected yet → no per-patient fetch on mount.
    expect(patientsApi.treatmentPlans).not.toHaveBeenCalled();

    const patientPicker = await waitForCombo('بیمار آزمایشی — 1207');
    fireEvent.change(patientPicker, { target: { value: '7' } });
    await waitFor(() => expect(patientsApi.treatmentPlans).toHaveBeenCalledWith('7'));
    const planPicker = await waitForCombo(PLAN_OPTION);
    expect(planPicker.value).toBe('');
    fireEvent.change(planPicker, { target: { value: '51' } });

    // Switching patients refetches the other patient's plans and clears the
    // saved selection (patient 9 has none → the field disappears).
    fireEvent.change(patientPicker, { target: { value: '9' } });
    await waitFor(() => expect(patientsApi.treatmentPlans).toHaveBeenCalledWith('9'));
    await waitFor(() => expect(comboWithOption(PLAN_OPTION)()).toBeUndefined());

    fireEvent.change(fieldInput('مبلغ'), { target: { value: '100000' } });
    fireEvent.click(screen.getByText('ثبت'));
    await waitFor(() => expect(transactionsApi.create).toHaveBeenCalledTimes(1));
    expect(transactionsApi.create.mock.calls[0][0]).toEqual(
      expect.objectContaining({ patientId: '9', treatmentPlanId: null })
    );
  });

  it('edit mode prefills from the txn and keeps the saved plan selected', async () => {
    patientsApi.treatmentPlans.mockResolvedValue(PLANS);
    const { onSaved } = renderModal({ txn: TXN }, { dental: true });

    expect(fieldInput('مبلغ').value).toBe(fmtMoney(4500000));
    expect(fieldInput('شرح').value).toBe('پیش‌پرداخت');
    const patientPicker = await waitForCombo('بیمار آزمایشی — 1207');
    expect(patientPicker.value).toBe('7');
    // plansLoadedFor guard: the saved plan is not clobbered on edit.
    const planPicker = await waitForCombo(PLAN_OPTION);
    expect(planPicker.value).toBe('51');

    fireEvent.click(screen.getByText('ذخیره'));
    await waitFor(() => expect(transactionsApi.update).toHaveBeenCalledTimes(1));
    expect(transactionsApi.update.mock.calls[0][0]).toBe(12);
    expect(transactionsApi.update.mock.calls[0][1]).toEqual({
      patientId: '7',
      treatmentPlanId: '51',
      doctorId: '3',
      type: 'in',
      amount: 4500000,
      method: 'نقدی',
      description: 'پیش‌پرداخت',
    });
    expect(transactionsApi.create).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('toasts a roster error to the consumer (showError) and does not cache it', async () => {
    patientResource.invalidate();
    patientsApi.list.mockRejectedValueOnce(new Error('خطای شبکه'));
    const { unmount } = renderModal();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showError.mock.calls[0][0].message).toBe('خطای شبکه');

    unmount();
    // Errors are not cached — the next mount retries the roster.
    renderModal();
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('بیمار آزمایشی — 1207')).toBeTruthy();
  });
});

// M17 — a GENERAL clinic (the default): the plan picker is a dental surface.
describe('PaymentFormModal — clinic profile (M17)', () => {
  it('in a general clinic there is no plan picker and no plan request, even for a patient with plans', async () => {
    patientsApi.treatmentPlans.mockResolvedValue(PLANS);
    renderModal();

    const patientPicker = await waitForCombo('بیمار آزمایشی — 1207');
    fireEvent.change(patientPicker, { target: { value: '7' } });
    // The effect that would fetch plans runs inside fireEvent's act() — the
    // assertion right below cannot race it.
    expect(patientsApi.treatmentPlans).not.toHaveBeenCalled();
    expect(comboWithOption(PLAN_OPTION)()).toBeUndefined();

    fireEvent.change(fieldInput('مبلغ'), { target: { value: '120000' } });
    fireEvent.click(screen.getByText('ثبت'));
    await waitFor(() => expect(transactionsApi.create).toHaveBeenCalledTimes(1));
    expect(transactionsApi.create.mock.calls[0][0].treatmentPlanId).toBeNull();
  });

  it('editing an older transaction keeps its saved plan link without offering the picker', async () => {
    const { onSaved } = renderModal({ txn: TXN });

    expect(await screen.findByText('بیمار آزمایشی — 1207')).toBeTruthy();
    expect(comboWithOption(PLAN_OPTION)()).toBeUndefined();
    fireEvent.change(fieldInput('شرح'), { target: { value: 'پیش‌پرداخت (اصلاح)' } });
    fireEvent.click(screen.getByText('ذخیره'));
    await waitFor(() => expect(transactionsApi.update).toHaveBeenCalledTimes(1));
    // The link is neither dropped nor changed — hidden is not deleted.
    expect(transactionsApi.update.mock.calls[0][1].treatmentPlanId).toBe('51');
    expect(patientsApi.treatmentPlans).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
