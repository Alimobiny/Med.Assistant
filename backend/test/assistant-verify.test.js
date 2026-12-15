import { test, beforeEach, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, listenOnFetchablePort } from './helpers.js';

// «دستیار — راستی‌آزمایی مطلب» (POST /api/assistant/verify-note، پرامپت
// 2026-11-08.1، kind ششم دفترچه — migration 044). قراردادهای تحت تست:
//   * گیت‌ها: بدون لاگین ۴۰۱، نقش بدون assistant:edit ۴۰۳ — بدون هیچ تماس
//     خروجی (نه LLM نه PubMed) و بدون ردیف ledger؛
//   * اعتبارسنجی: فیلد ناشناخته/بدون itemId → ۴۰۰؛ آیتم شخصیِ کاربر دیگر →
//     ۴۰۴ (بدون افشای وجود) ولی آیتمِ scope='clinic' او و آیتمِ آرشیوشدهٔ
//     خودِ کاربر راستی‌آزمایی می‌شود (findItemRow، نه بازیابی retrieval)؛
//   * حذف هویت: تلفن/رشته‌های ۸رقمی تاریخ ISO پیش از تماس مدل جانگهدار
//     می‌شوند (عارضهٔ مستندشدهٔ ۸رقمی: تاریخ/PMID هم می‌گیرد)؛
//   * مسیر خوش‌فرجام: ادعاها + مقاله‌های زندهٔ PubMed + پیوندها (برچسب دارو
//     برای وارفارین) + redaction + ردیف kind='verify' بدون PHI؛
//   * غنی‌سازی fail-open: PubMed قطع (۵۰۰) → articles:null و همان پاسخ ۲۰۰؛
//   * نرمال‌ساز: verdict نامعتبر دور ریخته می‌شود، بیش از ۱۵ ادعا بریده
//     می‌شود، searchTerms فقط انگلیسیِ تمیز به NCBI می‌رود (نه متن فارسی)؛
//   * migration 044: عریض‌شدن CHECK — 'verify' عبور می‌کند، kindهای قدیمی
//     معتبر می‌مانند و اجرای دوبارهٔ فایل (بدون لجر) بی‌اثر است.
//
// دو mock روی 127.0.0.1: ارائه‌دهندهٔ LLM (همان الگوی assistant.test.js) و
// eutils_NCBI (esearch+esummary) — میزبان دوم از طریق
// setPubMedBaseForTests (فقط-loopback، فقط-تست) تزریق می‌شود؛ نشانی تولیدی
// ثابت است و SSRF-سالم می‌ماند.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// --- mock ارائه‌دهندهٔ LLM (الگوی assistant.test.js) ------------------------

let llmServer;
let llmPort;
const capturedBodies = [];
const capturedUrls = [];
let respondWith = null; // () => ({ status, json })

function choices(data, extra = {}) {
  return {
    choices: [{ message: { content: JSON.stringify(data) } }],
    model: 'mock-model',
    usage: { total_tokens: 10 },
    ...extra,
  };
}

function startLlm() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', () => {
        capturedBodies.push(raw);
        capturedUrls.push(req.url);
        const behavior = respondWith ? respondWith() : { status: 200, json: choices({}) };
        res.writeHead(behavior.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(behavior.json));
      });
    });
    listenOnFetchablePort(s).then((live) => {
      llmServer = live;
      llmPort = live.address().port;
      resolve();
    });
  });
}

// --- mock eutils (esearch/esummary) — فقط loopback از طریق setter تست -------

let pmServer;
let pmPort;
const pmCaptured = []; // URL objects
let pubmedMode = 'ok'; // 'ok' | 'down'
let setPubMedBaseForTests = null;

