-- 049: ADDITIVE — «سند فاکتور رسمی» (M16 / E10.4): دو جدول —
--   invoices + invoice_lines. مکملِ transactions: تراکنش، جریانِ پول است؛
--   فاکتور، سندِ قابل‌چاپ برای بیمار/بیمه با شمارهٔ یکتا و خطوطِ ریز.
--
--   دکترینِ این migration:
--   * invoice_no یکتاست (UNIQUE) و توسط سرور تولید می‌شود: «INV-<سال‌شمسی>-
--     <دنباله>» — شماره‌گذاری ترتیبیِ داخلِ سال، داخلِ یک tx از MAX فعلی
--     می‌گیرد (تک‌مطب/تک‌پردازنده؛_sqlite نوشتن سریالی است).
--   * مبلغ‌ها INTEGER ریالی مثل بقیهٔ finance؛ total روی سرور از خطوط
--     محاسبه و ذخیره می‌شود (ستون‌های صریح، الگوی بقیهٔ جداول — نه JSON).
--   * status: draft → issued (قابل چاپ/نمایش در پرتال) → cancelled؛ لغوِ
--     سند، پولِ هیچ تراکنشی را تغییر نمی‌دهد — فاکتور سند است نه دفتر.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — دو جدول تازه + ایندکس روی همان جداول خالی؛
--     بدون دست‌زدن به داده/اسکیمای موجود (شمارهٔ 041 همچنان عمداً خالی).
--   * هزینه: ثابت — جداول خالی؛ بدون REBUILD/REPAIR.
--   * idempotency: هر دو CREATE با IF NOT EXISTS — اجرای دوباره بی‌اثر.
--   * CRITICAL_TABLES: ثبت نمی‌شوند — سند مالیِ سادهٔ مطب‌اند نه جدولِ
--     سیاستیِ امنیتی؛ رفتار restore همان append/merge عمومی جداول عادی.
--   * restore: نیمهٔ اول — بکاپِ پس از 049 جدول را point-in-time برمی‌گرداند؛
--     نیمهٔ دوم — بکاپِ پیش از 049 این جداول را ندارد و restore سطرِ زنده را
--     دست نمی‌زند (ماتریس عمومی backup، الگوی 046/047/048).
--   * round-trip تست قاعدهٔ ۸: test/invoices.test.js (الگوی sms/portal).

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT NOT NULL UNIQUE,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','cancelled')),
  total INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_inv_patient ON invoices(patient_id, issue_date);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invl_invoice ON invoice_lines(invoice_id);
