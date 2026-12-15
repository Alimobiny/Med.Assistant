import { test, beforeEach, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, listenOnFetchablePort } from './helpers.js';

// ماژول دستیار (M1) — روی سرور واقعی با ارائه‌دهندهٔ ساختگی (mock سازگار با
// OpenAI روی 127.0.0.1). قراردادهای تحت تست:
//   * مجوزها: فقط doctor (ماژول assistant:edit، fail-closed برای بقیه)؛
//   * دکترین «پیشنهاد نه تصمیم»: اندپوینت‌های دستیار هرگز در جداول بالینی
//     نمی‌نویسند — پیش‌نویس فقط برمی‌گردد؛
//   * حذف هویت: کد ملی/تلفن/نام بیمار پیش از خروج از سرور پاک می‌شوند؛
//   * ledger: هر تماس (موفق/ناموفق) ردیفی در assistant_log می‌گذارد بدون
//     هیچ متنی حاوی PHI؛
//   * local-first: بدون پیکربندی، همه‌چیز 503 «پیکربندی نشده» و بقیهٔ اپ سالم.
//
// ⚠️ انضباط ایزوله‌سازی (درس‌آموختهٔ 2026-11-01، همان حادثهٔ مستند‌شده در
// scripts/run-tests.mjs): هیچ ماژول src که به db/index.js می‌رسد، در سطح
// ماژول import نمی‌شود — اولین import چنین ماژولی دیتابیس را «در همان
// لحظه» روی DB_PATH پیش‌فرض (دیتابیس واقعی!) باز و migration می‌زند.
// این فایل فقط از طریق `npm test` (sandbox رسمی run-tests.mjs) اجرا می‌شود
// و ماژول‌های src را داینامیک و بعد از boot() لود می‌کند.

// ماژول دستیار (M1) — روی سرور واقعی با ارائه‌دهندهٔ ساختگی (mock سازگار با
// OpenAI روی 127.0.0.1). قراردادهای تحت تست:
//   * مجوزها: فقط doctor (ماژول assistant:edit، fail-closed برای بقیه)؛
//   * دکترین «پیشنهاد نه تصمیم»: اندپوینت‌های دستیار هرگز در جداول بالینی
//     نمی‌نویسند — پیش‌نویس فقط برمی‌گردد؛
//   * حذف هویت: کد ملی/تلفن/نام بیمار پیش از خروج از سرور پاک می‌شوند؛
//   * ledger: هر تماس (موفق/ناموفق) ردیفی در assistant_log می‌گذارد بدون
//     هیچ متنی حاوی PHI؛
//   * local-first: بدون پیکربندی، همه‌چیز 503 «پیکربندی نشده» و بقیهٔ اپ سالم.

let mockServer;
let mockPort;
// بدنهٔ آخرین درخواست‌هایی که mock گرفت — برای اثبات حذف هویت در «مقصد».
const capturedBodies = [];
// مسیر درخواست‌ها — پین «/chat/completions» (درس اسموک واقعی Ollama
// 2026-11-03: باگ الحاق‌نشدن مسیر، mockِ بی‌خیالِ مسیر آن را پنهان کرده بود).
const capturedUrls = [];
// رفتار mock برای فراخوانی بعدی: () => ({ status, json }) یا { delayMs }.
let respondWith = null;

function choices(data, extra = {}) {
  return {
    choices: [{ message: { content: JSON.stringify(data) } }],
    model: 'mock-model',
    usage: { total_tokens: 10 },
    ...extra,
  };
}

async function startMock() {
  const s = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', async () => {
      capturedBodies.push(raw);
      capturedUrls.push(req.url);
      const behavior = respondWith ? respondWith() : { status: 200, json: choices({}) };
      if (behavior.delayMs) {
        await new Promise((r) => setTimeout(r, behavior.delayMs));
      }
      const headers = { 'content-type': 'application/json' };
      if (behavior.location) headers.location = behavior.location; // آزمون ریدایرکت
      res.writeHead(behavior.status, headers);
      res.end(JSON.stringify(behavior.json));
    });
  });
  mockServer = await listenOnFetchablePort(s);
  mockPort = mockServer.address().port;
}