// term → مقاله‌های قلدری که esummary برمی‌گرداند. کلیدها دقیقاً کوئری‌های
// مورد انتظار (searchTerms مدل یا نام لاتین دارو) هستند.
const ARTICLES = {
  'warfarin aspirin bleeding': [
    { uid: '22257078', pubdate: '2012 Apr', title: 'Bleeding risk in trials comparing warfarin and aspirin' },
    { uid: '30709990', pubdate: '2019 Jan', title: 'Combined antithrombotic therapy and gastrointestinal bleeding' },
  ],
  amoxicillin: [{ uid: '27166644', pubdate: '2016', title: 'Amoxicillin for acute bacterial sinusitis' }],
  anticoagulation: [{ uid: '33300000', pubdate: '2020', title: 'Anticoagulation therapy: a practical review' }],
};
const ALL_ARTICLES = Object.values(ARTICLES).flat();

function startPubmed() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      pmCaptured.push(u);
      if (pubmedMode === 'down') {
        res.writeHead(500, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'upstream down' }));
      }
      if (u.pathname.endsWith('/esearch.fcgi')) {
        const term = u.searchParams.get('term') || '';
        const ids = (ARTICLES[term] || []).map((a) => a.uid).slice(0, Number(u.searchParams.get('retmax') || 3));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ esearchresult: { count: String(ids.length), idlist: ids } }));
      }
      if (u.pathname.endsWith('/esummary.fcgi')) {
        const ids = (u.searchParams.get('id') || '').split(',').filter(Boolean);
        const result = { uids: ids };
        for (const id of ids) {
          const a = ALL_ARTICLES.find((x) => x.uid === id);
          result[id] = a ? { uid: id, pubdate: a.pubdate, title: a.title } : { uid: id, pubdate: '', title: '' };
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ result }));
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
    listenOnFetchablePort(s).then((live) => {
      pmServer = live;
      pmPort = live.address().port;
      resolve();
    });
  });
}

let ctx;
let doctor; // { user, c } — assistant:edit (doctor)
let reception;
let doc2; // { user, c } — پزشک دوم برای آیتم شخصی/clinic او

function configureMock() {
  process.env.ASSISTANT_LLM_BASE_URL = `http://127.0.0.1:${llmPort}/v1`;
  process.env.ASSISTANT_LLM_MODEL = 'mock-1';
  process.env.ASSISTANT_LLM_API_KEY = 'test-key';
  process.env.ASSISTANT_LLM_TIMEOUT_MS = '2000';
}

function clearMock() {
  delete process.env.ASSISTANT_LLM_BASE_URL;
  delete process.env.ASSISTANT_LLM_MODEL;
  delete process.env.ASSISTANT_LLM_API_KEY;
  delete process.env.ASSISTANT_LLM_ALLOW_PRIVATE;
}

async function makeClient(user) {
  const c = ctx.client();
  const res = await c.login(user.username, user.password);
  assert.equal(res.status, 200, 'login باید موفق باشد');
  return c;
}

async function makeItem(c, body, extra = {}) {
  const res = await c.api('POST', '/api/knowledge/items', {
    title: extra.title || 'یادداشت بالینی برای راستی‌آزمایی',
    type: 'note',
    body,
    ...extra,
  });
  assert.equal(res.status, 201, 'آیتم دانش باید ساخته شود');
  return (await res.json()).id;
}

async function lastLogRow() {
  return ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
}

function verifyCount() {
  return ctx.db.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE kind = 'verify'").get().n;
}

function esearchUrls() {
  return pmCaptured.filter((u) => u.pathname.endsWith('/esearch.fcgi'));
}

before(async () => {
  await startLlm();
  await startPubmed();
  ctx = await boot();
  // تزریق میزبان mock PubMed — بعد از boot و فقط loopback (ایمپورت داینامیک،
  // همان انضباط ایزوله‌سازی سرفایل؛ verifySources به db نمی‌رسد ولی قاعده
  // یک‌دست است). فاصلهٔ بین درخواست‌ها ۰ — mock سقف نرخ ندارد.
  ({ setPubMedBaseForTests } = await import('../src/modules/assistant/verifySources.js'));
  setPubMedBaseForTests(`http://127.0.0.1:${pmPort}`);
  const doctorUser = ctx.makeUser('doc_verify', 'doctor');
  const receptionUser = ctx.makeUser('rec_verify', 'reception');
  const doc2User = ctx.makeUser('doc_verify2', 'doctor');
  doctor = { user: doctorUser, c: await makeClient(doctorUser) };
  reception = { user: receptionUser, c: await makeClient(receptionUser) };
  doc2 = { user: doc2User, c: await makeClient(doc2User) };
});

