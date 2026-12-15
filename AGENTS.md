# AGENTS.md — «دستیار پزشکی» (Med Assistant)

> **قبل از هر کاری، [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md) را کامل بخوان.**
> آن فایل جانشین تاریخچهٔ پروژه است: خط زمان M1→M16، قواعین دائمی مالک، معماری، تشریفات کاری، وضعیت زندهٔ دستگاه و فرمان‌های آماده.

## پنج قاعدهٔ حیاتی (خلاصه — کامل در PROJECT_STATE §2 و docs/architecture/RULES.md)

1. **اولویت مطلق مالک**: چارچوب/ایدهٔ محصول اول؛ سرور/دامنه/SMS/ابر/انتشار = **آخرین کار** (پیامک فعلاً تعلیق). پوش به گیت‌هاب فقط با دستور صریح «پوش کن».
2. **Rule 7**: هر env جدید همزمان در `backend/src/config.js` (ENV_INVENTORY) + `docs/CONFIG.md` + پوشش `backend/test/config-env.test.js`.
3. **Rule 8**: هر تغییر migration/backup باید تست round-trip داشته باشد (الگوی `backend/test/sms.test.js`).
4. **تست‌ها**: فقط `npm test` در `backend/` (رانر سندباکس‌دار) — هرگز `node --test` مستقیم روی فایل‌های بک. فرانت: `npm test` + `npm run build`. ران‌های مرجع تکی، نه هم‌زمان.
5. **زبان**: UI/پیام‌ها/کامنت‌ها فارسی روان؛ شناسه‌های کد انگلیسی؛ بدون TypeScript؛ بدون کتابخانهٔ PDF فارسی (چاپ = CSS print kit موجود).

## دادهٔ حساس

DB واقعی بیماران در `%APPDATA%\dentclinic-desktop\data` — بیرون از repo و **هرگز commit نشود**؛ کلید/رمز/کد دسترسی هرگز وارد گیت نشود (اسکن leak قبل از کامیت).
