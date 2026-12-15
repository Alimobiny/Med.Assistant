# Mimosa L3 Commit-Gate — گزارش فنی برای بازبینی سازنده

> سند محلی برای ارائهٔ احتمالی به سازندهٔ پلاگین Mimosa. ارسال نشده است.
> تاریخ تدوین: ۱۳ اکتبر ۲۰۲۶ (۱۴۰۵/۰۷/۲۲) — پروژه: DentClinic (Node.js/Express + React)

## ۱. محدوده و نسخه‌ها

| مورد | مقدار |
| --- | --- |
| پلاگین | Mimosa — «Code Security Protection» (مارکت‌پلیس رسمی ZCode) |
| نسخهٔ بررسی‌شده | **1.0.4** (payload محافظت‌شده؛ manifest: `mimosa-protected-build/v1`) |
| هوک‌های درگیر | `git-gate-hook.mjs` (دروازهٔ کامیت L3، PreToolUse روی Bash)، `scan-hook.mjs` (نوشتن) |
| رفتار مورد بحث | انسداد هر `git commit` با پیام «Mimosa در commit قبل N_high高危… высокого», حتی وقتی هیچ‌یک از یافته‌ها به diff کامیت مربوط نیست |

## ۲. شناسهٔ اسکن رسمی مرجع

- scanId: **`scan-2026-10-13T09-33-35.687Z-d389c9daec6f`**
- زمان اجرا: 2026-10-13T09:33:35Z (عمق `normal`، موتور native، completion=completed)
- seal (sha256): `c144244633f2af13a2b36c08d3c63255516d1819c79b5bac4640f219c1b86b83`
- آرتیفکت‌های سیل‌شده: `~/.mimosa/security-scans/<project-id>/scan-2026-10-13T09-33-35.687Z-d389c9daec6f/{findings,coverage,scan-manifest,seal}.json`

## ۳. مغایرت خروجی Gate با اسکن رسمی

| منبع | High | Medium |
| --- | --- | --- |
| دروازهٔ L3 (پیام انسداد کامیت، سه اجرا) | «۳۰» | «۶۲» |
| `findings.json` اسکن رسمی همزمان | **۱** | ۶۲ |

- تعداد Medium دو منبع دقیقاً یکسان است (۶۲)؛ شمارش High دروازه (۳۰) با آرتیفکت رسمی (۱) سازگار نیست و هیچ artifact ماندگاری فهرست کامل آن ۳۰ را ثبت نمی‌کند («نمونهٔ نمایش‌داده‌شده»: ۱۲ مورد، همگی در `backup.js`/`auth.js` — فایل‌هایی عیناً مطابق baseline جلسه و خارج از diff کامیت).
- در هر سه تلاش کامیت، یافته‌های نمایش‌داده‌شدهٔ دروازه صرفاً «نقطهٔ ورود» بودند (مثال: خودِ اعلان `router.post('/login')` در `auth.js:87/113` به‌عنوان «ssrf 入口»).

## ۴. یافتهٔ High — `backend/src/routes/backup.js:656` — و آزمون مستقل

