# دستیار پزشکی — راهنمای فنی و توسعه (README2)

این فایل مکملِ `README.md` است و برای **توسعه‌دهنده** نوشته شده: ساختار فایل‌های
بک‌اند و فرانت‌اند، وظیفهٔ هر پوشه/فایل، نحوهٔ اجرا و پیکربندی، و نکات امنیتی.

> دستیار پزشکی یک سامانهٔ کامل و آفلاینِ مدیریت مطب (فارسی/RTL) با بک‌اند واقعی و
> پایگاه دادهٔ محلی است؛ ریشهٔ آن یک سامانهٔ مطب دندان‌پزشکی بوده که به طب عمومی
> چرخیده است. تهیه و توسعه توسط **رضا مبینی دهکردی**.
>
> ⚠️ درخت فایل‌های بخش‌های ۴ و ۵ عمدتاً مربوط به نسخهٔ اولیه است. ماژول‌های
> بالینیِ جدیدتر (ویزیت، نسخه، آزمایش، ارجاع، بستری، فاکتور، …) در
> `backend/src/modules/` و `frontend/src/components/` هستند؛ فهرست کامل و وضعیت
> فعلی در [`docs/PROJECT_STATE.md`](docs/PROJECT_STATE.md) (بخش ۴) آمده است.

---

## ۱. پشتهٔ فناوری (Tech Stack)

| بخش | فناوری |
|-----|--------|
| بک‌اند | Node.js + Express، پایگاه‌داده SQLite از طریق ماژول داخلی `node:sqlite` (بدون کامپایل native) |
| احراز هویت | JWT دست‌ساز (HS256) داخل کوکی‌های httpOnly + چرخش refresh token، bcryptjs برای هش رمز |
| آپلود فایل | multer (تصویر پروفایل و تصاویر بیمار) |
| تاریخ شمسی | jalaali-js |
| فرانت‌اند | React 18 + Vite + react-router-dom v6 + recharts |
| مدیریت وضعیت | React Context (بدون Redux) |

> ⚠️ **نیازمندی مهم:** Node.js نسخهٔ **۲۲٫۵ یا بالاتر** لازم است، چون از ماژول
> داخلی `node:sqlite` استفاده می‌شود.

---

## ۲. اجرای پروژه (توسعه)

```bash
# ترمینال ۱ — بک‌اند (پورت ۴۰۰۰)
cd backend
npm install
npm run dev          # با node --watch اجرا و روی تغییرات ری‌استارت می‌شود

# ترمینال ۲ — فرانت‌اند (پورت ۵۱۷۳، با پراکسی /api به بک‌اند)
cd frontend
npm install
npm run dev
```

سپس `http://localhost:5173` را باز کنید.

- **اولین اجرا** یک حساب مدیر می‌سازد: نام کاربری `admin` و رمز عبور **تصادفی و
  یک‌بارمصرف** که فقط همان یک‌بار در کنسول بک‌اند چاپ می‌شود — هیچ رمز پیش‌فرضی
  وجود ندارد. سیستم پس از اولین ورود، تغییر رمز را اجباری می‌کند.
- برای پر کردن برنامه با **دادهٔ نمونه** جهت تست همهٔ بخش‌ها:
  ```bash
  cd backend && npm run sample     # idempotent؛ دادهٔ واقعی را حذف نمی‌کند
  ```

### ساخت نسخهٔ production فرانت‌اند
```bash
cd frontend && npm run build      # خروجی در frontend/dist
```

---

## ۳. متغیرهای محیطی (Environment Variables)

| متغیر | پیش‌فرض | توضیح |
|-------|---------|-------|
| `PORT` | `4000` | پورت بک‌اند |
| `DB_PATH` | `backend/data/dentclinic.db` | مسیر فایل پایگاه‌داده |
| `JWT_SECRET` | تولید خودکار | کلید امضای JWT؛ اگر تنظیم نشود، یک‌بار تصادفی ساخته و در `backend/data/jwt.secret` ذخیره می‌شود |
| `COOKIE_SECURE` | `0` | برای استقرار روی **HTTPS** مقدار `1` بدهید تا کوکی‌ها فقط روی HTTPS ارسال شوند |
| `BACKUP_ENCRYPTION_KEY` | خالی | رشتهٔ هگز ۶۴ کاراکتری (۳۲ بایت؛ ساخت: `openssl rand -hex 32`). وقتی تنظیم شود، بکاپ‌های خروجی `.dcbak` با **AES-256-GCM** رمزنگاری می‌شوند؛ خالی = بکاپ بدون رمزنگاری (فرمت v2). تنظیمش در محیط عملیاتی به‌شدت توصیه می‌شود |

---

## ۴. ساختار بک‌اند (`backend/`)

