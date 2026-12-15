-- 051: ADDITIVE — «آموزشِ بیمار / اشتراک دانش با بیمار» (M16 / D6): یک
--   جدول — patient_education_shares. حلقهٔ آخرِ D6: کتابخانهٔ دانش از
--   شخصی → مشترکِ کارکنان (040) رسیده بود؛ این جدول اشتراکِ آگاهانه با
--   خودِ بیمار را از طریق پرتال می‌بندد، همراهِ بازبینی حریم خصوصی:
--
--   دکترینِ SNAPSHOT (در تست‌ها پین می‌شود):
--   * عنوان/محتوا/منابع در «لحظهٔ اشتراک» کپی می‌شوند، نه ارجاعِ زنده —
--     ویرایش‌ها و یادداشت‌های بعدیِ سندِ داخلی هرگز به دیدِ بیمار نشت
--     نمی‌کنند. اشتراک، انتشارِ نسخه‌ای مشخص است نه لینکِ به پیش‌نویس.
--   * فقطscope='clinic' یا سندِ شخصیِ خودِ اشتراک‌گذار قابل اشتراک است —
--     سندِ شخصیِ کاربرِ دیگر هرگز (حتی با مجوز) به بیمار نمی‌رود.
--   * سمتِ بیمار فقط خواندن است و WHERE خودِ بیمار — ردیفِ بیمارِ دیگر
--     اصلاً وجود ندارد (404 نه 403).
--   * منابع به‌صورت sources_json (آرایهٔ JSON متن) snapshot می‌شوند —
--     لینک‌های جستجو/استناد برای نمایش در پرتال.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — یک جدول + ایندکس، روی جدولِ خالی.
--   * هزینه: ثابت؛ بدون REBUILD/REPAIR.
--   * idempotency: CREATE با IF NOT EXISTS.
--   * CRITICAL_TABLES: ثبت نمی‌شود — محتوای آموزشی عمومی، نه جدول سیاستی.
--   * restore: ماتریس عمومی. round-trip: test/patient-education.test.js.

CREATE TABLE IF NOT EXISTS patient_education_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  knowledge_item_id INTEGER REFERENCES knowledge_items(id) ON DELETE SET NULL,
  shared_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  sources_json TEXT NOT NULL DEFAULT '[]',
  shared_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pes_patient ON patient_education_shares(patient_id, shared_at);