let ctx; // { base, db, makeUser, makePatient, client, stop }
let doctor; // { user, c } — client لاگین‌شده
let reception;

function configureMock() {
  process.env.ASSISTANT_LLM_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;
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

before(async () => {
  await startMock();
  ctx = await boot();
  const doctorUser = ctx.makeUser('doc1', 'doctor');
  const receptionUser = ctx.makeUser('rec1', 'reception');
  doctor = { user: doctorUser, c: await makeClient(doctorUser) };
  reception = { user: receptionUser, c: await makeClient(receptionUser) };
});

beforeEach(() => {
  capturedBodies.length = 0;
  capturedUrls.length = 0;
  respondWith = null;
  clearMock();
});

after(async () => {
  await ctx.stop();
  mockServer.closeAllConnections?.();
  await new Promise((r) => mockServer.close(r));
});

// --- migration 032 + permissions ------------------------------------------

test('032: ماژول assistant فقط برای doctor ثبت شده (fail-closed برای بقیه)', () => {
  const rows = Object.fromEntries(
    ctx.db.prepare("SELECT role, access FROM role_permissions WHERE module = 'assistant'").all().map((r) => [r.role, r.access])
  );
  assert.equal(rows.doctor, 'edit');
  // نصب تازه: migration ردیفی برای بقیه نمی‌گذارد و seed هم فقط doctor دارد —
  // «بدون ردیف» در can() یعنی منع (fail-closed). ردیف none هم منع است.
  for (const role of ['admin', 'reception']) {
    assert.ok(rows[role] === undefined || rows[role] === 'none', `${role} نباید دسترسی داشته باشد`);
  }
  // جدول ledger موجود است (boot fail-closed هم خودش این را پوشش می‌دهد).
  assert.ok(ctx.db.prepare("SELECT name FROM sqlite_master WHERE name = 'assistant_log'").get());
});

test('بدون پیکربندی: status غیرفعال و فراخوانی 503 «پیکربندی نشده» + ردیف ledger خطا', async () => {
  const st = await doctor.c.api('GET', '/api/assistant/status');
  assert.equal(st.status, 200);
  assert.equal((await st.json()).enabled, false);

  const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  const res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text: 'متن سند نمونه با طول کافی برای عبور از حداقل پنجاه نویسه.' });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.ok(body.error.includes('پیکربندی'), 'پیام باید «پیکربندی نشده» باشد');
  const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  assert.equal(after, before + 1, 'تماس ناموفق هم باید ledger شود');
  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.status, 'error');
  assert.equal(row.error_kind, 'not_configured');
});

