import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import LabReviewModal from '../LabReviewModal.jsx';
import { resetAssistantStatus } from '../../assistant/useAssistantStatus.js';

// «دستیار: تحلیل روند آزمایش‌ها» — همان قرارداد بقیهٔ قابلیت‌های دستیار:
// خواندن روند عددی آزمایش‌های همین بیمار (با حذف هویت سمت سرور) و برگرداندن
// خلاصه/موارد قابل توجه/پیشنهادها/جای‌خالی‌ها — فقط «پیشنهاد است، تصمیم با
// پزشک». هوک واقعی وضعیت با assistantApi ساختگی.

const { assistantApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), labReview: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENT = { id: 9, name: 'بیمار آزمون' };

const REVIEW = {
  summary: 'قند ناشتا روندی صعودی دارد.',
  findings: [
    { item: 'سه اندازهٔ متوالی بالای محدودهٔ مرجع', severity: 'high', why: '۱۳۱ و ۱۱۸ در دو هفتهٔ آخر.' },
    { item: 'فاصلهٔ اندازه‌گیری‌ها طولانی است', severity: 'medium', why: 'آخرین FBS پیش از آن ۴۰ روز فاصله دارد.' },
  ],
  suggestions: ['شروع درمان دارویی طبق پروتکل دیابت بررسی شود.', 'HbA1c سه‌ماهه درخواست شود.'],
  missing: ['HbA1c اخیر ثبت نشده است.'],
  redaction: { nationalCode: 1, phone: 0, name: 0 },
};

const renderModal = (props = {}) => render(<LabReviewModal patient={PATIENT} onClose={vi.fn()} {...props} />);

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockReset();
  assistantApi.labReview.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LabReviewModal', () => {
  it('runs the review for THIS patient and renders summary, findings, suggestions and gaps', async () => {
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    assistantApi.labReview.mockResolvedValue(REVIEW);
    renderModal();
    await screen.findByText(/دستیار فعال است/);

    fireEvent.click(screen.getByText('تحلیل روند آزمایش‌ها'));
    await waitFor(() => expect(assistantApi.labReview).toHaveBeenCalledTimes(1));
    expect(assistantApi.labReview).toHaveBeenCalledWith(9);

    // All four sections of the contract are on screen for physician review.
    expect(await screen.findByText('قند ناشتا روندی صعودی دارد.')).toBeTruthy();
    expect(screen.getByText('سه اندازهٔ متوالی بالای محدودهٔ مرجع')).toBeTruthy();
    expect(screen.getByText('۱۳۱ و ۱۱۸ در دو هفتهٔ آخر.')).toBeTruthy();
    expect(screen.getByText('شروع درمان دارویی طبق پروتکل دیابت بررسی شود.')).toBeTruthy();
    expect(screen.getByText(/داده‌های جای‌خالی/)).toBeTruthy();
    expect(screen.getByText('HbA1c اخیر ثبت نشده است.')).toBeTruthy();

    // Severity badges mark the findings, and identity was stripped first.
    expect(screen.getByText('مهم').className).toContain('dc-badge--danger');
    expect(screen.getByText('متوسط').className).toContain('dc-badge--warn');
    expect(screen.getByText(/1 شناسهٔ هویتی از داده‌ها حذف شد/)).toBeTruthy();
    // The non-negotiable disclaimer stays.
    expect(screen.getByText(/پیشنهاد است، تصمیم با پزشک/)).toBeTruthy();
    // A re-run is offered under an honest new label.
    expect(screen.getByText('تحلیل دوباره')).toBeTruthy();
  });

  it('unconfigured assistant → the analysis action stays disabled', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    renderModal();
    await screen.findByText(/دستیار هوشمند فعال نیست/);
    expect(screen.getByText('تحلیل روند آزمایش‌ها').disabled).toBe(true);
    expect(assistantApi.labReview).not.toHaveBeenCalled();
  });

  it('an empty review is reported honestly as nothing noteworthy', async () => {
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    assistantApi.labReview.mockResolvedValue({ summary: '', findings: [], suggestions: [], missing: [] });
    renderModal();
    await screen.findByText(/دستیار فعال است/);

    fireEvent.click(screen.getByText('تحلیل روند آزمایش‌ها'));
    expect(await screen.findByText(/دستیار مورد قابل‌گزارشی در روند آزمایش‌های این بیمار نیافت/)).toBeTruthy();
  });
});
