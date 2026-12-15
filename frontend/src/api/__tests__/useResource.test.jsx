import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { createResource, useResource } from '../useResource.js';

// RULES.md #6 — the shared query-cache primitive (the useAssistantStatus
// pattern generalized). These tests pin the cache contract the pickers rely
// on: ttl window, inflight dedup, invalidate-after-write, error surfacing
// without error caching, prefetch warm-up, and the enabled=false guard that
// keeps bound-patient modals from fetching a list they never show.
// Each test builds its OWN resource, so the module-level cache never leaks
// between tests.

afterEach(cleanup);

function sleeperResource(ttlMs) {
  const fetcher = vi.fn(() => Promise.resolve([{ id: 1, name: 'بیمار' }]));
  return { fetcher, resource: createResource(fetcher, { ttlMs }) };
}

describe('useResource', () => {
  it('caches: a second mount within the ttl does not refetch', async () => {
    const { fetcher, resource } = sleeperResource(30000);

    const first = renderHook(() => useResource(resource));
    await waitFor(() => expect(first.result.current.data).toEqual([{ id: 1, name: 'بیمار' }]));
    expect(first.result.current.loading).toBe(false);
    first.unmount();

    const second = renderHook(() => useResource(resource));
    await waitFor(() => expect(second.result.current.data).toEqual([{ id: 1, name: 'بیمار' }]));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('dedups inflight: two concurrent mounts share one fetch', async () => {
    const { fetcher, resource } = sleeperResource(30000);

    const a = renderHook(() => useResource(resource));
    const b = renderHook(() => useResource(resource));

    await waitFor(() => expect(a.result.current.data).toEqual([{ id: 1, name: 'بیمار' }]));
    await waitFor(() => expect(b.result.current.data).toEqual([{ id: 1, name: 'بیمار' }]));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('invalidate() forces the next mount to refetch', async () => {
    const { fetcher, resource } = sleeperResource(30000);

    const first = renderHook(() => useResource(resource));
    await waitFor(() => expect(first.result.current.data).toBeTruthy());
    first.unmount();

    resource.invalidate();

    const second = renderHook(() => useResource(resource));
    await waitFor(() => expect(second.result.current.data).toBeTruthy());
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('surfaces the error and retries on the next read (errors are not cached)', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue([{ id: 2 }]);
    const resource = createResource(fetcher);

    const failed = renderHook(() => useResource(resource));
    await waitFor(() => expect(failed.result.current.error).toBeInstanceOf(Error));
    expect(failed.result.current.error.message).toBe('boom');
    expect(failed.result.current.data).toBeUndefined();
    expect(failed.result.current.loading).toBe(false);
    failed.unmount();

    const retried = renderHook(() => useResource(resource));
    await waitFor(() => expect(retried.result.current.data).toEqual([{ id: 2 }]));
    expect(retried.result.current.error).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refetches once the ttl has expired', async () => {
    const { fetcher, resource } = sleeperResource(10);

    const first = renderHook(() => useResource(resource));
    await waitFor(() => expect(first.result.current.data).toBeTruthy());
    first.unmount();

    await new Promise((r) => setTimeout(r, 25));

    const second = renderHook(() => useResource(resource));
    await waitFor(() => expect(second.result.current.data).toBeTruthy());
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('prefetch() warms the cache so the first mount does not fetch', async () => {
    const { fetcher, resource } = sleeperResource(30000);

    resource.prefetch();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    const mounted = renderHook(() => useResource(resource));
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    expect(mounted.result.current.data).toEqual([{ id: 1, name: 'بیمار' }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('enabled=false never reads the resource and stays idle', async () => {
    const { fetcher, resource } = sleeperResource(30000);

    const idle = renderHook(({ on }) => useResource(resource, { enabled: on }), {
      initialProps: { on: false },
    });
    // Give a would-be effect a chance to fire.
    await new Promise((r) => setTimeout(r, 10));

    expect(fetcher).not.toHaveBeenCalled();
    expect(idle.result.current).toEqual({ data: undefined, error: null, loading: false });
  });
});
