import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import MedicalHistoryTab from '../MedicalHistoryTab.jsx';

// «شرح حال پزشکی» — the checkbox-first structured history form. The API layer
// is mocked; the real endpoints are covered end-to-end by
// backend/test/medical-history.test.js.

const { medicalHistoryApi, toast } = vi.hoisted(() => ({
  medicalHistoryApi: { get: vi.fn(), save: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../../api/resources.js', () => ({ medicalHistoryApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const FEMALE_PATIENT = { id: 5, sex: 'زن', name: 'بیمار آزمایشی زن' };

const renderTab = (props = {}) =>
  render(<MedicalHistoryTab patient={FEMALE_PATIENT} canEdit {...props} />);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MedicalHistoryTab', () => {
  it('renders empty (nothing preselected) when no history is recorded', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderTab();
    expect(await screen.findByText(/هنوز موردی ثبت نشده/)).toBeTruthy();
    // No checkbox is pre-checked: the «هیچ‌کدام» state and every option start off.
    expect(document.querySelectorAll('.dc-mh-check.on')).toHaveLength(0);
  });

  it('shows a patient-not-asked ROS group as unset, never as negative', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderTab();
    fireEvent.click(await screen.findByText('مرور سیستم‌ها (ROS)'));
    expect(screen.getByText('عمومی')).toBeTruthy();
    expect(document.querySelectorAll('.dc-mh-choice--sm.on')).toHaveLength(0);
  });

  it('toggles a past-medical checkbox and enforces the «هیچ‌کدام» mutex', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderTab();

    fireEvent.click(await screen.findByText('سابقهٔ بیماری‌های قبلی/مزمن'));
    const hypertension = await screen.findByText('پرفشاری خون');
    const htzInput = hypertension.closest('label').querySelector('input');
    const noneInput = screen.getByText('هیچ‌کدام شناخته‌شده نیست').closest('label').querySelector('input');

    fireEvent.click(hypertension);
    expect(htzInput.checked).toBe(true);

    // Selecting «هیچ‌کدام» clears the selected item…
    fireEvent.click(screen.getByText('هیچ‌کدام شناخته‌شده نیست'));
    expect(htzInput.checked).toBe(false);
    expect(noneInput.checked).toBe(true);

    // …and selecting an item clears «هیچ‌کدام».
    fireEvent.click(hypertension);
    expect(htzInput.checked).toBe(true);
    expect(noneInput.checked).toBe(false);
  });

  it('hydrates a saved document and shows the live summary', async () => {
    medicalHistoryApi.get.mockResolvedValue({
      data: {
        chiefComplaint: { category: 'pain', otherDetail: '', symptoms: [], onset: '', course: '', severity: 6, location: '', aggravating: '', relieving: '', note: '' },
        pastMedical: { items: ['hypertension'], noneKnown: false, unclear: false, otherDetail: '' },
        surgical: { surgeries: 'no', entries: [], hospitalizations: 'no', hospNote: '', trauma: '', transfusion: '', vaccination: '', vaccinationNote: '' },
        medications: { status: 'yes', entries: [{ name: 'متفورمین', dose: '۵۰۰', frequency: '', kind: 'prescription' }], adherence: '', stoppedNote: '' },
        allergies: { status: 'has', entries: [{ allergen: 'پنی‌سیلین', category: 'drug', reaction: 'urticaria', severity: '', note: '' }] },
        family: { entries: [], noneKnown: false, unclear: false },
        social: { smoking: '', smokingDetail: '', alcohol: '', substances: '', substanceDetail: '', activity: '', diet: '', sleep: '', occupation: '' },
        ros: {},
        note: '',
      },
    });
    renderTab();

    expect(await screen.findByText(/1 مورد سابقهٔ بیماری/)).toBeTruthy();
    expect(screen.getByText(/1 دارو/)).toBeTruthy();
    expect(screen.getByText(/1 آلرژی/)).toBeTruthy();
    expect(screen.getByText(/شکایت: درد/)).toBeTruthy();
    // The medications section is collapsed by default — open it to see the row.
    fireEvent.click(screen.getByText('داروها و مکمل‌ها'));
    expect(await screen.findByDisplayValue('متفورمین')).toBeTruthy();
  });

  it('saves the structured document through the API and confirms', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    medicalHistoryApi.save.mockResolvedValue({ updatedAt: { at: 'x', date: '1405/07/23', time: '10:00' } });
    renderTab();

    // The first section is open by default — no toggle needed.
    fireEvent.click(await screen.findByText('تب/لرز'));
    fireEvent.click(screen.getByText('سابقهٔ بیماری‌های قبلی/مزمن'));
    fireEvent.click(screen.getByText('دیابت'));
    fireEvent.click(screen.getByText('ذخیرهٔ شرح حال'));

    await waitFor(() =>
      expect(medicalHistoryApi.save).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          chiefComplaint: expect.objectContaining({ category: 'fever_chills' }),
          pastMedical: expect.objectContaining({ items: ['diabetes'] }),
        })
      )
    );
    expect(toast.showToast).toHaveBeenCalledWith('شرح حال پزشکی ذخیره شد.', 'success');
  });

  it('blocks editing for a view-only user', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderTab({ canEdit: false });
    // The first section is open by default; its checkboxes must be disabled
    // and no save button may exist.
    const firstCheck = await screen.findByText('درد');
    expect(firstCheck.closest('.dc-mh-check').querySelector('input').disabled).toBe(true);
    expect(screen.queryByText('ذخیرهٔ شرح حال')).toBeNull();
  });

  it('shows the women’s-health block only for female patients (§9)', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    const { rerender } = render(<MedicalHistoryTab patient={{ id: 5, sex: 'مرد' }} canEdit />);
    await screen.findByText(/هنوز موردی ثبت نشده/);
    expect(screen.queryByText('سلامت زنان (بارداری)')).toBeNull();

    rerender(<MedicalHistoryTab patient={FEMALE_PATIENT} canEdit />);
    expect(screen.getByText('سلامت زنان (بارداری)')).toBeTruthy();
    fireEvent.click(screen.getByText('سلامت زنان (بارداری)'));
    expect(screen.getByText('وضعیت بارداری')).toBeTruthy();
    expect(screen.getByText('حساس')).toBeTruthy();
    // Nothing preselected — including pregnancy.
    expect(document.querySelectorAll('.dc-mh-choice.on')).toHaveLength(0);
  });

  it('records history source and reliability (§10) with section completion badges', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    medicalHistoryApi.save.mockResolvedValue({ updatedAt: { date: '1405/07/23', time: '12:00' } });
    renderTab();

    // Completion badge: untouched sections say «ثبت نشده» — never a negative.
    await screen.findByText(/هنوز موردی ثبت نشده/);
    expect(screen.getAllByText('ثبت نشده').length).toBeGreaterThanOrEqual(3);

    fireEvent.click(await screen.findByText('منبع و اعتبار شرح حال'));
    fireEvent.click(screen.getByText('خود بیمار'));
    fireEvent.click(screen.getByText('قابل اعتماد'));
    fireEvent.click(screen.getByText('ذخیرهٔ شرح حال'));

    await waitFor(() =>
      expect(medicalHistoryApi.save).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          historyMeta: { source: 'patient', reliability: 'reliable' },
          womensHealth: { pregnancyStatus: '', lmpApprox: '', note: '' },
        })
      )
    );
  });

  // P1-3: a failed load surfaces as an error state with a retry — the tab
  // must never sit on «در حال بارگذاری…» forever after an error.
  it('shows an error state with a retry button when loading fails — not eternal loading', async () => {
    medicalHistoryApi.get.mockRejectedValue(new Error('ارتباط با سرور برقرار نشد.'));
    renderTab();

    expect(await screen.findByText(/بارگذاری شرح حال پزشکی ناموفق بود/)).toBeTruthy();
    expect(screen.getByText(/ارتباط با سرور برقرار نشد/)).toBeTruthy();
    expect(screen.getByText('تلاش دوباره')).toBeTruthy();
    expect(screen.queryByText('در حال بارگذاری…')).toBeNull();
    expect(toast.showError).toHaveBeenCalled();

    // Retry recovers: the same load path re-runs and the empty form renders.
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    fireEvent.click(screen.getByText('تلاش دوباره'));
    expect(await screen.findByText(/هنوز موردی ثبت نشده/)).toBeTruthy();
  });
});
