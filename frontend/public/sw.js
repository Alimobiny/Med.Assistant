/* Service Worker (M14) — دکترین کش، فارسی:
 *   * فقط فایل‌های هش‌شدهٔ محتوایی کش می‌شوند: /assets/ و /fonts/ — نام هر
 *     فایل با تغییر محتوا عوض می‌شود، پس cache-first برایشان همیشه امن است.
 *   * ناوبری‌ها (request.mode === 'navigate') همیشه شبکه می‌روند و index.html
 *     هرگز کش نمی‌شود — آپدیت‌های اپ بلافاصله بعد از هر deploy اعمال می‌شوند
 *     و «پوستهٔ کهنه» نداریم.
 *   * /api و /uploads هرگز توسط این worker لمس نمی‌شوند — هیچ PHIای وارد
 *     cache storage نمی‌شود.
 *
 * Cache doctrine, English: cache-first ONLY for content-hashed static assets
 * (/assets/, /fonts/); navigations are ALWAYS network (index.html is never
 * cached — updates land immediately); /api and /uploads are never touched by
 * this worker (PHI never enters cache storage).
 */
const VERSION = 'm14-1';
const ASSET_PREFIXES = ['/assets/', '/fonts/']; // فقط همین‌ها — نه /api، نه /uploads

self.addEventListener('install', () => {
  // پیش‌کش عمداً خالی است: ناوبری شبکه‌محور است و /assets بعد از اولین بار
  // پر می‌شود؛ نصب را سبک و غیرحساس به خرابی شبکه نگه می‌داریم.
  // Precache nothing on purpose — keep the install minimal and robust.
  if (self.skipWaiting) self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // هر کشِ قدیمی (نسخه‌های دیگر) پاک شود؛ بعد کنترل کلاینت‌ها را بگیر.
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n)));
      if (self.clients && self.clients.claim) await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // فقط خواندنی‌ها
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // خارج از مبدا: دست نمی‌زنیم
  if (req.mode === 'navigate') return; // ناوبری: همیشه شبکه — index هرگز کش نمی‌شود
  if (!ASSET_PREFIXES.some((p) => url.pathname.startsWith(p))) return; // بقیه (از جمله /api و /uploads): پاس‌داده می‌شوند
  event.respondWith(cacheFirst(req));
});

// cache-first + پرکردن پس‌زمینه: اول کش، در غیر این صورت شبکه و ذخیره.
async function cacheFirst(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  if (hit) {
    // background fill — اگر فایل همین مسیر را بازنویسی کرده باشند (نباید،
    // چون هش‌شده است) نسخهٔ تازه برای بار بعد آماده می‌شود.
    fetch(req)
      .then((res) => {
        if (res && res.ok) cache.put(req, res.clone());
      })
      .catch(() => {});
    return hit;
  }
  const res = await fetch(req);
  if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
  return res;
}
