-- 044: REBUILD — ششمین kind دفترچهٔ دستیار: 'verify' (راستی‌آزمایی مطلبِ
-- کتابخانهٔ دانش — POST /api/assistant/verify-note). همان داستان 033/043:
-- CHECK در SQLite قابل ALTER نیست، پس assistant_log با رویهٔ مستند بازسازی
-- می‌شود (جدول جدید با شش‌مقداری CHECK و ستون‌های عیناً 033 → کپی verbatim
-- → DROP → RENAME → ایندکس‌های همان سه‌گانه). ایمن است چون runner هر فایل
-- را در یک تراکنش تنها و با FK خاموش اجرا می‌کند — شکستِ وسط راه کل فایل
-- را برمی‌گرداند (بند ۰ MIGRATION_POLICY.md). شمارهٔ 041 عمداً خالی است و
-- پر نمی‌شود؛ ترتیب الفبایی runner با این فاصله سالم می‌ماند (بند ۴.۱).
--
-- [REBUILD — چک‌لیست بند ۲/۴ سیاست migration]
--   * طبقه: REBUILD خالص (فقط schema؛ هیچ ستون/ایندکس تازه‌ای نیست).
--   * تخمین زمان روی assistant_log با ~۲۰٬۰۰۰ ردیف: ~۸۰ تا ~۱۲۰
--     میلی‌ثانیه. لنگرِ تجربی: مقیاس default گزارش soak دقیقاً ۲۰٬۰۰۰ ردیف
--     assistant_log تعریف می‌کند؛ سه اجرای 2026-11-08 همان ابزار
--     (soak-migration.mjs --scale default --no-report، یعنی بدون رفرش
--     گزارش) روی همین حجم داد: 044 = ۸۳٫۵ / ۸۵٫۴ / ۸۳٫۵ms — هم‌ردهٔ 033
--     (۷۹–۸۲ms) و 043 (۱۱۳–۱۱۶ms) در همان اجراها؛ کل ارتقای بوت (۱۱
--     فایل 033..044) = ۱۰۵۴–۱۰۸۴ms، زیر بودجهٔ ۴۰۰۰ms. ثبت عدد در
--     docs/db/soak-migration-report.md (بند ۴.۹) در این تغییر انجام نشد؛
--     اجرای بعدیِ ابزار بدون --no-report آن را می‌افزاید (بند ۷).
--   * رفتار restore بکاپ قدیمی‌تر: assistant_log عضو خانوادهٔ append-only
--     است — ردیف‌های live حذف نمی‌شوند و ردیف‌های بکاپ با INSERT OR IGNORE
--     بر اساس id ادغام می‌شوند. عریض‌کردن CHECK فقط مقدار مجاز را زیاد
--     می‌کند؛ هر ردیف pre-044 (هر kindی که بود) در CHECK جدید هم معتبر است،
--     پس merge بدون خطا عبور می‌کند.
--   * repair قبل از constraint لازم نیست (الگوی 034 دربارهٔ دادهٔ کثیف است،
--     نه عریض‌کردن قید): مجموعهٔ مقادیر مجاز جدید شاملِ قبلی است — هیچ ردیف
--     موجودی نمی‌تواند ناقضِ آن باشد، پس چیزی برای ترمیم وجود ندارد.
--   * idempotency: اجرای دوبارهٔ همین فایل روی اسکیمای شش‌مقداری بی‌اثر است
--     (rebuild کامل است، نه ADD COLUMN بی‌گارد) — در
--     test/assistant-verify.test.js پین شده.
--   * CRITICAL_TABLES: جدول تازه‌ای ساخته نمی‌شود؛ assistant_log از 032 ثبت
--     است و نامش پس از RENAME همان می‌ماند (بند ۴.۵).
--
-- دکترین append-only محفوظ است: بازسازی فقط schema است. ردیف‌ها verbatim و
-- بی‌ویرایش با INSERT SELECT * به ترتیب id کپی می‌شوند — id، timestamp و
-- هر فیلد ثبت‌شده دست‌نخورده؛ هیچ چیز UPDATE/فیلتر/شمرده نمی‌شود — و
-- ایندکس‌های 032/033 بایت‌به‌بایت برمی‌گردند. هیچ مسیری در زمان اجرا روی
-- این جدول UPDATE/DELETE نمی‌زند. ردیف 'verify' مثل بقیه بدون PHI است:
-- patient_id همیشه NULL (کتابخانهٔ دانش دادهٔ بیمار نیست) و فقط طول‌ها.
CREATE TABLE assistant_log_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review', 'stt', 'verify')),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  provider_host TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  error_kind TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  input_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ترتیب ستون‌ها عیناً 033 است تا SELECT * موضعی کپی کند؛ ORDER BY id
-- ترتیب فیزیکی دفترچه را با نسخهٔ اصلی یکسان نگه می‌دارد.
INSERT INTO assistant_log_new SELECT * FROM assistant_log ORDER BY id;

DROP TABLE assistant_log;
ALTER TABLE assistant_log_new RENAME TO assistant_log;

CREATE INDEX IF NOT EXISTS idx_assistant_log_user ON assistant_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_kind ON assistant_log(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_log_patient ON assistant_log(patient_id, created_at);
