-- 043: REBUILD — پنجمین kind دفترچهٔ دستیار: 'stt' (تبدیل گفتار به متن،
-- Groq Whisper). همان داستان 033: CHECK در SQLite قابل ALTER نیست، پس
-- assistant_log با رویهٔ مستند بازسازی می‌شود (جدول جدید با پنج‌مقداری
-- CHECK و ستون‌های عیناً 033 → کپی verbatim → DROP → RENAME → ایندکس‌های
-- همان سه‌گانه). ایمن است چون runner هر فایل را در یک تراکنش تنها و با
-- FK خاموش اجرا می‌کند — شکستِ وسط راه کل فایل را برمی‌گرداند (بند ۰
-- MIGRATION_POLICY.md).
--
-- [REBUILD — الزامات بند ۲/۴ سیاست migration]
--   * تخمین زمان روی assistant_log با ~۲۰٬۰۰۰ ردیف: ~۹۰ تا ~۱۳۰
--     میلی‌ثانیه. لنگرِ تجربی: مقیاس default گزارش soak دقیقاً ۲۰٬۰۰۰ ردیف
--     assistant_log تعریف می‌کند و بازاجرهٔ اندازه‌گیری‌شدهٔ 2026-11-06 با
--     اسکریپت soak-migration.mjs روی همین حجم داد: rebuild هم‌شکلِ 033 =
--     87ms، خود 043 = ۱۱۶–۱۲۱ms در سه اجرا (کمی کندتر از 033 چون دومین
--     بازسازی کامل همان جدول در همان پاس ارتقاست). مبنا: docs/db/soak-
--     migration-report.md (بند ۷ MIGRATION_POLICY.md).
--   * رفتار restore بکاپ قدیمی‌تر: assistant_log عضو خانوادهٔ append-only
--     است — ردیف‌های live حذف نمی‌شوند و ردیف‌های بکاپ با INSERT OR IGNORE
--     بر اساس id ادغام می‌شوند. عریض‌کردن CHECK فقط مقدار مجاز را زیاد
--     می‌کند؛ هر ردیف pre-043 (هر kindی که بود) در CHECK جدید هم معتبر است،
--     پس merge بدون خطا عبور می‌کند.
--   * repair قبل از constraint لازم نیست (الگوی 034 دربارهٔ دادهٔ کثیف است،
--     نه عریض‌کردن قید): قید جدید سخت‌گیرانه‌تر از قید قبلی نیست بلکه
--     مجموعهٔ مقادیر مجاز را شاملِ قبل است — هیچ ردیف موجودی نمی‌تواند
--     ناقضِ آن باشد، پس چیزی برای ترمیم وجود ندارد.
--
-- دکترین append-only محفوظ است: بازسازی فقط schema است. ردیف‌ها verbatim و
-- بی‌ویرایش با INSERT SELECT * به ترتیب id کپی می‌شوند — id، timestamp و
-- هر فیلد ثبت‌شده دست‌نخورده؛ هیچ چیز UPDATE/فیلتر/شمرده نمی‌شود — و
-- ایندکس‌های 032/033 بایت‌به‌بایت برمی‌گردند. هیچ مسیری در زمان اجرا روی
-- این جدول UPDATE/DELETE نمی‌زند.
CREATE TABLE assistant_log_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review', 'stt')),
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
