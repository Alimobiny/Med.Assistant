import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import AppLayout from '../AppLayout.jsx';

// پالت فرمان سراسری (M11/WS4) — از بیرون AppLayout آزمایش می‌شود چون مالکِ
// میان‌بر Ctrl+K و دکمهٔ جستجوی Topbar خودِ AppLayout است. Topbar واقعی رندر
// می‌شود (با فرزندان سنگینش mock شده) تا دکمهٔ «جستجو» هم واقعی آزموده شود؛
// Sidebar واقعی است و بی‌ضرر. مسیر مقصد با Route های probe بررسی می‌شود.

const { auth, authApi, patientsApi } = vi.hoisted(() => ({
  auth: { can: () => true, user: { id: 1, name: 'آزمون', permissions: {} } },
  authApi: { me: vi.fn(), refresh: vi.fn().mockResolvedValue({}) },
  patientsApi: { list: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ authApi, patientsApi }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: (m, l) => auth.can(m, l), user: auth.user, updateUser: () => {} }),
}));
vi.mock('../GrantWarningsBanner.jsx', () => ({ default: () => null }));
vi.mock('../UserMenu.jsx', () => ({ default: () => <div>USERMENU</div> }));
vi.mock('../NotificationBell.jsx', () => ({ default: () => <div>NOTIFBELL</div> }));
vi.mock('../ClinicalAttentionBell.jsx', () => ({ default: () => <div>CLINBELL</div> }));
vi.mock('../../../context/ThemeContext.jsx', () => ({
  useTheme: () => ({ theme: 'light', toggleTheme: () => {} }),
}));

const renderApp = (at = '/') =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={<div>DASHBOARD_PAGE</div>} />
          <Route path="/patients/:id" element={<div>PATIENT_PAGE</div>} />
          <Route path="/appointments" element={<div>APPOINTMENTS_PAGE</div>} />
          <Route path="/settings" element={<div>SETTINGS_PAGE</div>} />
          <Route path="/patient-portal" element={<div>PORTAL_PAGE</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );

const openByShortcut = () => fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
const inputOf = () => screen.getByRole('combobox');

beforeEach(() => {
  localStorage.clear();
  // پیش‌فرض: پاسخ خالی — تست‌هایی که داده/خطا می‌خواهند خودشان override می‌کنند
  patientsApi.list.mockReset().mockResolvedValue([]);
  auth.can = () => true;
  auth.user = { id: 1, name: 'آزمون', permissions: {} };
});

afterEach(cleanup);

