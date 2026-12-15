# سیاست Migration — Med.App

پذیرفته‌شده ۲۰۲۶-۱۱-۰۳ (اجرای بند ۵ قواعد معماری). طبقه‌بندی کامل 001-038، ماتریس تعامل با restore و چک‌لیست نگارش در ۲۰۲۶-۱۱-۰۴ به همین سند افزوده شد (بک‌لاگ RULES.md #9). همهٔ ادعاها از خود فایل‌های `backend/src/db/migrations/`، `src/db/index.js` و `src/routes/backupRestoreApply.js`/`backupPipeline.js` جمع شده‌اند؛ در این سند هیچ وعدهٔ پیاده‌نشده‌ای به‌عنوان واقعیت نوشته نشده و هر جا چیزي نیست، صریحاً «هست/نیست» گفته شده است.

## ۰. واقعیت‌های runner — مبنای همهٔ بندها

از `runMigrations` در `src/db/index.js`:

- اجرا فقط در import-time و قبل از سرو شدن اولین درخواست؛ هیچ مسیر دیگری migration را اجرا نمی‌کند.
- **هر فایل در یک تراکنش مستقل**: `BEGIN` → اجرای کل فایل → درج ردیف `_migrations` → `COMMIT`؛ خطا = `ROLLBACK` کل فایل شامل ردیف ledger. پس نویسندهٔ migration می‌تواند فرض کند: (الف) فایل او **تنها و اتمیک** اجرا می‌شود، (پ) پس از شکست، هیچ نیم‌کار باقی نمی‌ماند. داخل فایل هرگز `BEGIN`/`COMMIT`/`PRAGMA` دستی ننویسید (تودرتویی تراکنش خطا می‌دهد).
- **FK در طول migrations خاموش است** (`PRAGMA foreign_keys = ON` فقط بعد از `runMigrations` برقرار می‌شود) — عمداً، برای امن‌بودن rebuildها (کامنت `src/db/index.js` و بخش ۲ `033`).
- ترتیب اجرا = مرتب‌سازی الفبایی نام فایل‌ها (`sort()`)؛ پس نظم سه‌رقمی صفر-پیشوند الزامی است.
- **forward-only**: هیچ down-migration‌ای در هیچ‌جای کد وجود ندارد. داستان rollback واقعی: «بکاپِ گرفته‌شده قبل از migration را restore کن». (شکست وسط راه نیازی به rollback ندارد؛ تراکنش خودش برمی‌گردد.)
- بوتِ بعد از migrations، به‌ترتیب: `assertClinicalGrantPolicy()` (کف 029 — فقط درج ردیف غایب، هرگز تغییر ردیف موجود)، `assertAssistantGrantPolicy()` (کف 032، همان قرارداد — از ۲۰۲۶-۱۱-۰۵)، `assertClinicProfileFloor()` (کف ترمیمِ 052 — بازبرچسبِ شرطی نقش‌های دندانی؛ اول می‌خواند، پس بوتِ عادی هیچ write‌ای ندارد — از ۲۰۲۶-۱۲-۱۵)، `verifyBootIntegrity()` (fail-closed با خطای فارسی اگر ledger مدعی 029-032 باشد ولی جدول/ستونِ ثبت‌شده در `CRITICAL_TABLES` غایب باشد)، و هشدار grantهای بالینی غیرمنتظره (فقط `console.warn`، ادامه می‌دهد — hard-gate تصمیم مالک است، کامنت S05 در `src/db/index.js`).

## ۱. طبقه‌بندی migration های 001-038

کلاس‌های پایه:

| کلاس | تعریف | هزینهٔ مورد انتظار |
|---|---|---|
| **ADDITIVE** | جدول/ایندکس جدید بدون دست‌زدن به دادهٔ موجود | جدول: ثابت. ایندکس: متناسب با اندازهٔ جدول (اسکن کل برای ساخت) |
| **ALTER** | `ALTER TABLE ADD COLUMN` روی جدول موجود | ثابت — در SQLite صرفاً تغییر metadata است، حتی با DEFAULT ثابت |
| **REBUILD** | بازسازی جدول (تغییر CHECK/نوع/حذف ستون) با کپی ردیف‌ها | متناسب با تعداد × عرض ردیف‌ها — کلاس گرانی که بند ۵ RULES.md حکم می‌کند |
| **REPAIR/BACKFILL** | بازنویسی/درج روی ردیف‌های موجود | متناسب با ردیف‌های اسکن/بازنویسی‌شده (هشدار: `034` در بدترین حالت O(n²) — subquery همبسته روی patients قبل از وجود ایندکس code) |
| **SEED سیاستی** | درج ردیف‌های سیاست/مجوز به‌صورت idempotent | متناسب با تعداد نقش‌ها (ناچیز) |
| **ترکیبی** | بیش از یک کلاسِ بالا در یک فایل | جمع مؤلفه‌ها؛ الزامات هر مؤلفه جداگانه واجب است |

هر ترکیبی با سنگین‌ترین مؤلفه‌اش حساب می‌شود. شمارش نهایی: **ADDITIVE خالص ۱۲، ALTER خالص ۱۱، REBUILD خالص ۱، SEED خالص ۱، ترکیبی ۱۳** (مجموع ۳۸). REBUILD در ۳ فایل ظاهر می‌شود (008، 010، 033)؛ REPAIR فقط در 034؛ BACKFILL در 014، 019، 020 و 034.

| فایل | طبقه | چه می‌کند (یک خط) |
|---|---|---|
| `001_init.sql` | ADDITIVE | اسکیمای اولیه: ۲۰ جدول پایه + ۵ ایندکس، همه با IF NOT EXISTS |
| `002_user_profile.sql` | ALTER | `users.avatar_path` |
| `003_finance.sql` | ترکیبی ALTER+ADDITIVE | ستون‌های تخفیف/پوشش بیمه روی treatment_plans + ارجاع تراکنش به طرح + دو جدول treatment_materials و insurance_claims |
| `004_inventory.sql` | ALTER | `inventory_items.supplier` |
| `005_services_active.sql` | ALTER | `services.active` (DEFAULT 1) |
| `006_permissions_and_staff_login.sql` | ترکیبی ADDITIVE+ALTER | جدول role_permissions + `staff.user_id` |
| `007_insurer_coverage.sql` | ALTER | `insurers.coverage_percent` (DEFAULT 70) |
| `008_granular_permissions.sql` | REBUILD | بازسازی role_permissions برای عریض‌کردن CHECK سطح دسترسی به none/view/edit/full؛ کپی verbatim ردیف‌ها |
| `009_insurance_expansion.sql` | ALTER | ۶ ستون روی insurers/patients (نوع بیمه، سقف سالانه، شماره/انقضای بیمه‌نامه، فعال) |
| `010_roles_and_staff_details.sql` | ترکیبی ADDITIVE+SEED+REBUILD+ALTER | ثبت‌الجوی roles (با seed هشت نقش) + بازسازی users برای حذف CHECK نقش + ۶ ستون staff |
| `011_auth_tokens.sql` | ترکیبی ALTER+ADDITIVE | `users.token_version` + جدول refresh_tokens (فقط هش SHA-256) |
| `012_temp_password.sql` | ALTER | `users.temp_password` (متنی؛ در 020 حذف شد) |
| `013_patient_file_uploads.sql` | ALTER | `patient_files.file_path/mime` — آپلود واقعی فایل |
| `014_doctor_attribution.sql` | ترکیبی ALTER+BACKFILL | `staff.is_doctor` + backfill از روی role («%پزشک%») + doctor_id روی treatment_plans/appointments |
| `015_patient_insurance_ceiling.sql` | ALTER | `patients.insurance_ceiling` (NULL = پیش‌فرض بیمه‌گر) |
| `016_transaction_doctor.sql` | ALTER | `transactions.doctor_id` |
| `017_performance_indexes.sql` | ADDITIVE (ایندکس) | ~۲۵ ایندکس روی FKها و ستون‌های داغ + `ANALYZE` (ساخت sqlite_stat1) |
| `018_staff_messages.sql` | ADDITIVE | جدول staff_messages + ۳ ایندکس |
| `019_staff_ledger.sql` | ترکیبی ADDITIVE+BACKFILL | جدول staff_ledger + تبدیل `leave_days`های موجود به ردیف مرخصی با یادداشت «انتقال از مرخصی ثبت‌شدهٔ قبلی» |
| `020_temp_password_hardening.sql` | ترکیبی ALTER+BACKFILL+ALTER(drop) | SEC-002: `must_change_password` + انقضای ۷۲ساعته برای ردیف‌های legacy، سپس `DROP COLUMN temp_password` (نیازمند SQLite ≥ 3.35 — در کامنت تأیید شده) |
| `021_personal_workspace.sql` | ADDITIVE | personal_tasks / personal_templates / personal_template_versions (بدون PHI) |
| `022_knowledge_library.sql` | ADDITIVE | ۴ جدول کتابخانهٔ دانش شخصی با نسخه‌های تغییرناپذیر |
| `023_encounters.sql` | ADDITIVE | جدول encounters با ON DELETE RESTRICT — آغاز دکترین fail-safe حذف بیمار |
| `024_medical_history.sql` | ADDITIVE | patient_medical_history (JSON نسخه‌دارِ شرح حال پایه، RESTRICT) |
| `025_lab_followup.sql` | ADDITIVE | service_requests / lab_results / follow_up_tasks + دکترین §2D (is_abnormal فقط دستی) |
| `026_visit_workflow.sql` | ALTER | `encounters.exam_findings` + `follow_up_tasks.encounter_id` |
| `027_workstation.sql` | ترکیبی ALTER+ADDITIVE | ۱۰ ستون با DEFAULT روی patients/follow_up_tasks (اجراء/بازبینی/تکرار) + جدول patient_watchlist؛ کامنت صریحاً «Additive only» |
| `028_notifier.sql` | ADDITIVE | دفترچهٔ notification_events (UNIQUE پنج‌ستونه = گارد تکرار) + user_notification_settings |
| `029_clinical_authorization.sql` | SEED سیاستی | درج ردیف `clinical` برای نقش‌های موجود: doctor→edit، بقیه (شامل admin)→none؛ fail-closed و idempotent با ON CONFLICT DO NOTHING |
| `030_clinical_audit_events.sql` | ADDITIVE | دفترچهٔ audit سه مسیر استثنایی بستن درخواست / break-glass |
| `031_grant_audit_events.sql` | ADDITIVE | دفترچهٔ ساختاریافتهٔ تغییرات مجوز/نقش (جایگزین متن آزاد activity_log) |
| `032_assistant.sql` | ترکیبی SEED+ADDITIVE | درج ردیف `assistant` با الگوی دقیق 029 + دفترچهٔ assistant_log (بدون PHI/راز) |
| `033_lab_numeric.sql` | ترکیبی ALTER+REBUILD | بخش ۱: ۴ ستون فرادادهٔ عددی lab_results (NULL/'' اختیاری)؛ بخش ۲: بازسازی assistant_log برای kind چهارم `lab_review` — الگوی مستندِ مورد نظر بند ۵ |
| `034_patients_code_unique.sql` | ترکیبی REPAIR+ADDITIVE | ترمیم codeهای تکراری (کمترین id نگه می‌دارد، بعدی‌ها -2/-3 به ترتیب id) سپس ایندکس UNIQUE؛ repair قبل از constraint |
| `035_followup_plans.sql` | ترکیبی ADDITIVE+ALTER | جدول followup_plans + ستون `follow_up_tasks.plan_id` |
| `036_encounter_vitals.sql` | ALTER | `encounters.vitals` (JSON اعتبارسنجی‌شده در route، DEFAULT '' — «غایب یعنی ''، هرگز NULL») |
| `037_problem_list.sql` | ADDITIVE | patient_problems + encounter_problems (پیوند سیر بیماری) |
| `038_analyte_key.sql` | ترکیبی ALTER+ADDITIVE | `service_requests.analyte_key` (DEFAULT ''، **عمداً بدون backfill** — کامنت صریح دارد) + ایندکس پوششی |

### افزودن‌های پس از ۰۳۸ — فقط فایل‌های دارای مؤلفه‌ای که با restore تعامل دارد

۰۳۹ تا ۰۵۱ هر یک در سرصفحهٔ خود طبقه‌اش را اعلام کرده‌اند و اینجا تکرار نمی‌شوند: ۰۳۹، ۰۴۲ و ۰۴۵ تا ۰۵۱ ADDITIVE؛ ۰۴۰ ALTER؛ ۰۴۳ و ۰۴۴ REBUILD روی `assistant_log` (رفتار restore: همان ردیف REBUILD ماتریس بند ۳). شمارهٔ ۰۴۱ عمداً رزرو است و فایل ندارد. جدول زیر فقط فایل‌هایی را می‌آورد که REPAIR/BACKFILL یا SEED دارند و پس از restore بکاپ قدیمی‌تر به توجه نیاز دارند:

| فایل | طبقه | چه می‌کند (یک خط) | تعامل restore |
|---|---|---|---|
| `052_clinic_profile.sql` | ترکیبی ADDITIVE+REPAIR | جدول `clinic_settings` (name/value) + seed «specialty='general'»؛ سپس بازبرچسبِ شرطی دو نقش دندانی (`hygienist` «بهداشتکار»→«پرستار»، `assistant` «دستیار دندانپزشک»→«دستیار مطب») — فقط وقتی برچسب هنوز پیش‌فرضِ دست‌نخوردهٔ دندانی باشد | seed با `INSERT OR IGNORE` → انتخاب مطب هرگز بازنویسی نمی‌شود؛ جدول در بکاپ pre-052 نیست → ردیف live می‌ماند؛ ترمیم پس از restore بکاپ pre-052 دوباره اجرا نمی‌شود و برچسب‌های دندانی برمی‌گردند → **کفِ بوت `assertClinicProfileFloor`** در `src/db/index.js` همان شرط را idempotent تکرار می‌کند (الگوی `assertAssistantGrantPolicy`، بند ۵). round-trip و re-run idempotent: `test/clinic-profile.test.js` |

## ۲. تعهدات هر کلاس

### ADDITIVE
- **هزینه**: جدول جدید ثابت؛ ایندکس جدید متناسب با جدول (017 با ANALYZE هم‌زمان است).
- **کامنت الزامی**: یک خط «این فایل چه می‌کند» + دکترین خاص جدول در صورت وجود (نمونهٔ خوب: 023 RESTRICT، 028 «ledger نه workflow»).
- **rollback**: down-migration وجود ندارد؛ فقط restore بکاپ قبل از فایل.
- **idempotency**: همهٔ CREATE TABLE/INDEX این پروژه عادت دارند `IF NOT EXISTS` بگذارند (001 تا 038 همه رعایت کرده‌اند) — برای 039+ هم واجب است؛ ارزان است و «اجرای دوبارهٔ تصادفی» را بی‌خطر می‌کند.

### ALTER (`ADD COLUMN`)
- **هزینه**: ثابت (تغییر metadata؛ مقادیر DEFAULT ثابت در SQLite بازنویسی ردیف نمی‌کنند). محدودیت SQLite: DEFAULT غیرثابت (مثل `datetime('now')`) در ADD COLUMN مجاز نیست — هیچ فایلی تاکنون نیاز نداشته.
- **کامنت الزامی**: معنای ستون + مقدارِ ردیف‌های قدیمی (نمونه‌های الگو: 036 «absent = ''»، 033 بخش ۱ «NULL/'' defaults»، 015 «NULL = پیش‌فرض بیمه‌گر»).
- **rollback**: فقط restore بکاپ؛ `DROP COLUMN` هم ممکن است (020، SQLite ≥ 3.35) اما سیاست عمومی نیست.
- **idempotency**: صادقانه — SQLite معادل `IF NOT EXISTS` برای ADD COLUMN ندارد؛ گارد ممکن نیست و نیست (بدهی ثبت‌شدهٔ 033 در بند ۶).

### REBUILD — کلاسِ تحت حکم بند ۵ RULES.md
- **هزینه**: متناسب با تعداد × عرض ردیف‌ها. در کل تاریخ پروژه فقط ۳ فایل: 008 (role_permissions، کوچک)، 010 بخش ۲ (users)، 033 بخش ۲ (assistant_log).
- **کامنت الزامی (بند ۵)**: (۱) تخمین زمان روی دادهٔ درشت، (۲) رفتار restore بکاپ‌های قدیمی‌تر، (۳) برای ترمیم‌دارها: repair قبل از constraint (الگوی 034). **وضعیت صادقانه**: هیچ‌یک از سه rebuild موجود عدد تخمینی ندارد — 008 و 010 قبل از وضع قاعده‌اند و 033 (هم‌عصر قاعده) ایمنی تراکنش و رفتار append-only/restore را کامل مستند کرده ولی عدد زمانی نمی‌دهد. برای 039+ عدد الزامی است و مبنای تجربی آن `docs/db/soak-migration-report.md` است (بند ۷).
- **روش استاندارد** (مستند در 033 بخش ۲): جدول جدید با اسکیمای هدف → `INSERT INTO new SELECT * FROM old ORDER BY id` (ترتیب و ستون‌ها عیناً هم‌راستا) → DROP قدیمی → RENAME → بازسازی ایندکس‌ها عین قبل. امن است چون runner هر فایل را در یک تراکنش با FK خاموش اجرا می‌کند.
- **دکترین append-only**: rebuild دفترچه‌های audit فقط schema-only مجاز است — ردیف‌ها verbatim و بی‌ویرایش کپی می‌شوند (033 صریحاً: «ids, timestamps و هر فیلد ثبت‌شده دست‌نخورده»).
- **rollback**: فقط restore بکاپ قبل از فایل (اتمیک بودن تراکنش، شکستِ وسط راه را بی‌نیاز از rollback می‌کند).

### REPAIR/BACKFILL
- **هزینه**: متناسب با ردیف‌های بازنویسی‌شده؛ 034 در بدترین حالت O(n²) (subquery همبسته) — برای جدول‌های بزرگ باید در کامنت ذکر شود.
- **کامنت الزامی**: نگاشت ترمیم (چه چیزی به چه چیزی و چرا) + مکانیزم idempotency. الگو: 034 (جدول موقتِ نگاشت که خروجی خودش را نمی‌خواند + `IF NOT EXISTS` روی ایندکس)؛ 019 (شرط `leave_days > 0` و پیام انتقال در note).
- **قاعدهٔ ترتیب**: repair قبل از constraint — اول ترمیم داده، بعد UNIQUE/CHECK (034؛ همین عبارت در بند ۵ RULES.md).
- **rollback**: فقط restore بکاپ.

### SEED سیاستی
- **هزینه**: ناچیز (تعداد نقش‌ها).
- **کامنت الزامی**: ماتریس درج (چه نقشی چه دسترسی) + رفتار نصب تازه (role_permissions خالی است هنگام migrations چون seed.js بعد از import اجرا می‌شود) + fail-closed بودن (029: «اگر doctor غایب باشد هیچ‌کس مجاز نمی‌شود، بدون crash»).
- **idempotency**: واجب — `ON CONFLICT DO NOTHING`؛ اجرای دوباره هرگز grantِ زمان-اجرا را بازنویسی نکند (029/032 هر دو صریحاً قول داده‌اند).
- **rollback**: فقط restore بکاپ؛ برای ردیف سیاستی، معادل عملی rollbackِ «ردیف غایب» همان fail-closed = 'none' است.

## ۳. ماتریس تعامل با restore بکاپ قدیمی‌تر

قواعد restore از `src/routes/backupRestoreApply.js` و `backupPipeline.js` (برای v1 و v2 یکسان):

1. فقط جدول‌هایی که در هر دو طرف (بکاپ و schema زنده) هستند، و فقط **ستون‌های مشترک**.
2. `_migrations` **هرگز** عبور نمی‌کند (نه در export نه در restore — `EXCLUDED_TABLES`) → schema و وضعیت migrationِ instanceِ در حال اجرا می‌ماند؛ restore اسکیما را downgrade نمی‌کند و migrationها **دوباره اجرا نمی‌شوند**. (اجرای دوبارهٔ migration فقط در سناریوی «جایگزینی دستی فایل دیتابیس با فایلِ بکاپ» رخ می‌دهد که ledger آن قدیمی است — آن هم خودکار در بوت بعدی.)
3. جدول‌های عادی: DELETE کامل ردیف‌های live سپس INSERT ردیف‌های بکاپ (restore هم‌فایل idempotent است).
4. **استثنای role_permissions**: ردیف‌های `clinical`/`clinical_override` متعلق به instance در حال اجرااند — هرگز حذف نمی‌شوند و نسخهٔ بکاپشان دور ریخته و شمارش می‌شود (`clinicalGrantRowsDiscarded`).
5. **استثنای append-only** (`clinical_audit_events`, `activity_log`, `grant_audit_events`, `assistant_log`): ردیف live حذف نمی‌شود؛ ردیف‌های بکاپ با `INSERT OR IGNORE` بر اساس id ادغام می‌شوند و برخورد idها گزارش می‌شود — restore نمی‌تواند audit را پاک کند.

نتیجه برای هر طبقه هنگام restore بکاپِ قدیمی‌تر از migration N:

| طبقه | چه برمی‌گردد / چه می‌ماند |
|---|---|
| ADDITIVE (جدول جدید) | جدول در بکاپ نیست → اصلاً هدفِ کپی نیست → **ردیف‌های live دست‌نخورده باقی می‌مانند** (مثل encounters، staff_ledger، notification_events پس از restore بکاپ قدیمی). دادهٔ جدیدتر از بکاپ در جدول‌های جدید ماندگار است. |
| ADDITIVE (ایندکس) | آبجکت schema است؛ restore فقط داده کپی می‌کند → بدون تغییر. |
| ALTER (ستون جدید) | ردیف‌های بکاپ فقط ستون‌های مشترک را می‌پرند؛ ستون جدید مقدار DEFAULT/NULL می‌گیرد — طراحی عمدی: 033 بخش ۱ «همهٔ چهار ستون اختیاری (NULL/'' defaults) تا نتایج متنی بدون تغییر payload کار کنند»؛ 036 «absent = ''، ردیف‌های legacy بی‌نیاز از backfill»؛ 038 «عمداً بدون backfill؛ مسیر نوشتی از این پس پر می‌کند». نگاشت ردیف‌های legacy در 038 در زمان خواندن انجام می‌شود (analyte_key='' → کلید عنوان، کامیت 26daaf0). |
| ALTER (ستون حذف‌شده) | **ستون DROP شده فیزیکی نمی‌تواند برگردد** — فقط ستون‌های مشترک عبور می‌کنند؛ بکاپ pre-020 حاوی `temp_password` بازگردانی می‌شود ولی آن ستون در copy شرکت نمی‌کند (نتیجهٔ امنیتیِ قاعدهٔ ستون مشترک، نه redaction جداگانه). |
| REBUILD | schema زنده (جدول بازسازی‌شده) می‌ماند؛ ردیف‌های قدیمیِ بکاپ در ستون‌های مشترک جای می‌گیرند. مثال‌ها: بکاپ pre-033 → ردیف‌های assistant_log (اسکیمای 032، ستون‌ها یکسان) append-only با id ادغام می‌شوند و همهٔ kindهای قدیمی در CHECK جدید معتبرند؛ بکاپ pre-010 → ردیف‌های users در جدول بازسازی‌شده (بدون CHECK نقش — محدودتر به آزادتر، ردیف قدیمی همیشه معتبر). |
| REPAIR/BACKFILL | ترمیم **دوباره اجرا نمی‌شود** (ledger حفظ می‌شود) → بکاپ قدیمی همان دادهٔ pre-repair را برمی‌گرداند. برای 034 یعنی: بکاپ pre-034 حاوی code تکراری → INSERT روی `idx_patients_code` (UNIQUE) می‌شکند → **کل restore اتمیک rollback می‌شود**؛ طبق دکترین خود 034 «هرگز بی‌صدا ادامه نمی‌یابد». |
| SEED سیاستی | ردیف‌های `clinical`/`clinical_override` با قاعدهٔ ۴ بالا از restore تهدید نمی‌شوند و حتی در سواپ دستی، کف بوت (`assertClinicalGrantPolicy`) ردیف غایبِ clinical را در اولین بوت بازمی‌نشاند. **SEED ماژول‌های دیگر هم از ۲۰۲۶-۱۱-۰۵ همین‌طورند**: کف بوت دوم (`assertAssistantGrantPolicy`) seed دقیق 032 را در هر بوت idempotent بازمی‌نشاند — restore بکاپ pre-032 تمام ردیف‌های assistant را می‌اندازد (گپ واقعی، در تست `backup-restore-policy.test.js` پین شده) اما بوت بعدی doctor→edit را برمی‌گرداند و admin را fail-closed به none می‌گذارد؛ grant زمان-اجرا هرگز بازنویسی/احیا نمی‌شود. |

## ۴. چک‌لیست نگارش migration 039+

1. **نام‌گذاری**: `NNN_snake_case.sql`، سه‌رقمی صفر-پیشوند، ترتیبی؛ هرگز شمارهٔ مصرف‌شده بازچرخانی نشود (حتی اگر فایل حذف شده باشد) — ترتیب اجرا مرتب‌سازی الفبایی است.
2. **تراکنش**: فایل در یک تراکنشِ تنها اجرا می‌شود (runner تضمین می‌کند)؛ داخل فایل BEGIN/COMMIT/PRAGMA ممنوع. FK خاموش است — بازسازی جدول روی FKها حساب باز نکنید؛ cascadeها فقط در زمان اجرا فعال‌اند.
3. **اعلام طبقه در کامنت اول** + الزامات همان طبقه از بند ۲. قالب پیشنهادی:

   ```sql
   -- 0NN: <طبقه> — <چه می‌کند، یک خط>
   -- [فقط REBUILD] تخمین زمان روی <table> با ~<N> ردیف: <عدد/بازه>.
   --   رفتار restore بکاپ قدیمی‌تر: <ستون‌های جدید DEFAULT/NULL؛ ستون حذف‌شده برنمی‌گردد؛ ...>
   -- [فقط REPAIR] نگاشت ترمیم: <X → Y و چرا>؛ idempotent با <مکانیزم؛ الگوی 034>
   -- [فقط SEED] ماتریس درج + رفتار install تازه + fail-closed
   ```
4. **ترجیح ADDITIVE بر REBUILD**: اگر با جدول جدید یا ستون جدیدِ DEFAULTدار شدنی است، rebuild ممنوعِ خُرد است. پیشینهٔ صریح: CHECKها تنها دلیل rebuild بوده‌اند (008، 033)؛ دادهٔ ساخت‌یافتهٔ قابل‌توسعه در TEXT/JSON بدون تغییر schema (022 `content`، 024 `schema_version`) الگوی گریز از migration است.
5. **جدول سیاستی جدید؟** معیار ثبت در `CRITICAL_TABLES` در `src/db/index.js`: جدولی که غیبتش یعنی **authorization یا audit بی‌صدا روی جدولِ غایب اجرا شود** — فعلاً چهار جدول ثبت‌اند: role_permissions (029، به‌همراه آزمون ستونی module/access)، clinical_audit_events (030)، grant_audit_events (031)، assistant_log (032). جدول‌های بالینی عادی (encounters، lab_results، …) ثبت **نشده‌اند** — معیار سطح دسترسی/حسابرسی است، نه اهمیت بالینی. اگر migration 039+ چنین جدولی می‌سازد، ثبت در همان PR واجب است؛ در غیر این صورت bootِ fail-closed آن را نمی‌پوشاند.
6. **تست**: هر تغییر backup/migration باید round-trip test داشته باشد (قاعدهٔ ۸ RULES.md، الگوی W02 در backup-worker.test.js)؛ برای REBUILD/REPAIR یک تست مشخص در همان PR (الگوی پذیرفته‌شدهٔ قبلی).
7. **آزمودن روی کپی واقعی دیتابیس** (`cp dentclinic.db …` + `DB_PATH`)، نه فقط DB خالی — قاعدهٔ پذیرفته‌شدهٔ قبلی همین سند.
8. **هرگز SQL دستی روی دیتابیس واقعی** بدون کپی پشتیبان؛ اجرای migration فقط از مسیر runner.
9. **سنجهٔ زمان**: برای REBUILD/REPAIR روی جدول‌های رشدکننده، نتیجه در `docs/db/soak-migration-report.md` ثبت یا به‌روز شود.

## ۵. SOP پس از restore بکاپ قدیمی (پذیرفته‌شده از S03)

بکاپِ قدیمی‌تر از آخرین migration سیاستی ردیف‌های مجوز مربوط به آن را برنمی‌گرداند. برای `clinical`/`clinical_override` و از ۲۰۲۶-۱۱-۰۵ برای `assistant` (032) این خودکار حل است (استثنای restore برای clinical + کف‌های بوت `assertClinicalGrantPolicy`/`assertAssistantGrantPolicy`)؛ تنها اثر باقی‌مانده: grantهای زمان-اجرا (مثل دسترسی assistant ادمین که مالک با ledger داده) پس از چنین restoreای از می‌افتند و باید از رابط مجوز دوباره داده شوند — عمداً fail-closed، نه resurrection. برای هر SEED سیاستی آیندهٔ خارج از این پوشش، پس از restore بکاپ قدیمی‌تر، migrationهای سیاستی با شمارهٔ ≥ نسخهٔ بکاپ باید دوباره روی **کپی** اعمال شوند (SOP دستی، تا زمانی که کف بوتش نوشته شود — الگو: `assertAssistantGrantPolicy`).

وضعیت صادقانهٔ «یادآوری در گزارش restore»: پاسخ v2 یک بلاک `policy` دارد ولی فقط telemetry بالینی را برمی‌گرداند (`clinicalGrantRowsPreserved/Discarded`، شمار audit قبل/بعد/برخورد — `src/routes/backup.js`)؛ یادآورِ بازاعمال migration سیاستی در آن نیست و مسیر v1 اصلاً بلاک policy ندارد. (گزارش شد؛ اصلاحش خارج از این سند است.)

## ۶. بدهی‌های شناخته‌شده

- اجرای مجدد 033 روی اسکیمای جدید = خطا (ADD COLUMN در SQLite گارد ندارد) — در صورت سواپ دستی DB، از کپی پشتیبان با همان نسخه استفاده شود. این بدهی ذاتِ SQLite است، نه غفلت 033.
- ~~RESTORE بکاپ pre-032 → از دست‌رفتن ردیف‌های `assistant` و وابستگی به SOP دستی بند ۵~~ **بسته شد (۲۰۲۶-۱۱-۰۵)**: کف بوت `assertAssistantGrantPolicy` در `src/db/index.js` seed 032 را idempotent بازمی‌نشاند؛ گپ و فیکس در `backup-restore-policy.test.js` پین شده‌اند.
- هیچ‌یک از سه REBUILD (008/010/033) تخمین عددی زمان ندارد (جزئیات در بند ۲) — برای 039+ عدد الزامی است.
- ترمیم 034 پس از restore دوباره اجرا نمی‌شود؛ بکاپ کثیف pre-034 با خطای UNIQUE کل restore را rollback می‌کند (رفتار صحیح اما باید شناخته باشد).
- تست soak روی DB سینتتیک درشت — بک‌لاگ RULES.md #6؛ گزارش آن در `docs/db/soak-migration-report.md` (همین commit).

## ۷. سنجهٔ واقعی زمان بوت

برای بودجهٔ زمانی boot و هزینهٔ تجربی migrationها (به‌ویژه REBUILD روی دادهٔ درشت) مرجع اندازه‌گیری‌شده: `docs/db/soak-migration-report.md`. این سند سیاست را می‌گوید، آن گزارش واقعیتِ اندازه‌گیری‌شده را.