```
backend/
├── package.json         # اسکریپت‌ها: dev / start / seed / sample
├── data/                # ← در گیت نیست (دیتابیس، آپلودها، کلید JWT). خودکار ساخته می‌شود
└── src/
    ├── server.js        # نقطهٔ ورود؛ راه‌اندازی HTTP و seed اولیه
    ├── app.js           # ساخت اپ Express، میدل‌ورها، ثبت روت‌ها، سرو /uploads
    ├── permissions.js   # نقش‌ها و ماتریس دسترسی (getRoles, can, permissionsFor, createRole, ...)
    ├── db/
    │   ├── index.js       # باز کردن SQLite + اجرای مهاجرت‌ها (idempotent، با جدول _migrations)
    │   ├── seed.js        # ساخت مدیر پیش‌فرض + دسترسی‌های پیش‌فرض نقش‌ها
    │   ├── sampleData.js  # دادهٔ نمونه برای تست (بیمار/خدمت/انبار/... + تصاویر PNG ساختگی)
    │   └── migrations/    # فایل‌های SQL شماره‌دار 001..052 (۰۴۱ عمداً رزرو شده؛ به‌ترتیب اجرا می‌شوند) — قواعد: docs/db/MIGRATION_POLICY.md
    ├── middleware/
    │   ├── auth.js        # authenticate/requireAuth/requireModule — بررسی JWT + چک زندهٔ نقش از DB
    │   ├── csrf.js        # محافظت CSRF (double-submit) روی درخواست‌های تغییردهنده
    │   └── cookies.js     # پارس کردن کوکی‌های درخواست
    ├── routes/            # هر فایل = یک منبع API (زیر /api)
    │   ├── auth.js          # login/refresh/logout/me/profile/avatar/change-password
    │   ├── patients/      # پروندهٔ بیمار (دموگرافی، سوابق پزشکی، فایل‌ها؛ و فقط در مطب دندان‌پزشکی: نمودار دندان، طرح درمان)
    │   ├── appointments.js  # نوبت‌ها (لیست بازه‌ای، ثبت، تغییر وضعیت، حذف)
    │   ├── transactions.js  # تراکنش‌های مالی
    │   ├── services.js      # خدمات و تعرفه + سهم بیمار نزد بیمه‌ها
    │   ├── insurers.js      # بیمه‌گرها
    │   ├── insuranceClaims.js # مطالبات بیمه
    │   ├── inventory.js     # انبار و ورود/خروج
    │   ├── staff.js         # پرسنل + ساخت حساب ورود
    │   ├── users.js         # کاربران و رمز موقت
    │   ├── roles.js         # نقش‌های پویا
    │   ├── permissions.js   # ماتریس سطح دسترسی نقش‌ها
    │   ├── dashboard.js     # شاخص‌های داشبورد
    │   ├── reports.js       # داده‌های نمودارهای گزارش‌ها
    │   └── activityLog.js   # فعالیت‌های اخیر
    └── utils/
        ├── jwt.js         # signJwt/verifyJwt (HS256، timingSafeEqual)
        ├── authTokens.js  # صدور/چرخش/ابطال توکن‌ها، ست/پاک‌کردن کوکی‌ها
        ├── secret.js      # کلید JWT پایدار
        ├── jalaali.js     # تبدیل تاریخ میلادی↔شمسی (سمت سرور)
        ├── validate.js    # اعتبارسنجی موبایل (۰۹ + ۱۱ رقم) و کد ملی (۱۰ رقم)
        └── activity.js    # ثبت فعالیت کاربر
```

### نکات مهم بک‌اند
- **مهاجرت‌ها** به‌صورت idempotent هستند؛ نام هر فایل اجراشده در جدول `_migrations`
  ثبت می‌شود و اجرای دوباره بی‌اثر است. برای تغییر اسکیمـا فقط یک فایل SQL جدید
  با شمارهٔ بعدی بسازید.
- **دسترسی هر مسیر** جداگانه بررسی می‌شود: `requireModule('patients', 'edit')` یعنی
  فقط نقشی که سطحش برای ماژول «بیماران» حداقل «ثبت و ویرایش» است اجازه دارد.
- پوشهٔ `backend/data/` (شامل دیتابیس، `jwt.secret` و `uploads/`) **در گیت نیست**؛
  دادهٔ محلی و حساس آنجاست.

---

## ۵. ساختار فرانت‌اند (`frontend/`)