- یافتهٔ رسمی: `finding:bc10f77024656e9cd8924fb9` / `path-traversal` / CWE-22 / پیام: «مسیر دینامیک پس از path.join/resolve به خواندن/نوشتن فایل می‌رسد؛ مرز ریشه یا whitelist نام دیده نشد».
- گاردهای موجود در کد (`restoreV1`، سطرهای ~۶۴۹–۶۵۹): allowlistliteral ریشه (`FILE_ROOTS = {avatars, patient-files}`)، `path.basename()` روی باقیماندهٔ مسیر (در win32 هر دو جداکننده)، رد صریح `.`/`..`، و طراحی staging-first (شکست قبل از `swapUploads` به دادهٔ زنده نمی‌رسد).
- **آزمون بازتولید مستقل (E2E از مسیر کامل HTTP، نه تابع داخلی):** `backend/test/backup-v1-traversal.test.js`
  - تست‌ها: «a crafted v1 archive cannot write outside the allowlisted upload roots» / «hostile device/invalid names aborts safely» / «non-admin cannot reach the restore endpoint» / «the v2 tar path stays immune too».
  - سناریوها: زنجیره‌های `../` (سه و چهار سطح)، backslash، پیشوندهای درایو `C:/` و `C:\`، مسیرهای مطلق (`/etc/…`، `C:/abs/…`)، ریشه‌های خارج از allowlist، `.`/`..`، زیرمسیر تودرتو، بایت NUL، نام «C:» خالی.
  - نتیجه: **هیچ فرار از دو ریشهٔ مجاز بازتولید نشد.** نام‌ها یا drop شدند، یا با basename به «فایل عادی، فرزند مستقیم ریشه» مسطح شدند؛ نام‌های نامعتبر restore را در مرحلهٔ staging متوقف کردند بدون دست‌زدن به uploads زنده. اسکن کامل درخت پروژه نشان داد هیچ نشانگر خروجی خارج از ریشه‌های مجاز ساخته نشده است.
- جمع‌بندی: گارد موجود اما در تحلیل taint اسکنر لحاظ نشده (احتمالاً چون `path.basename` به‌عنوان sanitize شناخته نشده) → False positive.

## ۵. خانوادهٔ Medium — مرز Browser/Server در `frontend/src/api/client.js`

- هر ۶۲ یافتهٔ medium **یک هویت واحد** هستند: `finding:1bd2890d16ffdd790d2c66d8` («疑suspicious cross-file taint»)، با پیام یکسان: «ورودی HTTP ← SSRF در `frontend/src/api/client.js:146/147`».
- سطرهای ۱۴۶/۱۴۷ آن فایل، متدهای `post/put` لایهٔ API مرورگرِ SPA هستند (fetch به `/api/…` با کوکی نشست). اسکنر این fetch سمت-مرورگر را به‌عنوان «درخواست سمت-سرور» مدل کرده و آن را به هندلرهای Express بک‌اند (ورودی `req.body`) وصل می‌کند — یعنی مرز trust بین کد سمت-مرورگر و سمت-سرور رعایت نشده است.
- اثر عملی: تقریباً هر endpoint نوشتن اپ علامت می‌خورد (پراکندگی: patients ۱۰، auth ۷، ماژول میزکار ۶، …)؛ در فایل جدید فاز ۲ نیز ۸ occurrence از همین هویت.
- هر ۶۲ یافته proofGap یکسان دارند: «advisary استاتیک نیازمند تأیید دستی جریان دادهٔ واقعی و قابلیت بهره‌برداری».

## ۶. نبود مکانیزم Baseline-Aware در نسخهٔ ۱.0.4

- `hook-state` جلسه، snapshot کامل ۱۴۹ فایل پروژه (baseline) را ثبت می‌کند؛ با این حال دروازهٔ L3 روی فایل‌های عیناً مطابق baseline نیز بلاک می‌کند → سیاست دروازه مستقل از baseline است.
- تنظیمات مستند (README): فقط `MIMOSA_HOOK_FAILURE_MODE`، `MIMOSA_GIT_GATE_FAILURE_MODE` (open|strict — رفتار خرابی زیرساخت)، `MIMOSA_HOOK_STATUS`، `MIMOSA_HOOK_PROJECT`. هیچ آستانه/whitelist/حالت baseline-aware برای دروازهٔ کامیت وجود ندارد.
- قابلیت `security-scan compare` (new/persistent/resolved) فقط در جریان اسکن صریح MCP تعریف شده و به دروازهٔ کامیت متصل نیست.
- نتیجهٔ عملی: با این نسخه، **هیچ کامیتی** — با هر محتوایی — روی این پروژه قابل ثبت نیست (تا زمان رفع/پذیرش کل یافته‌های پروژه‌وار).

## ۷. بازتولیدپذیری (اشاره به مصداق‌ها، نه ادعای کلی)

- تست‌های مستقل: `backend/test/backup-v1-traversal.test.js` (۴ تست؛ اجرا: `cd backend && node --test test/backup-v1-traversal.test.js`) و `backend/test/backup-traversal.test.js` (V2، موجود).
- اسکن رسمی مرجع: آرتیفکت‌های سیل‌شدهٔ scanId فوق در `~/.mimosa/security-scans/`.
- لاگ تصمیمات هوک نوشتن: `~/.zcode/mimosa-debug.log` (برای همهٔ ۱۶ فایل diff فاز ۲: `outcome=clear, findingCount=0`).
- وضعیت تست‌های پروژه در زمان تدوین: بک‌اند ۵۵/۵۵ سبز (`node:test`)، build فرانت‌اند (Vite) موفق.
- این سند ادعایی دربارهٔ «امنیت کامل» پروژه ندارد؛ فقط شواهد مربوط به موارد فوق را جمع‌بندی می‌کند.

## ۸. درخواست‌های پیشنهادی از سازنده

1. لحاظ‌کردن `path.basename`/whitelist به‌عنوان sanitize در قاعدهٔ path-traversal (یا کاهش اطمینان وقتی گارد موجود است).
2. تفکیک مرز browser/server برای sink های fetch سمت-مرورگر (`api/client.js`) از تحلیل SSRF سمت-سرور.
3. حالت baseline-aware یا آستانهٔ قابل‌تنظیم برای دروازهٔ کامیت L3 (و انسجام شمارش High دروازه با findings.json رسمی).
