import { useEffect, useState } from 'react';

// RULES.md #6 — data shared between screens flows through ONE query cache per
// resource (the useAssistantStatus pattern, generalized, no library). A
// resource is a module-level singleton: cache + inflight dedup + ttl live
// outside React, so every consumer (modal picker, screen, prefetch) shares
// the same request. Errors are NOT cached — a failed read leaves the cache
// empty so the next mount retries, matching the per-mount retry the direct
// patientsApi.list() calls had. The hook only surfaces { data, error,
// loading }; toasting the ApiError stays the consumer's job, as before.

export function createResource(fetcher, { ttlMs = 30000 } = {}) {
  let cache = null; // { data, at } — null means nothing usable is cached
  let inflight = null;

  const fresh = () => cache !== null && Date.now() - cache.at < ttlMs;

  function read() {
    if (fresh()) return Promise.resolve(cache.data);
    if (!inflight) {
      inflight = fetcher()
        .then((data) => {
          cache = { data, at: Date.now() };
          return data;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  return {
    read,
    // Fire-and-forget warm-up for a screen the user is about to open.
    prefetch() {
      read().catch(() => {});
    },
    // Drop the cache so the next read refetches — call after writes that
    // change the data (e.g. patient create). A fetch already in flight is
    // left alone; its result simply becomes the new cache.
    invalidate() {
      cache = null;
    },
  };
}

export function useResource(resource, { enabled = true } = {}) {
  // enabled=false keeps a picker-bearing modal from fetching a list it will
  // never show (e.g. EncounterFormModal bound to a fixed patient or editing a
  // saved visit — same condition the direct call used to guard on).
  const [state, setState] = useState({ data: undefined, error: null, loading: enabled });

  useEffect(() => {
    if (!enabled) {
      setState((s) => (s.loading || s.data !== undefined || s.error !== null
        ? { data: undefined, error: null, loading: false }
        : s));
      return undefined;
    }
    let alive = true;
    resource
      .read()
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch((error) => alive && setState({ data: undefined, error, loading: false }));
    return () => {
      alive = false;
    };
  }, [resource, enabled]);

  return state;
}
