import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPwaLinks, registerServiceWorker, shouldRegisterSw, watchRouting } from '../pwa.js';

// PWA wiring (M14): جفت مانیفست/theme-color بر اساس مسیر، گیت‌های ثبت SW، و
// پینِ دکترینِ کش در public/sw.js. navigator با Object.defineProperty شبیه‌سازی
// می‌شود؛ شرط PROD (build-time) از طریق پیشیکِ خالص shouldRegisterSw تست
// می‌شود تا import.meta.env از تست‌ها بیرون بماند.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const swSource = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'sw.js'), 'utf8');

const STAFF_MANIFEST = '/manifest.webmanifest';
const PORTAL_MANIFEST = '/portal.webmanifest';
const STAFF_THEME = '#0e9aae'; // --primary تم روشن
const PORTAL_THEME = '#1fc9ac'; // --accent تم روشن

const manifestLinks = () => [...document.head.querySelectorAll('link[rel="manifest"]')];
const themeMetas = () => [...document.head.querySelectorAll('meta[name="theme-color"]')];

// --- شبیه‌سازی navigator (با بازگرداندن دسکریپتورهای اصلی) ---------------------
const savedDescriptors = new Map();
const stubNav = (props) => {
  for (const [key, value] of Object.entries(props)) {
    if (!savedDescriptors.has(key)) {
      savedDescriptors.set(key, Object.getOwnPropertyDescriptor(window.navigator, key) || null);
    }
    Object.defineProperty(window.navigator, key, { value, configurable: true, writable: true });
  }
};
const restoreNav = () => {
  for (const [key, desc] of savedDescriptors) {
    if (desc) Object.defineProperty(window.navigator, key, desc);
    else delete window.navigator[key];
  }
  savedDescriptors.clear();
};

beforeEach(() => {
  document.head.innerHTML = '';
});

afterEach(() => {
  restoreNav();
  vi.restoreAllMocks();
});

describe('applyPwaLinks — جفت مانیفست/رنگ بر اساس مسیر', () => {
  it('مسیر پرسنل (/) → مانیفست و رنگ پرسنل', () => {
    applyPwaLinks('/');
    expect(manifestLinks()).toHaveLength(1);
    expect(manifestLinks()[0].getAttribute('href')).toBe(STAFF_MANIFEST);
    expect(themeMetas()).toHaveLength(1);
    expect(themeMetas()[0].getAttribute('content')).toBe(STAFF_THEME);
  });

  it('مسیر پرتال (/portal/...) → مانیفست و رنگ پرتال', () => {
    applyPwaLinks('/portal/home');
    expect(manifestLinks()[0].getAttribute('href')).toBe(PORTAL_MANIFEST);
    expect(themeMetas()[0].getAttribute('content')).toBe(PORTAL_THEME);
  });

  it('حالت بدون ورودی (null/تهی) مثل مسیر پرسنل رفتار می‌کند', () => {
    applyPwaLinks('');
    expect(manifestLinks()[0].getAttribute('href')).toBe(STAFF_MANIFEST);
  });

  it('دقیقاً یکی نگه می‌دارد — کپی‌های تکراری حذف می‌شوند', () => {
    document.head.innerHTML = [
      '<link rel="manifest" href="/old-a">',
      '<link rel="manifest" href="/old-b">',
      '<meta name="theme-color" content="#000000">',
      '<meta name="theme-color" content="#111111">',
    ].join('');
    applyPwaLinks('/portal/vitals');
    expect(manifestLinks()).toHaveLength(1);
    expect(manifestLinks()[0].getAttribute('href')).toBe(PORTAL_MANIFEST);
    expect(themeMetas()).toHaveLength(1);
    expect(themeMetas()[0].getAttribute('content')).toBe(PORTAL_THEME);
  });

  it('با رویداد تغییر مسیر سفارشی (patch شدهٔ history) هم به‌روز می‌شود — watchRouting', () => {
    watchRouting(); // idempotent — فقط بار اول patch می‌کند
    history.pushState({}, '', '/portal/messages');
    expect(window.location.pathname).toBe('/portal/messages');
    expect(manifestLinks()[0].getAttribute('href')).toBe(PORTAL_MANIFEST);
    expect(themeMetas()[0].getAttribute('content')).toBe(PORTAL_THEME);

    history.pushState({}, '', '/');
    expect(manifestLinks()[0].getAttribute('href')).toBe(STAFF_MANIFEST);
    expect(themeMetas()[0].getAttribute('content')).toBe(STAFF_THEME);
  });
});

