import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WorkstationScreen from '../WorkstationScreen.jsx';

// «میز کار بالینی» — the UI slice of the multi-patient board: per-patient
// attention badges, the selected patient's task panel, the execution/review
// responsibility split, and the quick structured task form. The API layer is
// mocked; real endpoints are covered end-to-end by backend/test/workstation.test.js.

const { workstationApi, labFollowupApi, patientsApi, deskApi, notificationsApi, toast, confirmFn } = vi.hoisted(() => ({
  workstationApi: {
    board: vi.fn(),
    attention: vi.fn(),
    assignees: vi.fn(),
    watch: vi.fn(),
    unwatch: vi.fn(),
  },
  labFollowupApi: {
    summary: vi.fn(),
    getTask: vi.fn(),
    listTasks: vi.fn(),
    createTask: vi.fn(),
    completeTask: vi.fn(),
    reviewTask: vi.fn(),
    cancelTask: vi.fn(),
  },
  patientsApi: { list: vi.fn() },
  deskApi: { listTemplates: vi.fn() },
  notificationsApi: {
    feed: vi.fn(),
    markSeen: vi.fn(async () => ({ seen: 0 })),
    saveSettings: vi.fn(async () => ({})),
  },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  confirmFn: vi.fn(async () => true),
}));

vi.mock('../../../api/resources.js', () => ({ workstationApi, labFollowupApi, patientsApi, deskApi, notificationsApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { id: 7, role: 'doctor', name: 'پزشک آزمون' } }),
}));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => confirmFn }));

const PATIENT_A = {
  id: 11,
  name: 'بیمار الف',
  code: '1001',
  location: 'ICU — تخت ۳',
  watched: true,
  openTasks: 4,
  overdueTasks: 2,
  dueSoonTasks: 1,
  awaitingReviewTasks: 1,
  pendingRequests: 0,
  unreviewedResults: 0,
  lastActivity: { at: 'x', date: '1405/07/24', time: '08:10' },
};

const PATIENT_B = {
  id: 12,
  name: 'بیمار ب',
  code: '1002',
  location: '',
  watched: false,
  openTasks: 0,
  overdueTasks: 0,
  dueSoonTasks: 0,
  awaitingReviewTasks: 0,
  pendingRequests: 1,
  unreviewedResults: 1,
  lastActivity: null,
};

const TASK_REVIEW = {
  id: 31,
  patientId: 11,
  patientName: 'بیمار الف',
  title: 'پایش قند — نوبت صبح',
  dueDate: '2026-10-16',
  dueDateDisplay: '1405/07/24',
  dueTime: '07:00',
  overdue: false,
  priority: 'important',
  status: 'open',
  assignedTo: 8,
  assignedToName: 'پرستار آزمون',
  reviewRequired: true,
  reviewStatus: 'pending',
  repeatMinutes: null,
};

function stubAll() {
  workstationApi.board.mockResolvedValue([PATIENT_A, PATIENT_B]);
  workstationApi.attention.mockResolvedValue({
    scopePatients: 2,
    settings: { dueSoonMinutes: null },
    dueArrived: [],
    dueSoon: [],
    awaitingReview: [],
    unreviewedResults: [],
  });
  workstationApi.assignees.mockResolvedValue([
    { id: 7, name: 'پزشک آزمون', role: 'doctor', roleLabel: 'پزشک' },
    { id: 8, name: 'پرستار آزمون', role: 'assistant', roleLabel: 'دستیار' },
  ]);
  labFollowupApi.summary.mockResolvedValue({
    overdueTasks: 2,
    unreviewedResults: 1,
    awaitingReviewTasks: 1,
  });
  labFollowupApi.listTasks.mockResolvedValue([TASK_REVIEW]);
  deskApi.listTemplates.mockResolvedValue([{ id: 1, title: 'پایش علائم حیاتی' }]);
}