beforeEach(() => {
  capturedBodies.length = 0;
  capturedUrls.length = 0;
  pmCaptured.length = 0;
  respondWith = null;
  pubmedMode = 'ok';
  clearMock();
});

after(async () => {
  setPubMedBaseForTests?.(null);
  await ctx.stop();
  llmServer.closeAllConnections?.();
  pmServer.closeAllConnections?.();
  await new Promise((r) => llmServer.close(r));
  await new Promise((r) => pmServer.close(r));
});

// --- migration 044 ----------------------------------------------------------

test('044: «verify» از CHECK می‌گذرد و kindهای قدیمی معتبر ماندند', () => {
  const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  const insert = ctx.db.prepare(
    "INSERT INTO assistant_log (kind, user_id, prompt_version, model, provider_host, status, input_chars, output_chars) VALUES (?, 1, 'v', '', '', 'ok', 0, 0)"
  );
  for (const kind of ['hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review', 'stt', 'verify']) {
    insert.run(kind);
  }
  const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  assert.equal(after, before + 6, 'هر شش kind — پنج قدیمی و verify جدید — از CHECK عبور می‌کنند');
});

test('044: اجرای دوبارهٔ فایل روی اسکیمای جدید بی‌اثر است (idempotent) و ردیف‌ها/ایندکس‌ها حفظ می‌شوند', () => {
  ctx.db.prepare(
    "INSERT INTO assistant_log (kind, user_id, prompt_version, model, provider_host, status, input_chars, output_chars, created_at) VALUES ('verify', 1, '2026-11-08.1', 'mock-1', 'eutils.ncbi.nlm.nih.gov', 'ok', 120, 300, '2026-11-08 09:00:00')"
  ).run();
  const before = ctx.db.prepare('SELECT id, kind, model, provider_host, input_chars, output_chars, created_at FROM assistant_log ORDER BY id').all();
  assert.ok(before.length >= 2, 'باید ردیف قدیمی و verify وجود داشته باشد');

  // «اجبار به اجرای دوباره»: همان SQL عیناً بدون ردیف لجر جدید (الگوی
  // migration-s03-idempotency و تست 043) — 044 rebuild کامل است، پس روی
  // اسکیمای شش‌مقداری هم بی‌خطا اجرا می‌شود.
  const sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '044_verify_ledger.sql'), 'utf8');
  ctx.db.exec('BEGIN');
  try {
    ctx.db.exec(sql);
  } finally {
    ctx.db.exec('COMMIT');
  }

  const after = ctx.db.prepare('SELECT id, kind, model, provider_host, input_chars, output_chars, created_at FROM assistant_log ORDER BY id').all();
  assert.deepEqual(after, before, 'هیچ ردیفی تغییر/جابه‌جا نشد — بازسازی schema-only است');
  ctx.db.prepare("INSERT INTO assistant_log (kind, prompt_version, status) VALUES ('verify', '', 'ok')").run();
  ctx.db.prepare("INSERT INTO assistant_log (kind, prompt_version, status) VALUES ('knowledge_ask', '', 'ok')").run();
  for (const idx of ['idx_assistant_log_user', 'idx_assistant_log_kind', 'idx_assistant_log_patient']) {
    assert.ok(ctx.db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(idx), `ایندکس ${idx} باید برگردد`);
  }
});

// --- گیت‌های دسترسی ----------------------------------------------------------

