import { test, beforeEach, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { boot, listenOnFetchablePort } from './helpers.js';

// «دستیار — تبدیل گفتار به متن» (STT، Groq Whisper). قراردادهای تحت تست:
//   * گیت‌ها: بدون لاگین ۴۰۱، نقش بدون ماژول assistant:edit ۴۰۳؛
//   * آپلود: فقط صوت (mime+پسوند)، سقف ۲۰MB → ۴۱۳ فارسی، نوع بد → ۴۰۰؛
//   * local-first: بدون پیکربندی ۵۰۳ «پیکربندی نشده» + ردیف ledger خطا؛
//   * ارائه‌دهندهٔ قطع → ۵۰۳ پیام جنریک + ردیف error با error_kind خام؛
//   * مسیر خوش‌فرجام: multipart درست به /audio/transcriptions می‌رود
//     (فایل + model پیش‌فرض whisper-large-v3)، { text } برمی‌گردد و ردیف
//     kind='stt' با outputChars (و inputChars=0 — صوت نویسه ندارد) ثبت
//     می‌شود؛ هیچ صوت/متن PHI در لاگ نمی‌نشیند؛
//   * migration 043: عریض‌شدن CHECK دفترچه — 'stt' عبور می‌کند، kindهای
//     قدیمی معتبر می‌مانند و اجرای دوبارهٔ فایل (بدون لجر) بی‌اثر است.
//
// نکته: بدنهٔ multipart به‌صورت Buffer خام با boundary ثابت ساخته می‌شود تا
// کنترل دقیق mime/پسوند/حجم ممکن باشد (همان کاری که مرورگر با FormData
// می‌کند). mock ارائه‌دهنده روی 127.0.0.1 همان الگوی assistant.test.js است.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mockServer;
let mockPort;
// درخواست‌های رسیده به mock (url/هدرها/بدنهٔ خام) — برای پین قرارداد multipart.
const captured = [];
let respondWith = null; // () => ({ status, json })

function startMock() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        captured.push({
          url: req.url,
          auth: req.headers.authorization || '',
          contentType: req.headers['content-type'] || '',
          body: Buffer.concat(chunks).toString('latin1'),
        });
        const behavior = respondWith ? respondWith() : { status: 200, json: { text: 'متن پیش‌فرض' } };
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

function multipart(fileBytes, { filename = 'audio.webm', mime = 'audio/webm' } = {}) {
  const boundary = '----dcstttest';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([head, fileBytes, tail]),
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
  };
}

let ctx;
let doctor; // { user, c } — دستیار: edit (doctor)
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
  delete process.env.ASSISTANT_STT_MODEL;
}

async function makeClient(user) {
  const c = ctx.client();
  const res = await c.login(user.username, user.password);
  assert.equal(res.status, 200, 'login باید موفق باشد');
  return c;
}

async function lastLogRow() {
  return ctx.db.prepare('SELECT * FROM assistant_log ORDER BY id DESC LIMIT 1').get();
}

before(async () => {
  await startMock();
  ctx = await boot();
  const doctorUser = ctx.makeUser('doc_stt', 'doctor');
  const receptionUser = ctx.makeUser('rec_stt', 'reception');
  doctor = { user: doctorUser, c: await makeClient(doctorUser) };
  reception = { user: receptionUser, c: await makeClient(receptionUser) };
});

beforeEach(() => {
  captured.length = 0;
  respondWith = null;
  clearMock();
});

after(async () => {
  await ctx.stop();
  mockServer.closeAllConnections?.();
  await new Promise((r) => mockServer.close(r));
});

// --- گیت‌های دسترسی ---------------------------------------------------------

test('گیت‌ها: بدون ورود ۴۰۱، reception (بدون assistant:edit) ۴۰۳', async () => {
  // CSRF برای POST کوکیِ dc_csrf می‌خواهد؛ برای دیدنِ ۴۰۱ِ واقعیِ auth،
  // لاگین می‌کنیم و فقط کوکی دسترسی را برمی‌داریم (echo کوکی csrf می‌ماند).
  const loggedOut = ctx.client();
  await loggedOut.login(doctor.user.username, doctor.user.password);
  loggedOut.jar.delete('dc_at');
  const { body, headers } = multipart(Buffer.from('fake-audio'));
  const anon = await loggedOut.api('POST', '/api/assistant/transcribe', body, { headers });
  assert.equal(anon.status, 401);

  const res = await reception.c.api('POST', '/api/assistant/transcribe', body, { headers });
  assert.equal(res.status, 403, 'reception نباید به تبدیل گفتار دسترسی داشته باشد');
  // هیچ تماسی به ارائه‌دهنده نرفته و ردیفی در ledger نیفتاده.
  assert.equal(captured.length, 0);
  const n = ctx.db.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE kind = 'stt'").get().n;
  assert.equal(n, 0);
});

// --- اعتبارسنجی آپلود ------------------------------------------------------

