import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import KnowledgeItemDetail from '../KnowledgeItemDetail.jsx';
import KnowledgeAskBox from '../../assistant/KnowledgeAskBox.jsx';
import { resetAssistantStatus } from '../../assistant/useAssistantStatus.js';
import { dateInfo } from '../../../utils/jalaliClient.js';

// «گزارش صحت‌سنجی» — دکمهٔ صحت‌سنجی مطلب دانش با همان الگوی گیتِ بقیهٔ سطوح
// دستیار (useAssistantStatus واقعی + assistantApi ساختگی): غیرفعال با
// راهنمای عنوان وقتی دستیار تنظیم نشده، فراخوانی با شناسهٔ همان مطلب، و
// کارت گزارش در ستون کناری با سلب مسئولیت دائمی، نشان‌های سه‌گانهٔ حکم،
// چیپ مقاله‌ها و ردیف پیوندهای PubMed/Scholar/برچسب دارویی. شکست 503 فقط
// توست خطا می‌شود و آخرین گزارش سر جایش می‌ماند تا اجرای موفق بعدی.

const { knowledgeApi, assistantApi, toast } = vi.hoisted(() => ({
  knowledgeApi: { getItem: vi.fn() },
  assistantApi: { status: vi.fn(), verifyNote: vi.fn(), knowledgeAsk: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi, knowledgeApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => vi.fn() }));

const ITEM = {
  id: 7,
  title: 'پروتکل آنتی‌بیوتیک پروفیلاکسی دندانی',
  type: 'algorithm',
  category: 'داخلی',
  currentVersion: 3,
  archived: false,
  pinned: false,
  lastReviewedAtDisplay: null,
  updatedAt: { date: '1404/05/01', time: '10:30' },
  body: 'متن آزاد مطلب',
  content: [],
  sources: [],
  tags: ['آنتی‌بیوتیک'],
};

const REPORT = {
  claims: [
    {
      text: 'آموکسی‌سیلین ۲ گرم یک ساعت پیش از عمل برای پروفیلاکسی کافی است',
      verdict: 'supported',
      reasoning: 'همسو با راهنمای انجمن قلب آمریکا (۲۰۲۱).',
      searchTerms: ['amoxicillin prophylaxis'],
      articles: [
        { title: 'Antibiotic prophylaxis in dentistry review', year: '2021', pmid: '33875657', link: 'https://pubmed.ncbi.nlm.nih.gov/33875657/' },
      ],
      links: {
        pubmed: 'https://pubmed.ncbi.nlm.nih.gov/?term=amoxicillin%20prophylaxis',
        scholar: 'https://scholar.google.com/scholar?q=amoxicillin%20prophylaxis',
        nice: 'https://www.nice.org.uk/search?q=amoxicillin%20prophylaxis',
        who: 'https://iris.who.int/search?query=amoxicillin%20prophylaxis',
        statpearls: 'https://www.ncbi.nlm.nih.gov/books/?term=amoxicillin%20prophylaxis',
        fdaLabels: [{ drug: 'amoxicillin', url: 'https://dailymed.nlm.nih.gov/dailymed/search.cfm?labeltype=all&query=amoxicillin' }],
      },
    },
    {
      text: 'کلیندامایسین جایگزین قطعی در حساسیت به پنی‌سیلین است',
      verdict: 'uncertain',
      reasoning: 'شواهد محدودتر است و دوز توافقی نیست.',
      searchTerms: [],
      articles: null, // PubMed search unavailable — links still live.
      links: {
        pubmed: 'https://pubmed.ncbi.nlm.nih.gov/?term=clindamycin',
        scholar: 'https://scholar.google.com/scholar?q=clindamycin',
        nice: 'https://www.nice.org.uk/search?q=clindamycin',
        who: 'https://iris.who.int/search?query=clindamycin',
        statpearls: 'https://www.ncbi.nlm.nih.gov/books/?term=clindamycin',
        fdaLabels: [],
      },
    },
    {
      text: 'پروفیلاکسی آنتی‌بیوتیکی برای همهٔ بیماران دندانی لازم است',
      verdict: 'conflicting',
      reasoning: 'برخلاف توصیهٔ جاری که فقط گروه‌های پرخطر را دربر می‌گیرد.',
      searchTerms: [],
      articles: [], // searched, nothing found.
      links: {
        pubmed: 'https://pubmed.ncbi.nlm.nih.gov/?term=dental%20prophylaxis',
        scholar: 'https://scholar.google.com/scholar?q=dental%20prophylaxis',
        nice: 'https://www.nice.org.uk/search?q=dental%20prophylaxis',
        who: 'https://iris.who.int/search?query=dental%20prophylaxis',
        statpearls: 'https://www.ncbi.nlm.nih.gov/books/?term=dental%20prophylaxis',
        fdaLabels: [],
      },
    },
  ],
  redaction: { nationalCode: 1, phone: 0, email: 0, name: 0 },
  meta: { model: 'gpt-4o-mini', promptVersion: '2026-11-08.1' },
};

function renderDetail(itemId = ITEM.id) {
  return render(
    <MemoryRouter initialEntries={[`/${itemId}`]}>
      <Routes>
        <Route path="/:id" element={<KnowledgeItemDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

// Renders with the assistant ENABLED and waits for the verify button to unlock.
async function renderDetailReady() {
  assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
  knowledgeApi.getItem.mockResolvedValue(ITEM);
  renderDetail();
  const btn = await screen.findByRole('button', { name: 'صحت‌سنجی' });
  await waitFor(() => expect(btn.disabled).toBe(false));
  return btn;
}

async function runVerify(report = REPORT) {
  assistantApi.verifyNote.mockResolvedValue(report);
  fireEvent.click(screen.getByRole('button', { name: 'صحت‌سنجی' }));
  await screen.findByText('گزارش صحت‌سنجی');
}

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockReset();
  assistantApi.verifyNote.mockReset();
  assistantApi.knowledgeAsk.mockReset();
  knowledgeApi.getItem.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('KnowledgeItemDetail — صحت‌سنجی', () => {
  it('assistant unavailable → the verify button is disabled with a tooltip and never calls the API', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    knowledgeApi.getItem.mockResolvedValue(ITEM);
    renderDetail();
    const btn = await screen.findByRole('button', { name: 'صحت‌سنجی' });
    await waitFor(() => expect(btn.disabled).toBe(true));
    expect(btn.title).toContain('دستیار هوشمند فعال نیست');
    fireEvent.click(btn);
    expect(assistantApi.verifyNote).not.toHaveBeenCalled();
  });

  it('click → verifyNote is called with THIS item id, with a busy state on the button until it lands', async () => {
    let resolveVerify;
    assistantApi.verifyNote.mockImplementation(() => new Promise((res) => { resolveVerify = res; }));
    const btn = await renderDetailReady();

    fireEvent.click(btn);
    expect(assistantApi.verifyNote).toHaveBeenCalledWith(7);
    // Small loading state on the button itself while the report is awaited.
    const busy = screen.getByRole('button', { name: 'در حال صحت‌سنجی…' });
    expect(busy.disabled).toBe(true);

    await act(async () => { resolveVerify(REPORT); });
    await screen.findByText('گزارش صحت‌سنجی');
    expect(screen.getByRole('button', { name: 'صحت‌سنجی' }).disabled).toBe(false);
  });

  it('renders the report card: Jalali date, model chip, permanent disclaimer and a card per claim with the three verdict badges', async () => {
    await renderDetailReady();
    await runVerify();

    // Header row: house Jalali date + the model chip that produced the report.
    expect(screen.getByText(dateInfo(new Date()).display)).toBeTruthy();
    expect(screen.getByText('gpt-4o-mini').className).toContain('dc-badge');

    // The non-negotiable disclaimer comes FIRST, before any verdict.
    expect(screen.getByText(/منبع نهایی نیست/)).toBeTruthy();
    expect(screen.getByText(/خودتان بررسی کنید/)).toBeTruthy();

    // One card per claim; verdict badges reuse the house tone map.
    expect(screen.getByText('آموکسی‌سیلین ۲ گرم یک ساعت پیش از عمل برای پروفیلاکسی کافی است')).toBeTruthy();
    expect(screen.getByText('همسو با راهنمای انجمن قلب آمریکا (۲۰۲۱).').className).toContain('dc-know-verify-reasoning');
    expect(screen.getByText('تأیید اولیه').className).toContain('dc-badge--success');
    expect(screen.getByText('نامطمئن').className).toContain('dc-badge--warn');
    expect(screen.getByText('مغایر با اجماع').className).toContain('dc-badge--danger');
  });

  it('an unknown verdict is shown honestly as a muted badge, not forced into a category', async () => {
    await renderDetailReady();
    await runVerify({ ...REPORT, claims: [{ text: 'ادعای آزمون', verdict: 'partial', reasoning: '', articles: [], links: null }] });
    expect(screen.getByText('partial').className).toContain('dc-badge--muted');
  });

  it('article chips are real anchors opening in a new tab with the PubMed link', async () => {
    await renderDetailReady();
    await runVerify();

    const chip = screen.getByRole('link', { name: /Antibiotic prophylaxis in dentistry review/ });
    expect(chip.getAttribute('href')).toBe('https://pubmed.ncbi.nlm.nih.gov/33875657/');
    expect(chip.target).toBe('_blank');
    expect(chip.rel).toContain('noopener');
    expect(chip.textContent).toContain('📰');
    expect(chip.textContent).toContain('(2021)');
  });

  it('the links row carries PubMed, Scholar, NICE, WHO, StatPearls and the DailyMed label per drug', async () => {
    await renderDetailReady();
    await runVerify();

    // Scoped to the first claim's card — each claim has its own links row.
    const card = screen.getByText('آموکسی‌سیلین ۲ گرم یک ساعت پیش از عمل برای پروفیلاکسی کافی است').closest('li');
    expect(within(card).getByRole('link', { name: 'PubMed' }).getAttribute('href'))
      .toBe('https://pubmed.ncbi.nlm.nih.gov/?term=amoxicillin%20prophylaxis');
    expect(within(card).getByRole('link', { name: 'Scholar' }).getAttribute('href'))
      .toBe('https://scholar.google.com/scholar?q=amoxicillin%20prophylaxis');

    // The three extra human reference links — same query, official search URL
    // patterns (NICE ?q=, WHO IRIS /search?query=, NCBI Bookshelf ?term=).
    expect(within(card).getByRole('link', { name: 'NICE', exact: true }).getAttribute('href'))
      .toBe('https://www.nice.org.uk/search?q=amoxicillin%20prophylaxis');
    expect(within(card).getByRole('link', { name: 'WHO', exact: true }).getAttribute('href'))
      .toBe('https://iris.who.int/search?query=amoxicillin%20prophylaxis');
    const statpearls = within(card).getByRole('link', { name: 'StatPearls', exact: true });
    expect(statpearls.getAttribute('href'))
      .toBe('https://www.ncbi.nlm.nih.gov/books/?term=amoxicillin%20prophylaxis');
    expect(statpearls.target).toBe('_blank');
    expect(statpearls.rel).toContain('noopener');

    const dailymed = within(card).getByRole('link', { name: /برچسب دارویی: amoxicillin/ });
    expect(dailymed.getAttribute('href')).toContain('dailymed.nlm.nih.gov');
    expect(dailymed.getAttribute('href')).toContain('amoxicillin');
    expect(dailymed.target).toBe('_blank');
  });

  it('articles === null → the honest fallback line, links still rendered', async () => {
    await renderDetailReady();
    await runVerify();
    const card = screen.getByText('کلیندامایسین جایگزین قطعی در حساسیت به پنی‌سیلین است').closest('li');
    expect(within(card).getByText('جستجوی مقاله در دسترس نبود — پیوندها فعال‌اند.')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'PubMed' }).getAttribute('href'))
      .toBe('https://pubmed.ncbi.nlm.nih.gov/?term=clindamycin');
  });

  it('no judgable claims → the honest empty message instead of a claim list', async () => {
    await renderDetailReady();
    await runVerify({ claims: [], redaction: { nationalCode: 0, phone: 0, email: 0, name: 0 }, meta: REPORT.meta });
    expect(screen.getByText('ادعای قابل داوری در این مطلب شناسایی نشد.')).toBeTruthy();
    expect(screen.queryByText('تأیید اولیه')).toBeNull();
  });

  it('503/provider failure → showError toast and NO report; the last report survives a failed re-run', async () => {
    const down = new Error('سرویس دستیار هوشمند در دسترس نیست؛ لطفاً بعداً دوباره تلاش کنید.');
    await renderDetailReady();
    await runVerify(); // first run succeeds → report on screen

    assistantApi.verifyNote.mockRejectedValueOnce(down);
    fireEvent.click(screen.getByRole('button', { name: 'صحت‌سنجی' }));
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    // The previous report is kept until a successful re-run replaces it.
    expect(screen.getByText('گزارش صحت‌سنجی')).toBeTruthy();
    expect(screen.getByText('تأیید اولیه').className).toContain('dc-badge--success');
    expect(screen.getByRole('button', { name: 'صحت‌سنجی' }).disabled).toBe(false);

    // And a FIRST-run failure never paints a report at all.
    cleanup();
    resetAssistantStatus();
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    knowledgeApi.getItem.mockResolvedValue(ITEM);
    renderDetail();
    const btn = await screen.findByRole('button', { name: 'صحت‌سنجی' });
    await waitFor(() => expect(btn.disabled).toBe(false));
    assistantApi.verifyNote.mockRejectedValueOnce(down);
    fireEvent.click(btn);
    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('گزارش صحت‌سنجی')).toBeNull();
  });
});

describe('KnowledgeAskBox — citation link fix', () => {
  it('citation chips link to the item route /knowledge/:id (not the old /knowledge/items/:id)', async () => {
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    render(
      <MemoryRouter>
        <KnowledgeAskBox />
      </MemoryRouter>
    );
    await screen.findByText(/پاسخ فقط از مطالب و منابعِ ثبت‌شدهٔ خودِ شما/);

    assistantApi.knowledgeAsk.mockResolvedValue({
      answer: 'پاسخ آزمون.',
      citations: [{ itemId: 7, title: 'پروتکل آزمون', sources: [] }],
      missing: null,
    });
    fireEvent.change(screen.getByPlaceholderText(/معیار شروع درمان فشار خون/), { target: { value: 'سوال آزمون' } });
    fireEvent.click(screen.getByText('بپرس'));

    const link = await screen.findByRole('link');
    expect(link.getAttribute('href')).toBe('/knowledge/7');
  });
});
