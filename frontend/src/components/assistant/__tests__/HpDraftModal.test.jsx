import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import HpDraftModal from '../HpDraftModal.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';

// «شرح‌حال‌ساز» — قابلیت پرچم‌دار M1: متن خام سند بیمارستان → پیش‌نویس
// شبه-SOAP قابل ویرایش. قرارداد آزمون: دستیار هیچ‌چیز مستقیم ثبت نمی‌کند؛
// خروجی فقط از طریق onDraft به فرم ویزیت معتبر برمی‌گردد. هوک واقعی وضعیت
// با assistantApi.status ساختگی؛ کش ماژول‌سطحی هوک بین تست‌ها ریست می‌شود.

const { assistantApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), hpDraft: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const LONG_TEXT = 'بیمار ۶۲ ساله با سابقهٔ دیابت نوع ۲ و فشار خون، با شکایت درد اپی‌گاستر و تهوع از سه روز پیش مراجعه کرده است.';
const DRAFT = {
  chiefComplaint: 'درد اپی‌گاستر از سه روز پیش',
  clinicalNote: 'سابقهٔ دیابت نوع ۲ و فشار خون.',
  examFindings: 'ممعده حساس در اپی‌گاستریوم.',
  assessment: 'گاستریت حاد احتمالی',
  plan: 'پانتوپرازول ۴۰ میلی‌گرم روزانه',
  followUp: 'بازبینی در یک هفته',
};
const SOAP_LABELS = ['شکایت اصلی', 'شرح حال بیماری فعلی', 'یافته‌های معاینه', 'ارزیابی', 'برنامه/اقدام درمانی', 'پیگیری'];

const renderModal = (props = {}) => render(<HpDraftModal onClose={vi.fn()} onDraft={vi.fn()} {...props} />);

async function renderEnabled(props = {}) {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  renderModal(props);
  // Wait until the status effect lands: the banner flips to «دستیار فعال است».
  await screen.findByText(/دستیار فعال است/);
}