test('۴۰۰: بدون فایل، فایل خالی، mime غیرصوتی و پسوند ناشناخته رد می‌شوند', async () => {
  configureMock();
  // بدون فایل (بدنهٔ JSON — multer آن را نادیده می‌گیرد).
  const noFile = await doctor.c.api('POST', '/api/assistant/transcribe', {});
  assert.equal(noFile.status, 400);
  assert.ok((await noFile.json()).error.includes('فایل صوتی'));

  // فایل خالی (۰ بایت).
  const empty = multipart(Buffer.alloc(0));
  const resEmpty = await doctor.c.api('POST', '/api/assistant/transcribe', empty.body, { headers: empty.headers });
  assert.equal(resEmpty.status, 400);

  // mime غیرصوتی.
  const badMime = multipart(Buffer.from('hello'), { mime: 'text/plain', filename: 'note.txt' });
  const resMime = await doctor.c.api('POST', '/api/assistant/transcribe', badMime.body, { headers: badMime.headers });
  assert.equal(resMime.status, 400);
  assert.ok((await resMime.json()).error.includes('WebM'));

  // mime سالم ولی پسوند ناشناخته — هر دو سنجیده می‌شوند.
  const badExt = multipart(Buffer.from('hello'), { mime: 'audio/webm', filename: 'voice.exe' });
  const resExt = await doctor.c.api('POST', '/api/assistant/transcribe', badExt.body, { headers: badExt.headers });
  assert.equal(resExt.status, 400);

  assert.equal(captured.length, 0, 'هیچ درخواستی به ارائه‌دهنده نرفته');
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE kind = 'stt'").get().n, 0);
});

test('۴۱۳: فایل بزرگ‌تر از ۲۰ مگابایت', async () => {
  configureMock();
  const big = multipart(Buffer.alloc(20 * 1024 * 1024 + 1));
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', big.body, { headers: big.headers });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.ok(body.error.includes('۲۰ مگابایت'), 'پیام باید فارسی و دربارهٔ حجم باشد');
  assert.equal(captured.length, 0, 'پیش از تماس خروجی رد شده');
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM assistant_log WHERE kind = 'stt'").get().n, 0);
});

// --- پیکربندی و ارائه‌دهنده ------------------------------------------------

test('بدون پیکربندی: ۵۰۳ «پیکربندی نشده» + ردیف ledger خطا', async () => {
  const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  const audio = multipart(Buffer.from('fake-audio'));
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', audio.body, { headers: audio.headers });
  assert.equal(res.status, 503);
  assert.ok((await res.json()).error.includes('پیکربندی'));
  const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  assert.equal(after, before + 1, 'تماس ناموفق هم ledger می‌شود');
  const row = await lastLogRow();
  assert.equal(row.kind, 'stt');
  assert.equal(row.status, 'error');
  assert.equal(row.error_kind, 'not_configured');
});

test('ارائه‌دهندهٔ قطع (http_500): ۵۰۳ پیام جنریک + ردیف error با error_kind خام', async () => {
  configureMock();
  respondWith = () => ({ status: 500, json: { error: 'upstream boom' } });
  const audio = multipart(Buffer.from('fake-audio'));
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', audio.body, { headers: audio.headers });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.ok(body.error.includes('در دسترس نیست'), 'پیام جنریک فارسی (S14) — بدون جزئیات خام');
  assert.ok(!JSON.stringify(body).includes('upstream boom'));
  const row = await lastLogRow();
  assert.equal(row.kind, 'stt');
  assert.equal(row.status, 'error');
  assert.equal(row.error_kind, 'http_500');
  assert.ok(row.provider_host.includes('127.0.0.1'));
});

// --- مسیر خوش‌فرجام --------------------------------------------------------

test('خوش‌فرجام: multipart به /audio/transcriptions، { text } برمی‌گردد، ردیف stt با outputChars', async () => {
  configureMock();
  const TRANSCRIPT = 'بیمار با درد فک راست مراجعه کرده است.';
  respondWith = () => ({ status: 200, json: { text: TRANSCRIPT } });
  const audio = multipart(Buffer.from('fake-webm-audio-bytes'));
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', audio.body, { headers: audio.headers });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: TRANSCRIPT });

  // قرارداد multipart در «مقصد»: مسیر، احراز کلید، بخشِ فایل با پسوند، و
  // مدل پیش‌فرض whisper-large-v3.
  assert.equal(captured.length, 1);
  const req = captured[0];
  assert.ok(req.url.endsWith('/audio/transcriptions'), `مسیر تماس ${req.url} باید audio/transcriptions باشد`);
  assert.equal(req.auth, 'Bearer test-key', 'کلید فقط به میزبان اول می‌رود');
  assert.ok(req.contentType.startsWith('multipart/form-data'), 'boundary خودکار fetch');
  assert.ok(req.body.includes('name="file"'));
  assert.ok(req.body.includes('filename="dictation.webm"'), 'نام بخش فایل، فرمت را برای Whisper تعیین می‌کند');
  assert.ok(req.body.includes('name="model"'));
  assert.ok(req.body.includes('whisper-large-v3'));

  // ردیف ledger — فقط طول‌ها، بدون هیچ صوت/متن.
  const row = await lastLogRow();
  assert.equal(row.kind, 'stt');
  assert.equal(row.status, 'ok');
  assert.equal(row.model, 'whisper-large-v3');
  assert.equal(row.prompt_version, '', 'STT پرامپت ندارد');
  assert.equal(row.input_chars, 0, 'صوت نویسه ندارد');
  assert.equal(row.output_chars, TRANSCRIPT.length);
  assert.equal(row.user_id, doctor.user.id);
  assert.equal(row.patient_id, null);
  assert.ok(row.duration_ms >= 0);
  assert.ok(!JSON.stringify(row).includes('درد فک'), 'ledger بدون متن رونوشت');
});