describe('CommandPalette — باز/بستن', () => {
  it('Ctrl+K باز می‌کند و Ctrl+K دوباره می‌بندد (toggle)', () => {
    renderApp();
    expect(screen.queryByRole('dialog')).toBeNull();
    openByShortcut();
    expect(screen.getByRole('dialog')).toBeTruthy();
    openByShortcut();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('با چیدمان فارسی (e.key ≠ k) هم e.code === "KeyK" باز می‌کند', () => {
    renderApp();
    fireEvent.keyDown(document, { key: 'ن', code: 'KeyK', ctrlKey: true });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('بدون Ctrl/Meta باز نمی‌شود و Esc آن را می‌بندد', () => {
    renderApp();
    fireEvent.keyDown(document, { key: 'k' });
    expect(screen.queryByRole('dialog')).toBeNull();
    openByShortcut();
    fireEvent.keyDown(inputOf(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('دکمهٔ «جستجو» در Topbar پالت را باز می‌کند و کلیک روی پس‌زمینه می‌بندد', () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'جستجو (Ctrl+K)' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    fireEvent.mouseDown(dialog.parentElement); // روی overlay
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('بعد از بستن، تمرکز به عنصرِ قبلیِ فوکوس‌شده برمی‌گردد', () => {
    renderApp();
    const trigger = screen.getByRole('button', { name: 'جستجو (Ctrl+K)' });
    trigger.focus();
    openByShortcut();
    expect(document.activeElement).toBe(inputOf());
    fireEvent.keyDown(inputOf(), { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

describe('CommandPalette — جستجوی بیمار', () => {
  it('با ≥۲ حرف بعد از دیبینس patientsApi.list صدا می‌زند؛ کلیک روی نتیجه به پرونده می‌رود', async () => {
    patientsApi.list.mockResolvedValue([
      { id: 12, name: 'علی رضایی', code: 'کد-۱۲', phone: '09120000000' },
    ]);
    renderApp();
    openByShortcut();
    fireEvent.change(inputOf(), { target: { value: 'علی' } });
    // دیبینس ۲۵۰ms — بلافاصله هنوز صدا زده نشده
    expect(patientsApi.list).not.toHaveBeenCalled();
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledWith('علی'));
    const row = await screen.findByText('علی رضایی');
    fireEvent.click(row);
    expect(screen.getByText('PATIENT_PAGE')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Enter روی نتیجهٔ فعال همان کلیک را می‌زند', async () => {
    patientsApi.list.mockResolvedValue([{ id: 30, name: 'علی محمدی' }]);
    renderApp();
    openByShortcut();
    fireEvent.change(inputOf(), { target: { value: 'علی' } });
    await screen.findByText('علی محمدی');
    fireEvent.keyDown(inputOf(), { key: 'Enter' });
    expect(screen.getByText('PATIENT_PAGE')).toBeTruthy();
  });

  it('کمتر از ۲ حرف سرور را صدا نمی‌زند؛ خالی/بارگذاری/خطا حالت‌های درست دارند', async () => {
    renderApp();
    openByShortcut();
    fireEvent.change(inputOf(), { target: { value: 'ع' } });
    expect(patientsApi.list).not.toHaveBeenCalled();

    fireEvent.change(inputOf(), { target: { value: 'رضا' } });
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledWith('رضا'));
    await screen.findByText('بیماری پیدا نشد');

    patientsApi.list.mockRejectedValueOnce(new Error('down'));
    fireEvent.change(inputOf(), { target: { value: 'مریم' } });
    await screen.findByText('جستجوی بیمار فعلاً ممکن نیست.');
    expect(screen.getByRole('dialog')).toBeTruthy(); // خطا هرگز پالت را نمی‌شکند
  });

  it('بدون مجوز patients.view بخش بیماران سرور را صدا نمی‌زند', async () => {
    auth.can = (m) => m !== 'patients';
    renderApp();
    openByShortcut();
    fireEvent.change(inputOf(), { target: { value: 'علی' } });
    await actWait();
    expect(patientsApi.list).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).queryByText('بیماران')).toBeNull();
  });
});

describe('CommandPalette — صفحه‌ها، اقدام‌ها و مجوزها', () => {
  it('صفحهٔ ماژولِ رد‌شده در نتایج نیست و مجازها هستند', () => {
    auth.can = (m) => m !== 'finance';
    renderApp();
    openByShortcut();
    const dialog = screen.getByRole('dialog');
    // «مالی» فقط با مجوز finance معنا دارد — با کوئری دقیق هم پیدا نمی‌شود
    fireEvent.change(inputOf(), { target: { value: 'مال' } });
    expect(within(dialog).queryByText('مالی')).toBeNull();
    fireEvent.change(inputOf(), { target: { value: 'بیماران' } });
    // صفحهٔ «بیماران» و اقدامِ «پیام‌های بیماران» هر دو مجازند و باید باشند؛
    // آنچه مهم است گزینهٔ قابل‌انتخاب بودن است.
    expect(within(dialog).getAllByRole('option', { name: /بیماران/ }).length).toBeGreaterThan(0);
  });

  it('اقدام‌های سریع با مجوز فیلتر می‌شوند و با Enter اجرا می‌شوند', () => {
    auth.can = (m) => m !== 'patients';
    renderApp();
    openByShortcut();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('پیام‌های بیماران')).toBeNull(); // patients رد است
    fireEvent.change(inputOf(), { target: { value: 'امروز' } });
    fireEvent.keyDown(inputOf(), { key: 'Enter' });
    expect(screen.getByText('APPOINTMENTS_PAGE')).toBeTruthy();
  });

  it('تایپ فارسیِ نرمال‌شده (ي→ی، ك→ک، نیم‌فاصله) صفحه را پیدا می‌کند', () => {
    renderApp();
    openByShortcut();
    // «وكيل» با ك عربی + نیم‌فاصله باید «وكیل/وکیل» را بگیرد — برچسب واقعی:
    // «كتابخانهٔ دانش» با ك عربی تایپ می‌شود و باید با «کتاب» فارسی پیدا شود.
    fireEvent.change(inputOf(), { target: { value: 'كتاب' } });
    expect(within(screen.getByRole('dialog')).getByText('کتابخانهٔ دانش')).toBeTruthy();
  });
});

describe('CommandPalette — کیبورد', () => {
  it('ArrowDown/ArrowUp روی فهرست ترکیبی حرکت می‌کند (با wrap) و aria-selected جابه‌جا می‌شود', () => {
    renderApp();
    openByShortcut();
    const options = () => screen.getAllByRole('option');
    expect(options().length).toBeGreaterThan(1);
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(inputOf(), { key: 'ArrowDown' });
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(inputOf(), { key: 'ArrowUp' });
    expect(options()[0].getAttribute('aria-selected')).toBe('true'); // برگشت به اول
    fireEvent.keyDown(inputOf(), { key: 'ArrowUp' });
    const last = options()[options().length - 1];
    expect(last.getAttribute('aria-selected')).toBe('true'); // wrap: از اول به آخر
  });
});

describe('CommandPalette — جستجوهای اخیر', () => {
  it('اجرای نتیجهٔ بیمار کلیدواژه را ذخیره می‌کند و بازنمایی نشان می‌دهد؛ انتخاب، ورودی را پر می‌کند', async () => {
    patientsApi.list.mockResolvedValue([{ id: 5, name: 'علی رضایی' }]);
    renderApp();
    openByShortcut();
    fireEvent.change(inputOf(), { target: { value: 'علی' } });
    fireEvent.click(await screen.findByText('علی رضایی'));
    expect(JSON.parse(localStorage.getItem('dentclinic_palette_recent'))).toEqual(['علی']);

    openByShortcut(); // بازنمایی
    const dialog = screen.getByRole('dialog');
    const recent = within(dialog).getByText('علی');
    expect(within(dialog).getByText('جستجوهای اخیر')).toBeTruthy();
    fireEvent.click(recent);
    expect(inputOf().value).toBe('علی'); // ورودی پر شد
    expect(screen.getByRole('dialog')).toBeTruthy(); // پالت باز ماند
  });
});

// خوانایی: await کوچک برای مرحله‌ای که فقط رندر async دارد
async function actWait() {
  await new Promise((r) => setTimeout(r, 320));
}