test('مجوزها: reception روی همهٔ مسیرهای دستیار 403 می‌گیرد', async () => {
  configureMock();
  for (const [method, url, body] of [
    ['GET', '/api/assistant/status', undefined],
    ['POST', '/api/assistant/hp-draft', { text: 'x'.repeat(60) }],
    ['POST', '/api/assistant/knowledge-ask', { question: 'سوال تستی' }],
    ['POST', '/api/assistant/checklist-gaps', { patientId: 1, itemIds: [1] }],
  ]) {
    const res = await reception.c.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url} باید 403 باشد`);
  }
});

test('گارد پیکربندی: IP خصوصی بدون تأیید صریح رد می‌شود', async () => {
  // http غیرلوکال اصلاً از گارد پروتکل نمی‌گذرد؛ برای رسیدن به گارد IP از https استفاده می‌کنیم.
  process.env.ASSISTANT_LLM_BASE_URL = 'https://192.168.1.5/v1';
  process.env.ASSISTANT_LLM_MODEL = 'm';
  process.env.ASSISTANT_LLM_API_KEY = 'k';
  const st = await doctor.c.api('GET', '/api/assistant/status');
  const j = await st.json();
  assert.equal(j.enabled, false);
  assert.equal(j.configError, 'config_private_ip');

  // http به لوکال‌هاست (Ollama) مجاز است — با mock جلوتر در همین فایل اثبات می‌شود.
  process.env.ASSISTANT_LLM_BASE_URL = 'http://127.0.0.1:1/v1';
  const st2 = await doctor.c.api('GET', '/api/assistant/status');
  assert.equal((await st2.json()).configError, '');
});

// --- hp-draft --------------------------------------------------------------

test('hp-draft: پیش‌نویس برمی‌گردد، هویت حذف می‌شود، هیچ جدول بالینی نوشته نمی‌شود', async () => {
  configureMock();
  const draft = {
    chiefComplaint: 'درد قفسهٔ سینه',
    clinicalNote: 'بیمار ۵۵ ساله با درد فشارنده از ۳ ساعت قبل…',
    examFindings: 'BP 150/95',
    assessment: 'آنژین صدری ناپایدار؟',
    plan: 'ECG، تروپونین',
    followUp: 'کنترل ۲۴ ساعت بعد',
    flags: ['تروپونین سریع الزامی'],
  };
  respondWith = () => ({ status: 200, json: choices(draft) });

  const encountersBefore = ctx.db.prepare('SELECT COUNT(*) AS n FROM encounters').get().n;
  const text =
    'خلاصهٔ بستری: بیمار با کد ملی 1234567890 و تماس 09121234567 ' +
    'به دلیل درد قفسهٔ سینه پذیرش شد. شرح حال کامل و اقدامات انجام شده در پیوست آمده است.';
  const res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.draft.chiefComplaint, 'درد قفسهٔ سینه');
  assert.deepEqual(out.flags, ['تروپونین سریع الزامی']);
  assert.ok(out.redaction.nationalCode >= 1);
  assert.ok(out.redaction.phone >= 1);

  // اثبات در «مقصد»: بدنهٔ درخواستی که mock گرفت نباید شناسه‌ها را داشته باشد.
  assert.equal(capturedBodies.length, 1);
  assert.ok(!capturedBodies[0].includes('1234567890'), 'کد ملی نباید به ارائه‌دهنده برود');
  assert.ok(!capturedBodies[0].includes('09121234567'), 'تلفن نباید به ارائه‌دهنده برود');
  assert.ok(capturedBodies[0].includes('[کد ملی حذف شد]'));
  // پین مسیر (درس اسموک Ollama): تماس باید به /chat/completions برود.
  assert.ok(capturedUrls[0].endsWith('/chat/completions'), `مسیر تماس ${capturedUrls[0]} باید chat/completions باشد`);

  // دکترین: دستیار در جداول بالینی ننوشته.
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM encounters').get().n, encountersBefore);
  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.kind, 'hp_draft');
  assert.equal(row.status, 'ok');
  assert.equal(row.model, 'mock-model');
  assert.ok(row.provider_host.includes('127.0.0.1'));
  assert.ok(row.duration_ms >= 0);
  // ledger بدون PHI:
  assert.ok(!JSON.stringify(row).includes('1234567890'));
});

test('hp-draft → جریان کامل: پزشک پیش‌نویس را از اندپوینت معتبر ویزیت ثبت می‌کند', async () => {
  configureMock();
  respondWith = () => ({
    status: 200,
    json: choices({
      chiefComplaint: 'سردرد مزمن',
      clinicalNote: 'سردرد ضربان‌دار دوطرفه از ۶ ماه قبل…',
      examFindings: 'معاینهٔ نورولوژیک طبیعی',
      assessment: 'میگرن احتمالی',
      plan: 'دفترچهٔ سردرد، پرهیز از محرک‌ها',
      followUp: 'ویزیت یک‌ماهه',
      flags: [],
    }),
  });
  const patientId = ctx.makePatient('بیمار جریان کامل');
  const dr = await doctor.c.api('POST', '/api/assistant/hp-draft', { text: 'خلاصهٔ ویزیت با شرح حال سردرد مزمن واقدامات انجام‌شده تا به امروز.'.repeat(2) });
  assert.equal(dr.status, 200);
  const { draft } = await dr.json();

  // پزشک (نه دستیار) ثبت می‌کند — همان مسیر واقعی UI.
  const create = await doctor.c.api('POST', '/api/encounters', { patientId, ...draft });
  assert.equal(create.status, 201);
  const saved = await create.json();
  assert.equal(saved.assessment, 'میگرن احتمالی');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM encounters WHERE patient_id = ?').get(patientId).n, 1);
});

test('خطاهای ارائه‌دهنده: 500/بدون‌JSON/تایم‌ات → 503 جنریک + ledger خطا', async () => {
  configureMock();
  const text = 'متن سند برای بررسی خطاهای ارائه‌دهنده با طول کافی‌تر از حداقل مجاز.';

  respondWith = () => ({ status: 500, json: { error: 'boom' } });
  let res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 503);
  assert.ok((await res.json()).error.length > 0);
  assert.equal(ctx.db.prepare('SELECT error_kind FROM assistant_log ORDER BY id DESC LIMIT 1').get().error_kind, 'http_500');

  respondWith = () => ({ status: 200, json: { choices: [{ message: { content: 'این JSON نیست' } }] } });
  res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 503);
  assert.equal(ctx.db.prepare('SELECT error_kind FROM assistant_log ORDER BY id DESC LIMIT 1').get().error_kind, 'bad_json');

  process.env.ASSISTANT_LLM_TIMEOUT_MS = '150';
  respondWith = () => ({ status: 200, json: choices({}), delayMs: 600 });
  res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 503);
  assert.equal(ctx.db.prepare('SELECT error_kind FROM assistant_log ORDER BY id DESC LIMIT 1').get().error_kind, 'timeout');
  process.env.ASSISTANT_LLM_TIMEOUT_MS = '2000';
});

test('اعتبارسنجی ورودی hp-draft: کوتاه/بلند/فیلد ناشناخته', async () => {
  configureMock();
  let res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text: 'کوتاه' });
  assert.equal(res.status, 400);
  res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text: 'x'.repeat(20001) });
  assert.equal(res.status, 400);
  res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text: 'متن معتبر با طول کافی برای عبور از حداقل.', extra: 1 });
  assert.equal(res.status, 400);
});

// --- knowledge-ask ----------------------------------------------------------

test('knowledge-ask: پاسخ با ارجاع به آیتم خودِ کاربر؛ آیتم کاربر دیگر هرگز بازیابی نمی‌شود', async () => {
  configureMock();
  // doctor1 یک آیتم می‌سازد؛ doctor2 (کاربر دوم) آیتم جدا.
  const mine = await doctor.c.api('POST', '/api/knowledge/items', {
    title: 'پایش فشار خون در دیابت',
    body: 'در بیماران دیابتی هدف فشار خون زیر ۱۳۰ میلیمتر جیوه است و پایش سالانه ضروری است.',
  });
  assert.equal(mine.status, 201);
  const myItem = await mine.json();
  assert.ok(Number.isInteger(myItem.id));

  const otherUser = ctx.makeUser('doc2', 'doctor');
  const other = await ctx.client();
  assert.equal((await other.login(otherUser.username, otherUser.password)).status, 200);
  const theirs = await other.api('POST', '/api/knowledge/items', {
    title: 'رانندگی و حملهٔ هراسی',
    body: 'متن نامرتبط برای تست جداسازی	scope.',
  });
  assert.equal(theirs.status, 201);
  const theirItem = await theirs.json();

  // بازیابی مستقیم: scope خودِ کاربر (ایمپورت داینامیک بعد از boot — see header).
  const { searchKnowledge } = await import('../src/modules/assistant/retrieval.js');
  const { snippets } = searchKnowledge(doctor.user.id, 'فشار خون دیابت');
  assert.ok(snippets.length >= 1);
  assert.ok(snippets.every((s) => s.itemId !== theirItem.id));

  // پاسخ مدل با ارجاع [1] → نگاشت به itemId واقعی.
  respondWith = () => ({
    status: 200,
    json: choices({ answer: 'هدف زیر ۱۳۰ است.', citations: [1, 77], missing: '' }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/knowledge-ask', { question: 'هدف فشار خون در دیابت؟' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.answer, 'هدف زیر ۱۳۰ است.');
  assert.equal(out.citations.length, 1, 'ارجاع نامعتبر (77) باید فیلتر شود');
  assert.equal(out.citations[0].itemId, myItem.id);
  // ممیزی 2026-11-01 (یافتهٔ ۶): FTS باید واقعاً کار کند — ادعای ضعیفِ
  // «fts یا like» قبلی، سقوطِ بی‌صدا به LIKE را نمی‌گرفت.
  assert.equal(out.mode, 'fts', 'بازیابی باید از ایندکس FTS باشد نه fallback LIKE');
});

test('knowledge-ask بدون آیتم مرتبط: بدون تماس خروجی، پاسخ صادقانه خالی', async () => {
  configureMock();
  const res = await doctor.c.api('POST', '/api/assistant/knowledge-ask', { question: 'کوانتوم و فیزیک هسته‌ای چه ربطی به دندان دارد' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.answer, '');
  assert.equal(capturedBodies.length, 0, 'نباید تماس خروجی گرفته شود');
});

// --- checklist-gaps ----------------------------------------------------------

test('checklist-gaps: scope بیمار برقرار → پیشنهادها؛ پزشکِ بدون رابطه 403', async () => {
  configureMock();
  const patientId = ctx.makePatient('بیمار اسکوپ');
  // رابطهٔ doctor1 با بیمار از مسیر مجاز: ثبت ویزیت (created_by).
  const enc = await doctor.c.api('POST', '/api/encounters', {
    patientId,
    chiefComplaint: 'کنترل دیابت',
    clinicalNote: 'HbA1c = 8.2',
    assessment: 'دیابت کنترل‌نشده',
    plan: 'تنظیم دارو',
  });
  assert.equal(enc.status, 201);

  const item = await doctor.c.api('POST', '/api/knowledge/items', {
    title: 'چک‌لیست ویزیت دیابت',
    body: 'در هر ویزیت دیابت: HbA1c، فشار خون، معاینهٔ پا، غربالگری رتینوپاتی.',
  });
  assert.equal(item.status, 201);
  const itemId = (await item.json()).id;

  respondWith = () => ({
    status: 200,
    json: choices({
      gaps: [
        { item: 'معاینهٔ پا انجام نشده', why: 'چک‌لیست هر ویزیت لازم می‌داند', severity: 'high', evidence: 'چک‌لیست ویزیت دیابت' },
        { item: 'غربالگری رتینوپاتی', why: 'سالانه', severity: 'فوق‌العاده' },
      ],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/checklist-gaps', { patientId, itemIds: [itemId] });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.gaps.length, 2);
  assert.equal(out.gaps[0].severity, 'high');
  assert.equal(out.gaps[1].severity, 'low', 'شدت نامعتبر باید به low سقوط کند');
  assert.ok(!capturedBodies[0].includes('بیمار اسکوپ'), 'نام بیمار نباید به ارائه‌دهنده برود');
  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.kind, 'checklist_gaps');
  assert.equal(row.patient_id, patientId);

  // پزشک دوم بدون رابطهٔ بیماری → 403 (حتی با مجوز assistant).
  const otherUser = ctx.makeUser('doc3', 'doctor');
  const c3 = await ctx.client();
  assert.equal((await c3.login(otherUser.username, otherUser.password)).status, 200);
  const denied = await c3.api('POST', '/api/assistant/checklist-gaps', { patientId, itemIds: [itemId] });
  assert.equal(denied.status, 403);

  // ورودی بد: بیمار ناموجود / بدون آیتم.
  let bad = await doctor.c.api('POST', '/api/assistant/checklist-gaps', { patientId: 999999, itemIds: [itemId] });
  assert.equal(bad.status, 404);
  bad = await doctor.c.api('POST', '/api/assistant/checklist-gaps', { patientId, itemIds: [] });
  assert.equal(bad.status, 400);
});

// --- redact: واحدی، مستقیم ---------------------------------------------------

test('redactIdentifiers: کد ملی/تلفن/نام (فارسی‌رقم هم) حذف می‌شوند', async () => {
  const { redactIdentifiers } = await import('../src/modules/assistant/redact.js');
  const r = redactIdentifiers('بیمار علی رضایی با کد ۱۲۳۴۵۶۷۸۹۰ تماس ۰۹۱۲۱۲۳۴۵۶۷', { name: 'علی رضایی' });
  assert.ok(!r.text.includes('۱۲۳۴۵۶۷۸۹۰'));
  assert.ok(!r.text.includes('۰۹۱۲۱۲۳۴۵۶۷'));
  assert.ok(!r.text.includes('رضایی'));
  assert.ok(r.text.includes('[کد ملی حذف شد]'));
  assert.ok(r.text.includes('[نام بیمار حذف شد]'));
  assert.equal(r.removed.nationalCode, 1);
  assert.equal(r.removed.phone, 1);
  assert.ok(r.removed.name >= 1);

  const none = redactIdentifiers('متن بالینی بدون هیچ شناسه‌ای در آن.');
  assert.equal(none.text, 'متن بالینی بدون هیچ شناسه‌ای در آن.');
  assert.deepEqual(none.removed, { nationalCode: 0, phone: 0, email: 0, name: 0 });
});

// ممیزی 2026-11-01 — یافته‌های ۱ و ۲: همگلوف ي/ك + ایمیل + شمارهٔ جدادهندار.
test('redactIdentifiers (رگرسیون ممیزی): همگلوف عربی، ایمیل و شمارهٔ جدادهندار', async () => {
  const { redactIdentifiers } = await import('../src/modules/assistant/redact.js');

  // نام با ک/ی فارسی ثبت شده، در متن با ك/ي عربی آمده — باید گرفته شود.
  const hg = redactIdentifiers('بستری به نام محمد كریمی (الملاحظة: يراجع عيادة الخارجية)', { name: 'محمد کریمی' });
  assert.ok(!hg.text.includes('كریمی'), 'نام با ك عربی هم باید حذف شود');
  assert.ok(!hg.text.includes('محمد'), 'نام کامل با ي/ك مخلوط هم باید حذف شود');
  assert.ok(hg.removed.name >= 1);

  // ایمیل — حتی وقتی رقم ندارد.
  const em = redactIdentifiers('تماس: ali.rezaei@example.com پس از ترخیص');
  assert.ok(!em.text.includes('ali.rezaei@example.com'));
  assert.ok(em.text.includes('[ایمیل حذف شد]'));
  assert.equal(em.removed.email, 1);

  // موبایل با فاصله/خط تیره — رقم‌هایش نباید جدا جدا یا ناقص رد شوند.
  const sep = redactIdentifiers('همراه: ۰۹۱۲ ۱۲۳ ۴۵۶۷ و ثابت 021-33445566');
  assert.ok(!sep.text.includes('۰۹۱۲ ۱۲۳ ۴۵۶۷'));
  assert.ok(!sep.text.includes('021-33445566'));
  assert.equal(sep.removed.phone, 2);
  // رقم‌های بالینی معمولی دست نمی‌خورند (محافظه‌کاری):
  const keep = redactIdentifiers('دوز ۲۵ میلی‌گرم، HbA1c برابر ۸.۲ درصد');
  assert.ok(keep.text.includes('۲۵') && keep.text.includes('۸.۲'));
});

// ممیزی 2026-11-01 — یافتهٔ ۱: hp-draft با patientId → نام بیمارِ مقصد هم
// در «مقصد» حذف می‌شود و ledger پیوند می‌خورد.
test('hp-draft با patientId: نام بیمار حذف + ledger پیونددار', async () => {
  configureMock();
  respondWith = () => ({ status: 200, json: choices({ chiefComplaint: 'x', flags: [] }) });
  const patientId = ctx.makePatient('مریم سلطانی');
  // رابطهٔ scope از مسیر مجاز (ثبت ویزیت توسط همان پزشک):
  const enc = await doctor.c.api('POST', '/api/encounters', { patientId, chiefComplaint: 'کنترل' });
  assert.equal(enc.status, 201);
  const text =
    'خلاصهٔ بستری خانم مریم سلطانی با کد ملی 1234567891 به علت پنومونی؛ شرح حال کامل در متن سند آمده است.';
  const res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text, patientId });
  assert.equal(res.status, 200);
  assert.ok(!capturedBodies[0].includes('مریم'), 'نام بیمار نباید به ارائه‌دهنده برود');
  assert.ok(!capturedBodies[0].includes('سلطانی'));
  const row = ctx.db.prepare('SELECT patient_id FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.patient_id, patientId);
});

// ممیزی 2026-11-01 — یافتهٔ ۴: ریدایرکت فقط پس از گارد دوباره دنبال می‌شود.
test('provider: ریدایرکت مجازِ هم‌میزبان دنبال می‌شود؛ ریدایرکت به IP خصوصی رد می‌شود', async () => {
  configureMock();
  const text = 'متن سند برای آزمون رفتار ریدایرکت با طولی که از حداقل مجاز عبور کند.';

  // ۳۰۷ به مسیر دیگر روی همان mock — دنبال‌شدن مجاز است و پاسخ نهایی می‌آید.
  respondWith = () => {
    const first = !respondWith.done;
    respondWith.done = true;
    return first
      ? { status: 307, json: {}, location: `${process.env.ASSISTANT_LLM_BASE_URL}/v2/x` }
      : { status: 200, json: choices({ chiefComplaint: 'بعد از ریدایرکت', flags: [] }) };
  };
  let res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).draft.chiefComplaint, 'بعد از ریدایرکت');

  // ۳۰۲ به https روی IP خصوصی — گارد مقصد باید ردش کند (config_private_ip).
  respondWith = () => ({ status: 302, json: {}, location: 'https://192.168.1.9/steal' });
  res = await doctor.c.api('POST', '/api/assistant/hp-draft', { text });
  assert.equal(res.status, 503);
  const row = ctx.db.prepare('SELECT error_kind FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.error_kind, 'config_private_ip');
});

// hp-draft نسخهٔ ۲ (2026-11-02، پرامپت 2026-11-02.1): خروجی مدل بخش‌بندی‌شده و
// مستند به سند است. سرور clinicalNote را از اجزای hpi می‌سازد (خط‌های
// برچسب‌دار فارسی، فقط اجزای موجود) و بقیهٔ بخش‌ها خام در extra برمی‌گردند —
// برای مرور پزشک، نه ثبت. قرارداد شش‌فیلدی draft (onDraft فرانت) دست‌نخورده.
test('hp-draft v2: clinicalNote از اجزای hpi ساخته می‌شود + extra (شامل sourceGaps) برمی‌گردد', async () => {
  configureMock();
  respondWith = () => ({
    status: 200,
    json: choices({
      chiefComplaint: 'درد قفسهٔ سینه',
      hpi: {
        onset: 'سه ساعت قبل، در استراحت',
        durationValue: 3,
        durationUnit: 'hour',
        character: 'فشارنده',
        location: 'رترواسترنال',
        radiation: 'به بازوی چپ',
        timing: 'مداوم',
        severity: 7,
        aggravating: 'تحرک',
        relieving: 'استراحت',
        associatedSymptoms: ['تعریق سرد', 'تهوع'],
      },
      pastMedicalHistory: ['دیابت نوع ۲', 'پرفشاری خون'],
      medications: ['متفورمین ۵۰۰ میلی‌گرم دو بار در روز'],
      allergies: [],
      familyHistory: 'سابقهٔ سکتهٔ قلبی پدر در ۵۵ سالگی',
      socialHistory: 'سیگاری؛ حدود ۲۰ پک-سال',
      hospitalCourse: 'در اورژانس مونیتورینگ و ECG گرفته شد.',
      examFindings: 'BP 150/95، ریتم سینوسی',
      assessment: 'آنژین ناپایدار تا اثبات خلاف',
      plan: 'ECG سریع، تروپونین سریال',
      followUp: 'کنترل ۲۴ ساعت بعد',
      flags: ['ECG فوری'],
      sourceGaps: ['سابقهٔ دارویی کامل در سند نیامده', 'وضعیت حساسیت دارویی ذکر نشده'],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/hp-draft', {
    text: 'خلاصهٔ بستری با شرح حال درد قفسهٔ سینه و اقدامات انجام‌شده تا امروز.'.repeat(2),
  });
  assert.equal(res.status, 200);
  const out = await res.json();

  // پرامپت v2 واقعاً به ارائه‌دهنده رفت (sourceGaps و hpi در آن خواسته شده)
  // — و قواعد وفاداری دوز/ابهامِ نسخهٔ 2026-11-09.1 هم در همان پیام سیستم‌اند.
  assert.ok(capturedBodies[0].includes('sourceGaps'));
  assert.ok(capturedBodies[0].includes('hpi'));
  assert.ok(capturedBodies[0].includes('دوزها/اعداد داروها را دقیقاً همان‌طور که در سند آمده عیناً بیاور'));
  assert.ok(capturedBodies[0].includes('اگر سند مقدار متناقض یا مبهم برای یک قلم دارد'));
  assert.equal(out.meta.promptVersion, '2026-11-09.1');

  // قرارداد شش‌فیلدی encounters/onDraft دست‌نخورده:
  assert.deepEqual(Object.keys(out.draft).sort(), [
    'assessment', 'chiefComplaint', 'clinicalNote', 'examFindings', 'followUp', 'plan',
  ]);
  assert.equal(out.draft.chiefComplaint, 'درد قفسهٔ سینه');
  assert.equal(out.draft.plan, 'ECG سریع، تروپونین سریال');
  assert.deepEqual(out.flags, ['ECG فوری']);

  // clinicalNote = خط‌های برچسب‌دارِ اجزای hpi (فقط اجزای موجود):
  assert.ok(out.draft.clinicalNote.includes('شروع: سه ساعت قبل، در استراحت'));
  assert.ok(out.draft.clinicalNote.includes('دوره: 3 ساعت'));
  assert.ok(out.draft.clinicalNote.includes('کیفیت: فشارنده'));
  assert.ok(out.draft.clinicalNote.includes('محل: رترواسترنال'));
  assert.ok(out.draft.clinicalNote.includes('انتشار: به بازوی چپ'));
  assert.ok(out.draft.clinicalNote.includes('شدت: 7'));
  assert.ok(out.draft.clinicalNote.includes('علائم همراه: تعریق سرد، تهوع'));
  // خط خالی ساخته نمی‌شود — hpi هیچ جزء ناقصی ندارد؛ تعداد خطوط = اجزای پر.
  assert.equal(out.draft.clinicalNote.split('\n').length, 10);

  // extra خام (با سقف) برای مرور پزشک — نه برای ثبت:
  assert.deepEqual(out.extra.sourceGaps, ['سابقهٔ دارویی کامل در سند نیامده', 'وضعیت حساسیت دارویی ذکر نشده']);
  assert.deepEqual(out.extra.pastMedicalHistory, ['دیابت نوع ۲', 'پرفشاری خون']);
  assert.equal(out.extra.hospitalCourse, 'در اورژانس مونیتورینگ و ECG گرفته شد.');
  assert.equal(out.extra.socialHistory, 'سیگاری؛ حدود ۲۰ پک-سال');
  assert.deepEqual(out.extra.allergies, []);
  assert.equal(out.extra.hpi.character, 'فشارنده');
  assert.equal(out.extra.hpi.durationValue, 3);
  assert.equal(out.extra.hpi.durationUnit, 'hour');
});
