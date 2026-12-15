import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import ChecklistGapsModal from '../ChecklistGapsModal.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';

// «یادآور از قلم‌افتاده» — پروندهٔ بیمار با چک‌لیست‌های انتخابی از کتابخانهٔ
// دانش خودِ پزشک مقایسه می‌شود و فقط «پیشنهاد برای مرور» برمی‌گردد؛ «دیدم/
// نادیده» حالتی صرفاً محلی است. هوک واقعی وضعیت + کتابخانهٔ دانش ساختگی.

const { assistantApi, knowledgeApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), checklistGaps: vi.fn() },
  knowledgeApi: { listItems: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi, knowledgeApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENT = { id: 7, name: 'بیمار آزمون' };
const KB = [
  { id: 4, title: 'پروتکل کنترل قند خون', type: 'checklist' },
  { id: 5, title: 'الگوریتم آنتی‌بیوتیک پروفیلاکسی', type: 'algorithm' },
];
const GAPS = [
  { item: 'HbA1c سه‌ماهه ثبت نشده', severity: 'high', why: 'قند ناشتای آخر بالای ۲۰۰ است.', evidence: 'پروتکل، بند ۳' },
  { item: 'ارزیابی عملکرد کلیه', severity: 'medium', why: 'متفورمین بدون کنترل Cr ادامه یافته.' },
  { item: 'معاینهٔ پا', severity: 'nonsense-severity' },
];

async function renderModal(props = {}) {
  const utils = render(<ChecklistGapsModal patient={PATIENT} onClose={vi.fn()} {...props} />);
  await screen.findByText(/دستیار فعال است/);
  return utils;
}

async function runCheck(gaps = GAPS) {
  assistantApi.checklistGaps.mockResolvedValue({ gaps, items: KB });
  // The first library item (id 4) is the one under test.
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  fireEvent.click(screen.getByText('بررسی پرونده با موارد انتخابی'));
  await waitFor(() => expect(assistantApi.checklistGaps).toHaveBeenCalled());
}

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  assistantApi.checklistGaps.mockReset();
  knowledgeApi.listItems.mockReset().mockResolvedValue({ items: KB });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ChecklistGapsModal', () => {
  it('loads the physician’s own knowledge library as selectable checklists', async () => {
    await renderModal();
    expect(knowledgeApi.listItems).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('پروتکل کنترل قند خون')).toBeTruthy();
    expect(screen.getByText('الگوریتم آنتی‌بیوتیک پروفیلاکسی')).toBeTruthy();
    expect(screen.getByText('checklist').className).toContain('dc-badge--muted');
  });

  it('refuses to run with no checklist selected — client-side, no assistant call', async () => {
    await renderModal();
    await screen.findByText('پروتکل کنترل قند خون');
    fireEvent.click(screen.getByText('بررسی پرونده با موارد انتخابی'));
    expect(await screen.findByText('حداقل یک مطلب دانش انتخاب کنید.')).toBeTruthy();
    expect(assistantApi.checklistGaps).not.toHaveBeenCalled();
  });

  it('checks THIS patient against exactly the selected item ids', async () => {
    await renderModal();
    await runCheck();
    expect(assistantApi.checklistGaps).toHaveBeenCalledWith(7, [4]);
  });

  it('renders the gaps as review-only suggestions with severity badges and sources', async () => {
    await renderModal();
    await runCheck();
    expect(await screen.findByText('HbA1c سه‌ماهه ثبت نشده')).toBeTruthy();
    expect(screen.getByText('قند ناشتای آخر بالای ۲۰۰ است.')).toBeTruthy();
    expect(screen.getByText(/مرجع: پروتکل، بند ۳/)).toBeTruthy();
    // Comparison line names what the record was checked against.
    expect(screen.getByText(/مقایسه شد/).textContent).toContain('پروتکل کنترل قند خون');
    expect(screen.getByText('مهم').className).toContain('dc-badge--danger');
    expect(screen.getByText('متوسط').className).toContain('dc-badge--warn');
  });

  it('an unknown severity falls back to the lowest badge «کم»', async () => {
    await renderModal();
    await runCheck();
    expect(await screen.findByText('معاینهٔ پا')).toBeTruthy();
    const low = screen.getByText('کم');
    expect(low.className).toContain('dc-badge--muted');
    // …and it belongs to the «معاینهٔ پا» row, proving the fallback mapping.
    expect(low.closest('li').textContent).toContain('معاینهٔ پا');
  });

  it('«دیدم/نادیده» only dims the row locally and «بازگرداندن» restores it', async () => {
    await renderModal();
    await runCheck();
    const row = (await screen.findByText('HbA1c سه‌ماهه ثبت نشده')).closest('li');
    expect(row.style.opacity).toBe('1');

    fireEvent.click(within(row).getByTitle('دیدم/نادیده'));
    expect(row.style.opacity).toBe('0.55');
    // The same control now offers undo — nothing was recorded anywhere else.
    expect(assistantApi.checklistGaps).toHaveBeenCalledTimes(1);

    fireEvent.click(within(row).getByTitle('بازگرداندن'));
    expect(row.style.opacity).toBe('1');
  });

  // P2-c: from the results view the physician can go back and change the
  // comparison set — the previous checks survive the round-trip.
  it('«تغییر انتخاب چک‌لیست‌ها» returns to the selection view with checks preserved', async () => {
    await renderModal();
    await runCheck();
    expect(await screen.findByText('HbA1c سه‌ماهه ثبت نشده')).toBeTruthy();

    fireEvent.click(screen.getByText('تغییر انتخاب چک‌لیست‌ها'));

    expect(await screen.findByText('پروتکل کنترل قند خون')).toBeTruthy();
    expect(screen.queryByText('HbA1c سه‌ماهه ثبت نشده')).toBeNull();
    // The first library item (id 4) is still checked from the previous run.
    expect(screen.getAllByRole('checkbox')[0].checked).toBe(true);
    // Running again re-checks with the same (preserved) selection.
    fireEvent.click(screen.getByText('بررسی پرونده با موارد انتخابی'));
    await waitFor(() => expect(assistantApi.checklistGaps).toHaveBeenCalledTimes(2));
    expect(assistantApi.checklistGaps).toHaveBeenLastCalledWith(7, [4]);
  });
});
