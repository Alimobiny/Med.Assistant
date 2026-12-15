import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LabFollowupScreen from '../LabFollowupScreen.jsx';

// «پیگیری نتایج» — the UI slice of stage 2: alert strip, unreviewed queue,
// review modal with the recorded actions, and task completion. The API layer
// is mocked; real endpoints are covered end-to-end by
// backend/test/lab-followup.test.js.

const { labFollowupApi, patientsApi, toast } = vi.hoisted(() => ({
  labFollowupApi: {
    summary: vi.fn(),
    listResults: vi.fn(),
    listRequests: vi.fn(),
    listTasks: vi.fn(),
    reviewResult: vi.fn(),
    completeTask: vi.fn(),
    createRequest: vi.fn(),
    updateRequest: vi.fn(),
    recordResult: vi.fn(),
    closeRequest: vi.fn(),
  },
  patientsApi: { list: vi.fn(() => Promise.resolve([{ id: 9, name: 'بیمار آزمایشی', code: '1207' }])) },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ labFollowupApi, patientsApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'آزمون' } }),
}));

const RESULT = {
  id: 5,
  requestId: 2,
  requestTitle: 'CBC و CRP',
  patientId: 9,
  patientName: 'بیمار آزمایشی',
  valueText: 'WBC 14.2 · CRP 48',
  isAbnormal: true,
  receivedAt: { at: 'x', date: '1405/07/23', time: '09:30' },
  reviewAction: null,
};

const TASK = {
  id: 3,
  patientId: 9,
  patientName: 'بیمار آزمایشی',
  title: 'پیگیری نتیجهٔ «CBC و CRP»',
  dueDate: '2026-10-18',
  dueDateDisplay: '1405/07/26',
  overdue: false,
  priority: 'important',
  status: 'open',
};

// S03: a result_ready request whose unreviewed result is on screen — the
// close flow must warn, demand a reason, and report what stays tracked.
const READY_REQUEST = {
  id: 2,
  patientId: 9,
  patientName: 'بیمار آزمایشی',
  category: 'lab',
  title: 'CBC و CRP',
  orderedDate: '2026-10-10',
  orderedDateDisplay: '1405/07/18',
  expectedDate: null,
  expectedDateDisplay: null,
  status: 'result_ready',
  overdue: false,
};

function stubAll() {
  labFollowupApi.summary.mockResolvedValue({ unreviewedResults: 1, abnormalOpen: 1, overdueRequests: 0, overdueTasks: 0 });
  labFollowupApi.listResults.mockResolvedValue([RESULT]);
  labFollowupApi.listRequests.mockResolvedValue([]);
  labFollowupApi.listTasks.mockResolvedValue([TASK]);
}

