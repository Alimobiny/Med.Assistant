import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import DictateButton from '../DictateButton.jsx';
import { resetAssistantStatus } from '../../assistant/useAssistantStatus.js';

// «دکمهٔ دیکته» — قرارداد آزمون: دکمه فقط صوت را می‌گیرد و متن را با
// onText به میزبان می‌دهد؛ خودش هیچ فیلدی را دست نمی‌زند. ضبط با
// getUserMedia + MediaRecorder (opus/webm) شروع می‌شود، کلیک دوم می‌بندد،
// سقف ۶۰ ثانیه خودکار می‌بندد، و آپلود از assistantApi.transcribe می‌گذرد.
// میکروفون/ضبط‌کنندهٔ ساختگی (jsdom این‌ها را ندارد) و کش وضعیت دستیار با
// status ساختگی — همان الگوی تست‌های HpDraftModal.

const { assistantApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), transcribe: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const TRACKS = [{ stop: vi.fn() }];
const STREAM = { getTracks: () => TRACKS };
let getUserMedia;

class MockMediaRecorder {
  static instances = [];
  static emitData = true; // تستِ «ضبط خالی» خاموشش می‌کند؛ beforeEach ریست می‌کند.
  static isTypeSupported(m) { return m === 'audio/webm;codecs=opus' || m === 'audio/webm'; }
  constructor(stream, opts) {
    this.stream = stream;
    this.mimeType = opts?.mimeType || '';
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    MockMediaRecorder.instances.push(this);
  }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    // یک قطعهٔ داده و سپس پایان — همان ترتیب مرورگر واقعی.
    if (MockMediaRecorder.emitData && this.ondataavailable) this.ondataavailable({ data: { size: 8 } });
    if (this.onstop) this.onstop();
  }
}

async function renderEnabled() {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'whisper-large-v3', providerHost: 'api.groq.com', configError: '' });
  render(<DictateButton onText={vi.fn()} />);
  const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
  await waitFor(() => expect(mic.disabled).toBe(false));
  return mic;
}

// ضبط کامل: کلیک شروع → کلیک پایان؛ همهٔ میکروتسک‌های onstop فلش می‌شوند.
async function recordOnce() {
  const mic = screen.getByRole('button', { name: /پایان ضبط/ });
  await act(async () => { fireEvent.click(mic); });
}

