-- 052: ADDITIVE + REPAIR — «پروفایل مطب» (M17): تخصصِ مطب به‌صورت یک تنظیمِ
--   clinic-wide در جدول clinic_settings، تا رابط کاربری بداند بخش‌های تخصصی
--   (نمودار دندان، طرح درمان، مطالبهٔ بیمهٔ دندانی) را نشان بدهد یا پنهان کند.
--   مقدار آغازین: «عمومی».
--
--   دکترین: این تنظیم فقط یک کلیدِ نمایش است — هیچ داده‌ای حذف یا فیلتر
--   نمی‌شود؛ مطبی که آن را برگرداند همهٔ رکوردها را سرِ جای خودش می‌بیند.
--   مقدارِ ناشناخته در زمان خواندن «عمومی» تفسیر می‌شود — هرگز گسترش‌دهنده.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE — یک جدولِ تنظیمات (name/value) + یک ردیف seed.
--   * هزینه: ثابت؛ بدون REBUILD.
--   * idempotency: CREATE با IF NOT EXISTS؛ seed با INSERT OR IGNORE.
--   * CRITICAL_TABLES: ثبت نمی‌شود — غیبتِ جدول هیچ authorization/audit را
--     بی‌صدا روی جدولِ غایب اجرا نمی‌کند؛ فقط GET /api/clinic-profile خطا
--     می‌دهد و رابط روی پیش‌فرضِ امن (عمومی) می‌ماند.
--   * restore: ماتریس عمومی — جدول در بکاپِ pre-052 نیست → ردیف‌های live
--     دست‌نخورده می‌مانند؛ بکاپِ post-052 مقدار را نقطه‌به‌نقطه برمی‌گرداند.
--     round-trip: test/clinic-profile.test.js.

CREATE TABLE IF NOT EXISTS clinic_settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- مقدار آغازین: مطبِ عمومی. OR IGNORE: اگر مقداری هست (اجرای مجدد، سواپِ
-- دستی فایل) لمس نمی‌شود.
INSERT OR IGNORE INTO clinic_settings (name, value) VALUES ('specialty', 'general');

-- [فقط REPAIR] بازبرچسبِ شرطیِ نقش‌ها — دو نقشِ به‌جامانده از نسخهٔ دندان‌پزشکی:
--   hygienist: «بهداشتکار» → «پرستار»
--   assistant: «دستیار دندانپزشک» → «دستیار مطب»
--   چرا: کلیدِ نقش‌ها پایدار می‌ماند (users.role و role_permissions به آن
--   گره خورده‌اند و عمداً تغییر نمی‌کنند)، ولی برچسبِ دندانی در مطب عمومی
--   بی‌معناست. نگاشت فقط روی برچسب.
--   idempotent با شرطِ label = برچسبِ پیش‌فرضِ دست‌نخورده — برچسبی که مالک
--   تغییر داده باشد مالِ خودش است و هرگز لمس نمی‌شود.
--   هزینه: ثابت (جدول roles چند ردیف).
--   restore بکاپ قدیمی‌تر: ترمیم دوباره اجرا نمی‌شود (ledger حفظ می‌شود) و
--   برچسب‌های دندانی از آرشیو برمی‌گردند → کفِ بوتِ assertClinicProfileFloor
--   در src/db/index.js همین شرط را idempotent تکرار می‌کند (الگوی
--   assertAssistantGrantPolicy، بند ۵ سند).

UPDATE roles SET label = 'پرستار'
  WHERE key = 'hygienist' AND label = 'بهداشتکار';

UPDATE roles SET label = 'دستیار مطب'
  WHERE key = 'assistant' AND label = 'دستیار دندانپزشک';
