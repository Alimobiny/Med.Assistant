# قواعد معماری Med.App — adopt‌شده ۲۰۲۶-۱۱-۰۳

مبنای پذیرش: نقد مستقل معماری (AGENT ARCH، وضعیت کامیت 775a68e). این قواعد در code review قابل‌اجرایند؛ تخلف = توضیح در PR یا اصلاح.

## قواعد
1. **قاعدهٔ import**: ماژول‌ها/روت‌ها فقط از `queries.js` (یا فایل data-access صریح) همدیگر را import می‌کنند؛ import از `routes.js` دیگری ممنوع. (نمونهٔ اصلاح‌شده: reportExport ← patients → `routes/patients/serialize.js`)
2. **سقف اندازهٔ router**: هیچ router بالای ~۴۰۰ خط نمی‌رود؛ تجاوز = تفکیک به sub-router هم‌پریفیکس (سابقه: dual-router روی /api/patients و /api/reports).
3. **SQL در queries.js**: هر ماژول `queries.js` دارد؛ SQL جدید در `routes/*` پذیرفته نمی‌شود جز برای فایل‌های ثبت‌شده در صف مهاجرت (patients.js قدیمی‌ترین بدهی).
4. **عملیات sync سنگین (>۱۰۰ms: VACUUM/gzip/scrypt/bcrypt) فقط در Worker یا boot** — هرگز در request handler. (الگو: backupExportWorker.mjs)
5. **هر migration بازسازنده (rebuild)** باید در کامنت خود: تخمین زمان روی دادهٔ درشت + رفتار restore بکاپ‌های قدیمی‌تر را ذکر کند؛ repair قبل از constraint (الگوی 034).
6. **فرانت — دادهٔ مشترک بین صفحات فقط از query-cache واحد** (الگوی `useAssistantStatus`؛ توسعه: `useResource`). fetch مستقیم در modal ممنوع.
7. **env جدید همزمان** در `src/config.js` (اینوانتوری تایپ‌دار + اعتبارسنجی boot) و `docs/CONFIG.md` ثبت می‌شود.
8. **هر تغییر backup/migration باید round-trip test داشته باشد** (الگوی W02 در backup-worker.test.js).

## بک‌لاگ بازآرایی (اولویت‌دار)
| # | مورد | تلاش | یادداشت |
|---|---|---|---|
| 1 | ~~تفکیک patients.js به sub-routerها~~ ✅ | M | انجام شد (9913b30): پکیج `routes/patients/` هفت‌فایلی؛ SQL عمداً منتقل نشد |
| 2 | ~~restore کامل در Worker~~ ✅ | M | انجام شد (Phase-2): کل restore (staging+کپی+swap) در worker با اتصال خصوصی به فایل live (الگوی VACUUM INTO)؛ `backupRestoreApply.js`؛ ایمنی terminate با تست پلتفرمی pin شد (`wal-terminate-lock`)؛ env دی‌این DC_RESTORE_MAIN_THREAD حذف |
| 3 | ~~مهاجرت tasks/knowledge به queries.js~~ ✅ | S→M تدریجی | انجام شد: هر دو ماژول queries.js دارند؛ routes صفر db-ref (تست‌های ماژول سبز) |
| 4 | ~~`useResource` کش فرانت~~ ✅ | S | انجام شد (26daaf0 + 9913b30): Payment/Insurance هم مهاجرت کردند؛ doctorResource + invalidate |
| 5 | ~~تست واحدِ منطق escrow دسکتاپ~~ ✅ | S | انجام شد (9913b30): استخراج به `keyEscrow.cjs` + ۱۳ تست |
| 6 | ~~soak مهاجرت روی DB سینتتیک درشت (سقف زمان boot)~~ ✅ | M | انجام شد: `scripts/soak-migration.mjs` (small/default/large + بودجهٔ ۴s با exit code) + گزارش `docs/db/soak-migration-report.md`. یافته: 034 = ۸۳٪ ارتقا و O(n²)؛ fresh=~۰.۱s در برابر loaded=~۱s — صرفهٔ snapshot در این مقیاس ~۱ ثانیه است |
| 7 | ~~E2E مسیر بحرانی login→بیمار→ویزیت→بکاپ→restore~~ ✅ | M | انجام شد: `test/e2e-critical.test.js` — ۷ تست سبک شامل روند آزمایش و round-trip فاز-۲ restore |
| 8 | ~~هرس node_modules در extraResources بستهٔ نصب~~ ✅ (بدون تغییر کد) | M | ادعای «چند-GB» کهنه بود: بیلد واقعی ۲۰۲۶-۱۱-۰۵ → نصب‌کنندهٔ NSIS و پرتابل هر دو **~۱۰۸MB** (payload ما: backend ۶MB + frontend ۳MB + asar ۱MB؛ بقیه رانتایم Electron). کانفیگ از کامیت مبنا فقط backend/node_modules (۴.۴MB) کپی می‌کند؛ هرس لازم نیست. بدهی کوچک: آیکون پیش‌فرض Electron |
| 9 | ~~سند سیاست migration~~ ✅ | S | انجام شد: `docs/db/MIGRATION_POLICY.md` — طبقه‌بندی کامل 001-038 + ماتریس restore + چک‌لیست نگارش. بدهی ثبت‌شده: rebuildها (008/010/033) تخمین زمان قاعدهٔ ۵ را ندارند؛ ~~یافتهٔ باز: restore بکاپ پیش-032 گرنت‌های assistant را می‌اندازد~~ **بسته شد (۲۰۲۶-۱۱-۰۵): کف بوت `assertAssistantGrantPolicy` + تست end-to-end** |
