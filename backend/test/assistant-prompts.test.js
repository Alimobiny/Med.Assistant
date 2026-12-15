import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_VERSION, hpDraftMessages } from '../src/modules/assistant/prompts.js';

// آزمون واحدِ مستقیم پرامپت‌ها — prompts.js ماژولی خالص است (هیچ importی
// ندارد و به db/index.js نمی‌رسد)، پس برخلاف ماژول‌های src که دیتابیس را
// باز می‌کنند، import ایستا در سطح ماژول اینجا ایمن است (انضباط ایزوله‌سازی
// 2026-11-01 فقط ماژول‌های متصل به DB را ممنوع می‌کند). نسخه‌بندی و متن
// قواعد همان‌گونه که در test/assistant.test.js از مسیر اندپوینت پین می‌شود،
// اینجا مستقیماً روی پیام ساخته‌شده پین می‌شود.

test('hpDraftMessages: قواعد وفاداری دوز و ابهام/تناقض در پیام سیستم‌اند', () => {
  const messages = hpDraftMessages('متن سند آزمایشی');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  const sys = messages[0].content;
  // وفاداری دوز: عیناً، بدون تبدیل واحد/گردکردن، ناخوانایی در flags.
  assert.ok(sys.includes('دوزها/اعداد داروها را دقیقاً همان‌طور که در سند آمده عیناً بیاور؛ هیچ تبدیل واحد یا گردکردن نکن؛ ناخوانا بودن دوز را در flags ذکر کن'));
  // ابهام/تناقض: مقدار ظاهرشده + گزارش صریح در flags.
  assert.ok(sys.includes('اگر سند مقدار متناقض یا مبهم برای یک قلم دارد، مقدار ظاهرشده را بیاور و تناقض را صراحتاً در flags بنویس'));
});

test('PROMPT_VERSION با نسخهٔ فعلی پرامپت‌ها هم‌راستا است', () => {
  assert.equal(PROMPT_VERSION, '2026-11-09.1');
});
