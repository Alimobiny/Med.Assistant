import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import KnowledgeAskBox from '../KnowledgeAskBox.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';

// «بپرس از کتابخانهٔ دانش خودت» — پرس‌وپاسج از کتابچهٔ دانش شخصی پزشک:
// پاسخ فقط با ارجاع به آیتم‌های خودِ او می‌آید و اگر در منابع نباشد، صادقانه
// «نیست» می‌گوید. هوک واقعی وضعیت با assistantApi ساختگی.

const { assistantApi, toast } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn(), knowledgeAsk: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const renderBox = () =>
  render(
    <MemoryRouter>
      <KnowledgeAskBox />
    </MemoryRouter>
  );

async function renderEnabled() {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  renderBox();
  await screen.findByText(/پاسخ فقط از مطالب و منابعِ ثبت‌شدهٔ خودِ شما/);
}

async function ask(question) {
  fireEvent.change(screen.getByPlaceholderText(/معیار شروع درمان فشار خون/), { target: { value: question } });
  fireEvent.click(screen.getByText('بپرس'));
}

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockReset();
  assistantApi.knowledgeAsk.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('KnowledgeAskBox', () => {
  it('unconfigured assistant → input and ask button disabled, with the honest hint', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    renderBox();
    await screen.findByText(/دستیار فعال نیست — کلید ارائه‌دهنده تنظیم نشده است/);
    expect(screen.getByPlaceholderText(/معیار شروع درمان فشار خون/).disabled).toBe(true);
    expect(screen.getByText('بپرس').disabled).toBe(true);
  });

  it('sends the question and renders the answer with citations linking to the knowledge items', async () => {
    await renderEnabled();
    assistantApi.knowledgeAsk.mockResolvedValue({
      answer: 'در دیابت، درمان دارویی با فشار ≥ ۱۴۰/۹۰ شروع می‌شود.',
      citations: [
        { itemId: 5, title: 'پروتکل فشار خون', sources: ['راهنمای داخلی ۱۴۰۴'] },
        { itemId: 8, title: 'چک‌لیست مراقبت دیابت', sources: [] },
      ],
      missing: null,
    });

    await ask('معیار شروع درمان فشار خون در دیابت؟');
    await waitFor(() => expect(assistantApi.knowledgeAsk).toHaveBeenCalledWith('معیار شروع درمان فشار خون در دیابت؟'));
    expect(await screen.findByText(/درمان دارویی با فشار ≥ ۱۴۰\/۹۰/)).toBeTruthy();

    // Each citation chip is a link INTO the physician's own library item.
    // (M7 flip: the old /knowledge/items/:id paths matched no route — the
    // nested route is /knowledge/:id, so the links now go there.)
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/knowledge/5', '/knowledge/8']);
    expect(screen.getByText('پروتکل فشار خون')).toBeTruthy();
    expect(screen.getByText('چک‌لیست مراقبت دیابت')).toBeTruthy();
  });

  it('an answer missing from the sources is reported honestly, not invented', async () => {
    await renderEnabled();
    assistantApi.knowledgeAsk.mockResolvedValue({ answer: '', citations: [], missing: 'پاسخی در مطالب و منابع ثبت‌شدهٔ شما یافت نشد.' });

    await ask('آیا پروتکل تیروئید دارم؟');
    expect(await screen.findByText('پاسخی در مطالب و منابع ثبت‌شدهٔ شما یافت نشد.')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toEqual([]);
  });
});
