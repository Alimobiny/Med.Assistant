import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import FollowupPlansSection from '../FollowupPlansSection.jsx';

// «قالب سریع» برای برنامه‌های چکاپ دوره‌ای — قالب فقط فرم را پیش‌پر می‌کند و
// هیچ‌چیز قفل نیست؛ سفارشی (پیش‌فرض) فرم را خالی نگه می‌دارد. قالب ≠ تصمیم:
// نمونه‌های مبتنی بر گایدلاین (ADA/ESC/ATA) باید پیش از ثبت با شرایط بیمار
// تطبیق داده شوند — همان چیزی که سرنخِ زیرِ همین انتخاب می‌گوید.

const { followupPlansApi, toast } = vi.hoisted(() => ({
  followupPlansApi: { list: vi.fn(() => Promise.resolve({ plans: [] })), create: vi.fn(), update: vi.fn(), run: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ followupPlansApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const PATIENT = { id: 7, name: 'بیمار آزمایشی', code: '1207' };

// The section is collapsed until its header is clicked; the create form (with
// the template select) appears once the (empty) plan list has loaded.
async function renderForm() {
  render(<FollowupPlansSection patient={PATIENT} canEdit />);
  fireEvent.click(screen.getByText('برنامه‌های چکاپ دوره‌ای'));
  await screen.findByText(/برنامهٔ چکاپ دوره‌ای برای این بیمار ثبت نشده است/);
}

// Two comboboxes live in the form; identify each by an option only it has.
const selectWithOption = (label) =>
  screen.getAllByRole('combobox').find((el) => Array.from(el.options || []).some((o) => o.textContent === label));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('FollowupPlansSection', () => {
  it('a quick template prefills title, interval and note — and stays editable', async () => {
    await renderForm();
    fireEvent.change(selectWithOption('چکاپ دیابت نوع ۲'), { target: { value: 't2dm' } });

    const title = screen.getByPlaceholderText('مثلاً: کنترل دوره‌ای لثه');
    expect(title.value).toBe('چکاپ دیابت نوع ۲');
    expect(selectWithOption('هر ۹۰ روز').value).toBe('90');
    expect(screen.getByDisplayValue(/HbA1c هر ۳-۶ ماه/).value).toContain('ADA 2026 — نمونه');

    // Prefilled, not locked: the physician can still rewrite every field.
    fireEvent.change(title, { target: { value: 'چکاپ دیابت — ویرایش‌شده' } });
    expect(title.value).toBe('چکاپ دیابت — ویرایش‌شده');
  });

  it('a template with an off-preset interval lands on «سفارشی» with the days filled in', async () => {
    await renderForm();
    fireEvent.change(selectWithOption('کنترل تیروئید (لووتیروکسین)'), { target: { value: 'thyroid' } });

    expect(screen.getByPlaceholderText('مثلاً: کنترل دوره‌ای لثه').value).toBe('کنترل تیروئید (لووتیروکسین)');
    expect(selectWithOption('هر ۹۰ روز').value).toBe('custom');
    expect(screen.getByDisplayValue('56')).toBeTruthy();
    expect(screen.getByDisplayValue(/TSH چهار تا هشت هفته پس از تغییر دوز/).value).toContain('ATA — نمونه');
  });

  it('«سفارشی» (default) keeps the form empty and shows the doctrine hint', async () => {
    await renderForm();

    expect(selectWithOption('چکاپ دیابت نوع ۲').value).toBe('custom');
    expect(screen.getByPlaceholderText('مثلاً: کنترل دوره‌ای لثه').value).toBe('');
    expect(selectWithOption('هر ۹۰ روز').value).toBe('30');
    expect(screen.queryByDisplayValue(/HbA1c|TSH|ACEi/)).toBeNull();
    expect(screen.getByText('قالب‌ها نمونه‌های مبتنی بر گایدلاین‌اند؛ پیش از ثبت، با شرایط بیمار تطبیق دهید.')).toBeTruthy();
  });
});
