import { ApiError } from './client.js';

// «پرتال بیمار» — the PATIENT-side API client. Deliberately separate from
// client.js (the staff client):
//   * no refresh-on-401 — the patient session (dc_pat, 12h) has no refresh
//     token; a 401 simply means "not signed in" and PortalApp shows the login
//     page (the caller decides, this layer only throws);
//   * its OWN double-submit CSRF pair: the readable dc_pat_csrf cookie is
//     echoed in X-CSRF-Token on every state-changing request. It never reads
//     or sends the staff dc_csrf.
// Errors are the same ApiError the staff client throws (message = the
// server's Persian {error}, status = HTTP status; 0 = network failure).

const BASE = '/api';

const NETWORK_ERROR = 'ارتباط با سرور برقرار نشد؛ اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.';

// The cookie must be visible to document.cookie on the portal pages for the
// echo to work (see the WS3 report: the server's cookie path decides that).
function patientCsrf() {
  const match = document.cookie.match(/(?:^|; )dc_pat_csrf=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
}

function messageFor(status, data) {
  if (data?.error) return data.error;
  if (status === 502 || status === 503 || status === 504) return 'سرور در دسترس نیست؛ چند لحظه بعد دوباره تلاش کنید.';
  return `خطای سرور (${status})`;
}

async function request(path, { method = 'GET', body, isForm = false } = {}) {
  const headers = {};
  if (method !== 'GET') {
    // A FormData body must NOT get a JSON content type — the browser sets the
    // multipart boundary itself (same contract as the staff client's upload).
    if (!isForm) headers['Content-Type'] = 'application/json';
    const csrf = patientCsrf();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(NETWORK_ERROR, 0);
  }
  const isJson = res.headers?.get?.('content-type')?.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) throw new ApiError(messageFor(res.status, data), res.status);
  return data;
}

export const pGet = (path) => request(path);
export const pPost = (path, body) => request(path, { method: 'POST', body: body ?? {} });
export const pDelete = (path) => request(path, { method: 'DELETE' });

// Multipart upload — pPost is JSON-only, so files go through this raw helper:
// the SAME CSRF echo + credentials, but the body is a FormData (the browser
// sets the multipart boundary; a manual Content-Type would corrupt it).
export function pUpload(path, file, fields = {}) {
  const fd = new FormData();
  fd.append('file', file);
  for (const [key, value] of Object.entries(fields)) {
    if (value != null && value !== '') fd.append(key, value);
  }
  return request(path, { method: 'POST', body: fd, isForm: true });
}

export const portalAuthApi = {
  // Phone/code are sent with Latin digits — the pages normalize first.
  login: (phone, code) => pPost('/portal/login', { phone, code }),
  logout: () => pPost('/portal/logout'),
  me: () => pGet('/portal/me'),
};

export const portalApi = {
  overview: () => pGet('/portal/me/overview'),
  // Reading the thread marks the clinic's replies as seen (server side).
  messages: () => pGet('/portal/me/messages'),
  sendMessage: (body) => pPost('/portal/me/messages', { body }),
  appointmentRequests: () => pGet('/portal/me/appointment-requests'),
  requestAppointment: (data) => pPost('/portal/me/appointment-requests', data),
  vitals: () => pGet('/portal/me/vitals'),
  saveVitals: (data) => pPost('/portal/me/vitals', data),
  // «فایل‌ها» (M13) — the patient's own reference files for the doctor
  // (PNG/JPEG/WebP/PDF, ≤12MB). The content link is opened in a new tab — the
  // dc_pat cookie rides the request, so a plain URL is enough.
  uploads: () => pGet('/portal/me/uploads'),
  uploadFile: (file, { name, note } = {}) => pUpload('/portal/me/uploads', file, { name, note }),
  uploadContentUrl: (id) => `/api/portal/me/uploads/${id}/content`,
  deleteUpload: (id) => pDelete(`/portal/me/uploads/${id}`),
  // «هزینه‌ها و پرداخت‌ها» — a display-only read of the patient's own ledger;
  // there is no payment flow (settlement happens at the front desk).
  billing: () => pGet('/portal/me/billing'),
  // «فاکتورها» (M16) — issued invoices only (drafts are the clinic's internal
  // working documents); read-only, plain fields.
  invoices: () => pGet('/portal/me/invoices'),
  // «آموزش سلامت» (M16/D6) — the staff-shared education shelf (SNAPSHOT
  // copies; see modules/education for the privacy rules).
  education: () => pGet('/portal/me/education'),
  // Self-cancel a scheduled appointment. 409 = the 24-hour rule (or the row is
  // no longer 'scheduled') — the server message tells the patient to call.
  cancelAppointment: (id) => pPost(`/portal/me/appointments/${id}/cancel`),
};