test('گیت‌ها: بدون ورود ۴۰۱، reception (بدون assistant:edit) ۴۰۳ — بدون تماس و بدون ledger', async () => {
  configureMock();
  const gateRowsBefore = verifyCount();
  const itemId = await makeItem(doctor.c, 'متن پایه برای گیت‌ها با طول کافی.');
  // ۴۰۱ِ واقعی auth: لاگین، سپس حذف فقط کوکی دسترسی (echo کوکی csrf می‌ماند).
  const loggedOut = ctx.client();
  await loggedOut.login(doctor.user.username, doctor.user.password);
  loggedOut.jar.delete('dc_at');
  const anon = await loggedOut.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(anon.status, 401);

  const res = await reception.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 403, 'reception نباید به راستی‌آزمایی دسترسی داشته باشد');
  assert.equal(capturedBodies.length, 0, 'هیچ تماسی به ارائه‌دهنده نرفته');
  assert.equal(pmCaptured.length, 0, 'هیچ تماسی به PubMed نرفته');
  // دلتا به‌جای مطلق — تستهای migration بالای همین فایل خودشان ردیف verify
  // درج کرده‌اند؛ گیت نباید «ردیف تازه‌ای» بیفزاید.
  assert.equal(verifyCount(), gateRowsBefore, 'ردیفی در ledger نیفتاده');
});

// --- اعتبارسنجی ورودی و پوشش آیتم -------------------------------------------

test('اعتبارسنجی: فیلد ناشناخته/itemId بد → ۴۰۰؛ آیتم ناموجود → ۴۰۴ (بدون تماس)', async () => {
  configureMock();
  const rowsBefore = verifyCount();
  const itemId = await makeItem(doctor.c, 'متن پایه برای اعتبارسنجی با طول کافی.');
  let res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId, extra: 1 });
  assert.equal(res.status, 400);
  res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId: 'abc' });
  assert.equal(res.status, 400);
  res = await doctor.c.api('POST', '/api/assistant/verify-note', {});
  assert.equal(res.status, 400);
  res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId: 999999 });
  assert.equal(res.status, 404);
  assert.ok((await res.json()).error.includes('مطلب یافت نشد'));
  assert.equal(capturedBodies.length, 0, 'قبل از اعتبارسنجی هیچ تماسی نمی‌رود');
  assert.equal(verifyCount(), rowsBefore);
});

test('پوشش: آیتم شخصیِ پزشک دیگر ۴۰۴؛ آیتم clinic او و آیتم آرشیوشدهٔ خودم قابل راستی‌آزمایی', async () => {
  configureMock();
  const foreign = await makeItem(doc2.c, 'یادداشت شخصی پزشک دوم — نباید دیده شود.', { scope: 'personal' });
  const denied = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId: foreign });
  assert.equal(denied.status, 404, 'آیتم شخصی دیگری نامرئی است — بدون افشای وجود');

  // آیتم مشترک مطبِ پزشک دوم — برای پزشک اول قابل راستی‌آزمایی (پوشش خواندن
  // clinic؛ برخلاف نوشتن که سازنده/ادمین است).
  const clinic = await makeItem(doc2.c, 'پروتکل مشترک: پایش دوره‌ای، بدون ادعای خاص.', { scope: 'clinic' });
  respondWith = () => ({ status: 200, json: choices({ claims: [] }) });
  const okClinic = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId: clinic });
  assert.equal(okClinic.status, 200, 'آیتم clinic کاربر دیگر راستی‌آزمایی می‌شود');

  // آرشیوشده هم معتبر — راستی‌آزمایی ممکن است دربارهٔ مطلب قدیمی باشد
  // (فرق این مسیر با بازیابی retrieval که آرشیو را نمی‌بیند).
  const mine = await makeItem(doctor.c, 'یادداشت قدیمی دربارهٔ مراقبت زخم.');
  assert.equal((await doctor.c.api('POST', `/api/knowledge/items/${mine}/archive`)).status, 200);
  const okArchived = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId: mine });
  assert.equal(okArchived.status, 200, 'آیتم آرشیوشده هم راستی‌آزمایی می‌شود');
  const body = await okArchived.json();
  assert.deepEqual(body.claims, []);
  assert.equal(pmCaptured.length, 0, 'بدون ادعا جستجوی زنده‌ای نمی‌رود');
  const row = await lastLogRow();
  assert.equal(row.kind, 'verify');
  assert.equal(row.status, 'ok');
});

