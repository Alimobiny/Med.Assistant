const BASE = '/api';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function getCookie(name) {
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : '';
}

// Single-flight refresh: if several requests hit a 401 at once, they all await
// the same /auth/refresh call rather than stampeding it.
let refreshPromise = null;
function refreshOnce() {
  if (!refreshPromise) {
    refreshPromise = fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function buildHeaders(method, isForm) {
  const headers = {};
  if (!isForm && method !== 'GET') headers['Content-Type'] = 'application/json';
  // Double-submit CSRF token for state-changing requests.
  if (method !== 'GET') {
    const csrf = getCookie('dc_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  return headers;
}

async function rawFetch(path, { method = 'GET', body, isForm = false } = {}) {
  return fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    headers: buildHeaders(method, isForm),
    body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
}

// Turn a non-OK response into a clear, actionable message. A reverse proxy / CDN
// in front of the app answers 413/502/504 with an HTML page (no JSON `error`),
// so without this the user just sees a bare status code and can't tell a real
// server error from "your upload was too big for the proxy".
function messageFor(status, data) {
  if (data?.error) return data.error;
  if (status === 413) return 'حجم درخواست از سقف مجاز پروکسی/سرور بیشتر است.';
  if (status === 502 || status === 503 || status === 504) return 'سرور در دسترس نیست یا زمان پاسخ‌گویی تمام شد؛ دوباره تلاش کنید.';
  return `خطای سرور (${status})`;
}

// fetch() rejects (rather than resolving) only on a transport-level failure:
// no network, DNS/TLS error, or the connection dropped mid-request. Give that a
// human message instead of the browser's cryptic "Failed to fetch".
function asNetworkError(err) {
  if (err instanceof ApiError) return err;
  return new ApiError('ارتباط با سرور برقرار نشد؛ اتصال شبکه را بررسی کنید.', 0);
}

async function parse(res) {
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) throw new ApiError(messageFor(res.status, data), res.status);
  return data;
}

async function request(path, opts = {}) {
  let res;
  try {
    res = await rawFetch(path, opts);
    // Access token expired? Transparently refresh once and retry — except on the
    // auth endpoints themselves (avoid recursion / masking bad credentials).
    if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh')) {
      const ok = await refreshOnce();
      if (ok) res = await rawFetch(path, opts);
    }
  } catch (err) {
    throw asNetworkError(err);
  }
  return parse(res);
}

// POST raw bytes (an ArrayBuffer/Uint8Array) with the CSRF header and the same
// single-flight refresh-on-401 as request(). Used to stream a restore archive
// up in small chunks — see backupApi.uploadArchive.
export async function postBytes(path, bytes, { params } = {}) {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  const doFetch = () => {
    const headers = { 'Content-Type': 'application/octet-stream' };
    const csrf = getCookie('dc_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return fetch(`${BASE}${path}${qs}`, { method: 'POST', credentials: 'include', headers, body: bytes });
  };
  let res;
  try {
    res = await doFetch();
    if (res.status === 401) {
      const ok = await refreshOnce();
      if (ok) res = await doFetch();
    }
  } catch (err) {
    throw asNetworkError(err);
  }
  return parse(res);
}

// Fetch a binary response (e.g. a backup file) as a Blob, reusing the same
// transparent single-flight refresh-on-401 as JSON requests. Returns the blob
// plus the server-suggested filename from Content-Disposition.
export async function download(path) {
  const doFetch = () => fetch(`${BASE}${path}`, { method: 'GET', credentials: 'include' });
  let res;
  try {
    res = await doFetch();
    if (res.status === 401) {
      const ok = await refreshOnce();
      if (ok) res = await doFetch();
    }
  } catch (err) {
    // Same Persian network message the JSON path shows, not "Failed to fetch".
    throw asNetworkError(err);
  }
  if (!res.ok) {
    let message = `خطای سرور (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* non-JSON error body */ }
    throw new ApiError(message, res.status);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/);
  return { blob, filename: match ? match[1] : 'download' };
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body: body ?? {} }),
  put: (path, body) => request(path, { method: 'PUT', body: body ?? {} }),
  patch: (path, body) => request(path, { method: 'PATCH', body: body ?? {} }),
  delete: (path) => request(path, { method: 'DELETE' }),
  upload: (path, formData) => request(path, { method: 'POST', body: formData, isForm: true }),
};
