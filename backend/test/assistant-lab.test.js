import { test, beforeEach, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, listenOnFetchablePort } from './helpers.js';

// «مرور روند آزمایش‌ها» (lab-review، مهاجرت 033) — اندپوینت چهارم دستیار
// روی همان زیرساخت M1. قراردادهای تحت تست:
//   * دامنهٔ بیمار: همان patientScope ماژول‌های بالینی — بدون رابطه 403؛
//   * حذف هویت: خطوط روند با نام بیمار از redact می‌گذرند و در «مقصد»
//     (بدنهٔ درخواستی که mock گرفت) نام دیده نمی‌شود؛
//   * صرفهٔ اقتصادی و صداقت: بیمار بدون نتیجهٔ عددی، بدون هیچ تماس خروجی
//     پاسخ empty می‌گیرد (آینهٔ شاخهٔ بدون-قطعهٔ knowledge-ask)؛
//   * نرمال‌سازی: شدت نامعتبر → low؛ آرایه‌ها حداکثر ۶ مورد؛
//   * ledger: هر تماس (موفق/ناموفق/خالی) ردیفی با kind=lab_review و
//     patient_id می‌گذارد؛ بدون پیکربندی 503 «پیکربندی نشده» + ردیف خطا.
//
// ⚠️ انضباط ایزوله‌سازی (درس‌آموختهٔ 2026-11-01، همان حادثهٔ مستند‌شده در
// scripts/run-tests.mjs): هیچ ماژول src که به db/index.js می‌رسد، در سطح
// ماژول import نمی‌شود — اولین import چنین ماژولی دیتابیس را «در همان
// لحظه» روی DB_PATH پیش‌فرض (دیتابیس واقعی!) باز و migration می‌زند.
// این فایل فقط از طریق `npm test` (sandbox رسمی run-tests.mjs) اجرا می‌شود
// و ماژول‌های src را داینامیک و بعد از boot() لود می‌کند.

let mockServer;
let mockPort;
// بدنهٔ آخرین درخواست‌هایی که mock گرفت — برای اثبات حذف هویت در «مقصد».
const capturedBodies = [];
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

function startMock() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', async () => {
        capturedBodies.push(raw);
        const behavior = respondWith ? respondWith() : { status: 200, json: choices({}) };
        if (behavior.delayMs) {
          await new Promise((r) => setTimeout(r, behavior.delayMs));
        }
        res.writeHead(behavior.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(behavior.json));
      });
    });
    listenOnFetchablePort(s).then((live) => {
      mockServer = live;
      mockPort = live.address().port;
      resolve();
    });
  });
}

let ctx; // { base, db, makeUser, makePatient, client, stop }
let doctor; // { user, c } — پزشکِ مالک رابطهٔ بیمار
let stranger; // پزشک دوم با مجوز assistant ولی بدون رابطهٔ بیمار
let patientId; // فیکسچر: بیمارِ صاحب دو نقطهٔ روند (تست ۱ می‌سازدش)
const PATIENT_NAME = 'بیمار روند دستیار آزمایش';

// همان متن منعِ اشتراکی checklist-gaps در لایهٔ assistant.
const SCOPE_DENIED = 'شما اجازهٔ دسترسی به اطلاعات بالینی این بیمار را ندارید.';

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
  const doctorUser = ctx.makeUser('labdoc1', 'doctor');
  const strangerUser = ctx.makeUser('labdoc2', 'doctor');
  doctor = { user: doctorUser, c: await makeClient(doctorUser) };
  stranger = { user: strangerUser, c: await makeClient(strangerUser) };
});

beforeEach(() => {
  capturedBodies.length = 0;
  respondWith = null;
  clearMock();
});

after(async () => {
  await ctx.stop();
  mockServer.closeAllConnections?.();
  await new Promise((r) => mockServer.close(r));
});

// --- فیکسچر: رابطه + دو درخواست هم‌عنوان با نتیجهٔ عددی ----------------------

