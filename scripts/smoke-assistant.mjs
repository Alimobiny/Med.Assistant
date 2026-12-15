// smoke-assistant.mjs — تست واقعی end-to-end لایهٔ دستیار با مدل محلی Ollama
// روی یک دیتابیس دورریز (هیچ تماسی با دیتابیس واقعی ندارد). اجرا:
//   node scripts/smoke-assistant.mjs
// انتظار: پاسخ واقعی فارسی از qwen2.5:7b از مسیر کامل بک‌اند (auth→CSRF→
//   redact→provider→normalize→ledger).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 4799;
const BASE = `http://127.0.0.1:${PORT}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'medapp-smoke-'));

const env = {
  ...process.env,
  PORT: String(PORT),
  HOST: '127.0.0.1',
  DB_PATH: path.join(root, 'smoke.db'),
  DENTCLINIC_DATA_DIR: path.join(root, 'data'),
  ASSISTANT_LLM_BASE_URL: 'http://127.0.0.1:11434/v1',
  ASSISTANT_LLM_MODEL: 'qwen2.5:7b-instruct',
  ASSISTANT_LLM_API_KEY: 'local-ollama',
  ASSISTANT_LLM_TIMEOUT_MS: '240000',
};

const backend = spawn(process.execPath, ['src/server.js'], { cwd: path.join(import.meta.dirname, '..', 'backend'), env, stdio: ['ignore', 'pipe', 'pipe'] });
let bootLog = '';
backend.stdout.on('data', (c) => (bootLog += c));
backend.stderr.on('data', (c) => (bootLog += c));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// کوکی‌جار + CSRF مثل کلاینت واقعی
const jar = new Map();
async function api(method, url, body) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (jar.size) headers.Cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (jar.has('dc_csrf') && method !== 'GET') headers['X-CSRF-Token'] = jar.get('dc_csrf');
  const res = await fetch(`${BASE}${url}`, { method, headers, body: payload });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

try {
  // بوت
  let up = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) { up = true; break; }
    } catch { /* نه هنوز */ }
    await sleep(1000);
  }
  if (!up) throw new Error('بک‌اند بالا نیامد:\n' + bootLog.slice(-1500));

  const credPath = path.join(root, 'initial-admin-credential.txt');
  const password = fs.readFileSync(credPath, 'utf8').trim();

  // کاربر دکتر برای دستیار (ماژول fail-closed روی admin است) — شبیه‌سازی
  // گرنت زمان اجرا با دلیل، مستقیم در DB دورریز.
  const { DatabaseSync } = await import('node:sqlite');
  const sdb = new DatabaseSync(env.DB_PATH);
  const doc = sdb.prepare("INSERT INTO users (name, username, password_hash, role, level_label, status) VALUES ('دکتر تست', 'smokedoc', ?, 'doctor', '', 'active')").run('$2a$10$' + 'x'.repeat(53));
  const docId = Number(doc.lastInsertRowid);
  // bcryptjs در backend/node_modules است — resolve از آن‌جا:
  const backendRequire = createRequire(path.join(import.meta.dirname, '..', 'backend', 'package.json'));
  const bcrypt = backendRequire('bcryptjs');
  sdb.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync('Smoke-12345', 10), docId);
  sdb.prepare("INSERT INTO grant_audit_events (event_type, actor_id, subject_role, subject_user_id, module, before_access, after_access, reason) VALUES ('permission_set', 1, 'doctor', NULL, 'assistant', NULL, 'edit', 'smoke: دستیار برای دکتر در محیط دورریز')").run();
  sdb.close();

  const login = await api('POST', '/api/auth/login', { username: 'smokedoc', password: 'Smoke-12345' });
  if (login.status !== 200) throw new Error('login failed: ' + JSON.stringify(login.json));

  const st = await api('GET', '/api/assistant/status');
  console.log('STATUS:', JSON.stringify(st.json));

  // دانش نمونه + پرسش
  const item = await api('POST', '/api/knowledge/items', {
    title: 'هدف فشار خون در دیابت',
    body: 'در بیماران دیابتی، هدف فشار خون معمولاً کمتر از 130/80 میلی‌متر جیوه در تحمل‌پذیران است و پایش حداقل سالانه توصیه می‌شود.',
  });
  if (item.status !== 201) throw new Error('knowledge create failed: ' + JSON.stringify(item.json));

  const ask = await api('POST', '/api/assistant/knowledge-ask', { question: 'هدف فشار خون در بیمار دیابتی چیست؟' });
  console.log('ASK status:', ask.status);
  console.log('ASK answer:', ask.json.answer);
  console.log('ASK citations:', JSON.stringify(ask.json.citations));
  console.log('ASK mode:', ask.json.mode, '| model:', ask.json.meta?.model);

  // شرح‌حال‌ساز با شمارهٔ تلفن برای اثبات حذف هویت
  const hp = await api('POST', '/api/assistant/hp-draft', {
    text: 'خلاصهٔ بستری: خانم ۵۸ ساله با درد فشارنده قفسهٔ سینه از ۶ ساعت قبل، تابع فعالیت، همراه با تعریق. تماس: 09121112233. سابقه دیابت نوع ۲ و پرفشاری خون تحت متفورمین و لوزارتان. در معاینه فشار 160/95. ایکوگرافی آنژین حاد در نظر گرفته شد و آسپرین شروع گردید.',
  });
  console.log('HP status:', hp.status);
  if (hp.status === 200) {
    console.log('HP chiefComplaint:', hp.json.draft?.chiefComplaint);
    console.log('HP clinicalNote:', (hp.json.draft?.clinicalNote || '').slice(0, 200));
    console.log('HP redaction:', JSON.stringify(hp.json.redaction));
  } else {
    console.log('HP error:', JSON.stringify(hp.json));
  }

  const { DatabaseSync: D2 } = await import('node:sqlite');
  const ldb = new D2(env.DB_PATH);
  console.log('LEDGER:', JSON.stringify(ldb.prepare('SELECT kind,status,error_kind,model,duration_ms FROM assistant_log ORDER BY id').all()));
  ldb.close();
  console.log('SMOKE-OK');
} catch (e) {
  console.error('SMOKE-FAILED:', e.message);
  process.exitCode = 1;
} finally {
  backend.kill();
  await sleep(1500);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* بهترین تلاش */ }
}