const renderScreen = () =>
  render(
    <MemoryRouter>
      <LabFollowupScreen />
    </MemoryRouter>
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LabFollowupScreen', () => {
  it('shows the attention strip and the unreviewed abnormal result', async () => {
    stubAll();
    renderScreen();
    expect(await screen.findByText(/1 نتیجهٔ بررسی‌نشده/)).toBeTruthy();
    expect(document.body.textContent.includes('(1 غیرطبیعی)')).toBe(true);
    expect(screen.getByText('WBC 14.2 · CRP 48')).toBeTruthy();
    expect(screen.getByText('غیرطبیعی')).toBeTruthy();
  });

  it('shows the all-clear empty state when nothing is unreviewed', async () => {
    labFollowupApi.summary.mockResolvedValue({ unreviewedResults: 0, abnormalOpen: 0, overdueRequests: 0, overdueTasks: 0 });
    labFollowupApi.listResults.mockResolvedValue([]);
    labFollowupApi.listRequests.mockResolvedValue([]);
    labFollowupApi.listTasks.mockResolvedValue([]);
    renderScreen();
    expect(await screen.findByText(/نتیجهٔ بررسی‌نشده‌ای نیست/)).toBeTruthy();
  });

  it('reviews a result with a recorded action and closes it', async () => {
    stubAll();
    labFollowupApi.reviewResult.mockResolvedValue({ result: { ...RESULT, reviewAction: 'followup' }, task: TASK });
    renderScreen();

    fireEvent.click(await screen.findByText('بازبینی'));
    expect(await screen.findByText('بازبینی نتیجه — بیمار آزمایشی')).toBeTruthy();
    // The result text appears in the queue row AND the review modal.
    expect(screen.getAllByText('WBC 14.2 · CRP 48').length).toBeGreaterThanOrEqual(2);

    // No action selected yet → validation error.
    fireEvent.click(screen.getByText('ثبت بازبینی و بستن'));
    expect(await screen.findByText('یک اقدام را انتخاب کنید.')).toBeTruthy();

    // Pick پیگیری در تاریخ مشخص → date becomes required.
    fireEvent.click(screen.getByText('پیگیری در تاریخ مشخص'));
    fireEvent.click(screen.getByText('ثبت بازبینی و بستن'));
    expect(await screen.findByText('تاریخ پیگیری را انتخاب کنید.')).toBeTruthy();

    // Fill the Jalali date picker (year + month + day all required to emit).
    const combos = screen.getAllByRole('combobox');
    const byFirstOption = (label) => combos.find((el) => el.options?.[0]?.textContent === label);
    fireEvent.change(byFirstOption('سال'), { target: { value: byFirstOption('سال').options[1].value } });
    fireEvent.change(byFirstOption('ماه'), { target: { value: byFirstOption('ماه').options[1].value } });
    fireEvent.change(byFirstOption('روز'), { target: { value: byFirstOption('روز').options[1].value } });
    fireEvent.click(screen.getByText('ثبت بازبینی و بستن'));

    await waitFor(() =>
      expect(labFollowupApi.reviewResult).toHaveBeenCalledWith(
        5,
        expect.objectContaining({ action: 'followup', createTask: true })
      )
    );
    expect(toast.showToast).toHaveBeenCalledWith('بازبینی ثبت شد.', 'success');
  });

  it('completes an open follow-up task', async () => {
    stubAll();
    labFollowupApi.completeTask.mockResolvedValue({ ...TASK, status: 'done' });
    renderScreen();

    fireEvent.click(await screen.findByText('کارهای پیگیری'));
    fireEvent.click(await screen.findByText('انجام شد'));
    await waitFor(() => expect(labFollowupApi.completeTask).toHaveBeenCalledWith(3));
  });

  it('closes a result_ready request through the warning modal with a mandatory reason', async () => {
    stubAll();
    labFollowupApi.listRequests.mockResolvedValue([READY_REQUEST]);
    labFollowupApi.closeRequest.mockResolvedValue({ ...READY_REQUEST, status: 'closed', unreviewedResults: 1 });
    renderScreen();

    fireEvent.click(await screen.findByText('درخواست‌ها'));
    fireEvent.click(await screen.findByText('بستن درخواست'));

    // Explicit warning about the unreviewed result + the mandatory label.
    expect(await screen.findByText(/هشدار: این درخواست نتیجهٔ بازبینی‌نشده دارد/)).toBeTruthy();
    expect(screen.getByText('دلیل بستن (الزامی)')).toBeTruthy();

    // Empty reason is refused before any API call. (The footer submit is the
    // primary button; the row button shares the same label.)
    const submit = () => screen.getByText('بستن درخواست', { selector: 'button.dc-btn--primary' });
    fireEvent.click(submit());
    expect(await screen.findByText('این درخواست نتیجهٔ بازبینی‌نشده دارد؛ ثبت دلیل بستن الزامی است.')).toBeTruthy();
    expect(labFollowupApi.closeRequest).not.toHaveBeenCalled();

    const area = document.querySelector('.dc-textarea');
    fireEvent.change(area, { target: { value: 'آزمایشگاه نمونه را باطل کرد' } });
    fireEvent.click(submit());

    await waitFor(() => expect(labFollowupApi.closeRequest).toHaveBeenCalledWith(2, { reason: 'آزمایشگاه نمونه را باطل کرد' }));
    expect(toast.showToast).toHaveBeenCalledWith(expect.stringContaining('همچنان در صف بررسی است'), 'success');
  });

  it('never offers closed in the quick status dropdown', async () => {
    stubAll();
    labFollowupApi.listRequests.mockResolvedValue([READY_REQUEST]);
    renderScreen();

    fireEvent.click(await screen.findByText('درخواست‌ها'));
    const select = await screen.findByRole('combobox');
    expect([...select.options].map((o) => o.value)).not.toContain('closed');
  });
});