// رابطهٔ پزشک با بیمار از مسیر مجاز (ثبت ویزیت، created_by)؛ سپس دو درخواست
// هم‌عنوان با نتایج عددی — same-title grouping یعنی «یک خط روند دونیقطه‌ای».
// تاریخ نتیجه (received_at) مهر زمانی سرور است و از API قابل بازگشت نیست؛
// دو نقطه در یک روز می‌افتند و ترتیب صعودی را id همان‌ثانیه می‌شکند.
test('فیکسچر: ویزیت + دو درخواست هم‌عنوان با نتیجهٔ عددی → یک روند دونیقطه‌ای', async () => {
  patientId = ctx.makePatient(PATIENT_NAME);
  const enc = await doctor.c.api('POST', '/api/encounters', {
    patientId,
    chiefComplaint: 'کنترل دیابت',
    clinicalNote: 'پیگیری قند خون ناشتا',
    assessment: 'دیابت نوع ۲',
    plan: 'پایش قند ناشتا',
  });
  assert.equal(enc.status, 201, 'رابطهٔ پزشک-بیمار از مسیر ویزیت برقرار شود');

  const orderedDate = new Date().toISOString().slice(0, 10);
  for (const { valueNum, isAbnormal } of [
    { valueNum: 92, isAbnormal: false },
    { valueNum: 112, isAbnormal: true }, // پرچمِ «غیرطبیعی» دستِ پزشک، نه استنباط نرم‌افزار
  ]) {
    const reqRes = await doctor.c.api('POST', '/api/lab-followup/requests', {
      patientId,
      category: 'lab',
      title: 'قند خون ناشتا',
      orderedDate,
    });
    assert.equal(reqRes.status, 201);
    const { id } = await reqRes.json();
    const res = await doctor.c.api('POST', `/api/lab-followup/requests/${id}/results`, {
      valueText: `FBS ${valueNum}`,
      valueNum,
      unit: 'mg/dL',
      refLow: 70,
      refHigh: 100,
      isAbnormal,
    });
    assert.equal(res.status, 201);
  }

  // فیکسچر از سطح عمومی تأیید می‌شود: دو درخواست هم‌عنوان → یک خط دونیقطه‌ای.
  const trendsRes = await doctor.c.api('GET', `/api/lab-followup/trends?patientId=${patientId}`);
  assert.equal(trendsRes.status, 200);
  const { trends } = await trendsRes.json();
  assert.equal(trends.length, 1);
  assert.equal(trends[0].title, 'قند خون ناشتا');
  assert.deepEqual(trends[0].points.map((p) => p.valueNum), [92, 112], 'نقاط صعودی');
});

// --- ۲+۳) مسیر خوش‌بینانه + حذف هویت در مقصد -----------------------------------

test('lab-review: خروجی نرمال‌شده + ردیف ledger با kind=lab_review و patient_id', async () => {
  configureMock();
  respondWith = () => ({
    status: 200,
    json: choices({
      summary: 'قند خون ناشتا صعودی از ۹۲ به ۱۱۲ بوده و نقطهٔ اخیر از سقف مرجع (۱۰۰) گذشته است.',
      findings: [{ item: 'قند خون ناشتا — انحراف رو به بالا', severity: 'medium', why: 'آخرین مقدار بالای سقف مرجع است' }],
      suggestions: ['کنترل مجدد قند ناشتا پس از دو هفته'],
      missing: ['HbA1c'],
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.empty, false);
  assert.equal(out.summary, 'قند خون ناشتا صعودی از ۹۲ به ۱۱۲ بوده و نقطهٔ اخیر از سقف مرجع (۱۰۰) گذشته است.');
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].item, 'قند خون ناشتا — انحراف رو به بالا');
  assert.equal(out.findings[0].severity, 'medium');
  assert.deepEqual(out.suggestions, ['کنترل مجدد قند ناشتا پس از دو هفته']);
  assert.deepEqual(out.missing, ['HbA1c']);
  assert.ok(out.redaction); // شمارش حذف هویت مثل بقیهٔ مسیرها
  assert.equal(out.meta.model, 'mock-model');
  assert.equal(out.meta.promptVersion, '2026-11-09.1');

  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.kind, 'lab_review');
  assert.equal(row.status, 'ok');
  assert.equal(row.patient_id, patientId);
  assert.equal(row.model, 'mock-model');
  assert.ok(row.provider_host.includes('127.0.0.1'));
  assert.ok(row.input_chars > 0, 'خطوط روند واقعاً به تماس رفتند');
  // ledger بدون PHI:
  assert.ok(!JSON.stringify(row).includes(PATIENT_NAME));
});

test('حذف هویت: بدنهٔ درخواست به ارائه‌دهنده نام بیمار را ندارد؛ خط روند را دارد', async () => {
  configureMock();
  respondWith = () => ({ status: 200, json: choices({ summary: 'روند صعودی', findings: [], suggestions: [], missing: [] }) });
  const res = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId });
  assert.equal(res.status, 200);
  assert.equal(capturedBodies.length, 1);
  assert.ok(!capturedBodies[0].includes(PATIENT_NAME), 'نام بیمار نباید به ارائه‌دهنده برود');
  assert.ok(capturedBodies[0].includes('قند خون ناشتا'), 'عنوان شاخص باید برود');
  assert.ok(capturedBodies[0].includes('mg/dL'), 'واحد باید برود');
  assert.ok(capturedBodies[0].includes('112'), 'مقدار عددی باید برود');
});

