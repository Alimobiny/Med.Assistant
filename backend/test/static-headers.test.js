import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// M14 (PWA) — Cache-Control دکترین dist در src/app.js. چیزی که این فایل پین
// می‌کند:
//   * /assets/ و /fonts/ (هاش‌شدهٔ محتوایی توسط Vite) → یک سال immutable؛
//   * مانیفست‌ها و sw.js → no-cache (آپدیت SW/مانیفست باید با reload بعدی
//     برسد، پشت کش هیوریستیک گیر نمی‌کند)؛
//   * «/» و هر deep-link ناموجود → index.html با no-cache (SPA fallback)؛
//   * /api/health دست‌نخورده می‌ماند — لایهٔ static هیچ Cache-Controlای روی
//     مسیرهای API نمی‌گذارد.
//
// preflight: dist باید وجود داشته باشد (بیلد frontend قبل از این تست اجرا
// شده — آیکون‌ها/مانیفست‌ها از public/ کپی می‌شوند). distDir نسبت به سورسِ
// واقعی repo حل می‌شود (تست‌ها فقط cwd/data را سندباکس می‌کنند، نه src را).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '..', '..', 'frontend', 'dist');

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

let t;
let client;

before(async () => {
  t = await boot();
  client = t.client();
});

after(async () => {
  await t.stop();
});

test('preflight: بیلد frontend (dist) باید وجود داشته باشد', () => {
  assert.ok(fs.existsSync(distDir), `dist پیدا نشد: ${distDir} — اول در frontend دستور build را بگیرید`);
});

test('/assets/<فایل هش‌شده> → یک سال immutable', async () => {
  const assetsDir = path.join(distDir, 'assets');
  const some = fs.readdirSync(assetsDir).find((f) => !f.startsWith('.'));
  assert.ok(some, 'dist/assets خالی است');
  const res = await client.api('GET', `/assets/${some}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), IMMUTABLE);
});

test('/fonts/<فونت محلی> → یک سال immutable', async () => {
  const fontsDir = path.join(distDir, 'fonts');
  const some = fs.readdirSync(fontsDir).find((f) => !f.startsWith('.'));
  assert.ok(some, 'dist/fonts خالی است');
  const res = await client.api('GET', `/fonts/${some}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), IMMUTABLE);
});

test('مانیفست‌ها → 200 با application/manifest+json و no-cache', async () => {
  for (const m of ['/manifest.webmanifest', '/portal.webmanifest']) {
    const res = await client.api('GET', m);
    assert.equal(res.status, 200, m);
    assert.equal(res.headers.get('content-type'), 'application/manifest+json', m);
    assert.equal(res.headers.get('cache-control'), NO_CACHE, m);
  }
});

test('/sw.js → 200 با no-cache (آپدیت SW باید فوری برسد)', async () => {
  const res = await client.api('GET', '/sw.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.equal(res.headers.get('cache-control'), NO_CACHE);
});

test('آیکون‌های PWA (هاش نمی‌شوند) → 200 با no-cache', async () => {
  const res = await client.api('GET', '/icons/icon-192.png');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cache-control'), NO_CACHE);
});

test('«/» → index با no-cache (سرو از خود express.static)', async () => {
  const res = await client.api('GET', '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(res.headers.get('cache-control'), NO_CACHE);
});

test('deep-link ناموجود → SPA fallback با index و no-cache', async () => {
  const res = await client.api('GET', '/portal/appointments');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(res.headers.get('cache-control'), NO_CACHE);
  const body = await res.text();
  assert.match(body, /<div id="root">/);
});

test('/api/health دست‌نخورده — لایهٔ static روی API هیچ Cache-Controlی نمی‌گذارد', async () => {
  const res = await client.api('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), null);
});
