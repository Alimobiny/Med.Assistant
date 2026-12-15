import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import VisitsTab from '../VisitsTab.jsx';
import { resetAssistantStatus } from '../../../assistant/useAssistantStatus.js';

// «ویزیت‌ها و پیگیری‌ها» — the connected visit flow in the patient record:
// start a visit bound to THIS patient, see the timeline, open details with the
// order/reminder actions, and see this patient's open follow-ups.

const { encountersApi, labFollowupApi, followupPlansApi, assistantApi, toast } = vi.hoisted(() => ({
  encountersApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() },
  labFollowupApi: { listTasks: vi.fn(), listRequests: vi.fn(), listResults: vi.fn(), createRequest: vi.fn(), createTask: vi.fn() },
  // «برنامه‌های چکاپ دوره‌ای» — the section fetches lazily on first expand;
  // an empty list keeps the collapsed header inert in these tests.
  followupPlansApi: { list: vi.fn(() => Promise.resolve({ plans: [] })), create: vi.fn(), update: vi.fn(), run: vi.fn() },
  assistantApi: { status: vi.fn(), hpDraft: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../../api/resources.js', () => ({
  encountersApi,
  labFollowupApi,
  followupPlansApi,
  assistantApi,
  medicalHistoryApi: { get: vi.fn(() => Promise.resolve({ data: null })) },
}));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENT = { id: 7, name: 'بیمار ویزیت آزمایشی', code: '1207', sex: 'مرد' };
const ENC = { id: 12, patientId: 7, patientName: 'بیمار ویزیت آزمایشی', date: '2026-10-16', dateDisplay: '1405/07/24', time: '10:00', chiefComplaint: 'درد قفسهٔ سینه (ساختگی)', status: 'draft' };
const ENC_FULL = {
  ...ENC,
  clinicalNote: 'از دیروز.', examFindings: 'معاینهٔ طبیعی.', assessment: 'ارزیابی ساختگی', plan: 'برنامهٔ ساختگی', followUp: '',
  doctorId: null, doctorName: null, appointmentId: null,
  createdAt: { date: '1405/07/24', time: '10:00' }, updatedAt: { date: '1405/07/24', time: '10:00' },
};
const TASK = { id: 3, patientId: 7, encounterId: 12, title: 'تماس برای نتیجه', dueDate: '2026-10-20', dueDateDisplay: '1405/07/28', overdue: false, priority: 'important', status: 'open' };
const REQ = { id: 2, patientId: 7, encounterId: 12, title: 'نوار قلب (ساختگی)', category: 'imaging', status: 'ordered', expectedDate: null };

function stubAll() {
  encountersApi.list.mockResolvedValue([ENC]);
  labFollowupApi.listTasks.mockResolvedValue([TASK]);
  labFollowupApi.listRequests.mockResolvedValue([REQ]);
  labFollowupApi.listResults.mockResolvedValue([
    { id: 9, requestId: REQ.id, patientId: 7, patientName: 'بیمار ویزیت آزمایشی', valueText: 'WBC 14.2 (ساختگی)', isAbnormal: true, source: 'external', receivedAt: { date: '1405/07/24', time: '12:00' }, reviewedAt: null, reviewAction: null },
  ]);
}

const renderTab = (props = {}) =>
  render(
    <MemoryRouter>
      <VisitsTab patient={PATIENT} canEdit onGoHistory={vi.fn()} {...props} />
    </MemoryRouter>
  );

// P1-2 — the assistant draft flow inside the tab: open the modal, generate,
// proceed. The output carries extra/flags so the review card has content.
const DOC_TEXT = 'بیمار ۶۲ ساله با سابقهٔ دیابت نوع ۲ و فشار خون، با شکایت درد اپی‌گاستر و تهوع از سه روز پیش مراجعه کرده است.';
const HP_OUT = {
  draft: {
    chiefComplaint: 'درد اپی‌گاستر از سه روز پیش',
    clinicalNote: 'سابقهٔ دیابت.',
    examFindings: '',
    assessment: 'گاستریت احتمالی',
    plan: 'پانتوپرازول',
    followUp: 'بازبینی یک‌هفته',
  },
  flags: ['دوز یکی از داروها در سند ناخوانا بود.'],
  extra: {
    medications: ['پانتوپرازول 40 میلی‌گرم روزانه'],
    allergies: ['پنی‌سیلین'],
    pastMedicalHistory: ['دیابت نوع ۲'],
    familyHistory: 'پدر: سکتهٔ قلبی',
    socialHistory: 'سیگار نمی‌کشد',
    sourceGaps: ['دلیل مراجعه در سند ذکر نشده بود'],
  },
  redaction: { nationalCode: 0, phone: 0, name: 0 },
};

