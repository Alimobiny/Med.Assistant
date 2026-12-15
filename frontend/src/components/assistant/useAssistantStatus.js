import { useEffect, useState } from 'react';
import { assistantApi } from '../../api/resources.js';

// وضعیت دستیار هوشمند (پیکربندی‌شده/غیرفعال) — با کش ماژول‌سطحی تا چند
// کامپوننت در یک صفحه (بنر + دکمه‌ها) فقط یک درخواست بزنند. بدون لاگین یا
// بدون مجوز، وضعیت «نامعلوم» می‌ماند و UI دستیار را غیرفعال نشان می‌دهد.

let cache = null;
let inflight = null;

async function fetchStatus() {
  if (cache) return cache;
  if (!inflight) {
    inflight = assistantApi
      .status()
      .then((s) => {
        cache = s;
        return s;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function resetAssistantStatus() {
  cache = null;
}

export function useAssistantStatus() {
  const [status, setStatus] = useState(cache);
  useEffect(() => {
    let alive = true;
    fetchStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus({ enabled: false, unavailable: true }));
    return () => {
      alive = false;
    };
  }, []);
  return status || { enabled: false, loading: true };
}
