import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AttentionPanel from '../AttentionPanel.jsx';

// «مرکز پیگیری» — the in-app follow-up center: honest sections over the
// user-scoped attention data, the opt-in lead-window setting, the
// «جدید از آخرین اجرا» marker, and marking the reminder feed seen when the
// panel is open. API layer mocked; the backend contract is covered by
// backend/test/notifier.test.js.

const { notificationsApi, toast } = vi.hoisted(() => ({
  notificationsApi: {
    feed: vi.fn(),
    markSeen: vi.fn(async () => ({ seen: 0 })),
    saveSettings: vi.fn(async () => ({})),
  },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ notificationsApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../common/Icon.jsx', () => ({ default: ({ name }) => <i data-icon={name} /> }));

const ATTENTION = {
  scopePatients: 2,
  settings: { dueSoonMinutes: null },
  dueArrived: [
    {
      id: 41, patientId: 11, patientName: 'بیمار الف', title: 'کنترل فشار', dueDate: '2026-10-15',
      dueDateDisplay: '1405/07/23', dueTime: '09:30', overdue: true, priority: 'normal',
      assignedToName: 'پرستار نمونه', reviewRequired: false, reviewStatus: null, notified: false,
    },
    {
      id: 42, patientId: 12, patientName: 'بیمار ب', title: 'پایش قند', dueDate: '2026-10-16',
      dueDateDisplay: '1405/07/24', dueTime: '', overdue: false, priority: 'important',
      assignedToName: null, reviewRequired: true, reviewStatus: 'pending', notified: true,
    },
  ],
  dueSoon: [],
  awaitingReview: [
    {
      id: 41, patientId: 11, patientName: 'بیمار الف', title: 'کنترل فشار', dueDate: '2026-10-15',
      dueDateDisplay: '1405/07/23', dueTime: '09:30', priority: 'normal', assignedToName: 'پرستار نمونه',
      reviewRequired: true, reviewStatus: 'pending', status: 'done', doneByName: 'پرستار نمونه',
      doneAt: { at: '2026-10-16 06:00:00', date: '1405/07/24', time: '09:30' },
    },
  ],
  unreviewedResults: [
    {
      id: 7, patientId: 11, patientName: 'بیمار الف', requestTitle: 'آزمایش خون', category: 'lab',
      isAbnormal: true, receivedAt: { at: 'x', date: '1405/07/24', time: '10:15' },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  // Calm default for every test; the seen-marking test overrides it.
  notificationsApi.feed.mockResolvedValue({ unseenCount: 0, recent: [] });
});

describe('AttentionPanel', () => {
  it('shows the collapsed summary counts by default', () => {
    render(
      <MemoryRouter>
        <AttentionPanel attention={ATTENTION} onOpenPatient={() => {}} />
      </MemoryRouter>
    );
    expect(screen.getByTestId('attention-panel')).toBeTruthy();
    expect(screen.getByText(/2 سررسیدرسیده/)).toBeTruthy();
    expect(screen.getByText(/1 در انتظار تصمیم پزشک/)).toBeTruthy();
    expect(screen.getByText(/1 نتیجهٔ بررسی‌نشده/)).toBeTruthy();
    expect(screen.queryByText('کنترل فشار')).toBeNull();
  });

  it('expands and renders honest sections with links to real work', async () => {
    render(
      <MemoryRouter>
        <AttentionPanel attention={ATTENTION} onOpenPatient={() => {}} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText('مرکز پیگیری'));
    expect(await screen.findAllByText('کنترل فشار')).toBeTruthy(); // in both due-arrived and review queues
    expect(screen.getByText(/جدید از آخرین اجرا/)).toBeTruthy();
    expect(screen.getByText(/عقب‌افتاده/)).toBeTruthy();
    // اجرا شده — تصمیم باقی است: the execution/review split stays visible.
    expect(screen.getByText(/اجرا شده — تصمیم باقی است/)).toBeTruthy();
    expect(screen.getByText(/غیرطبیعی \(پرچم دستی\)/)).toBeTruthy();
    expect(screen.getAllByText(/پرستار نمونه/).length).toBeGreaterThanOrEqual(1);
  });

  it('marks the reminder feed seen once the center is open', async () => {
    notificationsApi.feed.mockResolvedValue({
      unseenCount: 2,
      recent: [
        { id: 1, status: 'delivered', seenAt: null },
        { id: 2, status: 'failed', seenAt: null },
        { id: 3, status: 'superseded', seenAt: null },
      ],
    });
    render(
      <MemoryRouter>
        <AttentionPanel attention={ATTENTION} onOpenPatient={() => {}} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText('مرکز پیگیری'));
    await waitFor(() => expect(notificationsApi.markSeen).toHaveBeenCalled());
    const ids = notificationsApi.markSeen.mock.calls[0][0];
    expect(ids).toEqual([1, 2]);
  });

  it('saves the lead-window setting and restores on failure', async () => {
    notificationsApi.saveSettings.mockRejectedValueOnce(new Error('خطای شبکه'));
    render(
      <MemoryRouter>
        <AttentionPanel attention={ATTENTION} onOpenPatient={() => {}} />
      </MemoryRouter>
    );
    const select = screen.getByTitle(/فقط اگر خودتان بازه تعیین کنید/);
    fireEvent.change(select, { target: { value: '60' } });
    await waitFor(() => expect(notificationsApi.saveSettings).toHaveBeenCalledWith(60));
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
    await waitFor(() => expect(select.value).toBe('')); // reverted to the stored setting
  });

  it('shows the calm empty state when nothing needs attention', () => {
    render(
      <MemoryRouter>
        <AttentionPanel attention={{ scopePatients: 1, settings: { dueSoonMinutes: null }, dueArrived: [], dueSoon: [], awaitingReview: [], unreviewedResults: [] }} onOpenPatient={() => {}} />
      </MemoryRouter>
    );
    expect(screen.getByText(/مورد نیازمند توجه ثبت نشده/)).toBeTruthy();
  });
});
