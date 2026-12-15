-- 045: ADDITIVE — «بستری و تحویل شیفت» (v1): دو جدول —
--   inpatient_admissions (پذیرش/بستری یک بیمار: علت، بخشِ تحتِ نظر، پزشک
--   پذیرنده، تاریخ پذیرش، وضعیت active/discharged + تاریخ و خلاصهٔ ترخیص)
--   و shift_handovers (یادداشت‌های تحویل شیفت هر بستری: شیفت
--   صبح/عصر/شب + یادداشت + نویسنده؛ فقط الحاق — هیچ مسیری UPDATE/DELETE
--   ندارد، دکترین دفترچهٔ حسابرسی مثل 030).
--
--   دامنهٔ v1 صادقانه: مطب عمومی/دندان‌پزشکی که «گاهی» بیمار را تحت نظر
--   یا برای مشاهدهٔ کوتاه نگه می‌دارد — نه بیمارستان‌سازی. واژگان «بخش»
--   آزاد است (ward TEXT؛ پیش‌فرض ''، مثل «تحت نظر»)؛ چرخش وضعیت یک‌طرفه
--   است: active → discharged با POST /:id/discharge (ایدمپوتنت-گارد 409)؛
--   «فعال‌سازی دوباره» عمداً نیست — سابقه خوانده می‌شود، بازنویسی نمی‌شود.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — دو جدول تازه + دو ایندکس، هیچ دست‌زدنی به
--     داده/اسکیمای موجود. شمارهٔ 041 عمداً خالی ماند (یادداشت 044) و
--     پر نمی‌شود؛ مرتب‌سازی الفبایی runner با این فاصله سالم است.
--   * هزینه: ثابت — جدول‌های خالی، ایندکس‌ها روی همین جدول‌های خالی.
--     هیچ بازسازی/کپی ردیفی در کار نیست، پس الزامِ «تخمین زمان روی دادهٔ
--     درشت» (قاعدهٔ ۵ RULES.md، مختص REBUILD/REPAIR) موضوعیت ندارد.
--   * idempotency: هر چهار CREATE با IF NOT EXISTS — اجرای دوبارهٔ فایل
--     (بدون ردیف ledger، الگوی تست 044) بی‌اثر است؛ در test/inpatient.test.js
--     پین شده.
--   * CRITICAL_TABLES: ثبت نمی‌شود (بند ۴.۵). معیار ثبت، جدولی است که
--     غیبتش یعنی مجوزدهی یا حسابرسیِ بی‌صدا روی جدولِ غایب اجرا شود.
--     بستری/تحویل‌شیفت دادهٔ بالینیِ عادی است — مثل encounters و
--     prescriptions و lab_results که ثبت نشده‌اند؛ غیبت جدول خطای صریح
--     SQL می‌دهد، نه اجازهٔ بی‌صدا. (shift_handovers با اینکه دفترچهٔ
--     حسابرسیِ خودِ ماژول است، جدولِ سیاستیِ سراسری نیست — همان طور که
--     activity_log از 031 به بعد زیر ساخت grant_audit_events می‌ماند، نه
--     برعکس.)
--   * رفتار restore بکاپ قدیمی‌تر (ماتریس بند ۳، ردیف ADDITIVE): جدول‌ها
--     در بکاپِ پیش از 045 نیستند، پس اصلاً هدفِ کپی نیستند — ردیف‌های
--     live دست‌نخورده می‌مانند (رفتار encounters/staff_ledger). backup.js
--     جدول‌ها را از sqlite_master می‌خواند؛ جدول جدید خودبه‌خود در export
--     بعدی می‌آید.
--
--   ستون‌های متنی اختیاری (ward، discharge_summary) عمداً NOT NULL DEFAULT
--   '' هستند — قرارداد سراسری «غایب = ''» (الگوی 036/037/039)، نه NULL.
--   admitted_at و discharged_at تاریخِ سادهٔ ISO ('YYYY-MM-DD')اند — تاریخ
--     دیوارِ مطب، هرگز جابه‌جا نمی‌شوند؛ مهرهای حسابرسی (created_at/
--     updated_at/created_at تحویل‌شیفت) datetime('now') یعنی UTC و از طریق
--     utcStamp برای نمایش به منطقهٔ محلی برمی‌گردند.
--
--   FKها:
--   * patient_id CASCADE — بستری بدون بیمارِش بی‌معناست (همان انتخاب 035
--     برای برنامه‌های چکاپ). حذفِ بیمارِ دارای بستری در عمل معمولاً پیشتر
--     توسط فندقِ fail-safe حذف بیمار (routes/patients: وجود ویزیت/شرح‌حال/
--     پیگیری → 409) متوقف می‌شود؛ بیماری که «فقط» بستری دارد با حذفش
--     سوابق بستری‌اش هم پاک می‌شود — محدودیتِ مستندِ v1، نه خطای خاموش.
--   * admission_id CASCADE روی تحویل‌ها — دفترچهٔ تحویل، پیوندِ سطرِ
--     بستری است، نه سند مستقل.
--   * admitting_doctor_id / author_id به users با SET NULL — پزشکِ
--     پذیرنده/نویسندهٔ تحویل یک «کاربر» بالینیِ سامانه است (الگوی
--     prescribed_by در 039 و created_by در 023)؛ حذف حساب کاربری، سابقهٔ
--     متنی را نگه می‌دارد و فقط نامِ پیوند را رها می‌کند.

CREATE TABLE IF NOT EXISTS inpatient_admissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  admitting_doctor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ward TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'discharged')),
  admitted_at TEXT NOT NULL,
  discharged_at TEXT,
  discharge_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inpatient_admissions_status ON inpatient_admissions(status, admitted_at);

CREATE TABLE IF NOT EXISTS shift_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admission_id INTEGER NOT NULL REFERENCES inpatient_admissions(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  shift TEXT NOT NULL CHECK (shift IN ('morning', 'evening', 'night')),
  note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_shift_handovers_admission ON shift_handovers(admission_id DESC);
