import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import DashboardScreen from '../DashboardScreen.jsx';
import { todayIso } from '../../../utils/jalaliClient.js';

// The home page as categorized, collapsible sections (DashSection). The API
// layer is mocked; what is under test is the layout contract: section titles
// and order, per-section collapse persisted in localStorage
// (`dc-dash-collapse` = {sectionId: collapsed}), the toggle-all header button,
// the revived quick-access tiles, and permission gating — with the mount-time
// fetches exactly as before (collapsing never refetches).

const { api, toast, auth } = vi.hoisted(() => ({
  api: {
    dashboardApi: { summary: vi.fn() },
    activityLogApi: { list: vi.fn() },
    appointmentsApi: { list: vi.fn() },
    labFollowupApi: { summary: vi.fn() },
  },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  auth: { can: vi.fn(), user: null },
}));

vi.mock('../../../api/resources.js', () => ({
  dashboardApi: api.dashboardApi,
  activityLogApi: api.activityLogApi,
  appointmentsApi: api.appointmentsApi,
  labFollowupApi: api.labFollowupApi,
}));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => auth }));

const STORAGE_KEY = 'dc-dash-collapse';
const ALL_TITLES = ['امروز', 'دسترسی سریع', 'خلاصهٔ مطب', 'هشدارهای انبار', 'فعالیت‌ها', 'نقشهٔ محصول'];
const ALL_IDS = ['today', 'shortcuts', 'summary', 'inventory', 'activity', 'roadmap'];

const SUMMARY = {
  appointmentsToday: 1,
  patientsTotal: 342,
  lowStockCount: 4,
  revenueToday: 1500000,
  revenueMonth: 98000000,
  outstandingBalance: 2500000,
  insuranceOutstanding: 7300000,
  materialCostMonth: 4100000,
  pendingTreatments: 6,
  inventoryAlerts: [
    { id: 1, name: 'کارپول لیدوکائین', category: 'بی‌حسی', qty: 3, unit: 'عدد', low: true, expired: false, expSoon: false, expiry: null },
  ],
  today: '2026-11-06',
};
const ACTIVITY = [{ id: 1, user: 'مریم احمدی', action: 'نوبت جدید ثبت کرد', icon: 'event', time: '09:10', colorId: 2 }];
const APPTS = [
  { id: 11, patientId: 7, patientName: 'علی رضایی', time: '10:30', treatment: 'جرم‌گیری', doctor: 'دکتر نوری', status: 'scheduled' },
];

function renderDash() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardScreen />} />
        <Route path="/finance" element={<div>صفحهٔ مالی</div>} />
      </Routes>
    </MemoryRouter>
  );
}

const titles = () => [...document.querySelectorAll('.dc-dash-sec-title')].map((n) => n.textContent);
const heads = () => [...document.querySelectorAll('.dc-dash-sec-head')];
const sectionHead = (title) => heads().find((b) => b.querySelector('.dc-dash-sec-title')?.textContent === title);
const storedMap = () => JSON.parse(localStorage.getItem(STORAGE_KEY));

