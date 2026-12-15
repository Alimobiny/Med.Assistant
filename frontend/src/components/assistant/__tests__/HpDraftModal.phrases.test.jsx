import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import HpDraftModal from '../HpDraftModal.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';
import { resetPhrasesCache } from '../../common/PhrasePicker.jsx';

// «عبارات پرکاربرد» در شرح‌حال‌ساز: one picker sits next to the SOURCE textarea
// and targets it directly — a picked phrase splices into the pasted document
// text at the caret and the combined text is what the assistant receives.

const PHRASE = { id: 1, title: 'سابقهٔ دیابت', body: 'سابقهٔ دیابت نوع ۲ کنترل‌شده با متفورمین.' };

const { assistantApi, phrasesApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), hpDraft: vi.fn() },
  phrasesApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi, phrasesApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const LONG_TEXT = 'بیمار ۶۲ ساله با سابقهٔ فشار خون، با شکایت درد اپی‌گاستر و تهوع از سه روز پیش مراجعه کرده است.';

const renderEnabled = async () => {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  render(<HpDraftModal onClose={vi.fn()} onDraft={vi.fn()} />);
  await screen.findByText(/دستیار فعال است/);
};

beforeEach(() => {
  resetAssistantStatus();
  resetPhrasesCache();
  assistantApi.status.mockReset();
  assistantApi.hpDraft.mockReset();
  phrasesApi.list.mockReset();
  phrasesApi.list.mockResolvedValue([PHRASE]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('HpDraftModal — quick phrases target the source textarea', () => {
  it('renders one picker beside the source textarea', async () => {
    await renderEnabled();
    expect(screen.getAllByText('⚡ عبارت').length).toBe(1);
  });

  it('inserts the phrase body at the caret of the source text, and the assistant receives the combined document', async () => {
    assistantApi.hpDraft.mockResolvedValue({ draft: { chiefComplaint: 'درد', clinicalNote: '', examFindings: '', assessment: '', plan: '', followUp: '' } });
    await renderEnabled();

    const ta = screen.getByPlaceholderText(/خلاصه‌بالینی/);
    fireEvent.change(ta, { target: { value: LONG_TEXT } });
    // Caret right after the first word — insertion must splice mid-text.
    ta.setSelectionRange(6, 6);

    fireEvent.click(screen.getByText('⚡ عبارت'));
    fireEvent.click(await screen.findByText(PHRASE.title));

    expect(ta.value).toBe(`${LONG_TEXT.slice(0, 6)}${PHRASE.body}${LONG_TEXT.slice(6)}`);
    expect(ta.selectionStart).toBe(6 + PHRASE.body.length);

    fireEvent.click(screen.getByText('ساخت پیش‌نویس شرح‌حال'));
    await vi.waitFor(() => expect(assistantApi.hpDraft).toHaveBeenCalledTimes(1));
    expect(assistantApi.hpDraft.mock.calls[0][0]).toBe(
      `${LONG_TEXT.slice(0, 6)}${PHRASE.body}${LONG_TEXT.slice(6)}`.trim()
    );
  });
});
