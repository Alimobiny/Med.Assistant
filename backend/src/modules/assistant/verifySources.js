import { resolveDrug, listDrugs } from '../prescriptions/engine.js';

// منابعِ «راستی‌آزمایی مطلب» (POST /api/assistant/verify-note) — پس از
// provider.js دومین نقطهٔ تماس خروجی بک‌اند. مدل فقط «حکم مقدماتی» می‌دهد؛
// این فایل هر ادعا را به مقاله‌های زندهٔ PubMed و پیوندهای مرجع وصل می‌کند
// تا داوری با چشم پزشک و روی منبع واقعی انجام شود. دکترین:
//   * فقط فرادادهٔ کتاب‌شناختی + پیوند: عنوان/سال/PMID مقاله و نشانی‌های
//     جستجو؛ هیچ چکیده یا متنی از هیچ منبعی کپی، ذخیره یا به مدل داده
//     نمی‌شود.
//   * میزبان ثابت (eutils.ncbi.nlm.nih.gov) و فقط GET با پارامترهای
//     URL-encodeشده — هیچ بخشی از نشانی از ورودی کاربر نمی‌آید، پس SSRF از
//     پایه ممکن نیست؛ ریدایرکت دنبال نمی‌شود (manual ← شکست).
//   * آنچه به NCBI می‌رود فقط کلیدواژه‌های انگلیسیِ پاک‌سازی‌شده است
//     (searchTerms مدل — فقط ASCII، بدون رشتهٔ رقمیِ ۵+) به‌علاوهٔ نام لاتین
//     داروهای شناخته‌شده؛ متن فارسی یادداشت/ادعا هرگز به NCBI نمی‌رود.
//   * fail-open: هر خطا (شبکه، تایم‌اوت ۱۰ ثانیه، وضعیت غیر 2xx، JSON بد،
//     ریدایرکت، صف شلوغ) ← null و پاسخ با «فقط پیوندها» ادامه می‌یابد. خطا
//     فقط درونی طبقه‌بندی می‌شود ({ ok:false, kind }) و هیچ تابعی در این فایل
//     به بیرون throw نمی‌کند.
//   * سقف نرخ NCBI بدون کلید API سه درخواست در ثانیه به ازای IP است:
//     دروازهٔ سراسری، شروع درخواست‌ها را دست‌کم ۳۵۰ms از هم فاصله می‌دهد
//     (حتی بین راستی‌آزمایی‌های هم‌زمان چند پزشک)؛ اگر نوبت بیش از ۱۵
//     ثانیه دور باشد، آن جستجو انجام نمی‌شود (null) تا پاسخ بی‌حد کند نشود.
//   * بدون env جدید (قاعدهٔ ۷ — src/config.js): تایم‌اوت و فاصله ثابت‌اند و
//     تنها راهِ عوض‌کردن میزبان setPubMedBaseForTests است (فقط تست، فقط
//     loopback؛ هیچ مسیر HTTP به آن نمی‌رسد).

const EUTILS_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const PUBMED_TIMEOUT_MS = 10000;
const PUBMED_MIN_INTERVAL_MS = 350;
const PUBMED_QUEUE_MAX_MS = 15000;
const PUBMED_BODY_MAX = 1_000_000;
const CLAIMS_MAX = 15;
const TERMS_MAX = 4;
const TERM_MAX = 60;
const QUERY_MAX = 250;
const LINK_TEXT_MAX = 200;
const TITLE_MAX = 500;
const FDA_LABELS_MAX = 5;

let eutilsBase = EUTILS_BASE;
let minIntervalMs = PUBMED_MIN_INTERVAL_MS;
let nextSlotAt = 0;

// فقط برای تست: میزبان mock محلی (loopback http) و فاصلهٔ دلخواه بین
// درخواست‌ها (پیش‌فرض ۰ — mock سقف نرخ ندارد). null همه‌چیز را به مقدار
// تولیدی برمی‌گرداند. نشانی غیر loopback خطای برنامه‌نویسی است (throw
// همگام در زمان فراخوانی تست، نه در مسیر درخواست).
export function setPubMedBaseForTests(url, { minIntervalMs: interval = 0 } = {}) {
  nextSlotAt = 0;
  if (url === null || url === undefined) {
    eutilsBase = EUTILS_BASE;
    minIntervalMs = PUBMED_MIN_INTERVAL_MS;
    return;
  }
  const u = new URL(String(url));
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    throw new Error('setPubMedBaseForTests: only a loopback http mock is allowed');
  }
  eutilsBase = u.href.replace(/\/+$/, '');
  minIntervalMs = Math.max(0, Number(interval) || 0);
}

