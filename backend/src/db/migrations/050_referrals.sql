-- 050: ADDITIVE — «ارجاع و پیگیری بیرونی» (M16 / E10.2): یک جدول —
--   referrals. چیزی که به مراکز بیرونی می‌رود (آزمایش، تصویربرداری،
--   متخصص، سایر) و باید برگردد: کارِ ارسالی + وضعیت + یادداشت بازگشت.
--   مکملِ lab-followup است نه جایگزینش — آن ماژول جریانِ آزمایشِ خودِ مطب
--   را می‌چرخاند؛ این جدول دفترِ ارجاع‌های بیرونی است.
--
--   دکترین:
--   * سندِ بالینی است → گیت ماژول patients + scope رابطهٔ بیمار
--     (patientScope.js) روی همهٔ مسیرها؛ «ارجاع» فی مابین پزشک و بیمارِ
--     در-scope اتفاق می‌افتد، نه هر بیماری.
--   * ثبت بازگشت (sent → returned) قیدِ returned_note ندارد اما توصیهٔ
--     UI است؛ نتیجهٔ برگشتی سندِ رسمی نیست — مثل علائمِ پرتال، «مادهٔ
--     مرجع» است و در صورت نیاز باید از مسیر معتبر (lab-followup/فایل
--     پرونده) ثبتِ رسمی شود. تغییر وضعیت، اقدامِ آگاهانهٔ کارمند است.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — یک جدول + ایندکس، روی جدولِ خالی.
--   * هزینه: ثابت؛ بدون REBUILD/REPAIR.
--   * idempotency: CREATE با IF NOT EXISTS.
--   * CRITICAL_TABLES: ثبت نمی‌شود — دفتر کاریِ مطب، نه جدول سیاستی.
--   * restore: ماتریس عمومی (پس از 050 → point-in-time؛ پیش از 050 →
--     سطرهای زنده دست‌نخورده). round-trip: test/referrals.test.js.

CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('lab','imaging','specialist','other')),
  destination TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sent_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','returned','cancelled')),
  returned_note TEXT NOT NULL DEFAULT '',
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ref_patient ON referrals(patient_id, status);
