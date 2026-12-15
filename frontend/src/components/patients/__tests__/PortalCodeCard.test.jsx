import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import PortalCodeCard from '../PortalCodeCard.jsx';

// «دسترسی پرتال بیمار» — the one-time access code. The plaintext appears
// exactly once after issuing (no GET exists), with copy, phone reminder,
// expiry and the one-time warning; revoking confirms first, toasts the
// revoked count and clears the display. The issue/revoke buttons need
// patients:edit.
// M11 WS2: while the code is in hand, «چاپ برگ دسترسی» opens the printable
// access sheet — and only then (no code → no sheet, mirrored below).

const { portalStaffApi, clinicLanApi, toast, auth, confirmMock } = vi.hoisted(() => ({
  portalStaffApi: { issueCode: vi.fn(), revokeCode: vi.fn() },
  // The print sheet's one-shot clinic-LAN probe (LAN off in these fixtures).
  clinicLanApi: { get: vi.fn().mockResolvedValue({ urls: [] }), save: vi.fn() },
  toast: { showToast: vi.fn(), showError: vi.fn() },
  auth: { can: () => true },
  confirmMock: vi.fn(),
}));

vi.mock('../../../api/resources.js', () => ({ portalStaffApi, clinicLanApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => confirmMock }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: (m, l) => auth.can(m, l), user: { role: 'doctor', name: 'دکتر آزمون' } }),
}));

const PATIENT = { id: 7, name: 'مریم احمدی', code: '1207', phone: '09121234567' };

const ISSUED = {
  code: '87654321',
  codeDisplay: '8765 4321',
  phone: '09121234567',
  expiresAt: '2027-05-08 00:00:00',
  expiresAtDisplay: { at: '2027-05-08 00:00:00', date: '2027/02/18', time: '00:00' },
};

const ONCE_WARNING = 'این کد فقط یک بار نمایش داده می‌شود؛ آن را چاپ یا یادداشت کنید.';

const renderCard = (props = {}) => render(<PortalCodeCard patient={PATIENT} {...props} />);

beforeEach(() => {
  auth.can = () => true;
  confirmMock.mockReset();
  portalStaffApi.issueCode.mockReset();
  portalStaffApi.issueCode.mockResolvedValue(ISSUED);
  portalStaffApi.revokeCode.mockReset();
  portalStaffApi.revokeCode.mockResolvedValue({ revoked: 2 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PortalCodeCard — issuing', () => {
  it('shows the phone that will be used and the validity choice (default ۶ ماه)', () => {
    renderCard();

    expect(screen.getByRole('heading', { name: 'دسترسی پرتال بیمار' })).toBeTruthy();
    expect(screen.getByText('09121234567')).toBeTruthy();
    expect(screen.getByText('بیمار با این شماره و کدی که صادر می‌کنید وارد پرتال می‌شود.')).toBeTruthy();
    expect(screen.getByDisplayValue('۶ ماه')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'صدور کد دسترسی' })).toBeTruthy();
  });

  it('issues with the chosen validity and shows the ONE-TIME code display', async () => {
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));

    await waitFor(() => expect(portalStaffApi.issueCode).toHaveBeenCalledWith(7, { expiresInDays: 180 }));
    expect(await screen.findByText('8765 4321')).toBeTruthy();
    expect(screen.getByText(ONCE_WARNING)).toBeTruthy();
    expect(screen.getByText(/با این شماره وارد می‌شود:/)).toBeTruthy();
    expect(screen.getByText('2027/02/18')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'کپی کد' })).toBeTruthy();
  });

  it('hands the one-time payload to onCodeIssued (print-ready for a later WS)', async () => {
    const onCodeIssued = vi.fn();
    renderCard({ onCodeIssued });

    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));

    await waitFor(() => expect(onCodeIssued).toHaveBeenCalledWith(ISSUED));
  });

  it('copies the raw code via the clipboard API', async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));
    fireEvent.click(await screen.findByRole('button', { name: 'کپی کد' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('87654321'));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('کد کپی شد.'));
  });
});

describe('PortalCodeCard — revoking', () => {
  it('confirms first, then revokes, toasts the count and clears the code', async () => {
    confirmMock.mockResolvedValue(true);
    renderCard();

    // Issue first so the one-time display is on screen.
    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));
    await screen.findByText('8765 4321');

    fireEvent.click(screen.getByRole('button', { name: 'ابطال کدهای فعال' }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(portalStaffApi.revokeCode).toHaveBeenCalledWith(7));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('2 کد دسترسی باطل شد.'));
    expect(screen.queryByText('8765 4321')).toBeNull();
  });

  it('a cancelled confirmation never calls the API', async () => {
    confirmMock.mockResolvedValue(false);
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'ابطال کدهای فعال' }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(portalStaffApi.revokeCode).not.toHaveBeenCalled();
  });
});

describe('PortalCodeCard — gating & missing phone', () => {
  it('hides the issue and revoke buttons without patients:edit', () => {
    auth.can = (m, l) => !(m === 'patients' && l === 'edit');
    renderCard();

    expect(screen.queryByRole('button', { name: 'صدور کد دسترسی' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ابطال کدهای فعال' })).toBeNull();
  });

  it('explains when the record has no phone and refuses to issue', () => {
    renderCard({ patient: { ...PATIENT, phone: '' } });

    expect(screen.getByText('ثبت نشده')).toBeTruthy();
    expect(screen.getByText(/ابتدا آن را در «ویرایش» اطلاعات بیمار وارد کنید/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'صدور کد دسترسی' })).toBeNull();
    expect(portalStaffApi.issueCode).not.toHaveBeenCalled();
  });
});

describe('PortalCodeCard — the printed access sheet (M11 WS2)', () => {
  it('no code in hand → no print button and no sheet', () => {
    renderCard();

    expect(screen.queryByRole('button', { name: 'چاپ برگ دسترسی' })).toBeNull();
    expect(document.body.querySelector('.dc-print-only.dc-ptportal-sheet')).toBeNull();
  });

  it('after issuing: چاپ برگ دسترسی opens the sheet; closing hides it again', async () => {
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));
    fireEvent.click(await screen.findByRole('button', { name: 'چاپ برگ دسترسی' }));

    // The sheet opened: preview panel + the body-level print twin.
    expect(screen.getByRole('heading', { name: 'برگ دسترسی پرتال' })).toBeTruthy();
    const sheet = document.body.querySelector('.dc-print-only.dc-ptportal-sheet');
    expect(sheet).toBeTruthy();
    expect(sheet.textContent).toContain('8765 4321');

    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'برگ دسترسی پرتال' })).toBeNull();
      expect(document.body.querySelector('.dc-print-only.dc-ptportal-sheet')).toBeNull();
    });
  });

  it('revoking unmounts the sheet with the code (no code → no print)', async () => {
    confirmMock.mockResolvedValue(true);
    renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'صدور کد دسترسی' }));
    fireEvent.click(await screen.findByRole('button', { name: 'چاپ برگ دسترسی' }));
    expect(document.body.querySelector('.dc-print-only.dc-ptportal-sheet')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'ابطال کدهای فعال' }));
    await waitFor(() => expect(screen.queryByText('8765 4321')).toBeNull());
    expect(screen.queryByRole('heading', { name: 'برگ دسترسی پرتال' })).toBeNull();
    expect(document.body.querySelector('.dc-print-only.dc-ptportal-sheet')).toBeNull();
  });
});