// --- مسیر خوش‌فرجام ----------------------------------------------------------

test('خوش‌فرجام: ادعاها + مقاله‌های PubMed + پیوندها + حذف هویت + ردیف ledger', async () => {
  configureMock();
  const itemId = await makeItem(
    doctor.c,
    'مصرف همزمان وارفارین و آسپرین در بیمار سالمد با تماس 09121234567 و بازبینی 2018-10-05 ' +
      'خطر خونریزی گوارشی را افزایش می‌دهد. آموکسی‌سیلین خط اول عفونت سینوس است.'
  );
  respondWith = () => ({
    status: 200,
    json: choices({
      claims: [
        {
          text: 'مصرف همزمان وارفارین و آسپرین خطر خونریزی گوارشی را افزایش می‌دهد.',
          verdict: 'supported',
          reasoning: 'اجماع گستردهٔ بالینی؛ متاآنالیزهای متعدد.',
          searchTerms: ['warfarin aspirin bleeding'],
        },
        {
          text: 'آموکسی‌سیلین خط اول درمان عفونت سینوس ماکزیلاری است.',
          verdict: 'uncertain',
          reasoning: 'شواهد مختلط؛ به Alleran بستگی دارد.',
          searchTerms: [],
        },
        { text: 'ادعای با حکم نامعتبر', verdict: 'maybe', reasoning: '…' }, // باید دور بریزد
      ],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 200);
  const out = await res.json();

  // نرمال‌سازی: حکم نامعتبر دور ریخته شد؛ دو ادعا ماند.
  assert.equal(out.claims.length, 2);
  assert.ok(out.claims.every((c) => ['supported', 'uncertain', 'conflicting'].includes(c.verdict)));
  assert.equal(out.meta.model, 'mock-model');
  assert.equal(out.meta.promptVersion, '2026-11-09.1');

  // ادعای ۱ — غنی‌سازی با searchTerms مدل: دو مقاله از mock.
  const c1 = out.claims[0];
  assert.deepEqual(c1.searchTerms, ['warfarin aspirin bleeding']);
  assert.equal(c1.articles.length, 2);
  assert.deepEqual(c1.articles[0], {
    title: 'Bleeding risk in trials comparing warfarin and aspirin',
    year: '2012',
    pmid: '22257078',
    link: 'https://pubmed.ncbi.nlm.nih.gov/22257078/',
  });
  assert.equal(c1.links.pubmed, 'https://pubmed.ncbi.nlm.nih.gov/?term=warfarin%20aspirin%20bleeding');
  assert.equal(c1.links.scholar, 'https://scholar.google.com/scholar?q=warfarin%20aspirin%20bleeding');
  // Three extra human reference links (same query): NICE, WHO IRIS (the
  // documented DSpace search — who.int/results?searchTerm 404s since the site
  // redo, checked 2026-11-09) and StatPearls via the NCBI Bookshelf search.
  assert.equal(c1.links.nice, 'https://www.nice.org.uk/search?q=warfarin%20aspirin%20bleeding');
  assert.equal(c1.links.who, 'https://iris.who.int/search?query=warfarin%20aspirin%20bleeding');
  assert.equal(c1.links.statpearls, 'https://www.ncbi.nlm.nih.gov/books/?term=warfarin%20aspirin%20bleeding');
  // برچسب دارو برای وارفارین (و آسپرین) — از متن فارسی ادعا.
  assert.ok(c1.links.fdaLabels.some((x) => x.drug === 'warfarin'));
  assert.ok(c1.links.fdaLabels.every((x) => x.url.startsWith('https://dailymed.nlm.nih.gov/dailymed/search.cfm?')));

  // ادعای ۲ — بدون searchTerms: استراتژی جایگزین (نام لاتین داروی تشخیصی
  // از متن ادعا) کوئری ساخت و یک مقاله آورد.
  const c2 = out.claims[1];
  assert.deepEqual(c2.searchTerms, []);
  assert.equal(c2.articles.length, 1);
  assert.equal(c2.articles[0].pmid, '27166644');
  assert.ok(c2.links.fdaLabels.some((x) => x.drug === 'amoxicillin'));

  // قرارداد «مقصد»: فقط کلیدواژهٔ انگلیسی به NCBI رفت — دو esearch با
  // termهای دقیق، بدون حتی یک نویسهٔ فارسی؛ esummary فقط برای PMIDs.
  const esearch = esearchUrls();
  assert.equal(esearch.length, 2);
  const terms = esearch.map((u) => u.searchParams.get('term'));
  assert.deepEqual([...terms].sort(), ['amoxicillin', 'warfarin aspirin bleeding']);
  for (const u of esearch) {
    assert.equal(u.searchParams.get('db'), 'pubmed');
    assert.equal(u.searchParams.get('retmode'), 'json');
    assert.equal(u.searchParams.get('tool'), 'dentclinic');
    assert.equal(u.searchParams.get('sort'), 'relevance');
    assert.ok(!decodeURIComponent(u.search).match(/[\u0600-\u06FF]/), 'متن فارسی هرگز به NCBI نمی‌رود');
  }
  assert.equal(pmCaptured.filter((u) => u.pathname.endsWith('/esummary.fcgi')).length, 2);

  // حذف هویت در «مقصد»: تلفن و رشتهٔ ۸رقمی تاریخ ISO جانگهدار شدند و
  // پرامپت v۵ (ادعاهای اتمی + searchTerms) واقعاً فرستاده شد.
  assert.equal(capturedBodies.length, 1);
  assert.ok(!capturedBodies[0].includes('09121234567'), 'تلفن نباید به ارائه‌دهنده برود');
  assert.ok(capturedBodies[0].includes('[شماره تماس حذف شد]'));
  assert.ok(capturedBodies[0].includes('[کد ملی حذف شد]'), 'عارضهٔ مستند ۸رقمی: تاریخ ISO هم جانگهدار می‌شود');
  assert.ok(capturedBodies[0].includes('searchTerms'));
  assert.ok(capturedBodies[0].includes('ادعاهای اتمی'));
  assert.ok(out.redaction.phone >= 1);
  assert.ok(out.redaction.nationalCode >= 1);

  // دکترین: دستیار در هیچ جدولی نمی‌نویسد؛ ردیف ledger بدون PHI.
  const row = await lastLogRow();
  assert.equal(row.kind, 'verify');
  assert.equal(row.status, 'ok');
  assert.equal(row.user_id, doctor.user.id);
  assert.equal(row.patient_id, null, 'کتابخانهٔ دانش دادهٔ بیمار ندارد');
  assert.equal(row.model, 'mock-model');
  assert.equal(row.prompt_version, '2026-11-09.1');
  assert.ok(row.input_chars > 0);
  assert.ok(row.output_chars > 0);
  assert.ok(!JSON.stringify(row).includes('وارفارین'), 'ledger بدون متن ادعا');
});

test('سقف: بیش از ۱۵ ادعا بریده می‌شود (بدون جستجوی اضافی برای ادعاهای بی‌کلیدواژه)', async () => {
  configureMock();
  const itemId = await makeItem(doctor.c, 'مطلب با ادعاهای زیاد و بدون دارو برای آزمون سقف.');
  respondWith = () => ({
    status: 200,
    json: choices({
      claims: Array.from({ length: 18 }, (_, i) => ({
        text: `گزارهٔ شمارهٔ ${i + 1} دربارهٔ پایش فشار خون و مراقبت زخم است.`,
        verdict: 'uncertain',
        reasoning: 'شواهد محدود.',
        searchTerms: [],
      })),
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.claims.length, 15, 'سقف پرامپت توسط نرمال‌ساز اعمال می‌شود');
  assert.equal(pmCaptured.length, 0, 'بدون searchTerms و بدون دارو، جستجویی نمی‌رود');
});

test('searchTerms: فقط کلیدواژهٔ انگلیسیِ تمیز به کوئری می‌رود (فارسی/رشتهٔ رقمی حذف)', async () => {
  configureMock();
  const itemId = await makeItem(doctor.c, 'یادداشت دربارهٔ پایش منظم و مستندسازی حساسیت دارویی.');
  respondWith = () => ({
    status: 200,
    json: choices({
      claims: [
        {
          text: 'شرح حال کامل باید شامل سابقهٔ حساسیت دارویی باشد.',
          verdict: 'supported',
          reasoning: 'استاندارد مراقبت.',
          searchTerms: ['خطر خونریزی', 'warfarin 123456', 'anticoagulation'],
        },
      ],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 200);
  const out = await res.json();
  // فارسی (بدون حرف لاتین) و عبارت حاوی رشتهٔ رقمی دور ریخته شد؛ فقط
  // کلیدواژهٔ تمیز ماند و همان به NCBI رفت.
  assert.deepEqual(out.claims[0].searchTerms, ['anticoagulation']);
  assert.equal(out.claims[0].articles.length, 1);
  const esearch = esearchUrls();
  assert.equal(esearch.length, 1);
  assert.equal(esearch[0].searchParams.get('term'), 'anticoagulation');
});

// --- شکست غنی‌سازی: fail-open ------------------------------------------------

test('PubMed قطع (۵۰۰): articles:null ولی پاسخ ۲۰۰ با پیوندها و ردیف ok', async () => {
  configureMock();
  pubmedMode = 'down';
  const itemId = await makeItem(doctor.c, 'مصرف وارفارین نیاز به پایش منظم INR دارد.');
  respondWith = () => ({
    status: 200,
    json: choices({
      claims: [
        {
          text: 'مصرف وارفارین نیاز به پایش منظم INR دارد.',
          verdict: 'supported',
          reasoning: 'اجماع کامل.',
          searchTerms: ['warfarin INR monitoring'],
        },
      ],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 200, 'شکست غنی‌سازی هرگز درخواست را نمی‌شکند');
  const out = await res.json();
  assert.equal(out.claims.length, 1);
  assert.equal(out.claims[0].articles, null);
  assert.ok(out.claims[0].links.fdaLabels.some((x) => x.drug === 'warfarin'), 'پیوندها از پایگاه دارویی محلی می‌آیند');
  assert.ok(out.claims[0].links.pubmed.includes('pubmed.ncbi.nlm.nih.gov'));
  assert.ok(esearchUrls().length >= 1, 'تلاش جستجو انجام شد');
  const row = await lastLogRow();
  assert.equal(row.kind, 'verify');
  assert.equal(row.status, 'ok', 'خطای PubMed خطای ارائه‌دهندهٔ LLM نیست — ردیف ok می‌ماند');
});

// --- شکست ارائه‌دهنده --------------------------------------------------------

test('بدون پیکربندی: ۵۰۳ «پیکربندی نشده» + ردیف ledger خطا', async () => {
  const itemId = await makeItem(doctor.c, 'متن پایه برای آزمون پیکربندی با طول کافی.');
  const before = verifyCount();
  const res = await doctor.c.api('POST', '/api/assistant/verify-note', { itemId });
  assert.equal(res.status, 503);
  assert.ok((await res.json()).error.includes('پیکربندی'));
  assert.equal(verifyCount(), before + 1, 'تماس ناموفق هم ledger می‌شود');
  const row = await lastLogRow();
  assert.equal(row.status, 'error');
  assert.equal(row.error_kind, 'not_configured');
  assert.equal(pmCaptured.length, 0, 'PubMed فقط بعد از پاسخ موفق مدل صدا زده می‌شود');
});