async function runHpDraftFlow() {
  resetAssistantStatus();
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  fireEvent.click(screen.getByText('دستیار: شرح‌حال از سند'));
  await screen.findByText(/دستیار فعال است/);
  assistantApi.hpDraft.mockResolvedValue(HP_OUT);
  fireEvent.change(screen.getByPlaceholderText(/خلاصه‌بالینی/), { target: { value: DOC_TEXT } });
  fireEvent.click(screen.getByText('ساخت پیش‌نویس شرح‌حال'));
  fireEvent.click(await screen.findByText(/ادامه در فرم ویزیت/));
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('VisitsTab', () => {
  it('shows the visit timeline, open follow-ups and recent requests of THIS patient', async () => {
    stubAll();
    renderTab();
    expect(await screen.findByText('درد قفسهٔ سینه (ساختگی)')).toBeTruthy();
    expect(screen.getByText(/1405\/07\/24/)).toBeTruthy();
    expect(screen.getByText('تماس برای نتیجه')).toBeTruthy();
    expect(screen.getByText('نوار قلب (ساختگی)')).toBeTruthy();
    expect(encountersApi.list).toHaveBeenCalledWith({ patientId: 7 });
    expect(labFollowupApi.listTasks).toHaveBeenCalledWith({ patientId: 7, state: 'open' });
  });

  it('shows recorded results under their request with the reviewed/unreviewed distinction', async () => {
    stubAll();
    renderTab();
    expect(await screen.findByText('نوار قلب (ساختگی)')).toBeTruthy();
    expect(screen.getByText('WBC 14.2 (ساختگی)')).toBeTruthy();
    expect(screen.getByText('غیرطبیعی')).toBeTruthy();
    expect(screen.getByText('بررسی‌نشده')).toBeTruthy();
    // Result bodies are edit-level: view-only roles do not even fetch them.
    expect(labFollowupApi.listResults).toHaveBeenCalledWith({ patientId: 7 });
  });

  it('shows explicit empty states when nothing exists', async () => {
    encountersApi.list.mockResolvedValue([]);
    labFollowupApi.listTasks.mockResolvedValue([]);
    labFollowupApi.listRequests.mockResolvedValue([]);
    renderTab();
    expect(await screen.findByText(/هنوز ویزیتی برای این بیمار ثبت نشده است/)).toBeTruthy();
    expect(screen.getByText(/پیگیری بازی برای این بیمار نیست/)).toBeTruthy();
    expect(screen.getByText(/درخواستی ثبت نشده است/)).toBeTruthy();
  });

  it('starts a visit pre-bound to this patient (no patient selector)', async () => {
    stubAll();
    encountersApi.create.mockResolvedValue(ENC_FULL);
    renderTab();

    fireEvent.click(await screen.findByText('شروع ویزیت جدید'));
    await screen.findByText('ثبت ویزیت جدید');
    // The patient is fixed — shown read-only, no select dropdown.
    expect(screen.getByDisplayValue('بیمار ویزیت آزمایشی — 1207')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('مثلاً: سردرد و تب از دو روز پیش'), { target: { value: 'شکایت ساختگی' } });
    fireEvent.change(screen.getByPlaceholderText(/یافته‌های معاینهٔ فعلی/), { target: { value: 'معاینهٔ ساختگی' } });
    fireEvent.click(screen.getByText('ثبت ویزیت'));
    await waitFor(() =>
      expect(encountersApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: '7', chiefComplaint: 'شکایت ساختگی', examFindings: 'معاینهٔ ساختگی' })
      )
    );
    expect(toast.showToast).toHaveBeenCalledWith('ویزیت ذخیره شد.', 'success');
  });

  it('opens a saved visit and creates a linked order and reminder from it', async () => {
    stubAll();
    encountersApi.get.mockResolvedValue(ENC_FULL);
    labFollowupApi.createRequest.mockResolvedValue({});
    renderTab();

    fireEvent.click(await screen.findByText('درد قفسهٔ سینه (ساختگی)'));
    expect(await screen.findByText('ارزیابی ساختگی')).toBeTruthy();

    // Order bound to patient+visit.
    fireEvent.click(screen.getByText('درخواست آزمایش/اقدام'));
    await screen.findByText(/به معنای انجام آزمایش یا دریافت نتیجه نیست/);
    fireEvent.change(screen.getByPlaceholderText('مثلاً: CBC و CRP'), { target: { value: 'آزمایش ساختگی' } });
    fireEvent.click(screen.getByText('ثبت درخواست'));
    await waitFor(() =>
      expect(labFollowupApi.createRequest).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 7, encounterId: 12, title: 'آزمایش ساختگی' })
      )
    );

    // Reminder bound to patient+visit.
    fireEvent.click(await screen.findByText('درد قفسهٔ سینه (ساختگی)'));
    fireEvent.click(await screen.findByText('یادآوری پیگیری'));
    await screen.findByText(/اعلان بیرونی\/پیامک وجود ندارد/);
    fireEvent.change(screen.getByPlaceholderText(/تماس برای نتیجهٔ آزمایش/), { target: { value: 'یادآوری ساختگی' } });
    const combos = screen.getAllByRole('combobox');
    const y = combos.find((el) => el.options?.[0]?.textContent === 'سال');
    const m = combos.find((el) => el.options?.[0]?.textContent === 'ماه');
    const d = combos.find((el) => el.options?.[0]?.textContent === 'روز');
    fireEvent.change(y, { target: { value: y.options[1].value } });
    fireEvent.change(m, { target: { value: m.options[1].value } });
    fireEvent.change(d, { target: { value: d.options[1].value } });
    fireEvent.click(screen.getByText('ایجاد یادآوری'));
    await waitFor(() =>
      expect(labFollowupApi.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 7, encounterId: 12, title: 'یادآوری ساختگی' })
      )
    );
  });

  // P1-3: a failed fetch must settle its list — never the eternal loading text.
  it('settles lists on fetch failure instead of staying «در حال بارگذاری…» forever', async () => {
    encountersApi.list.mockRejectedValue(new Error('خطای شبکه'));
    labFollowupApi.listTasks.mockRejectedValue(new Error('خطای شبکه'));
    labFollowupApi.listRequests.mockRejectedValue(new Error('خطای شبکه'));
    labFollowupApi.listResults.mockRejectedValue(new Error('خطای شبکه'));
    renderTab();

    // Each column falls back to its explicit empty state…
    expect(await screen.findByText(/هنوز ویزیتی برای این بیمار ثبت نشده است/)).toBeTruthy();
    expect(screen.getByText(/پیگیری بازی برای این بیمار نیست/)).toBeTruthy();
    expect(screen.getByText(/درخواستی ثبت نشده است/)).toBeTruthy();
    // …nothing keeps claiming to load…
    expect(screen.queryByText('در حال بارگذاری…')).toBeNull();
    // …and the failure is reported, not swallowed.
    expect(toast.showError).toHaveBeenCalled();
  });

  // P1-2: after «ادامه در فرم ویزیت» the draft's extras stay reviewable.
  it('keeps a dismissible «از سند استخراج شد» review card after proceeding — copy-only', async () => {
    stubAll();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderTab();
    await runHpDraftFlow();

    // The visit form still opens pre-filled (the six-key handoff is intact)…
    expect(await screen.findByText('ثبت ویزیت جدید')).toBeTruthy();
    // …and the review card lists every extra section with its copy button.
    expect(await screen.findByText('از سند استخراج شد — برای مرور شما')).toBeTruthy();
    expect(screen.getByText('دوز یکی از داروها در سند ناخوانا بود.')).toBeTruthy(); // flags ride along
    const medSec = screen.getByText('پانتوپرازول 40 میلی‌گرم روزانه').closest('.dc-visits-review-sec');
    expect(within(medSec).getByText('داروها')).toBeTruthy();
    expect(screen.getByText('پنی‌سیلین')).toBeTruthy();
    expect(screen.getByText('دیابت نوع ۲')).toBeTruthy();
    expect(screen.getByText('سابقهٔ خانوادگی: پدر: سکتهٔ قلبی')).toBeTruthy();
    expect(screen.getByText('موارد غایب')).toBeTruthy();

    // Copy uses the clipboard with the section's plain text…
    fireEvent.click(within(medSec).getByText('کپی'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('پانتوپرازول 40 میلی‌گرم روزانه'));
    expect(await within(medSec).findByText('کپی شد')).toBeTruthy();
    // …and nothing was auto-written anywhere (no API write call at all).
    expect(encountersApi.create).not.toHaveBeenCalled();
  });

  it('dismissing the review card is permanent for that exact draft', async () => {
    stubAll();
    renderTab();
    await runHpDraftFlow();
    expect(await screen.findByText('از سند استخراج شد — برای مرور شما')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('بستن کارت مرور'));
    expect(screen.queryByText('از سند استخراج شد — برای مرور شما')).toBeNull();

    // Re-running the SAME draft must not resurrect its card…
    await runHpDraftFlow();
    await screen.findByText('ثبت ویزیت جدید');
    expect(screen.queryByText('از سند استخراج شد — برای مرور شما')).toBeNull();
  });
});
