// حذف هویت بیمار پیش از ارسال به ارائه‌دهندهٔ ابری (سیاست M1:
// deidentified — «کم‌هویت»، نه بی‌هویت کامل؛ دقیقاً چه چیزی حذف می‌شود در
// بنر UI و provider.redaction صادقانه ذکر شده است).
//
// لایه‌ها (ممیزی مستقل 2026-11-01، یافته‌های ۱/۲/۳ اعمال شد):
//   ۱) رشته‌های رقم — ارقام فارسی/عربی/لاتین؛ رشتهٔ پیوستهٔ ۸-۱۲ رقمی و
//      همین‌طور شماره‌های «جدادهندار» (۰۹۱۲ ۱۲۳ ۴۵۶۷ و ۰۹۱۲-۱۲۳-۴۵۶۷)؛
//      طبقه‌بندی: موبایل/ثابت ایرانی → تلفن، ۸-۱۰ رقم → کد ملی؛
//   ۲) نشانی‌های ایمیل — بلوک بدون فاصله حاوی @؛
//   ۳) نام‌های شناخته‌شده — نام کامل + اجزای ≥۳ نویسه، با «نرمال‌سازی
//      همگلوف» ي↔ی و ك↔ک (کیبوردهای عربیِ سامانه‌های بیمارستانی) —
//      جایگزینی روی متن «اصلی» با اندیس‌های تطبیق‌یافته از نگاشتِ هم‌طول؛
//   ۴) هر متنی که به provider می‌رود الزاماً از این تابع می‌گذرد.
//
// پیاده‌سازی عمداً بدون هیچ RegExp است (اسکنر کاراکتری) و جایگزینی‌ها از
// انتهای متن به ابتدا اعمال می‌شوند تا اندیس‌ها نلغزند. متن اصلی در
// پایگاه داده دست‌نخورده می‌ماند؛ «removed» فقط شمارش برای UI است.

const DIGIT_MAP = {
  '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

// همگلوف‌های عربی/فارسی رایج در متن‌های ورودی — نگاشت تک‌نویسه‌ای، هم‌طول.
const HOMOGLYPH_MAP = {
  'ي': 'ی', // Arabic yeh → Persian yeh
  'ك': 'ک', // Arabic kaf → Persian kaf
  'ۀ': 'ه', 'ﺓ': 'ه',
};

const PLACEHOLDER = {
  nationalCode: '[کد ملی حذف شد]',
  phone: '[شماره تماس حذف شد]',
  email: '[ایمیل حذف شد]',
  name: '[نام بیمار حذف شد]',
};

function mapChar(ch, map) {
  const m = map[ch];
  return m === undefined ? ch : m;
}
function mapString(s, map) {
  return Array.from(s, (ch) => mapChar(ch, map)).join('');
}

// طبقه‌بندی یک رشتهٔ رقم «پیوسته» (بدون جداکننده).
function classifyRun(digits) {
  const len = digits.length;
  if (len >= 10 && len <= 11 && digits.startsWith('0')) return 'phone';
  if (len === 12 && digits.startsWith('98')) return 'phone'; // 98912… بدون +
  if (len >= 8 && len <= 10) return 'nationalCode';
  return null;
}

// جداکننده‌های مجاز بین گروه‌های ارقامِ یک شماره — فقط وقتی «رقم‌ها را به
// هم می‌چسبانند» که مجموع در بازهٔ شماره/کد باشد.
const SEPARATORS = new Set([' ', '-', '–', '(', ')', '.', '\u200c']);

// پیدا کردن همهٔ بلوک‌های کاندید (رقم + جداکنندهٔ بین ارقام) — خروجی
// {start, len, kind} از آخر به اول. بلوکی که طبقه‌بندی نشد، دست‌نخورده
// می‌ماند (محافظه‌کارانه: متن بالینی معمولی بی‌شمار رقم اهمیت بالینی
// دارد؛ فقط الگوهای مشخص شماره/کد جایگزین می‌شوند).
function digitSpans(text) {
  const spans = [];
  let start = -1;
  let digits = '';
  let pendingSep = false;
  const flush = (endIdx) => {
    const kind = classifyRun(digits);
    if (kind) spans.push({ start, len: endIdx - start, kind });
    start = -1;
    digits = '';
    pendingSep = false;
  };
  for (let i = 0; i <= text.length; i++) {
    const ch = i < text.length ? text[i] : '';
    const mapped = ch !== '' ? DIGIT_MAP[ch] : undefined;
    if (mapped) {
      if (start < 0) {
        start = i;
        digits = '';
      } else if (pendingSep) {
        pendingSep = false; // جداکننده بین دو گروه رقم — بلوک ادامه می‌یابد
      }
      digits += mapped;
    } else if (start >= 0 && ch !== '' && SEPARATORS.has(ch)) {
      // جداکننده فقط «درون» بلوک معتبر است، نه در ابتدا/انتها؛ ابتدای
      // بلوک را رد می‌کنیم تا ۱۲۳ ۴۵۶ به‌عنوان یک کاندید بررسی شود ولی
      // فقط در صورت قبولی کل بلوک جایگزین شود.
      pendingSep = true;
    } else {
      if (start >= 0 && !pendingSep) flush(i);
      else if (start >= 0) flush(i - 1); // بلوک با جداکننده تمام شد
      start = -1;
      digits = '';
      pendingSep = false;
    }
  }
  spans.sort((a, b) => b.start - a.start);
  return spans;
}

// بلوک ایمیل: از فاصله/شروع تا فاصله/پایان، مشروط به داشتن @ و یک نقطه
// بعد از آن؛ بدون RegExp — اسکن دوسویه حول هر '@' در متن.
function emailSpans(text) {
  const spans = [];
  const isBoundary = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '' || ch === ',' || ch === ';' || ch === '<' || ch === '>' || ch === '(' || ch === ')';
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@') continue;
    let s = i;
    while (s > 0 && !isBoundary(text[s - 1])) s--;
    let e = i;
    while (e < text.length && !isBoundary(text[e])) e++;
    const blob = text.slice(s, e);
    const at = blob.indexOf('@');
    const after = blob.slice(at + 1);
    if (at > 0 && after.includes('.') && !after.startsWith('.') && !after.endsWith('.')) {
      spans.push({ start: s, len: e - s, kind: 'email' });
    }
  }
  return spans;
}

