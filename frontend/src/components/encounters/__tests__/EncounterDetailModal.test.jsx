import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EncounterDetailModal from '../EncounterDetailModal.jsx';

// نمای فقط‌خواندنی یک ویزیت ذخیره‌شده — قرارداد تحت تست (P1-1): جزئیات
// ویزیت گذشته باید «علائم حیاتی خودِ همان ویزیت» را نشان دهد؛ چیپ‌های
// خنثای ClinicalSummary وقتی شیء vitals داده شود رندر می‌شوند. لایهٔ API
// ساختگی است؛ شکل پاسخ GET /api/encounters/:id (serializeFull) بازسازی شده.

const { labFollowupApi, medicalHistoryApi } = vi.hoisted(() => ({
  labFollowupApi: { listRequests: vi.fn(), listResults: vi.fn() },
  medicalHistoryApi: { get: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({
  labFollowupApi,
  medicalHistoryApi,
  encountersApi: {},
}));

const ENCOUNTER = {
  id: 12,
  patientId: 7,
  patientName: 'بیمار ویزیت آزمایشی',
  date: '2026-10-16',
  dateDisplay: '1405/07/24',
  time: '10:00',
  chiefComplaint: 'درد قفسهٔ سینه (ساختگی)',
  clinicalNote: 'از دیروز.',
  examFindings: 'معاینهٔ طبیعی.',
  assessment: 'ارزیابی ساختگی',
  plan: 'برنامهٔ ساختگی',
  followUp: '',
  status: 'completed',
  doctorName: null,
  appointmentId: null,
  createdAt: { date: '1405/07/24', time: '10:00' },
  updatedAt: { date: '1405/07/24', time: '10:00' },
  vitals: { bpSys: 150, bpDia: 95, hr: 88, note: 'در حالت استراحت' },
};

const renderModal = (encounter = ENCOUNTER) =>
  render(
    <MemoryRouter>
      <EncounterDetailModal encounter={encounter} canEdit onClose={vi.fn()} />
    </MemoryRouter>
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EncounterDetailModal — vitals of THIS visit', () => {
  it('shows the visit\'s own recorded vitals as neutral chips (BP 150/95)', async () => {
    labFollowupApi.listRequests.mockResolvedValue([]);
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderModal();

    // The chips belong to the visit and render even before/without the history.
    expect(await screen.findByText('فشار خون: 150/95 mmHg')).toBeTruthy();
    expect(screen.getByText('نبض: 88 ضربان در دقیقه')).toBeTruthy();
    expect(screen.getByText('یادداشت: در حالت استراحت')).toBeTruthy();
    // The history digest still loads for the same patient.
    expect(medicalHistoryApi.get).toHaveBeenCalledWith(7);
  });

  it('shows no vitals chips when the visit recorded none', async () => {
    labFollowupApi.listRequests.mockResolvedValue([]);
    medicalHistoryApi.get.mockResolvedValue({ data: null });
    renderModal({ ...ENCOUNTER, vitals: null });

    await screen.findByText(/شرح حال ساختاریافته‌ای برای این بیمار ثبت نشده است/);
    expect(screen.queryByText(/فشار خون:/)).toBeNull();
    expect(screen.queryByText(/نبض:/)).toBeNull();
  });
});
