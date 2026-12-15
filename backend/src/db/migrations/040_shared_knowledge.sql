-- 040: ALTER — «کتابخانهٔ دانش مشترک مطب»: ستون scope روی knowledge_items
--   با دو مقدار 'personal' (پیش‌فرض — رفتار تا امروز: کتابخانهٔ شخصیِ
--   مالک) و 'clinic' (قابل‌خواندن برای همهٔ کاربرانِ احراز‌هویت‌شدهٔ
--   کتابخانه؛ ویرایش/نسخه/آرشیو فقط توسط سازنده یا نقش admin). محتوای
--   نسخه‌ها و ارجاع‌ها دست‌نخورده می‌مانند — scope فقط صفتِ پوششِ آیتم است.
--
--   هزینه: ثابت — ALTER ADD COLUMN در SQLite صرفاً metadata است و DEFAULT
--   ثابت هیچ ردیفی را بازنویسی نمی‌کند (بند «ALTER» سند MIGRATION_POLICY).
--   ایندکس additive است و روی همان جدول موجود ساخته می‌شود؛ نه بازسازی،
--   نه backfill — پس الزام عدد زمان (مخصوص REBUILD/REPAIR) موضوعیت ندارد.
--
--   رفتار restore بکاپ قدیمی‌تر (صادقانه، طبق قاعدهٔ «ستون‌های مشترک» بند ۳
--   سند migration): بکاپِ پیش از 040 ستون scope را ندارد، پس ردیف‌های
--   knowledge_items آن فقط ستون‌های مشترک را پر می‌کنند و ستون جدید با
--   DEFAULT یعنی 'personal' فرود می‌آید — یعنی حتی آیتم‌هایی که هنگام
--   گرفتن بکاپ clinic بودند، پس از restore دوباره «شخصی» دیده می‌شوند و
--   اشتراک مطب باید دوباره از رابط کاربری داده شود. restore اسکیما را
--   downgrade نمی‌کند و migration دوباره اجرا نمی‌شود؛ این نقص دادهٔ
--   معنایی است، نه نقص اسکیما.
--
--   idempotency: صادقانه — SQLite برای ADD COLUMN معادل IF NOT EXISTS ندارد
--   (بدهی ثبت‌شدهٔ ۰۳۳ در بند ۶ سند)؛ ایندکس IF NOT EXISTS دارد.

ALTER TABLE knowledge_items ADD COLUMN scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal','clinic'));

CREATE INDEX IF NOT EXISTS idx_knowledge_items_scope ON knowledge_items(scope, archived);