async function pasteAndGenerate(text = LONG_TEXT) {
  fireEvent.change(screen.getByPlaceholderText(/خلاصه‌بالینی/), { target: { value: text } });
  fireEvent.click(screen.getByText('ساخت پیش‌نویس شرح‌حال'));
}

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockReset();
  assistantApi.hpDraft.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('HpDraftModal', () => {
  it('sends the pasted document text to the assistant and renders the editable draft + model flags', async () => {
    await renderEnabled();
    assistantApi.hpDraft.mockResolvedValue({
      draft: DRAFT,
      flags: ['سابقهٔ مصرف NSAID در متن ذکر نشده — در صورت نیاز بپرسید.'],
      redaction: { nationalCode: 1, phone: 0, name: 1 },
    });

    await pasteAndGenerate();
    await waitFor(() => expect(assistantApi.hpDraft).toHaveBeenCalledTimes(1));
    // patient?.id === undefined هنگام باز شدن بدون پرونده (مثل میز کار).
    expect(assistantApi.hpDraft).toHaveBeenCalledWith(LONG_TEXT.trim(), undefined);

    // All six SOAP sections arrive, each as a textarea pre-filled with the draft.
    for (const label of SOAP_LABELS) expect(screen.getByText(label)).toBeTruthy();
    for (const value of Object.values(DRAFT)) expect(screen.getByDisplayValue(value).tagName).toBe('TEXTAREA');

    // The model's caution flags surface for physician review…
    expect(screen.getByText(/نکات هشدار مدل/)).toBeTruthy();
    expect(screen.getByText(/سابقهٔ مصرف NSAID/)).toBeTruthy();
    // …and identity was actually stripped before anything was sent.
    expect(screen.getByText(/2 شناسهٔ هویتی از متن حذف شد/)).toBeTruthy();
  });

  it('proceeding hands the visit form the six SOAP fields — extras ride along for review only', async () => {
    const onDraft = vi.fn();
    await renderEnabled({ onDraft });
    assistantApi.hpDraft.mockResolvedValue({ draft: DRAFT });

    await pasteAndGenerate();
    fireEvent.click(await screen.findByText(/ادامه در فرم ویزیت/));

    expect(onDraft).toHaveBeenCalledTimes(1);
    // شش کلید SOAP قرارداد فرم ویزیت‌اند و دست‌نخورده می‌مانند؛ extra/flags
    // فقط برای کارت مرورِ فراخواننده سبک‌سوار می‌شوند (P1-2).
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({
      chiefComplaint: DRAFT.chiefComplaint,
      clinicalNote: DRAFT.clinicalNote,
      examFindings: DRAFT.examFindings,
      assessment: DRAFT.assessment,
      plan: DRAFT.plan,
      followUp: DRAFT.followUp,
    }));
    const payload = onDraft.mock.calls[0][0];
    expect(Object.keys(payload).filter((k) => !['extra', 'flags'].includes(k)).sort()).toEqual([
      'assessment', 'chiefComplaint', 'clinicalNote', 'examFindings', 'followUp', 'plan',
    ]);
    expect(payload.extra).toBe(null);
    expect(payload.flags).toEqual([]);
  });

  it('the physician can edit the draft before it continues into the visit form', async () => {
    const onDraft = vi.fn();
    await renderEnabled({ onDraft });
    assistantApi.hpDraft.mockResolvedValue({ draft: DRAFT });

    await pasteAndGenerate();
    fireEvent.change(await screen.findByDisplayValue(DRAFT.plan), { target: { value: 'پانتوپرازول ۴۰ دو بار در روز' } });
    fireEvent.click(screen.getByText(/ادامه در فرم ویزیت/));

    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ plan: 'پانتوپرازول ۴۰ دو بار در روز' }));
  });

  it('unconfigured assistant → the generate action stays disabled', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    renderModal();
    await screen.findByText(/دستیار هوشمند فعال نیست/);
    expect(screen.getByText('ساخت پیش‌نویس شرح‌حال').disabled).toBe(true);
  });

  it('a too-short document is refused client-side — no assistant call at all', async () => {
    await renderEnabled();
    await pasteAndGenerate('متن کوتاه');
    expect(await screen.findByText('متن سند را کامل‌تر بفرستید (حداقل ۵۰ نویسه).')).toBeTruthy();
    expect(assistantApi.hpDraft).not.toHaveBeenCalled();
  });

  // P2-a: the title states whether the draft is bound to a patient record.
  it('title shows the bound patient name — or the no-patient explanation', async () => {
    await renderEnabled({ patient: { id: 7, name: 'بیمار آزمون' } });
    expect(screen.getByText(/دستیار: شرح‌حال از سند بیمارستان — بیمار آزمون/)).toBeTruthy();

    cleanup();
    resetAssistantStatus();
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    renderModal();
    await screen.findByText(/دستیار فعال است/);
    expect(screen.getByText(/بدون اتصال به بیمار — در فرم ویزیت انتخاب می‌شود/)).toBeTruthy();
  });

  // P2-b: «بازگشت به متن سند» discards edits — ask only when edited.
  it('back to source confirms only when the draft was edited', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEnabled();
    assistantApi.hpDraft.mockResolvedValue({ draft: DRAFT });

    await pasteAndGenerate();
    await screen.findByDisplayValue(DRAFT.plan);

    // Pristine draft → straight back, no confirmation dialog.
    fireEvent.click(screen.getByText('بازگشت به متن سند'));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(await screen.findByPlaceholderText(/خلاصه‌بالینی/)).toBeTruthy();

    // Edited draft → confirmation; refusing keeps the draft on screen.
    await pasteAndGenerate();
    fireEvent.change(await screen.findByDisplayValue(DRAFT.plan), { target: { value: 'ویرایش ساختگی' } });
    confirmSpy.mockReturnValue(false);
    fireEvent.click(screen.getByText('بازگشت به متن سند'));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByDisplayValue('ویرایش ساختگی')).toBeTruthy();

    // Accepting → back to the source text.
    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByText('بازگشت به متن سند'));
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(await screen.findByPlaceholderText(/خلاصه‌بالینی/)).toBeTruthy();
    confirmSpy.mockRestore();
  });

  // P2-h: a file replaces the textarea — confirm when text would be lost, and
  // say so when the 20,000-character cap truncated the file.
  it('file pick confirms overwriting existing text and reports cap truncation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await renderEnabled();

    // Existing text in the source box → the file asks before replacing it.
    fireEvent.change(screen.getByPlaceholderText(/خلاصه‌بالینی/), { target: { value: 'متن موجود که جایگزین می‌شود.' } });
    const fileInput = document.querySelector('input[type="file"]');
    // jsdom's File has no .text() — a minimal double of the File surface the
    // modal reads (name/type/text) is all pickFile needs.
    const fakeFile = (content, name) => ({ name, type: 'text/plain', text: () => Promise.resolve(content) });
    const long = 'متن سند بیمارستان. '.repeat(1200); // ~26k chars > cap
    fireEvent.change(fileInput, { target: { files: [fakeFile(long, 'doc.txt')] } });

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/فقط ۲۰٬۰۰۰ نویسهٔ نخست نگه داشته شد/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/خلاصه‌بالینی/).value).toHaveLength(20000);

    // Declining the overwrite leaves the current text untouched.
    confirmSpy.mockReturnValue(false);
    fireEvent.change(fileInput, { target: { files: [fakeFile('متن کوتاه‌تر', 'doc2.txt')] } });
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByPlaceholderText(/خلاصه‌بالینی/).value).toHaveLength(20000);
    confirmSpy.mockRestore();
  });
});
