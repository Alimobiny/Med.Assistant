import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { dataDir } from '../../utils/dataDir.js';

// لایهٔ «دستیار هوشمند» — M1 (2026-10-31). این ماژول تنها نقطهٔ تماس خروجی
// کل بک‌اند است: یک کلاینت chat-completions سازگار با OpenAI که با هر
// ارائه‌دهندهٔ هم‌رابط (AvalAI، OpenRouter، DeepSeek، Ollama لوکال، …) کار
// می‌کند و با حذف env ها به‌کلی غیرفعال می‌شود — اصل local-first پروژه
// دست‌نخورده می‌ماند: بدون کلید، هیچ درخواستی ساخته نمی‌شود و بقیهٔ اپ
// مثل قبل سالم است.
//
// دکترین پروژه در این فایل:
//   * کلید API هرگز در لاگ نمی‌نشیند و هرگز به کلاینت برگردانده نمی‌شود؛
//     فقط «هاستِ» ارائه‌دهنده گزارش می‌شود (برای بنر وضعیت و ledger).
//   * خطای ارائه‌دهنده به کاربر با پیام جنریک فارسی می‌رسد (S14)؛ جزئیات
//     خام فقط در error_kind طبقه‌بندی‌شده در assistant_log می‌ماند.
//   * پیکربندی در هر فراخوانی از env خوانده می‌شود (نه در import) تا
//     تست‌ها و تغییرات محیطی بدون ری‌استارت پروسه اثر کنند.
//
// کنترل SSRF: مقصد درخواست از ورودی کاربر نمی‌آید، از پیکربندی مالک
// (env) می‌آید؛ با این حال defenses-in-depth اعمال می‌شود:
//   * فقط https — استثنا: http دقیقاً برای لوکال‌هاست (Ollama)؛
//   * credential داخل URL ممنوع؛
//   * آدرس‌های خصوصی/رزرو فقط با تأیید صریح ASSISTANT_LLM_ALLOW_PRIVATE=1
//     (برای نصب‌های LAN مثل Ollama روی ماشین دیگر)؛
//   * DNSِ هاست هم پیش از تماس بررسی می‌شود تا نام عمومی که به IP خصوصی
//     resolve می‌شود، بدون تأیید صریح عبور نکند.

const keyPath = path.join(dataDir, 'assistant.key');

// مقصد کلید: env (اولویت) یا فایل data/assistant.key به الگوی utils/secret.js.
// فایل خودکار ساخته نمی‌شود — برخلاف jwt.secret، کلید را نمی‌توان تولید کرد؛
// کلید نبود => ماژول غیرفعال است تا مالک خودش کلید بگذارد.
function readApiKey() {
  const fromEnv = (process.env.ASSISTANT_LLM_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    return fs.readFileSync(keyPath, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// آیا این IPv4/IPv6 خصوصی/رزرو است؟ (loopback جداگانه مجاز شمرده می‌شود)
// پوشش IPv6 (ممیزی مستقل 2026-11-01، یافتهٔ ۵): ULA (fc00::/7 → پیشوند
// fc/fd)، link-local، IPv4-mapped (::ffff:a.b.c.d) و unspecified.
function isPrivateIp(ip) {
  const norm = String(ip).replace(/^\[|\]$/g, '').toLowerCase();
  if (norm === '::1' || norm === '::') return true;
  if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
  // IPv4-mapped: ::ffff:a.b.c.d — مؤلفهٔ v4 هم با همان قواعد IPv4 سنجیده می‌شود.
  const mapped = norm.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  const v4 = norm.split('.').map(Number);
  if (v4.length === 4 && v4.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = v4;
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0 || a >= 224) return true;
  }
  return false;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// خطای طبقه‌بندی‌شدهٔ ارائه‌دهنده — route آن را به پیام جنریک و
// error_kind برای ledger ترجمه می‌کند. message هرگز به کلاینت نمی‌رود.
export class ProviderError extends Error {
  constructor(kind, detail) {
    super(`assistant provider error (${kind})`);
    this.kind = kind; // not_configured | config_* | dns_private | network | timeout | http_<status> | bad_json | empty
    this.detail = detail;
  }
}

// اعتبارسنجی سخت‌گیرانهٔ آدرس ارائه‌دهنده — نتیجه URL آمادهٔ تماس است.
function assertProviderUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError('config_url_invalid');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host) || host === '::1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new ProviderError('config_protocol');
  }
  if (url.username || url.password) throw new ProviderError('config_credentials');
  const allowPrivate = process.env.ASSISTANT_LLM_ALLOW_PRIVATE === '1';
  const asIp = isIP(host);
  if (asIp && isPrivateIp(host) && !isLoopback && !allowPrivate) {
    throw new ProviderError('config_private_ip');
  }
  return url;
}

