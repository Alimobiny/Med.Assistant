-- 047: ADDITIVE — «پرتال بیمار» (M11): چهار جدول —
--   patient_access_codes (کدهای یک‌بار‌صدور دسترسی بیمار به پرتال؛ فقط هش
--   sha256 ذخیره می‌شود، متن کد تنها یک‌بار در پاسخِ صدور برمی‌گردد)،
--   patient_messages (گفتگوی دوطرفهٔ بیمار↔پرسنل)، appointment_requests
--   (درخواست نوبت از سمت بیمار: pending/accepted/declined) و patient_vitals
--   (اندازه‌گیری‌های علائم حیاتی که خودِ بیمار ثبت می‌کند).
--
--   سیاست M11 (دکترینِ این migration، در تست‌ها پین شده):
--   * بیمار در پرتال فقط نتایجِ «بازبینی‌شدهٔ» آزمایش/تصویرسازی را می‌بیند
--     (reviewed_at IS NOT NULL) — نتیجهٔ بازبینی‌نشده هرگز به پرتال نمی‌رسد؛
--     مرور بالینی پیش از انتشار، تصمیم پزشک است نه نرم‌افزار.
--   * علائم حیاتیِ بیمار در سمت پزشک «فقط نمایشی» است — هرگز خودکار به
--     record رسمی ویزیت (encounters.vitals) نوشته نمی‌شود؛ انتقال آن به
--     پروندهٔ رسمی، تصمیم و اقدامِ خودِ پزشک در همان مسیرهای معتبر است.
--
-- [چک‌لیست بند ۴ MIGRATION_POLICY.md]
--   * طبقه: ADDITIVE خالص — چهار جدول تازه + چهار ایندکس، هیچ دست‌زدنی به
--     داده/اسکیمای موجود. شمارهٔ 041 همچنان عمداً خالی است (یادداشت
--     044/045) و پر نمی‌شود؛ مرتب‌سازی الفبایی runner با این فاصله سالم است.
--   * هزینه: ثابت — جدول‌های خالی و ایندکس‌ها روی همین جدول‌های خالی. هیچ
--     بازسازی/کپی ردیفی در کار نیست، پس الزامِ «تخمین زمان روی دادهٔ درشت»
--     (قاعدهٔ ۵ RULES.md، مختص REBUILD/REPAIR) موضوعیت ندارد.
--   * idempotency: هر هشت CREATE با IF NOT EXISTS — اجرای دوبارهٔ فایل
--     (بدون ردیف ledger، الگوی تست 044/045/046) بی‌اثر است؛ در
--     test/portal.test.js پین شده.
--   * CRITICAL_TABLES: ثبت نمی‌شود (بند ۴.۵). معیار ثبت، جدولی است که
--     غیبتش یعنی مجوزدهی یا حسابرسیِ بی‌صدا روی جدولِ غایب اجرا شود
--     (role_permissions و دفترچه‌های audit سراسری). اینها جدول‌های روبروی
--     بیمارند، نه جدول‌های سیاستی — مثل encounters و prescriptions و
--     lab_results که ثبت نشده‌اند؛ غیبت هر جدول خطای صریح SQL می‌دهد، نه
--     اجازهٔ بی‌صدا. (احراز هویت بیمار از cookie امضاشدهٔ dc_pat می‌آید،
--     نه از این جدول‌ها؛ patient_access_codes فقط «کد یک‌بارمصرفِ صدور»
--     است — نبودنش یعنی هیچ بیماری وارد نمی‌شود، fail-closed ذاتی.)
--   * رفتار restore بکاپ قدیمی‌تر (ماتریس بند ۳، ردیف ADDITIVE): بکاپ‌های
--     پیش از 047 این جدول‌ها را ندارند — یعنی هیچ ردیفی از آن‌ها نمی‌آید و
--     جدول اصلاً هدفِ کپی نیست؛ ردیف‌های live دست‌نخورده می‌مانند (رفتار
--     encounters/inpatient/sms_outbox). بکاپ‌های پس از 047 جدول‌ها را
--     خودبه‌خود دارند (backup.js جدول‌ها را از sqlite_master می‌خواند) و
--     آن‌ها را مثل هر جدول عادی point-in-time برمی‌گردانند (DELETE live →
--     INSERT بکاپ). هر دو نیمه در test/portal.test.js پین شده‌اند (قاعدهٔ ۸
--     RULES.md). عضو APPEND_ONLY نیستند: گفتگو/درخواست/اندازه‌گیری دادهٔ
--     وضعیتِ روزند، نه دفترچهٔ حسابرسی.
--
--   ستون‌ها:
--   * code_hash — sha256 هگزِ کدِ ۸رقمی؛ متن کد هرگز ذخیره نمی‌شود و هیچ
--     مسیری کدِ موجود را دوباره برنمی‌گرداند (صدور = پاسخ یک‌بار).
--   * phone در patient_access_codes شمارهٔ «لحظهٔ صدور» است (کپی، نه join
--     زنده — الگوی sms_outbox): اگر شمارهٔ بیمار بعداً عوض شود، ورود با
--     همان شماره‌ای کار می‌کند که کد برایش صادر شد. نرمال‌شده به 09XXXXXXXXX.
--   * expires_at/revoked_at/last_login_at — مهر UTC با datetime('now')؛
--     ورود همیشه «revoked_at IS NULL AND expires_at > datetime('now')» را
--     چک می‌کند، پس ابطال فوری است.
--   * ستون‌های متنی اختیاری (preferred_time، noteها) عمداً NOT NULL DEFAULT
--     '' هستند — قرارداد سراسری «غایب = ''» (الگوی 036/037/039/045).
--   * preferred_date/measured_at تاریخ سادهٔ ISO ('YYYY-MM-DD') — تاریخِ
--     دیوارِ مطب/بیمار، هرگز جابه‌یا نمی‌شوند؛ created_at و مهرهای حسابرسی
--     datetime('now') یعنی UTC و از طریق utcStamp برای نمایش برمی‌گردند.
--   * ستون‌های عددی patient_vitals همه nullable — «نداده = NULL»، نه صفر
--     (صفرِ خطرناک روی محور نمودار است).
--
--   FKها:
--   * patient_id همهٔ جدول‌ها به patients با CASCADE — ردیف‌های پرتال بدون
--     بیمارِشان بی‌معناند (الگوی prescriptions در 039). حذف بیمارِ دارای
--     دادهٔ بالینی در عمل پیشتر توسط فندقِ fail-safe حذف بیمار متوقف می‌شود.
--   * issued_by / staff_user_id / handled_by به users با SET NULL — کاربرِ
--     صادرکننده/پاسخ‌دهنده/تعیین‌تکلیف‌کننده سابقهٔ متنی را نگه می‌دارد و
--     حذف حساب کاربری فقط پیوند را رها می‌کند (الگوی prescribed_by در 039).
--   * appointment_id به appointments با SET NULL — حذف نوبت، درخواستِ
--     تعیین‌تکلیف‌شده را نمی‌کشد؛ تاریخچهٔ تصمیم می‌ماند.

CREATE TABLE IF NOT EXISTS patient_access_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  issued_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pac_patient ON patient_access_codes(patient_id);

CREATE TABLE IF NOT EXISTS patient_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('patient', 'staff')),
  staff_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_by_staff_at TEXT,
  read_by_patient_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_pm_patient ON patient_messages(patient_id, created_at);

CREATE TABLE IF NOT EXISTS appointment_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  preferred_date TEXT NOT NULL,
  preferred_time TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  handled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ar_patient ON appointment_requests(patient_id);

CREATE TABLE IF NOT EXISTS patient_vitals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  measured_at TEXT NOT NULL,
  bpSys INTEGER,
  bpDia INTEGER,
  hr INTEGER,
  weight REAL,
  glucose REAL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pv_patient ON patient_vitals(patient_id, measured_at);