// نوبت شروع درخواست بعدی (همگام رزرو می‌شود تا درخواست‌های هم‌زمان پشت
// سر هم صف بکشند). خروجی: میلی‌ثانیهٔ انتظار، یا -1 وقتی صف از سقف گذشته.
function reserveSlot() {
  const now = Date.now();
  const at = Math.max(now, nextSlotAt);
  if (at - now > PUBMED_QUEUE_MAX_MS) return -1;
  nextSlotAt = at + minIntervalMs;
  return at - now;
}

// بدنهٔ مصرف‌نشده سوکت keep-alive را نگه می‌دارد؛ در شاخه‌های شکست رها می‌شود.
async function discard(res) {
  try {
    await res.body?.cancel();
  } catch {
    /* بی‌اهمیت */
  }
}

// یک GET به E-utilities با بهداشت chatJson به‌شکل ساده: تایم‌اوت با
// AbortController (شامل خواندن بدنه)، بدون دنبال‌کردن ریدایرکت، سقف حجم
// پاسخ، و خطای طبقه‌بندی‌شدهٔ درونی به‌جای throw.
async function eutilsGet(endpoint, params) {
  const wait = reserveSlot();
  if (wait < 0) return { ok: false, kind: 'queue_full' };
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  const url = new URL(`${eutilsBase}/${endpoint}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  url.searchParams.set('retmode', 'json');
  url.searchParams.set('tool', 'dentclinic');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUBMED_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      await discard(res);
      return { ok: false, kind: 'redirect' };
    }
    if (!res.ok) {
      await discard(res);
      return { ok: false, kind: `http_${res.status}` };
    }
    const raw = await res.text();
    if (raw.length > PUBMED_BODY_MAX) return { ok: false, kind: 'too_large' };
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, kind: 'timeout' };
    if (e instanceof SyntaxError) return { ok: false, kind: 'bad_json' };
    return { ok: false, kind: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// قرارداد خروجی NCBI: فقط ASCII ساده (حرف/رقم/فاصله/خط‌تیره/آپوستروف).
// نویسه‌های نحو PubMed ([tag]، پرانتز، گیومه، *) و هر متن غیرلاتین حذف
// می‌شوند — هم استحکام کوئری، هم ضمانت «فارسی به NCBI نمی‌رود».
function asciiOnly(s) {
  return String(s ?? '')
    .replace(/[^A-Za-z0-9 '-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// کلیدواژه‌های انگلیسیِ مدل برای یک ادعا ← حداکثر ۴ عبارت تمیز و یکتا.
// رشته (به‌جای آرایه) هم با جداکننده‌های , ; ، ؛ پذیرفته می‌شود؛ عبارتِ
// بدون حرف لاتین یا با رشتهٔ رقمیِ ۵+ (شمارهٔ احتمالی) دور ریخته می‌شود.
export function cleanSearchTerms(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,;\n،؛]+/) : [];
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const term = asciiOnly(item).slice(0, TERM_MAX).replace(/^['\s-]+|['\s-]+$/g, '');
    if (term.length < 2 || !/[A-Za-z]/.test(term) || /\d{5,}/.test(term)) continue;
    if (out.some((t) => t.toLowerCase() === term.toLowerCase())) continue;
    out.push(term);
    if (out.length === TERMS_MAX) break;
  }
  return out;
}

// آینهٔ normalize خصوصیِ engine.js (یکسان‌سازی ی/ک/الف، حذف نیم‌فاصله و
// اعراب و فاصله) — فقط برای گاردِ «نام کامل در متن» در drugsInText.
function normName(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\u064A\u0626]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u0622\u0623\u0625]/g, '\u0627')
    .replace(/\u200c/g, '')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/\s+/g, '');
}

// نام لاتین هر دارو (از listDrugs) برای کوئری و پیوند برچسب: اولین نام
// لاتینِ ۴+ نویسه‌ای (تا اختصاری مثل ORS جای «oral rehydration salts»
// ننشیند)، وگرنه اولین نام لاتین، وگرنه کلید.
const DRUG_INFO = new Map(
  listDrugs().map((d) => {
    const latin = d.names.filter((n) => /^[a-z]/i.test(n));
    return [d.key, { latin: latin.find((n) => n.length >= 4) || latin[0] || d.key, names: d.names.map(normName) }];
  })
);

const NGRAM_MAX = 4; // بلندترین نام دیتاست چهار کلمه است
const TOKEN_SPLIT = /[\s.,;:!?()[\]{}«»"'،؛؟/\\|*<>=+]+/;

// داروهای «نام‌برده» در متن یک ادعا، به ترتیب ظهور. resolveDrug تعیین
// می‌کند کدام دارو؛ اما گام سومش (پرسشِ درون نام دارو — مناسب تکمیل
// خودکار) روی متن آزاد غلط مثبت می‌سازد («اسید» ← آموکسی‌سیلین-کلاوولانات،
// «باید» ← ایزوسورباید، «بارداری» ← قرص ضدبارداری). پس روی پنجره‌های ۱ تا
// ۴ کلمه‌ای صدا زده می‌شود و نتیجه فقط وقتی پذیرفته است که یکی از نام‌های
// همان دارو «کامل» درون پنجره باشد.
export function drugsInText(text) {
  const tokens = String(text ?? '').split(TOKEN_SPLIT).filter(Boolean).slice(0, 120);
  const found = [];
  for (let n = NGRAM_MAX; n >= 1; n--) {
    for (let i = 0; i + n <= tokens.length; i++) {
      const gram = tokens.slice(i, i + n).join(' ');
      const hit = resolveDrug(gram);
      if (!hit || found.some((d) => d.key === hit.key)) continue;
      const info = DRUG_INFO.get(hit.key);
      const g = normName(gram);
      if (info && info.names.some((name) => name && g.includes(name))) {
        found.push({ key: hit.key, latin: info.latin, at: i });
      }
    }
  }
  return found
    .sort((a, b) => a.at - b.at)
    .slice(0, FDA_LABELS_MAX)
    .map(({ key, latin }) => ({ key, latin }));
}

// کوئری PubMed یک ادعا: searchTerms مدل + نام لاتین داروهایی که هنوز در
// آن‌ها نیامده (فاصله = AND ضمنی PubMed)؛ بدون searchTerms فقط نام داروها.
// رشتهٔ خالی یعنی چیزی برای جستجو نیست.
function buildQuery(terms, drugs) {
  const parts = [...terms];
  for (const d of drugs) {
    const latin = asciiOnly(d.latin);
    if (latin && !parts.some((p) => p.toLowerCase().includes(latin.toLowerCase()))) parts.push(latin);
  }
  const q = parts.join(' ');
  return q.length > QUERY_MAX ? q.slice(0, QUERY_MAX).replace(/\s+\S*$/, '') : q;
}

function planClaim(text, searchTerms) {
  const drugs = drugsInText(text);
  return { drugs, query: buildQuery(cleanSearchTerms(searchTerms), drugs) };
}

// پیوندهای انسانی (کلاینت باز می‌کند؛ سرور هرگز این نشانی‌ها را
// درخواست نمی‌کند). PubMed و Scholar همان کوئریِ جستجوی زنده را می‌گیرند
// تا «نتایج بیشتر» دقیقاً ادامهٔ همان جستجو باشد؛ بدون کوئری، متن خود ادعا.
// برچسب دارو: DailyMed (کتابخانهٔ ملی پزشکی آمریکا) همان برچسب‌های SPL
// مصوب FDA را که openFDA نمایه می‌کند به‌شکل صفحهٔ خوانا نشان می‌دهد؛
// api.fda.gov فقط JSON خام برمی‌گرداند و openfda.nlm.nih.gov اصلاً وجود
// ندارد (DNS ENOTFOUND، 2026-11-08).
// سه پیوند مرجع بیشتر (همان کوئری): NICE (جستجوی راهنماهای بالینی
// انگلستان، الگوی رسمی ?q=)، WHO IRIS (مخزن رسمی نشریات WHO؛ الگوی
// جستجوی DSpace ‏/search?query= — سایت قدیمی who.int/results?searchTerm
// دیگر ۴۰۴ می‌دهد، رسیدهٔ ۲۰۲۶-۱۱-۰۹) و StatPearls از طریق جستجوی
// کتابخانهٔ NCBI (books/?term= — همان خانوادهٔ PubMed).
function linksFor(claimText, drugs, query) {
  const q = query || String(claimText ?? '').trim().slice(0, LINK_TEXT_MAX);
  const enc = encodeURIComponent(q);
  return {
    pubmed: `https://pubmed.ncbi.nlm.nih.gov/?term=${enc}`,
    scholar: `https://scholar.google.com/scholar?q=${enc}`,
    nice: `https://www.nice.org.uk/search?q=${enc}`,
    who: `https://iris.who.int/search?query=${enc}`,
    statpearls: `https://www.ncbi.nlm.nih.gov/books/?term=${enc}`,
    fdaLabels: drugs.map((d) => ({
      drug: d.latin,
      url: `https://dailymed.nlm.nih.gov/dailymed/search.cfm?labeltype=all&query=${encodeURIComponent(d.latin)}`,
    })),
  };
}

