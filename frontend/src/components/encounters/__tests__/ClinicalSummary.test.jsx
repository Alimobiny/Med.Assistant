import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ClinicalSummary from '../ClinicalSummary.jsx';

// «خلاصهٔ شرح‌حال بیمار» — the read-only digest shown in the visit flow.
// The tri-state rule is the core contract: recorded positives, EXPLICIT
// negatives («ثبت صریح»), and not-recorded must never blend.

const { medicalHistoryApi } = vi.hoisted(() => ({ medicalHistoryApi: { get: vi.fn() } }));

vi.mock('../../../api/resources.js', () => ({ medicalHistoryApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => ({ showError: vi.fn() }) }));

const HISTORY = {
  schemaVersion: 1,
  data: {
    allergies: { status: 'has', entries: [{ allergen: 'پنی‌سیلین', category: 'drug', reaction: 'urticaria', severity: 'moderate', note: '' }] },
    medications: { status: 'yes', entries: [{ name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار', kind: 'prescription' }] },
    pastMedical: { items: ['diabetes'], noneKnown: false, unclear: false },
    womensHealth: { pregnancyStatus: 'pregnant', lmpApprox: '۲ هفته پیش' },
    historyMeta: { source: 'patient', reliability: 'reliable' },
  },
  updatedAt: { at: '2026-10-16 10:00:00', date: '1405/07/24', time: '10:00' },
};

const renderIt = (props = {}) => render(<ClinicalSummary patientId={7} {...props} />);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('ClinicalSummary', () => {
  it('shows the recorded positives with readable labels and the source/update stamp', async () => {
    medicalHistoryApi.get.mockResolvedValue(HISTORY);
    renderIt();
    fireEvent.click(await screen.findByText(/خلاصهٔ شرح‌حال بیمار/));
    expect(await screen.findByText(/پنی‌سیلین/)).toBeTruthy();
    expect(screen.getByText(/کهیر/)).toBeTruthy();
    expect(screen.getByText(/متفورمین/)).toBeTruthy();
    expect(screen.getByText('دیابت')).toBeTruthy();
    expect(screen.getAllByText(/باردار/).length).toBeGreaterThanOrEqual(1);
    await screen.findByText(/1405\/07\/24/);
    expect(document.body.textContent).toContain('1405/07/24 - 10:00');
    expect(document.body.textContent).toContain('منبع: خود بیمار');
    expect(document.body.textContent).toContain('اعتبار: قابل اعتماد');
    // Read-only is stated in the header.
    expect(screen.getByText(/فقط‌خواندنی/)).toBeTruthy();
  });

  it('separates EXPLICIT negatives from not-recorded sections', async () => {
    medicalHistoryApi.get.mockResolvedValue({
      data: {
        allergies: { status: 'none', entries: [] },
        medications: { status: '', entries: [] },
        pastMedical: { items: [], noneKnown: true, unclear: false },
      },
      updatedAt: null,
    });
    renderIt();
    fireEvent.click(await screen.findByText(/خلاصهٔ شرح‌حال بیمار/));
    expect(await screen.findByText('بدون آلرژی شناخته‌شده (ثبت صریح)')).toBeTruthy();
    expect(screen.getByText('هیچ‌کدام شناخته‌شده نیست (ثبت صریح)')).toBeTruthy();
    expect(screen.getByText('ثبت نشده')).toBeTruthy(); // medications — NOT a negative
    // No update stamp → the limitation is stated, not hidden.
    expect(screen.getByText(/زمان آخرین به‌روزرسانی شرح حال در دسترس نیست/)).toBeTruthy();
  });

  it('states clearly when no structured history exists at all', async () => {
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderIt();
    expect(await screen.findByText(/شرح حال ساختاریافته‌ای برای این بیمار ثبت نشده است/)).toBeTruthy();
    expect(screen.getByText(/پاسخ ثبت‌نشده به معنای پاسخ منفی نیست/)).toBeTruthy();
  });

  it('shows a clear error state when loading fails — no silent success', async () => {
    medicalHistoryApi.get.mockRejectedValue(new Error('ارتباط با سرور برقرار نشد.'));
    renderIt();
    expect(await screen.findByText(/بارگذاری نشد/)).toBeTruthy();
    expect(screen.getByText(/ارتباط با سرور برقرار نشد/)).toBeTruthy();
  });

  it('stays collapsed by default and expands gradually', async () => {
    medicalHistoryApi.get.mockResolvedValue(HISTORY);
    renderIt();
    await screen.findByText(/خلاصهٔ شرح‌حال بیمار/);
    expect(screen.queryByText('دیابت')).toBeNull(); // collapsed → not cluttering the form
    fireEvent.click(screen.getByText(/خلاصهٔ شرح‌حال بیمار/));
    await waitFor(() => expect(screen.getByText('دیابت')).toBeTruthy());
  });
});