beforeEach(() => {
  localStorage.clear();
  auth.user = { role: 'admin', name: 'مریم احمدی' };
  auth.can.mockImplementation(() => true);
  api.dashboardApi.summary.mockResolvedValue(SUMMARY);
  api.activityLogApi.list.mockResolvedValue(ACTIVITY);
  api.appointmentsApi.list.mockResolvedValue(APPTS);
  api.labFollowupApi.summary.mockResolvedValue({ unreviewedResults: 0, abnormalOpen: 0, overdueRequests: 0, overdueTasks: 0 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DashboardScreen — categorized collapsible sections', () => {
  it('renders the six sections with their Persian titles, in order, all open by default', async () => {
    renderDash();
    await screen.findByText('کارپول لیدوکائین'); // inventory section appears once the summary lands
    expect(titles()).toEqual(ALL_TITLES);
    heads().forEach((h) => expect(h.getAttribute('aria-expanded')).toBe('true'));
    // «امروز» holds the KPI row AND today's appointment list (no separate column grid)
    const today = sectionHead('امروز').closest('.dc-dash-sec');
    expect(today.textContent).toContain('درمان‌های در جریان');
    expect(today.textContent).toContain('علی رضایی');
    expect(document.querySelector('.dc-dash-cols')).toBeNull();
    // count badges: today's appointments, inventory alerts
    expect(sectionHead('امروز').querySelector('.dc-dash-sec-badge').textContent).toBe('1');
    expect(sectionHead('هشدارهای انبار').querySelector('.dc-dash-sec-badge').textContent).toBe('1');
  });

  it('clicking a section header collapses (and re-expands) only that body', async () => {
    renderDash();
    await screen.findByText('نوبت جدید ثبت کرد');
    const head = sectionHead('فعالیت‌ها');

    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('نوبت جدید ثبت کرد')).toBeNull();
    expect(sectionHead('امروز').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('علی رضایی')).toBeTruthy();

    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('نوبت جدید ثبت کرد')).toBeTruthy();
  });

  it('persists each section’s collapsed state in localStorage across remounts', async () => {
    renderDash();
    await screen.findByText('علی رضایی');
    fireEvent.click(sectionHead('دسترسی سریع'));
    expect(storedMap()).toEqual({ shortcuts: true });

    cleanup();
    renderDash();
    await screen.findByText('علی رضایی');
    expect(sectionHead('دسترسی سریع').getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.dc-quick-tile')).toBeNull();
    expect(sectionHead('امروز').getAttribute('aria-expanded')).toBe('true');
  });

  it('falls back to open sections when the stored map is corrupt or not an object', async () => {
    for (const bad of ['{not json', '["today"]', 'null']) {
      localStorage.setItem(STORAGE_KEY, bad);
      renderDash();
      await screen.findByText('342');
      heads().forEach((h) => expect(h.getAttribute('aria-expanded')).toBe('true'));
      cleanup();
    }
  });

  it('«بستن همه / بازکردن همه» rewrites the whole map and collapses/expands every section', async () => {
    renderDash();
    await screen.findByText('کارپول لیدوکائین');

    fireEvent.click(screen.getByRole('button', { name: 'بستن همه' }));
    expect(heads()).toHaveLength(6);
    heads().forEach((h) => expect(h.getAttribute('aria-expanded')).toBe('false'));
    expect(document.querySelector('.dc-dash-sec-body')).toBeNull();
    expect(storedMap()).toEqual(Object.fromEntries(ALL_IDS.map((id) => [id, true])));

    fireEvent.click(screen.getByRole('button', { name: 'بازکردن همه' }));
    heads().forEach((h) => expect(h.getAttribute('aria-expanded')).toBe('true'));
    expect(document.querySelectorAll('.dc-dash-sec-body')).toHaveLength(6);
    expect(storedMap()).toEqual(Object.fromEntries(ALL_IDS.map((id) => [id, false])));
  });

  it('the toggle-all label follows single-section toggles too', async () => {
    renderDash();
    await screen.findByText('کارپول لیدوکائین');
    ALL_TITLES.forEach((t) => fireEvent.click(sectionHead(t)));
    // every section is now closed one by one → the button offers to open all
    expect(screen.getByRole('button', { name: 'بازکردن همه' })).toBeTruthy();
    fireEvent.click(sectionHead('امروز'));
    expect(screen.getByRole('button', { name: 'بستن همه' })).toBeTruthy();
  });

  it('revives the quick-access tiles (permission-filtered) and they navigate', async () => {
    renderDash();
    await screen.findByText('342');
    const tiles = [...document.querySelectorAll('.dc-quick-tile')];
    expect(tiles.map((t) => t.querySelector('.dc-quick-label').textContent)).toEqual([
      'بیماران', 'نوبت‌دهی', 'مالی', 'بیمه', 'خدمات و تعرفه', 'انبار', 'پرسنل', 'گزارش‌ها',
    ]);
    expect(tiles[2].classList.contains('t-green')).toBe(true);
    expect(tiles[2].querySelector('.dc-quick-icon')).toBeTruthy();

    fireEvent.click(tiles[2]);
    expect(await screen.findByText('صفحهٔ مالی')).toBeTruthy();
  });

  it('shows only the tiles the user may view', async () => {
    auth.can.mockImplementation((m) => m === 'patients' || m === 'appointments');
    renderDash();
    await screen.findByText('342');
    expect([...document.querySelectorAll('.dc-quick-label')].map((n) => n.textContent)).toEqual(['بیماران', 'نوبت‌دهی']);
  });

  it('adds the «خلاصهٔ مطب» cards from the unused summary fields', async () => {
    renderDash();
    await screen.findByText('342');
    const summary = sectionHead('خلاصهٔ مطب').closest('.dc-dash-sec');
    const labels = [...summary.querySelectorAll('.dc-stat-label')].map((n) => n.textContent);
    expect(labels[0]).toBe('کل بیماران');
    expect(labels[1]).toMatch(/^درآمد این ماه/);
    expect(labels[2]).toMatch(/^مطالبات بیمه/);
    expect(labels[3]).toMatch(/^هزینهٔ مواد این ماه/);
    expect(labels[4]).toBe('اقلام کم‌موجودی');
    expect(summary.textContent).toContain('342');
  });

  it('hides permission-gated sections and cards for a user without access', async () => {
    auth.user = { role: 'reception', name: 'سارا کریمی' };
    auth.can.mockImplementation(() => false);
    renderDash();
    await screen.findByText('342');
    await screen.findByText('نوبت جدید ثبت کرد');

    // no tiles → no «دسترسی سریع»; no inventory access → no «هشدارهای انبار»
    expect(titles()).toEqual(['امروز', 'خلاصهٔ مطب', 'فعالیت‌ها', 'نقشهٔ محصول']);
    expect(screen.queryByText('کارپول لیدوکائین')).toBeNull();
    // «خلاصهٔ مطب»: the patient total only, and not a link without patients access
    const total = screen.getByText('کل بیماران').closest('.dc-stat-card');
    expect(total.classList.contains('dc-stat-card--link')).toBe(false);
    for (const gated of [/درآمد این ماه/, /مطالبات بیمه/, /هزینهٔ مواد این ماه/, /^اقلام کم‌موجودی$/, /درآمد امروز/, /^درمان‌های در جریان$/]) {
      expect(screen.queryByText(gated)).toBeNull();
    }
    // non-admins only ever see their own activity rows — still said so
    expect(screen.getByText('فعالیت‌های اخیر شما')).toBeTruthy();
    // toggle-all covers exactly the visible sections
    fireEvent.click(screen.getByRole('button', { name: 'بستن همه' }));
    expect(storedMap()).toEqual({ today: true, summary: true, activity: true, roadmap: true });
  });

  it('gates «خلاصهٔ مطب» per module: inventory → low stock + alerts, finance → money cards', async () => {
    auth.can.mockImplementation((m) => m === 'inventory');
    renderDash();
    await screen.findByText('کارپول لیدوکائین');
    expect(screen.getByText('اقلام کم‌موجودی')).toBeTruthy();
    expect(screen.queryByText(/درآمد این ماه/)).toBeNull();
    cleanup();

    auth.can.mockImplementation((m) => m === 'finance');
    renderDash();
    await screen.findByText('342');
    expect(screen.getByText(/درآمد این ماه/)).toBeTruthy();
    expect(screen.getByText(/مطالبات بیمه/)).toBeTruthy();
    expect(screen.getByText(/هزینهٔ مواد این ماه/)).toBeTruthy();
    expect(screen.queryByText('اقلام کم‌موجودی')).toBeNull();
    expect(sectionHead('هشدارهای انبار')).toBeUndefined();
  });

  it('skips the «هشدارهای انبار» section entirely when there is nothing to warn about', async () => {
    api.dashboardApi.summary.mockResolvedValue({ ...SUMMARY, inventoryAlerts: [] });
    renderDash();
    await screen.findByText('342');
    expect(sectionHead('هشدارهای انبار')).toBeUndefined();
    expect(titles()).toEqual(['امروز', 'دسترسی سریع', 'خلاصهٔ مطب', 'فعالیت‌ها', 'نقشهٔ محصول']);
  });

  it('keeps the «پیگیری نتایج» attention card inside «امروز»', async () => {
    api.labFollowupApi.summary.mockResolvedValue({ unreviewedResults: 2, abnormalOpen: 1, overdueRequests: 0, overdueTasks: 0 });
    renderDash();
    const alert = await screen.findByText(/2 نتیجهٔ بررسی‌نشده/);
    const section = alert.closest('.dc-dash-sec');
    expect(section.querySelector('.dc-dash-sec-title').textContent).toBe('امروز');
  });

  it('fetches exactly as before on mount, and collapsing never refetches', async () => {
    renderDash();
    await screen.findByText('علی رضایی');
    expect(api.dashboardApi.summary).toHaveBeenCalledTimes(1);
    expect(api.activityLogApi.list).toHaveBeenCalledWith(8);
    expect(api.appointmentsApi.list).toHaveBeenCalledWith({ date: todayIso() });
    expect(api.labFollowupApi.summary).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'بستن همه' }));
    fireEvent.click(screen.getByRole('button', { name: 'بازکردن همه' }));
    fireEvent.click(sectionHead('امروز'));
    expect(api.dashboardApi.summary).toHaveBeenCalledTimes(1);
    expect(api.activityLogApi.list).toHaveBeenCalledTimes(1);
    expect(api.appointmentsApi.list).toHaveBeenCalledTimes(1);
    expect(api.labFollowupApi.summary).toHaveBeenCalledTimes(1);
  });
});