// --- ۴) دامنهٔ بیمار -----------------------------------------------------------

test('دامنه: پزشکِ بدون رابطه 403 می‌گیرد؛ ورودی بد 400/404', async () => {
  configureMock();
  const denied = await stranger.c.api('POST', '/api/assistant/lab-review', { patientId });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, SCOPE_DENIED);
  assert.equal(capturedBodies.length, 0, 'قبل از گذر از دامنه نباید تماسی گرفته شود');

  // ورودی بد: فیلد ناشناخته / patientId نامعتبر / بیمار ناموجود.
  let bad = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId, extra: 1 });
  assert.equal(bad.status, 400);
  bad = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId: 'abc' });
  assert.equal(bad.status, 400);
  bad = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId: 999999 });
  assert.equal(bad.status, 404);
});

// --- ۵) بدون نتیجهٔ عددی: empty و بدون تماس ------------------------------------

test('بیمار بدون نتیجهٔ عددی: empty:true، صفر تماس خروجی، ردیف ok با ورودی صفر', async () => {
  configureMock();
  // در scope (رابطه از مسیر ویزیت) ولی فقط نتیجهٔ متنی — نقطه‌ای برای روند ندارد.
  const p = ctx.makePatient('بیمار بدون نتیجهٔ عددی');
  const enc = await doctor.c.api('POST', '/api/encounters', {
    patientId: p,
    chiefComplaint: 'تب',
    clinicalNote: 'کشت خون داده شده',
    assessment: 'تب بدون منشأ',
    plan: 'پیگیری نتیجهٔ کشت',
  });
  assert.equal(enc.status, 201);
  const reqRes = await doctor.c.api('POST', '/api/lab-followup/requests', { patientId: p, category: 'lab', title: 'کشت خون' });
  assert.equal(reqRes.status, 201);
  const { id } = await reqRes.json();
  const textOnly = await doctor.c.api('POST', `/api/lab-followup/requests/${id}/results`, { valueText: 'رشد فلور طبیعی' });
  assert.equal(textOnly.status, 201);

  const res = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId: p });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.empty, true);
  assert.equal(out.summary, '');
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.suggestions, []);
  assert.deepEqual(out.missing, []);
  assert.equal(out.meta.model, '');
  assert.equal(capturedBodies.length, 0, 'هیچ تماس خروجی نباید گرفته شود');
  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.kind, 'lab_review');
  assert.equal(row.status, 'ok');
  assert.equal(row.patient_id, p);
  assert.equal(row.input_chars, 0, 'چیزی به ارائه‌دهنده نرفت');
});

// --- ۶) نرمال‌سازی‌سخت‌گیر -----------------------------------------------------

test('نرمال‌سازی: شدت نامعتبر → low؛ findings/suggestions/missing حداکثر ۶', async () => {
  configureMock();
  respondWith = () => ({
    status: 200,
    json: choices({
      summary: 'خلاصه',
      findings: Array.from({ length: 8 }, (_, i) => ({
        item: `شاخص ${i + 1}`,
        severity: i === 0 ? 'فوق‌العاده' : 'high',
        why: 'چون',
      })),
      suggestions: Array.from({ length: 8 }, (_, i) => `پیشنهاد ${i + 1}`),
      missing: Array.from({ length: 8 }, (_, i) => `آزمون ${i + 1}`),
    }),
  });
  const res = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.findings.length, 6, 'findings سقف ۶');
  assert.equal(out.suggestions.length, 6, 'suggestions سقف ۶');
  assert.equal(out.missing.length, 6, 'missing سقف ۶');
  assert.ok(out.findings.every((f) => ['high', 'medium', 'low'].includes(f.severity)));
  assert.equal(out.findings[0].severity, 'low', 'شدت نامعتبر باید به low سقوط کند');
});

// --- ۷) بدون پیکربندی ---------------------------------------------------------

test('بدون پیکربندی: 503 «پیکربندی نشده» + ردیف ledger خطا با kind=lab_review', async () => {
  const res = await doctor.c.api('POST', '/api/assistant/lab-review', { patientId });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.ok(body.error.includes('پیکربندی'), 'پیام باید «پیکربندی نشده» باشد');
  const row = ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.kind, 'lab_review');
  assert.equal(row.status, 'error');
  assert.equal(row.error_kind, 'not_configured');
  assert.equal(row.patient_id, patientId);
  assert.equal(capturedBodies.length, 0);
});
