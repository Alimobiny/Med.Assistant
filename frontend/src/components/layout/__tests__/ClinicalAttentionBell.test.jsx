import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ClinicalAttentionBell from '../ClinicalAttentionBell.jsx';

// The topbar reminder chip: reflects what the user hasn't LOOKED at yet and
// warns honestly when the OS could not show a toast. It only polls the feed —
// scheduling and dedup live in the backend, OS toasts in the Electron main
// process. Hidden while there is nothing to say (and on fetch failure).

const { notificationsApi } = vi.hoisted(() => ({
  notificationsApi: { feed: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ notificationsApi }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function renderBell() {
  return render(
    <MemoryRouter>
      <ClinicalAttentionBell />
    </MemoryRouter>
  );
}

describe('ClinicalAttentionBell', () => {
  it('stays hidden when everything is seen and healthy', async () => {
    notificationsApi.feed.mockResolvedValue({ unseenCount: 0, failedUnseen: 0 });
    renderBell();
    await waitFor(() => expect(notificationsApi.feed).toHaveBeenCalled());
    expect(screen.queryByTestId('clinical-attention-bell')).toBeNull();
  });

  it('appears with the unseen count', async () => {
    notificationsApi.feed.mockResolvedValue({ unseenCount: 3, failedUnseen: 0 });
    renderBell();
    expect(await screen.findByTestId('clinical-attention-bell')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByTitle(/3 یادآور بالینی دیده‌نشده/)).toBeTruthy();
  });

  it('warns when the OS could not show a toast', async () => {
    notificationsApi.feed.mockResolvedValue({ unseenCount: 2, failedUnseen: 1 });
    renderBell();
    const bell = await screen.findByTestId('clinical-attention-bell');
    expect(bell.getAttribute('title')).toMatch(/اعلان سیستم‌عامل نمایش داده نشد/);
  });

  it('refreshes on window focus without piling up listeners', async () => {
    notificationsApi.feed.mockResolvedValue({ unseenCount: 0, failedUnseen: 0 });
    renderBell();
    await waitFor(() => expect(notificationsApi.feed).toHaveBeenCalled());
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(notificationsApi.feed).toHaveBeenCalledTimes(2));
  });
});