// وضعیت فعلی پیکربندی — همان چیزی که GET /api/assistant/status برمی‌گرداند.
// host از URL استخراج می‌شود، نه خود URL (URL می‌تواند توکن داشته باشد).
export function assistantConfig() {
  const baseUrl = (process.env.ASSISTANT_LLM_BASE_URL || '').trim().replace(/\/+$/, '');
  const model = (process.env.ASSISTANT_LLM_MODEL || '').trim();
  const key = readApiKey();
  let host = '';
  let urlError = '';
  if (baseUrl) {
    try {
      host = assertProviderUrl(baseUrl).host;
    } catch (e) {
      urlError = e.kind;
    }
  }
  return {
    enabled: Boolean(baseUrl && model && key && !urlError),
    model,
    providerHost: host,
    configError: urlError,
    // سیاست ارسال داده (صادقانه، پس از ممیزی 2026-11-01): شماره‌ها/کد
    // ملی/ایمیل/نامِ شناخته‌شده حذف می‌شوند؛ نشانی و دیگر جزئیات متن
    // ممکن است ارسال شود — «کم‌هویت»، نه بی‌هویت کامل.
    redaction: 'partial-deidentified',
  };
}

// استخراج JSON از پاسخ مدل — مدل‌ها گاهی JSON را داخل متن یا ```json ```
// می‌پیچند؛ اول JSON خام، بعد آخرین بلوک متوازن {…} امتحان می‌شود.
function extractJson(content) {
  const text = String(content || '').trim();
  try {
    return JSON.parse(text);
  } catch {
    /* fall through */
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      /* fall through */
    }
  }
  return null;
}

// DNS-rebinding دفاع ساده: نام عمومی که به IP خصوصی resolve می‌شود بدون
// تأیید صریح رد می‌شود. خطای DNS (مثل محیط آفلاین) => kind شبکه، نه config.
async function assertResolvesPublicly(url) {
  if (process.env.ASSISTANT_LLM_ALLOW_PRIVATE === '1') return;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || isIP(host)) return; // IPها بالاتر چک شدند
  try {
    const addrs = await dns.lookup(host, { all: true });
    for (const { address } of addrs) {
      if (isPrivateIp(address) && address !== '127.0.0.1' && address !== '::1') {
        throw new ProviderError('dns_private');
      }
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('network');
  }
}

// یک تماس chat-completions با خروجی JSON. ریدایرکت‌ها «دستی» دنبال می‌شوند
// (ممیزی مستقل 2026-11-01، یافتهٔ ۴): هر hop پیش از دنبال‌شدن دوباره از
// همان گاردهای پروتکل/هاست/IP می‌گذرد تا ارائه‌دهندهٔ عمومی نتواند با یک
// 302 بدنهٔ بالینی را به آدرس داخلی (مثل 169.254.169.254) بفرستد.
// حداکثر ۳ hop؛ هدر Authorization فقط به میزبانِ اول می‌رود.
export async function chatJson(messages, { temperature = 0.2, maxTokens = 2000 } = {}) {
  const cfg = assistantConfig();
  if (!cfg.enabled) throw new ProviderError('not_configured');

  const firstUrl = assertProviderUrl((process.env.ASSISTANT_LLM_BASE_URL || '').trim().replace(/\/+$/, ''));
  // نقطهٔ تماس واقعی: chat/completions زیر base — پیدا‌شده در اسموک واقعی با
  // Ollama (http_404؛ mockِ بی‌خیالِ مسیر در تست‌ها آن را پنهان کرده بود).
  firstUrl.pathname = firstUrl.pathname.replace(/\/+$/, '') + '/chat/completions';
  await assertResolvesPublicly(firstUrl);

  const timeoutMs = Number(process.env.ASSISTANT_LLM_TIMEOUT_MS || 60000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const body = JSON.stringify({
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    // ارائه‌دهنده‌های بدون پشتیبانی از json_object می‌توانند با env خاموش شوند:
    // ASSISTANT_LLM_JSON_MODE=0 (پرامپت خودش JSON سخت‌گیرانه می‌خواهد).
    ...(process.env.ASSISTANT_LLM_JSON_MODE === '0' ? {} : { response_format: { type: 'json_object' } }),
  });

  let response;
  let url = firstUrl;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const sameHost = url.host === firstUrl.host;
      response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          ...(sameHost ? { authorization: `Bearer ${readApiKey()}` } : {}),
        },
        body,
        signal: controller.signal,
      });
      // 3xx: مقصد باید پیش از دنبال‌شدن، از همان گاردها بگذرد.
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === 3) throw new ProviderError('redirect_loop');
        let next;
        try {
          next = new URL(location, url);
        } catch {
          throw new ProviderError('redirect_invalid');
        }
        url = assertProviderUrl(next.href); // پروتکل/هاست/IP مقصد
        await assertResolvesPublicly(url); // DNS مقصد
        continue;
      }
      break;
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e && e.name === 'AbortError') throw new ProviderError('timeout');
    throw new ProviderError('network');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw new ProviderError(`http_${response.status}`);

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ProviderError('bad_json');
  }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') throw new ProviderError('empty');

  const data = extractJson(content);
  if (!data || typeof data !== 'object') throw new ProviderError('bad_json');

  return {
    data,
    model: typeof payload.model === 'string' ? payload.model : cfg.model,
    usage: payload.usage || null,
  };
}

