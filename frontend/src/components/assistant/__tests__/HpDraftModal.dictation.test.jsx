import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import HpDraftModal from '../HpDraftModal.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';

// «دکمهٔ دیکته» در شرح‌حال‌ساز: ONE mic button next to the SOURCE textarea.
// قرارداد آزمون: رونوشتِ برگشتی در محل مکان‌نمای همان textarea می‌نشیند
// (همان تکنیک prototype-setter + رویداد input بومی که PhrasePicker uses)،
// متنِ ترکیبی همان چیزی است که دستیار می‌گیرد، و دکمه وقتی دستیار
// غیرفعال است قفل است.

const { assistantApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), hpDraft: vi.fn(), transcribe: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const TRANSCRIPT = 'درد فک راست از سه روز پیش، با تورم خفیف.';
const BASE_TEXT = 'بیمار ۶۲ ساله با سابقهٔ فشار خون مراجعه کرده است.';

const TRACKS = [{ stop: vi.fn() }];
const STREAM = { getTracks: () => TRACKS };
let getUserMedia;

class MockMediaRecorder {
  static instances = [];
  static isTypeSupported() { return true; }
  constructor(stream, opts) {
    this.stream = stream;
    this.mimeType = opts?.mimeType || 'audio/webm';
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    MockMediaRecorder.instances.push(this);
  }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    if (this.ondataavailable) this.ondataavailable({ data: { size: 8 } });
    if (this.onstop) this.onstop();
  }
}

async function renderEnabled() {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'whisper-large-v3', providerHost: 'api.groq.com', configError: '' });
  render(<HpDraftModal onClose={vi.fn()} onDraft={vi.fn()} />);
  await screen.findByText(/دستیار فعال است/);
}

async function dictate() {
  const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
  await act(async () => {
    fireEvent.click(mic);
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /پایان ضبط/ })); });
}

beforeEach(() => {
  resetAssistantStatus();
  localStorage.clear();
  assistantApi.status.mockReset();
  assistantApi.hpDraft.mockReset();
  assistantApi.transcribe.mockReset();
  toast.showError.mockReset();
  MockMediaRecorder.instances.length = 0;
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
});

describe('HpDraftModal — dictation inserts the transcript at the caret of the source text', () => {
  it('renders exactly one mic button beside the source textarea', async () => {
    await renderEnabled();
    expect(screen.getAllByRole('button', { name: 'تبدیل گفتار به متن' }).length).toBe(1);
  });

  it('splices the transcript at the caret and the assistant receives the combined document', async () => {
    assistantApi.transcribe.mockResolvedValue({ text: TRANSCRIPT });
    assistantApi.hpDraft.mockResolvedValue({ draft: { chiefComplaint: 'درد', clinicalNote: '', examFindings: '', assessment: '', plan: '', followUp: '' } });
    await renderEnabled();

    const ta = screen.getByPlaceholderText(/خلاصه‌بالینی/);
    fireEvent.change(ta, { target: { value: BASE_TEXT } });
    ta.setSelectionRange(6, 6); // مکان‌نما وسط متن — درج باید وسط بنشیند.

    await dictate();

    await waitFor(() => expect(ta.value).toBe(`${BASE_TEXT.slice(0, 6)}${TRANSCRIPT}${BASE_TEXT.slice(6)}`));
    expect(ta.selectionStart).toBe(6 + TRANSCRIPT.length);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });

    // متنِ ترکیبی همان چیزی است که به hp-draft می‌رود.
    fireEvent.click(screen.getByText('ساخت پیش‌نویس شرح‌حال'));
    await waitFor(() => expect(assistantApi.hpDraft).toHaveBeenCalledTimes(1));
    expect(assistantApi.hpDraft.mock.calls[0][0]).toBe(`${BASE_TEXT.slice(0, 6)}${TRANSCRIPT}${BASE_TEXT.slice(6)}`.trim());
  });

  it('mic is disabled while the assistant is unconfigured', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    render(<HpDraftModal onClose={vi.fn()} onDraft={vi.fn()} />);
    const mic = await screen.findByRole('button', { name: 'تبدیل گفتار به متن' });
    await waitFor(() => expect(mic.disabled).toBe(true));
    fireEvent.click(mic);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('a failed transcription shows the error toast and leaves the document untouched', async () => {
    assistantApi.transcribe.mockRejectedValue(new Error('سرویس در دسترس نیست'));
    await renderEnabled();
    const ta = screen.getByPlaceholderText(/خلاصه‌بالینی/);
    fireEvent.change(ta, { target: { value: BASE_TEXT } });

    await dictate();
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(ta.value).toBe(BASE_TEXT);
  });
});
