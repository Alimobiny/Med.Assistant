import { afterEach, describe, expect, it, vi } from 'vitest';
import { pGet, pPost, pUpload } from '../portal.js';
import { ApiError } from '../client.js';

// The patient-portal client: its OWN CSRF pair (dc_pat_csrf echoed in
// X-CSRF-Token — never the staff dc_csrf), cookies always included, and
// NO refresh-on-401 (the patient session has no refresh token — a 401 is
// simply thrown and PortalApp decides). fetch is stubbed with plain objects
// so the test never depends on a live Response implementation.

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

// A minimal Response stand-in: status, ok, JSON body, content-type header.
const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (name === 'content-type' ? 'application/json' : null) },
  json: async () => body,
});

const setCsrfCookie = (value) => {
  document.cookie = `dc_pat_csrf=${value}`;
};
const clearCookies = () => {
  document.cookie = 'dc_pat_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
};

afterEach(() => {
  fetchMock.mockReset();
  clearCookies();
});

describe('portal client — patient surface', () => {
  it('POST sends cookies + JSON and echoes dc_pat_csrf in X-CSRF-Token', async () => {
    setCsrfCookie('pat-token-1');
    fetchMock.mockResolvedValueOnce(jsonResponse(201, { id: 5 }));

    await pPost('/portal/me/messages', { body: 'سلام' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/portal/me/messages');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers['X-CSRF-Token']).toBe('pat-token-1');
    expect(init.body).toBe(JSON.stringify({ body: 'سلام' }));
  });

  it('GET carries no CSRF header and returns the parsed body', async () => {
    setCsrfCookie('pat-token-2');
    fetchMock.mockResolvedValueOnce(jsonResponse(200, [{ id: 1, bpSys: 120 }]));

    const rows = await pGet('/portal/me/vitals');

    expect(rows).toEqual([{ id: 1, bpSys: 120 }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/portal/me/vitals');
    expect(init.credentials).toBe('include');
    expect(init.headers['X-CSRF-Token']).toBeUndefined();
  });

  it('a 401 throws ApiError with the server message — and NO auto-refresh retry', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: 'ورود بیمار انجام نشده است.' }));

    const err = await pGet('/portal/me').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.message).toBe('ورود بیمار انجام نشده است.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a non-JSON/HTML error body still becomes a Persian message with the status', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(502, null));

    const err = await pGet('/portal/me/overview').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(502);
    expect(err.message).toBe('سرور در دسترس نیست؛ چند لحظه بعد دوباره تلاش کنید.');
  });

  it('a network failure becomes the Persian connection message with status 0', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const err = await pGet('/portal/me/overview').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.message).toContain('ارتباط با سرور برقرار نشد');
  });

  it('pUpload sends a multipart FormData (file + fields) with the CSRF echo and no JSON content-type', async () => {
    setCsrfCookie('pat-token-3');
    fetchMock.mockResolvedValueOnce(jsonResponse(201, { id: 5, name: 'رادیوگرافی' }));
    const file = new File(['file-bytes'], 'panorama.png', { type: 'image/png' });

    const saved = await pUpload('/portal/me/uploads', file, { name: 'رادیوگرافی', note: '' });

    expect(saved).toEqual({ id: 5, name: 'رادیوگرافی' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/portal/me/uploads');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    // The browser sets the multipart boundary — a manual content-type would
    // corrupt it, so the client must leave it out entirely.
    expect(init.headers['Content-Type']).toBeUndefined();
    expect(init.headers['X-CSRF-Token']).toBe('pat-token-3');
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get('file')).toBe(file);
    expect(init.body.get('name')).toBe('رادیوگرافی');
    // Empty optional fields are not appended at all.
    expect(init.body.get('note')).toBeNull();
  });
});