describe('shouldRegisterSw — پیشیک خالص: هر چهار گیت', () => {
  const chromeNav = (over = {}) => ({
    serviceWorker: { register: vi.fn() },
    isSecureContext: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/125',
    ...over,
  });

  it('همهٔ شرط‌ها باز → true', () => {
    expect(shouldRegisterSw({ PROD: true }, chromeNav())).toBe(true);
  });

  it('بیلد غیر پروداکشن (DEV) → false', () => {
    expect(shouldRegisterSw({ PROD: false }, chromeNav())).toBe(false);
  });

  it('مرورگر بدون serviceWorker → false', () => {
    expect(shouldRegisterSw({ PROD: true }, chromeNav({ serviceWorker: undefined }))).toBe(false);
  });

  it('زمینهٔ ناامن (HTTP سادهٔ شبکهٔ مطب) → false', () => {
    expect(shouldRegisterSw({ PROD: true }, chromeNav({ isSecureContext: false }))).toBe(false);
  });

  it('پوستهٔ Electron → false (dist باید بدون SW بماند)', () => {
    expect(
      shouldRegisterSw({ PROD: true }, chromeNav({ userAgent: 'Mozilla/5.0 Electron/31 Chrome/125' }))
    ).toBe(false);
  });
});

describe('registerServiceWorker — رفتار با navigator زندهٔ شبیه‌سازی‌شده', () => {
  it('بدون پشتیبانی serviceWorker → no-op بدون خطا', () => {
    stubNav({ serviceWorker: undefined, isSecureContext: true, userAgent: 'Chrome/125' });
    expect(() => registerServiceWorker({ PROD: true })).not.toThrow();
  });

  it('با UA الکترون → هرگز ثبت نمی‌کند (پوستهٔ کهنه پس از آپدیت dist)', () => {
    const register = vi.fn();
    stubNav({ serviceWorker: { register }, isSecureContext: true, userAgent: 'Mozilla/5.0 Electron/31' });
    registerServiceWorker({ PROD: true });
    expect(register).not.toHaveBeenCalled();
  });

  it('با isSecureContext=false (HTTP مطب) → هرگز ثبت نمی‌کند', () => {
    const register = vi.fn();
    stubNav({ serviceWorker: { register }, isSecureContext: false, userAgent: 'Chrome/125' });
    registerServiceWorker({ PROD: true });
    expect(register).not.toHaveBeenCalled();
  });

  it('همهٔ گیت‌ها باز → /sw.js با scope پیش‌فرض ثبت می‌شود', () => {
    const register = vi.fn().mockResolvedValue({});
    stubNav({ serviceWorker: { register }, isSecureContext: true, userAgent: 'Chrome/125' });
    registerServiceWorker({ PROD: true });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('خطای ثبت بلعیده می‌شود (فقط console.warn) — app هرگز نمی‌شکند', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubNav({
      serviceWorker: { register: vi.fn().mockRejectedValue(new Error('quota')) },
      isSecureContext: true,
      userAgent: 'Chrome/125',
    });
    await registerServiceWorker({ PROD: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('پین سورس public/sw.js — دکترین کش', () => {
  it('فقط /assets/ و /fonts/ کش می‌شوند (لیست دقیق پیشوندها)', () => {
    expect(swSource).toMatch(/ASSET_PREFIXES = \['\/assets\/', '\/fonts\/'\]/);
  });

  it('ناوبری‌ها همیشه شبکه‌ای‌اند — index هرگز کش نمی‌شود', () => {
    expect(swSource).toMatch(/mode === 'navigate'\) return/);
  });

  it('هیچ مسیری از /api یا /uploads کش نمی‌شود — PHI هرگز وارد کش نمی‌شود', () => {
    expect(swSource).not.toMatch(/startsWith\('\/api/);
    expect(swSource).not.toMatch(/startsWith\('\/uploads/);
    expect(swSource).toContain('PHI');
  });

  it('نسخهٔ کش پین‌شده (برای پاک‌سازی کش‌های قدیمی در activate)', () => {
    expect(swSource).toMatch(/const VERSION = 'm14-1'/);
  });
});