// ---------------------------------------------------------------------------
// تبدیل گفتار به متن (STT) — Groq Whisper، رابط سازگار با OpenAI
// /audio/transcriptions. همان دکترین chatJson: کلید فقط به میزبان اول
// می‌رود، ریدایرکت‌ها دستی و گاردشده دنبال می‌شوند، خطا طبقه‌بندی‌شده است
// و هیچ لاگی در این فایل نمی‌نشیند. به‌ویژه: «صوت» و «رونوشت» هرگز لاگ
// نمی‌شوند — تنها چیزی که از این تماس به بیرون می‌رود، طولِ متن در
// assistant_log است (خود routes.js می‌گذارد؛ اینجا هیچ consoleای نیست).
//
// مدل STT از env مستقل است (پیش‌فرض whisper-large-v3) چون با مدلِ chat
// بی‌ربط است؛ هر دو روی همان baseUrl/کلید می‌روند.

export function sttModel() {
  return (process.env.ASSISTANT_STT_MODEL || '').trim() || 'whisper-large-v3';
}

// mime → پسوند فایل multipart. Groq/Whisper فرمت را از پسوند نام فایل
// می‌فهمد، پس نام بخش همیشه با پسوند ساخته می‌شود. پارامترهای رایج
// (؛codecs=opus از MediaRecorder) پیش از نگاشت کنده می‌شوند.
const AUDIO_MIME_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
};

export { AUDIO_MIME_EXT };

export function audioExtFor(mimeType) {
  const base = String(mimeType || '').toLowerCase().split(';')[0].trim();
  return AUDIO_MIME_EXT[base] || null;
}

export async function transcribeAudio({ buffer, mimeType }) {
  const cfg = assistantConfig();
  if (!cfg.enabled) throw new ProviderError('not_configured');

  const firstUrl = assertProviderUrl((process.env.ASSISTANT_LLM_BASE_URL || '').trim().replace(/\/+$/, ''));
  firstUrl.pathname = firstUrl.pathname.replace(/\/+$/, '') + '/audio/transcriptions';
  await assertResolvesPublicly(firstUrl);

  // پسوندِ نام فایل همان سیگنال فرمت برای Whisper است؛ مسیرِ route این
  // mime را از قبل پذیرفته، پس اینجا به‌خاطر دفاع در عمق دوباره می‌سنجیم.
  const ext = audioExtFor(mimeType);
  if (!ext) throw new ProviderError('unsupported_media_type');

  const timeoutMs = Number(process.env.ASSISTANT_LLM_TIMEOUT_MS || 60000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: String(mimeType || '').split(';')[0].trim() }), `dictation.${ext}`);
  form.append('model', sttModel());
  // فارسی زبانِ بالینی کاربر است؛ ترجیح صریح فرمت پاسخ JSON (مثل chatJson).
  form.append('response_format', 'json');

  let response;
  let url = firstUrl;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const sameHost = url.host === firstUrl.host;
      response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...(sameHost ? { authorization: `Bearer ${readApiKey()}` } : {}),
        },
        body: form,
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === 3) throw new ProviderError('redirect_loop');
        let next;
        try {
          next = new URL(location, url);
        } catch {
          throw new ProviderError('redirect_invalid');
        }
        url = assertProviderUrl(next.href);
        await assertResolvesPublicly(url);
        continue;
      }
      break;
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e && e.name === 'AbortError') throw new ProviderError('timeout');
    throw new ProviderError('network');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw new ProviderError(`http_${response.status}`);

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ProviderError('bad_json');
  }
  const text = payload?.text;
  if (typeof text !== 'string' || text.trim() === '') throw new ProviderError('empty');

  return { text };
}