// جایگزینی literal زیررشته — بدون RegExp؛ خروجی: متن جدید + تعداد.
function replaceLiteral(text, needle, replacement) {
  if (!needle) return { text, count: 0 };
  const parts = text.split(needle);
  return { text: parts.join(replacement), count: parts.length - 1 };
}

// حذف هویت‌های عمومی + نام‌های شناخته‌شده از یک متن.
// خروجی: { text, removed: { nationalCode, phone, email, name } }
export function redactIdentifiers(text, known = {}) {
  const counts = { nationalCode: 0, phone: 0, email: 0, name: 0 };
  let out = String(text ?? '');

  // ارقام و ایمیل — هر دو روی متن اصلی؛ بازه‌ها از آخر اعمال می‌شوند.
  // هم‌پوشانی: ایمیل‌ها اول جایگزین می‌شوند تا رقم‌های درون آن‌ها دوبار
  // شمرده نشوند (بازه‌های رقمِ باقی‌مانده اصلاً بازمحاسبه می‌شوند).
  const emails = emailSpans(out);
  for (const s of emails.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, s.start) + PLACEHOLDER.email + out.slice(s.start + s.len);
    counts.email += 1;
  }
  for (const s of digitSpans(out)) {
    out = out.slice(0, s.start) + PLACEHOLDER[s.kind] + out.slice(s.start + s.len);
    counts[s.kind] += 1;
  }

  // نام شناخته‌شده — تطبیق روی نگاشت همگلوف‌شده (هم‌طول) و جایگزینی روی
  // متن اصلی با همان اندیس‌ها؛ اجزای طولانی‌تر اول تا نام کامل مقدم باشد.
  const names = [];
  if (typeof known.name === 'string' && known.name.trim()) {
    const full = known.name.trim();
    names.push(full);
    for (const part of full.split(' ')) {
      const p = part.trim();
      if (p.length >= 3 && !names.includes(p)) names.push(p);
    }
  }
  names.sort((a, b) => b.length - a.length);
  if (names.length > 0) {
    let norm = mapString(out, HOMOGLYPH_MAP);
    for (const n of names) {
      const needle = mapString(n, HOMOGLYPH_MAP);
      let from = 0;
      for (;;) {
        const idx = norm.indexOf(needle, from);
        if (idx < 0) break;
        out = out.slice(0, idx) + PLACEHOLDER.name + out.slice(idx + needle.length);
        norm = norm.slice(0, idx) + PLACEHOLDER.name + norm.slice(idx + needle.length);
        from = idx + PLACEHOLDER.name.length;
        counts.name += 1;
      }
    }
  }

  return { text: out, removed: counts };
}

// جمع چند قطعه با شمارش — برای فراخوانی‌هایی که چند متن جدا می‌فرستند.
export function redactAll(parts, known = {}) {
  const totals = { nationalCode: 0, phone: 0, email: 0, name: 0 };
  const texts = parts.map((p) => {
    const r = redactIdentifiers(p, known);
    for (const k of Object.keys(totals)) totals[k] += r.removed[k];
    return r.text;
  });
  return { texts, removed: totals };
}
