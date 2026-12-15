-- 039: ADDITIVE — جدول «نسخه‌ها» (prescriptions): داروهای تجویزشدهٔ بیمار با
--   وضعیت active/completed/cancelled، مرجع اختیاری به ویزیت (encounter_id،
--   ON DELETE SET NULL — حذف ویزیت نسخه را نمی‌کشد) و ایندکس (patient_id,
--   status) برای صفحهٔ فهرست/فقط-فعال‌ها.
--
--   هزینه: ثابت — جدول تازه است و به دادهٔ موجود دست نمی‌زند؛ ایندکس هم روی
--   جدولِ خالی ساخته می‌شود. هیچ بازسازی/کپی ردیفی در کار نیست، بنابراین
--   الزامِ «تخمین زمان روی دادهٔ درشت + رفتار restore» (قاعدهٔ ۵ RULES.md،
--   مختص REBUILD/REPAIR) موضوعیت ندارد.
--
--   چرا در CRITICAL_TABLES ثبت نمی‌شود (چک‌لیست §4.5 MIGRATION_POLICY.md):
--   معیار ثبت، جدولی است که غیبتش یعنی مجوزدهی یا حسابرسیِ بی‌صدا روی جدولِ
--   غایب اجرا شود (role_permissions و دفترچه‌های audit). نسخه‌ها دادهٔ بالینیِ
--   عادی‌اند — مثل encounters و lab_results که هم ثبت نشده‌اند؛ غیبت جدول
--   خطای صریح SQL می‌دهد، نه اجازهٔ بی‌صدا.
--
--   رفتار restore بکاپ قدیمی‌تر: طبق قاعدهٔ جدول‌های مشترک (بند ۳ سند
--   migration) بکاپِ پیش از 039 چنین جدولی ندارد، پس اصلاً هدفِ کپی نیست و
--   ردیف‌های live دست‌نخورده باقی می‌مانند — additive و امن؛ فقط کسی که
--   بکاپ قدیمی را برمی‌گرداند، ردیف‌های نسخهٔ جدیدترِ بعد از بکاپ را در
--   همین جدول می‌بیند (همان رفتار encounters/staff_ledger).
--
--   ستون‌های متنی اختیاری (dose/frequency/note) عمداً NOT NULL DEFAULT ''
--   هستند — قرارداد سراسری «غایب = ''» (الگوی 036/037)، نه NULL.
--   encounter_id در v1 از مسیر نوشتی پر نمی‌شود (بدنهٔ POST آن را نمی‌پذیرد)
--   — ستون آماده است و مسیر بعدی آن را پر می‌کند؛ الگوی «عمداً بدون
--   backfill» یعنی 038.

CREATE TABLE IF NOT EXISTS prescriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  encounter_id INTEGER REFERENCES encounters(id) ON DELETE SET NULL,
  drug_name TEXT NOT NULL,
  dose TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT '',
  duration_days INTEGER,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  prescribed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  started_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_patient ON prescriptions(patient_id, status);