const renderScreen = () =>
  render(
    <MemoryRouter>
      <WorkstationScreen />
    </MemoryRouter>
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkstationScreen', () => {
  it('renders one card per board patient with honest attention badges', async () => {
    stubAll();
    renderScreen();

    expect(await screen.findByText('بیمار الف')).toBeTruthy();
    expect(screen.getByText(/ICU — تخت ۳/)).toBeTruthy();
    expect(screen.getByText('2 عقب‌افتاده')).toBeTruthy();
    // These also appear in the summary strip — assert at least the card copy.
    expect(screen.getAllByText('1 در انتظار تصمیم پزشک').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('1 نتیجهٔ بررسی‌نشده').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/آخرین ثبت: 1405\/07\/24 - 08:10/)).toBeTruthy();
    // Patient B has NO recorded activity — shown as exactly that, never as a
    // clinical status.
    expect(screen.getByText('هنوز چیزی ثبت نشده')).toBeTruthy();
  });

  it('opens the task panel for the selected patient and keeps the review state visible', async () => {
    stubAll();
    renderScreen();

    fireEvent.click(await screen.findByText('بیمار الف'));
    const panel = await screen.findByTestId('ws-panel');
    expect(panel.textContent).toContain('پایش قند — نوبت صبح');
    expect(panel.textContent).toContain('مسئول اجرا: پرستار آزمون');
    expect(panel.textContent).toContain('در انتظار تصمیم پزشک');
    // Both actions are offered: execution AND the physician decision.
    expect(panel.textContent).toContain('انجام شد');
    expect(panel.textContent).toContain('ثبت تصمیم پزشک');
  });

  it('completing execution does not close the review; the physician note does', async () => {
    stubAll();
    renderScreen();
    fireEvent.click(await screen.findByText('بیمار الف'));
    await screen.findByText('پایش قند — نوبت صبح');

    labFollowupApi.completeTask.mockResolvedValue({
      task: { ...TASK_REVIEW, status: 'done', doneBy: 8, doneByName: 'پرستار آزمون' },
      spawnedNext: null,
    });
    labFollowupApi.listTasks.mockResolvedValue([
      { ...TASK_REVIEW, status: 'done', doneBy: 8, doneByName: 'پرستار آزمون', reviewStatus: 'pending' },
    ]);
    fireEvent.click(screen.getAllByText('انجام شد')[0]);
    await waitFor(() => expect(labFollowupApi.completeTask).toHaveBeenCalledWith(31));
    expect(toast.showToast).toHaveBeenCalledWith('انجام ثبت شد — منتظر بازبینی و تصمیم پزشک است.', 'success');

    labFollowupApi.listTasks.mockResolvedValue([
      { ...TASK_REVIEW, status: 'done', reviewStatus: 'pending', doneByName: 'پرستار آزمون' },
    ]);
    fireEvent.click(screen.getByText('ثبت تصمیم پزشک'));
    const textarea = await screen.findByPlaceholderText(/تکرار نوبت عصر/);
    fireEvent.change(textarea, { target: { value: 'تکرار در نوبت عصر' } });
    labFollowupApi.reviewTask.mockResolvedValue({ ok: true });
    labFollowupApi.listTasks.mockResolvedValue([
      { ...TASK_REVIEW, status: 'done', reviewStatus: 'done', reviewNote: 'تکرار در نوبت عصر', reviewedAt: { date: '1405/07/24', time: '09:00' } },
    ]);
    fireEvent.click(screen.getByText('ثبت تصمیم'));
    await waitFor(() => expect(labFollowupApi.reviewTask).toHaveBeenCalledWith(31, 'تکرار در نوبت عصر'));
  });

  it('quick task form offers the personal template chips and saves explicitly', async () => {
    stubAll();
    renderScreen();

    // Per-patient entry: the form opens with the patient pre-bound.
    fireEvent.click(await screen.findByText('بیمار الف'));
    fireEvent.click(await screen.findByText('اقدام برای این بیمار'));
    expect(await screen.findByText(/اقدام جدید برای «بیمار الف»/)).toBeTruthy();

    // The user's own configurable templates appear as one-click chips.
    const chip = await screen.findByText('پایش علائم حیاتی');
    fireEvent.click(chip);
    const titleInput = screen.getByPlaceholderText('مثلاً: پایش قند خون');
    expect(titleInput.value).toBe('پایش علائم حیاتی');

    labFollowupApi.createTask.mockResolvedValue({ id: 99 });
    labFollowupApi.listTasks.mockResolvedValue([]);
    fireEvent.click(screen.getByText('ثبت اقدام'));
    await waitFor(() => expect(labFollowupApi.createTask).toHaveBeenCalled());
    const call = labFollowupApi.createTask.mock.calls[0][0];
    expect(call.title).toBe('پایش علائم حیاتی');
    expect(call.patientId).toBe(11);
    expect(call.dueDate).toBeTruthy();
  });

  it('hides patient cards that another user owns (board comes verbatim from the API)', async () => {
    stubAll();
    workstationApi.board.mockResolvedValue([PATIENT_B]);
    renderScreen();
    await screen.findByText('بیمار ب');
    expect(screen.queryByText('بیمار الف')).toBeNull();
  });
});
