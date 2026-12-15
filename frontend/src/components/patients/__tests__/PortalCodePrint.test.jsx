import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, waitFor, within, cleanup } from '@testing-library/react';
import PortalCodePrint from '../prints/PortalCodePrint.jsx';

// «برگ دسترسی پرتال بیمار» (M11 WS2) — the printed access-code sheet:
//   • doctrine: NO code in hand → NO sheet (component renders null);
//   • with a just-issued code: letterhead title, patient name/code, the
//     login phone, the 8-digit code VERY large and grouped (۴+۴), the Jalali
//     expiry, the two plain-Persian login-guide lines;
//   • the sheet is a .dc-print-only twin portaled to <body> (the host card
//     sits inside the print-hidden tab panel) and it marks <body> with the
//     print-isolation scope class while mounted;
//   • the QR: fetched once from /clinic-lan — rendered ONLY when a portal
//     URL exists (admin opener + LAN mode live), else the graceful hint.
//
// Queries are scoped: the preview lives in the render container, the print
// twin is a <body> child — every text exists TWICE in the document, so bare
// getByText calls would (correctly) find multiple matches.

const { clinicLanApi, qr } = vi.hoisted(() => ({
  clinicLanApi: { get: vi.fn(), save: vi.fn() },
  qr: { toDataURL: vi.fn() },
}));

vi.mock('qrcode', () => ({ default: qr }));
vi.mock('../../../api/resources.js', () => ({ clinicLanApi }));
vi.mock('../../../context/PreferencesContext.jsx', () => ({
  useClinicInfo: () => ({ clinicName: 'درمانگاه شفا', clinicPhone: '021-44445555', clinicAddress: '' }),
}));

const PATIENT = { id: 7, name: 'مریم احمدی', code: '1207', phone: '09121234567' };
const ISSUED = {
  code: '87654321',
  codeDisplay: '8765 4321',
  phone: '09121234567',
  expiresAt: '2027-05-08 00:00:00',
  expiresAtDisplay: { at: '2027-05-08 00:00:00', date: '2027/02/18', time: '00:00' },
};
const LAN_URL = 'http://192.168.1.5:8800/portal';
const QR_HINT = 'برای QR، حالت مطب را در تنظیمات فعال کنید';
const SCOPE = 'dc-print-portal-code';

// The portaled .dc-print-only sheet at body level (outside the render
// container — that placement is the whole point).
const bodySheet = () => document.body.querySelector('.dc-print-only.dc-ptportal-sheet');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.classList.remove(SCOPE); // safety: unmount cleanup already does this
});

describe('PortalCodePrint — the sheet', () => {
  it('NO issued code → renders nothing at all (no code, no sheet)', () => {
    const { container } = render(<PortalCodePrint patient={PATIENT} issued={null} onClose={vi.fn()} />);
    expect(container.innerHTML).toBe('');
    expect(bodySheet()).toBeNull();
    expect(clinicLanApi.get).not.toHaveBeenCalled();
  });

  it('renders code (grouped), phone, expiry, guide — on screen AND on the body-level print sheet', async () => {
    clinicLanApi.get.mockResolvedValue({ urls: [] });
    const { container } = render(<PortalCodePrint patient={PATIENT} issued={ISSUED} onClose={vi.fn()} />);
    const ui = within(container);

    // On-screen preview panel.
    expect(ui.getByRole('heading', { name: 'برگ دسترسی پرتال' })).toBeTruthy();
    expect(ui.getByText('برگ دسترسی پرتال بیمار')).toBeTruthy();
    expect(ui.getByText('مریم احمدی')).toBeTruthy();
    expect(ui.getByText('1207')).toBeTruthy();
    expect(ui.getByText('09121234567')).toBeTruthy();
    expect(ui.getByText('2027/02/18')).toBeTruthy();
    expect(ui.getByText('۱. در گوشی خود به Wi-Fi مطب وصل شوید و آدرس پایین را باز کنید.')).toBeTruthy();
    expect(ui.getByText('۲. شماره موبایل بالا و همین کد را وارد کنید.')).toBeTruthy();

    // The very large grouped code — exact text '8765 4321'.
    expect(ui.getByText('8765 4321').className).toContain('dc-ptportal-code');

    // The print twin lives at <body> level and carries the same content.
    const sheet = bodySheet();
    expect(sheet).toBeTruthy();
    expect(sheet.className).toContain('dc-print-only');
    expect(sheet.textContent).toContain('8765 4321');
    expect(sheet.textContent).toContain('09121234567');
    expect(sheet.textContent).toContain('2027/02/18');
    expect(sheet.textContent).toContain('مریم احمدی');
    expect(sheet.querySelector('.dc-ptportal-code').textContent).toBe('8765 4321');

    // Print isolation scope is on <body> while mounted, and leaves on close.
    expect(document.body.classList.contains(SCOPE)).toBe(true);
    cleanup();
    expect(document.body.classList.contains(SCOPE)).toBe(false);
  });

  it('a raw 8-digit code (no codeDisplay) still groups 4+4', async () => {
    clinicLanApi.get.mockResolvedValue({ urls: [] });
    const { container } = render(
      <PortalCodePrint patient={PATIENT} issued={{ ...ISSUED, codeDisplay: undefined }} onClose={vi.fn()} />
    );
    expect(within(container).getByText('8765 4321')).toBeTruthy();
  });
});

describe('PortalCodePrint — the QR block', () => {
  it('with a live LAN url: QR image + the url (fetched once)', async () => {
    clinicLanApi.get.mockResolvedValue({ urls: [LAN_URL] });
    qr.toDataURL.mockResolvedValue('data:image/png;base64,QR');
    const { container } = render(<PortalCodePrint patient={PATIENT} issued={ISSUED} onClose={vi.fn()} />);

    await waitFor(() => expect(bodySheet().querySelector('img')).toBeTruthy());
    expect(container.querySelector('img')).toBeTruthy(); // the on-screen twin
    expect(bodySheet().querySelector('img').src).toBe('data:image/png;base64,QR');
    expect(within(container).getByText(LAN_URL)).toBeTruthy();
    expect(within(container).queryByText(QR_HINT)).toBeNull();
    expect(clinicLanApi.get).toHaveBeenCalledTimes(1);
    expect(qr.toDataURL).toHaveBeenCalledWith(LAN_URL, { margin: 1, width: 200 });
  });

  it('no urls (LAN mode off / non-admin 403): the graceful hint, no image anywhere', async () => {
    clinicLanApi.get.mockResolvedValue({ urls: [] });
    const { container } = render(<PortalCodePrint patient={PATIENT} issued={ISSUED} onClose={vi.fn()} />);

    await waitFor(() => expect(clinicLanApi.get).toHaveBeenCalledTimes(1));
    expect(within(container).getByText(QR_HINT)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(bodySheet().querySelector('img')).toBeNull();
    expect(qr.toDataURL).not.toHaveBeenCalled();
  });

  it('a failed probe (e.g. doctor 403) degrades to the same hint — never blocks the sheet', async () => {
    clinicLanApi.get.mockRejectedValue(new Error('403'));
    const { container } = render(<PortalCodePrint patient={PATIENT} issued={ISSUED} onClose={vi.fn()} />);

    await waitFor(() => expect(within(container).getByText(QR_HINT)).toBeTruthy());
    expect(container.querySelector('img')).toBeNull();
    // The sheet itself rendered regardless.
    expect(bodySheet().textContent).toContain('8765 4321');
  });
});
