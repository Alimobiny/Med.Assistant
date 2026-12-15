import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import ClinicLanCard from '../ClinicLanCard.jsx';

// «حالت مطب (Wi-Fi)» — the Settings card of clinic-LAN mode (M11 WS2):
//   • honest badge: «فعال» only when the server positively says lanActive
//     (with the live port in the badge), otherwise «غیرفعال»;
//   • the permanent security warning + cloud note never leave the card;
//   • pendingRestart / disabledByEnv get their own notices;
//   • the form: toggle + port (port only while enabled) → save PUTs
//     {enabled, port} exactly, toasts and re-renders from the PUT answer;
//   • live urls render with a QR per url (qrcode mocked — one dataURL).

const { clinicLanApi, toast, qr } = vi.hoisted(() => ({
  clinicLanApi: { get: vi.fn(), save: vi.fn() },
  toast: { showToast: vi.fn(), showError: vi.fn() },
  qr: { toDataURL: vi.fn() },
}));

vi.mock('qrcode', () => ({ default: qr }));
vi.mock('../../../api/resources.js', () => ({ clinicLanApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const OFF = {
  saved: null,
  effective: { lanActive: false, host: '127.0.0.1', port: 53123 },
  urls: [],
  disabledByEnv: false,
  pendingRestart: false,
};
const ON = {
  saved: { enabled: true, port: 8800 },
  effective: { lanActive: true, host: '0.0.0.0', port: 8800 },
  urls: ['http://192.168.1.5:8800/portal', 'http://10.0.0.7:8800/portal'],
  disabledByEnv: false,
  pendingRestart: false,
};

const TITLE = 'حالت مطب (Wi-Fi)';
const WARNING = 'دسترسی فقط از شبکهٔ مطب ممکن است.';
const RESTART_NOTICE = 'تنظیم جدید ذخیره شده؛ برای اعمال، برنامه را بسته و دوباره باز کنید.';
const ENV_NOTE = 'به‌صورت امنیتی از سمت متغیر محیطی غیرفعال شده (DC_CLINIC_LAN_DISABLED)';
const QR_CAPTION = 'این آدرس را با دوربین گوشی در مطب اسکن کنید';

const card = () => document.querySelector('.dc-lan-card');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ClinicLanCard — states render', () => {
  it('off state: badge غیرفعال, security warning, no urls block; form seeds from saved', async () => {
    clinicLanApi.get.mockResolvedValue(OFF);
    render(<ClinicLanCard />);

    expect(screen.getByRole('heading', { name: TITLE })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('غیرفعال')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain(WARNING);
    expect(screen.getByText(/نسخهٔ ابری آینده/)).toBeTruthy();
    expect(screen.queryByText(QR_CAPTION)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    // The toggle renders unchecked; the port input is hidden while disabled.
    expect(screen.getByRole('checkbox', { name: /فعال‌سازی دسترسی از Wi-Fi مطب/ })).toBeTruthy();
    expect(screen.queryByRole('spinbutton', { name: 'پورت حالت مطب' })).toBeNull();
    expect(clinicLanApi.get).toHaveBeenCalledTimes(1);
  });

  it('live state: فعال badge with the live port, every url + a QR each, caption', async () => {
    clinicLanApi.get.mockResolvedValue(ON);
    qr.toDataURL.mockResolvedValue('data:image/png;base64,QR1');
    render(<ClinicLanCard />);

    expect(
      await screen.findByText('فعال — روی Wi-Fi مطب در دسترس است (پورت 8800)')
    ).toBeTruthy();
    // Both URLs render (bdi, LTR) and a QR image appears for each.
    expect((await screen.findAllByRole('img')).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('http://192.168.1.5:8800/portal')).toBeTruthy();
    expect(screen.getByText('http://10.0.0.7:8800/portal')).toBeTruthy();
    expect(screen.getByText(QR_CAPTION)).toBeTruthy();
    expect(qr.toDataURL).toHaveBeenCalledWith('http://192.168.1.5:8800/portal', { margin: 1, width: 220 });
    // The form seeds from SAVED (enabled, saved port).
    expect(screen.getByRole('checkbox', { name: /فعال‌سازی دسترسی از Wi-Fi مطب/ }).checked).toBe(true);
    expect(screen.getByRole('spinbutton', { name: 'پورت حالت مطب' }).value).toBe('8800');
  });

  it('a QR that fails to render is skipped without breaking the urls block', async () => {
    clinicLanApi.get.mockResolvedValue({ ...ON, urls: ['http://192.168.1.5:8800/portal'] });
    qr.toDataURL.mockRejectedValue(new Error('canvas gone'));
    render(<ClinicLanCard />);

    await waitFor(() => expect(screen.getByText('http://192.168.1.5:8800/portal')).toBeTruthy());
    expect(screen.getByText(QR_CAPTION)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  });

  it('pendingRestart shows the restart notice', async () => {
    clinicLanApi.get.mockResolvedValue({ ...OFF, saved: { enabled: true, port: 8800 }, pendingRestart: true });
    render(<ClinicLanCard />);
    expect(await screen.findByText(RESTART_NOTICE)).toBeTruthy();
    expect(screen.queryByText(ENV_NOTE)).toBeNull();
  });

  it('disabledByEnv shows the env note (the server keeps pendingRestart off then)', async () => {
    clinicLanApi.get.mockResolvedValue({ ...OFF, saved: { enabled: true, port: 8800 }, disabledByEnv: true, pendingRestart: false });
    render(<ClinicLanCard />);
    expect(await screen.findByText(ENV_NOTE)).toBeTruthy();
    expect(screen.queryByText(RESTART_NOTICE)).toBeNull();
  });

  it('a failed probe is a neutral «در دسترس نیست» note — never an active claim, and no form', async () => {
    clinicLanApi.get.mockRejectedValue(new Error('network down'));
    render(<ClinicLanCard />);

    expect(await waitFor(() => screen.getByRole('status'))).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('در دسترس نیست');
    expect(screen.queryByText('فعال — روی Wi-Fi مطب در دسترس است')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('ClinicLanCard — saving', () => {
  it('enable + port → PUT {enabled:true, port:9100}; the answer refreshes the card', async () => {
    clinicLanApi.get.mockResolvedValue(OFF);
    const AFTER = {
      saved: { enabled: true, port: 9100 },
      effective: { lanActive: false, host: '127.0.0.1', port: 53123 },
      urls: [],
      disabledByEnv: false,
      pendingRestart: true,
    };
    clinicLanApi.save.mockResolvedValue(AFTER);
    render(<ClinicLanCard />);

    await waitFor(() => expect(screen.getByText('غیرفعال')).toBeTruthy());
    fireEvent.click(screen.getByRole('checkbox', { name: /فعال‌سازی دسترسی از Wi-Fi مطب/ }));
    fireEvent.change(await screen.findByRole('spinbutton', { name: 'پورت حالت مطب' }), { target: { value: '9100' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(clinicLanApi.save).toHaveBeenCalledWith({ enabled: true, port: 9100 }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('تنظیم حالت مطب ذخیره شد.', 'success'));
    // The card re-renders from the PUT answer: restart notice now visible.
    expect(await screen.findByText(RESTART_NOTICE)).toBeTruthy();
  });

  it('disable keeps the port in the payload and toasts its own message', async () => {
    clinicLanApi.get.mockResolvedValue(ON);
    clinicLanApi.save.mockResolvedValue({ ...OFF, saved: { enabled: false, port: 8800 } });
    render(<ClinicLanCard />);

    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'پورت حالت مطب' })).toBeTruthy());
    fireEvent.click(screen.getByRole('checkbox', { name: /فعال‌سازی دسترسی از Wi-Fi مطب/ }));
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(clinicLanApi.save).toHaveBeenCalledWith({ enabled: false, port: 8800 }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('دسترسی Wi-Fi مطب غیرفعال شد.', 'success'));
  });

  it('an invalid port is refused locally; a rejected save surfaces via showError', async () => {
    clinicLanApi.get.mockResolvedValue(ON);
    render(<ClinicLanCard />);

    const input = await waitFor(() => screen.getByRole('spinbutton', { name: 'پورت حالت مطب' }));
    fireEvent.change(input, { target: { value: '70000' } });
    // A real browser blocks this submit itself on max=65535 (and jsdom's
    // constraint validation does the same on click) — fire the submit event
    // directly to pin the JS guard, which backs the browser convenience up.
    fireEvent.submit(document.querySelector('.dc-lan-form'));
    expect(clinicLanApi.save).not.toHaveBeenCalled();
    expect(toast.showToast).toHaveBeenCalledWith('پورت باید عددی بین ۱ تا ۶۵۵۳۵ باشد.', 'error');

    clinicLanApi.save.mockRejectedValue(new Error('خطای سرور'));
    fireEvent.change(input, { target: { value: '8800' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
  });
});
