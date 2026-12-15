-- 046: ADDITIVE — «پیامک بیمار» (زیرساختِ خاموش): یک جدول — sms_outbox،
--   صفِ خروجی و دفترچهٔ حسابرسیِ هر تلاش برای پیامک به بیمار (شمارهٔ
--   گیرنده، کلید قالب، متن، وضعیت queued/sent/failed/skipped، نام
--   ارائه‌دهنده، کد خطا، زمان صف و زمان ارسال).
--
--   دستور مالک (۲۰۲۶-۱۱-۰۹): فقط لوله‌کشی — هیچ ارائه‌دهندهٔ واقعی وصل
--   نیست و هیچ قابلیتی روی آن ساخته نشده است. modules/sms/provider.js
--   امروز هیچ تماس شبکه‌ای ندارد و همیشه «skipped» برمی‌گرداند (تنها
--   مقدار پشتیبانی‌شدهٔ SMS_PROVIDER همان none است)؛ پس هر ردیفی که این
--   جدول بگیرد status='skipped' و provider='none' است — و چون امروز هیچ
--   کدِ قابلیتی queueSms را صدا نمی‌زند، جدول در عمل خالی می‌ماند.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — یک جدول تازه + یک ایندکس، هیچ دست‌زدنی به
--     داده/اسکیمای موجود. شمارهٔ 041 همچنان عمداً خالی است (یادداشت
--     044/045) و پر نمی‌شود؛ مرتب‌سازی الفبایی runner با این فاصله سالم است.
--   * هزینه: ثابت — جدول خالی و ایندکس روی همان جدول خالی. هیچ بازسازی/
--     کپی ردیفی در کار نیست، پس الزامِ «تخمین زمان روی دادهٔ درشت»
--     (قاعدهٔ ۵ RULES.md، مختص REBUILD/REPAIR) موضوعیت ندارد.
--   * idempotency: هر دو CREATE با IF NOT EXISTS — اجرای دوبارهٔ فایل
--     (بدون ردیف ledger، الگوی تست 044/045) بی‌اثر است؛ در test/sms.test.js
--     پین شده.
--   * CRITICAL_TABLES: ثبت نمی‌شود (بند ۴.۵). معیار ثبت، جدولی است که
--     غیبتش یعنی مجوزدهی یا حسابرسیِ بی‌صدا روی جدولِ غایب اجرا شود.
--     صف پیامک نه جدول مجوز است نه دفترچهٔ سیاستیِ سراسری — غیبت جدول در
--     queueSms خطای صریح SQL می‌دهد، نه اجازهٔ بی‌صدا (همان استدلالِ
--     shift_handovers در 045).
--   * رفتار restore بکاپ قدیمی‌تر (ماتریس بند ۳، ردیف ADDITIVE): بکاپ‌های
--     پیش از 046 این جدول را ندارند — یعنی هیچ ردیفی از آن‌ها نمی‌آید و
--     جدول اصلاً هدفِ کپی نیست؛ ردیف‌های live دست‌نخورده می‌مانند (رفتار
--     encounters/inpatient). بکاپ‌های پس از 046 جدول را خودبه‌خود دارند
--     (backup.js جدول‌ها را از sqlite_master می‌خواند) و آن را مثل هر جدول
--     عادی point-in-time برمی‌گردانند (DELETE live → INSERT بکاپ). هر دو
--     نیمه در test/sms.test.js پین شده‌اند (قاعدهٔ ۸ RULES.md).
--     sms_outbox عمداً عضو APPEND_ONLY در backupRestoreApply.js نیست: امروز
--     چیزی ارسال نمی‌شود که سابقه‌اش باید از restore جان به در ببرد.
--     یادداشت برای تغییرِ «اتصال ارائه‌دهنده»: وقتی پیامک واقعاً ارسال شود،
--     پیوستن این جدول به APPEND_ONLY (تا سابقهٔ پیامکِ واقعاً تحویل‌شده با
--     restore پاک نشود) تصمیم مالک در همان تغییر است، نه در این درز.
--
--   ستون‌ها:
--   * phone TEXT NOT NULL — شمارهٔ موبایلِ «لحظهٔ صف» (کپی، نه join زنده):
--     اگر شمارهٔ بیمار بعداً عوض شود، ردیف همان شماره‌ای را نگه می‌دارد که
--     واقعاً به کار رفت. queueSms آن را به شکل متعارف 09XXXXXXXXX نرمال و
--     اعتبارسنجی می‌کند (utils/validate.js validatePhone).
--   * template کلید منطقیِ کوتاه برای آینده (مثل 'appointment.reminder') و
--     error کد کوتاهِ طبقه‌بندی‌شدهٔ خطای ارائه‌دهنده (هرگز پاسخ خام) —
--     هر دو NOT NULL DEFAULT '': قرارداد سراسری «غایب = ''» (الگوی
--     036/037/039/045)، نه NULL.
--   * status با CHECK چهارمقداری و DEFAULT 'queued': queueSms ردیف را
--     «پیش از» پرسیدن از ارائه‌دهنده queued درج می‌کند (write-ahead — اگر
--     روزی وسط ارسالِ واقعی فرایند بیفتد، ردیفِ queued ردِ صادقانهٔ تلاش
--     است) و بلافاصله با پاسخ ارائه‌دهنده به skipped/sent/failed می‌برد.
--   * provider NOT NULL DEFAULT 'none' — ارائه‌دهنده‌ای که ردیف را پردازش
--     کرد؛ امروز همیشه 'none'.
--   * created_at مهر UTC با datetime('now') (نمایش از طریق utcStamp)؛
--     sent_at فقط وقتی status='sent' پر می‌شود، وگرنه NULL.
--
--   FK: patient_id به patients با ON DELETE SET NULL — پیامک می‌تواند بدون
--   بیمار هم صف شود (شمارهٔ مستقیم)؛ حذف بیمار، ردیفِ صف را به‌عنوان سابقهٔ
--   آنچه ارسال شد (یا نشد) نگه می‌دارد و فقط پیوند را رها می‌کند (الگوی
--   SET NULL ستون‌های کاربر در 039/045). FK در طول migrationها خاموش است و
--   فقط در زمان اجرا اعمال می‌شود (بند ۰).

CREATE TABLE IF NOT EXISTS sms_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  provider TEXT NOT NULL DEFAULT 'none',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sms_outbox_created ON sms_outbox(created_at DESC);