```
frontend/
├── index.html
├── vite.config.js       # پراکسی /api → http://localhost:4000
└── src/
    ├── main.jsx         # bootstrap؛ چیدن Providerها (Theme, Preferences, Auth, Toast, Confirm, Router)
    ├── App.jsx          # تعریف روت‌ها + محافظت (RequireAuth / RequireModule / RequireAdmin)
    ├── styles/theme.css # سیستم طراحی: توکن‌های رنگ (روشن/تیره)، دکمه‌ها، بج‌ها، جدول‌ها، ...
    ├── api/
    │   ├── client.js      # fetch با credentials، تزریق هدر CSRF، رفرش خودکار توکن روی 401
    │   └── resources.js   # توابع API هر منبع (patientsApi, appointmentsApi, ...)
    ├── context/
    │   ├── AuthContext.jsx        # کاربر جاری + can(module, level)
    │   ├── ThemeContext.jsx       # حالت روز/شب
    │   ├── PreferencesContext.jsx # واحد پول (تومان/ریال) و نوع تقویم (شمسی/میلادی)
    │   ├── ToastContext.jsx       # پیام‌ها
    │   └── ConfirmContext.jsx     # دیالوگ تأیید
    ├── utils/
    │   ├── constants.js    # NAV_ITEMS، وضعیت‌ها و tone بج‌ها، دسته‌های انبار، بیمه‌های پیش‌فرض، ...
    │   ├── format.js       # fmtMoney/parseMoney/moneyUnit (تبدیل تومان↔ریال)، ارقام فارسی، اعتبارسنجی
    │   └── jalaliClient.js # تاریخ سمت کلاینت calendar-aware (شمسی/میلادی): dateInfo، تقویم ماهانه، ...
    └── components/
        ├── layout/        # AppLayout، Sidebar، Topbar، UserMenu، ProtectedRoute
        ├── common/        # Modal، Icon، Avatar، Badge، FormField، SearchInput، JalaliCalendar، TempPasswordChip
        ├── auth/          # صفحهٔ ورود
        ├── dashboard/     # داشبورد، StatCard، ActivityFeed
        ├── patients/      # لیست/جزئیات بیمار + تب‌ها (اطلاعات، ویزیت‌ها، مسائل، سوابق، شرح حال، ارجاع‌ها، فایل‌ها؛ و فقط در مطب دندان‌پزشکی: نمودار دندان و طرح درمان)
        ├── appointments/  # تقویم و نوبت‌دهی
        ├── finance/       # مالی، بدهکاران، فرم پرداخت
        ├── insurance/     # بیمه‌ها و مطالبات
        ├── services/      # خدمات و تعرفه
        ├── inventory/     # انبار و تاریخچهٔ ورود/خروج
        ├── staff/         # پرسنل + ساخت حساب ورود
        ├── users/         # کاربران و ماتریس دسترسی (PermissionsGrid)
        ├── reports/       # نمودارها (درآمد، دونات وضعیت، پرتکرارترین خدمات، رشد بیماران)
        ├── settings/      # پروفایل، رمز، ظاهر، و ترجیحات (واحد پول/تقویم)
        └── about/         # صفحهٔ راهنمای اسکرول‌شونده (فقط مدیر، مسیر /about)
```

### الگوهای فرانت‌اند
- هر «صفحه» یک کامپوننت `*Screen.jsx` است و فرم‌ها به‌صورت `*Modal.jsx` جدا هستند
  (کاملاً کامپوننت‌محور).
- نمایش/عدم‌نمایش دکمه‌ها بر اساس `can(module, level)` از `AuthContext` است؛ همان
  قانون در بک‌اند هم اعمال می‌شود (امنیت دولایه).
- واحد پول و نوع تقویم از `PreferencesContext` می‌آیند و در `localStorage` ذخیره
  می‌شوند؛ `format.js` و `jalaliClient.js` این ترجیح‌ها را اعمال می‌کنند.

---

## ۶. امنیت (خلاصه)

- JWT در کوکی **httpOnly** (نه localStorage)؛ توکن دسترسی کوتاه‌عمر + refresh
  بلندعمر با **چرخش** و ردِ استفادهٔ مجدد.
- `token_version` روی کاربر: با تغییر/بازنشانی رمز یا غیرفعال‌کردن، همهٔ نشست‌های
  دیگر بلافاصله باطل می‌شوند.
- محافظت **CSRF** (double-submit)، محدودسازی تلاش ورود، و هدرهای امنیتی.
- سطح دسترسی هر درخواست به‌صورت **زنده از دیتابیس** بررسی می‌شود.

جزئیات کامل معماری امنیتی در `README.md` آمده است.

---

## ۷. چه چیزی در گیت نیست؟

فایل `.gitignore` این‌ها را از مخزن خارج می‌کند:
`node_modules/`، `dist/`، و **کل `backend/data/`** (دیتابیس، آپلودهای بیماران، و
`jwt.secret`). پس مخزن هیچ داده یا کلید حساسی ندارد و پس از clone، این‌ها هنگام
اولین اجرا به‌صورت خودکار ساخته می‌شوند.