export function linksForClaim(claimText, searchTerms = []) {
  const { drugs, query } = planClaim(claimText, searchTerms);
  return linksFor(claimText, drugs, query);
}

// عنوان esummary گاهی برچسب درون‌خطی HTML-escapeشده دارد
// (&lt;i&gt;E. coli&lt;/i&gt;)؛ فقط همان برچسب‌های شناخته‌شده کنده می‌شوند
// تا «p &lt; 0.05» سالم بماند.
const INLINE_TAGS = /<\/?(?:i|b|u|em|strong|sub|sup)>/gi;

function cleanTitle(v) {
  if (typeof v !== 'string') return '';
  const s = v
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(INLINE_TAGS, '')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > TITLE_MAX ? s.slice(0, TITLE_MAX) : s;
}

function shapeArticle(pmid, doc) {
  if (!doc || typeof doc !== 'object') return null;
  const title = cleanTitle(doc.title);
  if (!title) return null;
  const year = /\b(1[89]\d{2}|20\d{2})\b/.exec(`${doc.pubdate || ''} ${doc.sortpubdate || ''}`);
  return { title, year: year ? year[1] : null, pmid, link: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` };
}

// جستجوی زندهٔ PubMed: esearch (مرتب بر اساس relevance = Best Match) سپس
// esummary برای عنوان/سال. خروجی: [{ title, year, pmid, link }] (به ترتیب
// relevance)، [] = جستجو شد و چیزی نیافت، null = جستجو ممکن نشد. هرگز throw
// نمی‌کند. PMID فقط رقم (اعتبارسنجی‌شده) و پیوند از همان ساخته می‌شود.
export async function searchPubmed(query, { limit = 3 } = {}) {
  try {
    const term = asciiOnly(query).slice(0, QUERY_MAX);
    if (!term) return null;
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || 3, 1), 10);
    const search = await eutilsGet('esearch.fcgi', { db: 'pubmed', retmax: max, sort: 'relevance', term });
    if (!search.ok) return null;
    const idlist = search.data?.esearchresult?.idlist;
    if (!Array.isArray(idlist)) return null;
    const ids = idlist.map(String).filter((id) => /^\d{1,9}$/.test(id)).slice(0, max);
    if (ids.length === 0) return [];
    const summary = await eutilsGet('esummary.fcgi', { db: 'pubmed', id: ids.join(',') });
    if (!summary.ok) return null;
    const result = summary.data?.result;
    if (!result || typeof result !== 'object') return null;
    return ids.map((id) => shapeArticle(id, result[id])).filter(Boolean);
  } catch {
    return null;
  }
}

// غنی‌سازی ادعاها (حداکثر ۱۵): پیوندها برای همه؛ جستجوی زنده فقط وقتی
// کوئری هست. Promise.all امن است چون دروازهٔ نرخ، شروع درخواست‌ها را
// فاصله‌گذاری می‌کند؛ کوئری تکراری در یک راستی‌آزمایی یک بار جستجو
// می‌شود. articles: آرایه | null (جستجو نشد/ممکن نشد). هر خطای پیش‌بینی‌نشده
// همان ادعا را بدون غنی‌سازی برمی‌گرداند — شکست غنی‌سازی هرگز درخواست
// را نمی‌شکند.
export async function enrichClaims(claims) {
  const list = (Array.isArray(claims) ? claims : []).slice(0, CLAIMS_MAX);
  const searches = new Map();
  return Promise.all(
    list.map(async (claim) => {
      let links = null;
      let articles = null;
      try {
        const text = typeof claim?.text === 'string' ? claim.text : '';
        const { drugs, query } = planClaim(text, claim?.searchTerms);
        links = linksFor(text, drugs, query);
        if (query) {
          if (!searches.has(query)) searches.set(query, searchPubmed(query, { limit: 3 }));
          articles = await searches.get(query);
        }
      } catch {
        /* fail-open */
      }
      return { ...claim, articles, links };
    })
  );
}
