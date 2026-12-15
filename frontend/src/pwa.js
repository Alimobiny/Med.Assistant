// اتصال PWA (M14) — دو کار و فقط دو کار:
//   1) applyPwaLinks: بر اساس مسیر جاری، دقیقاً یک <link rel="manifest"> و یک
//      <meta name="theme-color"> نگه می‌دارد — اپ پرسنل (/) مانیفست و رنگ
//      خودش را دارد، پرتال بیمار (/portal) مانیفست و رنگ خودش را.
//   2) registerServiceWorker: ثبت /sw.js فقط وقتی همهٔ گیت‌ها باز باشند —
//      دکترین:
//        * Electron هرگز SW نمی‌گیرد: dist داخل پوستهٔ دسکتاپ bundle شده و
//          با کشِ SW پوستهٔ کهنه (stale shell) بعد از هر آپدیت می‌ماند؛
//        * شبکهٔ مطب HTTP ساده است — مرورگر اصلاً اجازهٔ ثبت نمی‌دهد
//          (isSecureContext=false)؛ با TLSِ M12 همین گیت خودبه‌خود باز می‌شود
//          و نصب کامل اندروید روشن می‌شود، بدون هیچ تغییری در این فایل؛
//        * فقط بیلد پروداکشن (import.meta.env.PROD) — سرور dev ویته جی‌اس
//          را سرو می‌کند و SW اصلاً وجود ندارد.
//      iOS «Add to Home Screen» به SW نیاز ندارد — همان مانیفست + متاهای
//      اپل در index.html کافی است و همین امروز کار می‌کند.
//
// shouldRegisterSw یک پیشیکِ خالص است (env + nav می‌گیرد) تا هر چهار شرط در
// تست unit بدون دست‌زدن به import.meta.env (که build-time است) بررسی شود.

// رنگ‌ها = توکن‌های :root تم روشن در styles/theme.css:
// پرسنل: --primary — پرتال: --accent (لحن خود پرتال).
const STAFF = { manifest: '/manifest.webmanifest', themeColor: '#0e9aae' };
const PORTAL = { manifest: '/portal.webmanifest', themeColor: '#1fc9ac' };

// دقیقاً یک عنصر مطابق selector در head نگه می‌دارد (اضافه‌ها حذف، نبود بساز).
function ensureSingle(selector, create) {
  const found = [...document.head.querySelectorAll(selector)];
  for (let i = 1; i < found.length; i += 1) found[i].remove();
  if (found.length === 0) {
    const el = create();
    document.head.appendChild(el);
    return el;
  }
  return found[0];
}

// مسیرهای /portal* → جفتِ پرتال؛ هر چیز دیگر → جفتِ پرسنل.
export function applyPwaLinks(pathname) {
  const { manifest, themeColor } = String(pathname || '/').startsWith('/portal') ? PORTAL : STAFF;

  const link = ensureSingle('link[rel="manifest"]', () => {
    const el = document.createElement('link');
    el.setAttribute('rel', 'manifest');
    return el;
  });
  link.setAttribute('href', manifest);

  const meta = ensureSingle('meta[name="theme-color"]', () => {
    const el = document.createElement('meta');
    el.setAttribute('name', 'theme-color');
    return el;
  });
  meta.setAttribute('content', themeColor);
}

// هر چهار شرط باید برقرار باشد: بیلد پروداکشن، پشتیبانی مرورگر، زمینهٔ امن،
// و «مرورگرِ» Electron نبودن. nav = navigator شکل‌دار برای تست‌پذیری.
export function shouldRegisterSw(env, nav) {
  return Boolean(
    env &&
      env.PROD === true &&
      nav.serviceWorker &&
      typeof nav.serviceWorker.register === 'function' &&
      nav.isSecureContext === true &&
      !(typeof nav.userAgent === 'string' && nav.userAgent.includes('Electron'))
  );
}

// env به‌صورت پارامتر پیش‌فرض تزریق می‌شود تا مسیر مثبت در تست قابل‌شبیه‌سازی
// باشد (import.meta.env زمانِ بیلد است و در vitest همیشه غیر PROD است).
export function registerServiceWorker(env = import.meta.env) {
  if (!shouldRegisterSw(env, navigator)) return; // یکی از گیت‌ها بسته — no-op
  return navigator.serviceWorker
    .register('/sw.js')
    .catch((e) => console.warn('[pwa] ثبت Service Worker ناموفق بود:', e?.message || e));
}

// main.jsx بالاتر از روترهاست، پس خودمان به تغییر مسیر گوش می‌دهیم: pushState و
// replaceState را می‌پوشانیم تا رویداد سفارشی پرتاب کنند (+ popstate بومی) و
// روی هر تغییر، لینک‌های PWA دوباره اعمال شوند. idempotent است تا فراخوانی
// دوباره (تست‌ها) دوبار patch نکند.
let watching = false;
export function watchRouting() {
  if (watching) return;
  watching = true;
  const apply = () => applyPwaLinks(window.location.pathname);
  const LOCATION_CHANGE = 'dc:locationchange';
  for (const name of ['pushState', 'replaceState']) {
    const orig = history[name].bind(history);
    history[name] = (...args) => {
      const result = orig(...args);
      window.dispatchEvent(new Event(LOCATION_CHANGE));
      return result;
    };
  }
  window.addEventListener('popstate', apply);
  window.addEventListener(LOCATION_CHANGE, apply);
  apply();
}