beforeEach(() => {
  resetAssistantStatus();
  localStorage.clear();
  assistantApi.status.mockReset();
  assistantApi.transcribe.mockReset();
  toast.showError.mockReset();
  MockMediaRecorder.instances.length = 0;
  MockMediaRecorder.emitData = true;
  TRACKS.forEach((t) => t.stop.mockReset());
  getUserMedia = vi.fn().mockResolvedValue(STREAM);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal('MediaRecorder', MockMediaRecorder);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('DictateButton', () => {
  it('happy path: start → stop → upload → onText(text)', async () => {
    const onText = vi.fn();
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'whisper-large-v3', providerHost: 'api.groq.com', configError: '' });
    assistantApi.transcribe.mockResolvedValue({ text: 'درد فک راست از سه روز پیش' });
    render(<DictateButton onText={onText} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(false));

    await act(async () => { fireEvent.click(mic); });
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    await waitFor(() => expect(MockMediaRecorder.instances.length).toBe(1));
    const rec = MockMediaRecorder.instances[0];
    expect(rec.mimeType).toBe('audio/webm;codecs=opus');
    expect(rec.state).toBe('recording');

    // مرحلهٔ ضبط: برچسب عوض می‌شود و دکمه کلیک‌پذیر می‌ماند — کلیک دوم، پایان است.
    expect(screen.getByRole('button', { name: 'پایان ضبط (تبدیل به متن)' }).disabled).toBe(false);

    await recordOnce();
    expect(rec.state).toBe('inactive');
    expect(TRACKS[0].stop).toHaveBeenCalled(); // میکروفون بسته شد

    await waitFor(() => expect(onText).toHaveBeenCalledWith('درد فک راست از سه روز پیش'));
    // آپلود: FormData با فایل webm به transcribe رفت.
    expect(assistantApi.transcribe).toHaveBeenCalledTimes(1);
    const fd = assistantApi.transcribe.mock.calls[0][0];
    expect(fd).toBeInstanceOf(FormData);
    expect(fd.get('file').name).toBe('dictation.webm');
    // بازگشت به حالت آماده.
    await waitFor(() => expect(screen.getByRole('button', { name: 'تبدیل گفتار به متن' }).disabled).toBe(false));
  });

  it('disabled with a tooltip when the assistant is unconfigured — no mic access at all', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    render(<DictateButton onText={vi.fn()} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(true));
    expect(mic.title).toContain('دستیار هوشمند فعال نیست');
    fireEvent.click(mic);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(assistantApi.transcribe).not.toHaveBeenCalled();
  });

  it('upload failure lands in the showError toast and the button recovers', async () => {
    const onText = vi.fn();
    assistantApi.status.mockResolvedValue({ enabled: true, configError: '' });
    assistantApi.transcribe.mockRejectedValue(new Error('سرویس در دسترس نیست'));
    render(<DictateButton onText={onText} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(false));
    await act(async () => { fireEvent.click(mic); });
    await recordOnce();
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(onText).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'تبدیل گفتار به متن' }).disabled).toBe(false));
  });

  it('mic permission denied → Persian toast, no recorder, button stays usable', async () => {
    getUserMedia.mockRejectedValue(new Error('NotAllowedError'));
    assistantApi.status.mockResolvedValue({ enabled: true, configError: '' });
    render(<DictateButton onText={vi.fn()} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(false));
    await act(async () => { fireEvent.click(mic); });
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(MockMediaRecorder.instances.length).toBe(0);
    expect(screen.getByRole('button', { name: 'تبدیل گفتار به متن' }).disabled).toBe(false);
  });

  it('a take with no audio bytes never uploads — friendly toast instead', async () => {
    assistantApi.status.mockResolvedValue({ enabled: true, configError: '' });
    MockMediaRecorder.emitData = false; // stop بدون هیچ قطعهٔ داده.
    render(<DictateButton onText={vi.fn()} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(false));
    await act(async () => { fireEvent.click(mic); });
    await recordOnce();
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(assistantApi.transcribe).not.toHaveBeenCalled();
  });

  it('auto-stops after the 60-second cap', async () => {
    const onText = vi.fn();
    assistantApi.status.mockResolvedValue({ enabled: true, configError: '' });
    assistantApi.transcribe.mockResolvedValue({ text: 'تست' });
    render(<DictateButton onText={onText} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(false)); // با تایمر واقعی

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(mic);
      await Promise.resolve();
      await Promise.resolve();
    });
    const rec = MockMediaRecorder.instances[0];
    expect(rec).toBeTruthy();
    expect(rec.state).toBe('recording');

    // هنوز نرسیده: ۵۹ ثانیه خاموش است.
    await act(async () => { await vi.advanceTimersByTimeAsync(59000); });
    expect(rec.state).toBe('recording');
    // ثانیهٔ شصتم: ضبط خودکار بسته و آپلود شد.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(rec.state).toBe('inactive');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(assistantApi.transcribe).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('تست');
  });

  it('first-use disclosure: exact caption once, dismissed via localStorage forever', async () => {
    await renderEnabled();
    // متن افشا دقیقاً همین است — ظرفیت صوت قبل از سرویس ابری گفته می‌شود.
    expect(screen.getByText('صوت برای تبدیل به متن به سرویس ابری می‌رود')).toBeTruthy();
    fireEvent.click(screen.getByText('متوجه شدم'));
    expect(screen.queryByText('صوت برای تبدیل به متن به سرویس ابری می‌رود')).toBeNull();
    expect(localStorage.getItem('dentclinic_stt_disclosed')).toBe('1');

    // رندر دوباره (مثلاً باز شدن دوبارهٔ مودال): کپشن دیگر نمی‌آید.
    cleanup();
    resetAssistantStatus();
    render(<DictateButton onText={vi.fn()} />);
    await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    expect(screen.queryByText('صوت برای تبدیل به متن به سرویس ابری می‌رود')).toBeNull();
  });

  it('no disclosure caption while the assistant is unavailable', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    render(<DictateButton onText={vi.fn()} />);
    await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    expect(screen.queryByText('صوت برای تبدیل به متن به سرویس ابری می‌رود')).toBeNull();
  });
});