test('ASSISTANT_STT_MODEL مدل ارسالی و ثبت‌شده در ledger را عوض می‌کند', async () => {
  configureMock();
  process.env.ASSISTANT_STT_MODEL = 'whisper-large-v3-turbo';
  respondWith = () => ({ status: 200, json: { text: 'سلام' } });
  const audio = multipart(Buffer.from('x'));
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', audio.body, { headers: audio.headers });
  assert.equal(res.status, 200);
  assert.ok(captured[0].body.includes('whisper-large-v3-turbo'));
  assert.equal((await lastLogRow()).model, 'whisper-large-v3-turbo');
});

test('mime با پارامتر codecs (خروجی MediaRecorder) پذیرفته می‌شود', async () => {
  configureMock();
  respondWith = () => ({ status: 200, json: { text: 'تست' } });
  const audio = multipart(Buffer.from('x'), { mime: 'audio/webm;codecs=opus', filename: 'audio.webm' });
  const res = await doctor.c.api('POST', '/api/assistant/transcribe', audio.body, { headers: audio.headers });
  assert.equal(res.status, 200);
  const row = await lastLogRow();
  assert.equal(row.kind, 'stt');
  assert.equal(row.status, 'ok');
});

// --- migration 043 ----------------------------------------------------------

test('043: «stt» از CHECK می‌گذرد و kindهای قدیمی معتبر ماندند', () => {
  const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  const insert = ctx.db.prepare(
    "INSERT INTO assistant_log (kind, user_id, prompt_version, model, provider_host, status, input_chars, output_chars) VALUES (?, 1, 'v', '', '', 'ok', 0, 0)"
  );
  for (const kind of ['hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review', 'stt']) {
    insert.run(kind);
  }
  const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM assistant_log').get().n;
  assert.equal(after, before + 5, 'هر پنج kind — چهار قدیمی و stt جدید — از CHECK عبور می‌کنند');
});

test('043: اجرای دوبارهٔ فایل روی اسکیمای جدید بی‌اثر است (idempotent) و ردیف‌ها/ایندکس‌ها حفظ می‌شوند', () => {
  ctx.db.prepare(
    "INSERT INTO assistant_log (kind, user_id, prompt_version, model, provider_host, status, input_chars, output_chars, created_at) VALUES ('stt', 1, '', 'whisper-large-v3', 'api.groq.com', 'ok', 0, 42, '2026-11-06 09:00:00')"
  ).run();
  const before = ctx.db.prepare('SELECT id, kind, model, output_chars, created_at FROM assistant_log ORDER BY id').all();
  assert.ok(before.length >= 2, 'باید ردیفِ قدیمی و stt وجود داشته باشد');

  // «اجبار به اجرای دوباره»: همان SQL عیناً بدون ردیف لجر جدید (الگوی
  // migration-s03-idempotency، لایهٔ ۲) — 043 روی اسکیمای پنج‌مقداری هم
  // بدون خطا اجرا می‌شود چون rebuild کامل است، نه ADD COLUMN بی‌گارد.
  const sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '043_stt_ledger.sql'), 'utf8');
  ctx.db.exec('BEGIN');
  try {
    ctx.db.exec(sql);
  } finally {
    ctx.db.exec('COMMIT');
  }

  const after = ctx.db.prepare('SELECT id, kind, model, output_chars, created_at FROM assistant_log ORDER BY id').all();
  assert.deepEqual(after, before, 'هیچ ردیفی تغییر/جابه‌جا نشد — بازسازی schema-only است');
  // CHECK پنج‌مقداری هنوز برقرار است: درج stt و kind قدیمی هر دو عبور می‌کنند.
  ctx.db.prepare("INSERT INTO assistant_log (kind, prompt_version, status) VALUES ('stt', '', 'ok')").run();
  ctx.db.prepare("INSERT INTO assistant_log (kind, prompt_version, status) VALUES ('knowledge_ask', '', 'ok')").run();
  for (const idx of ['idx_assistant_log_user', 'idx_assistant_log_kind', 'idx_assistant_log_patient']) {
    assert.ok(ctx.db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(idx), `ایندکس ${idx} باید برگردد`);
  }
});
