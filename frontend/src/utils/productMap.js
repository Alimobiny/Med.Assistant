// نقشهٔ محصول — the honest, single source of truth for what the app can do
// today. Pure static data mirroring the repository state: no API calls, no
// patient data. The roadmap screen and the dashboard status teaser both read
// from here so the two can never drift apart.
//
// `module` mirrors the permission-module id used by NAV_ITEMS / RequireModule
// (null = personal/informational, visible to every signed-in user). `path` is
// the in-app route when the capability is reachable today. `evidence` is a
// short file pointer for whoever wants to verify the claim.

export const MODULE_STATUS = {
  ready: {
    label: 'موجود',
    tone: 'success',
    hint: 'امروز قابل استفاده است — به صفحهٔ واقعی متصل است.',
  },
  staged: {
    label: 'کد کامل در Stage — منتظر گیت',
    tone: 'info',
    hint: 'کد سرتاسری (فرانت + بک‌اند + تست) نوشته و در Index قرار گرفته، اما هنوز کامیت نشده است.',
  },
  dev: {
    label: 'در حال توسعه',
    tone: 'warn',
    hint: 'کار روی آن جریان دارد؛ هنوز به‌صورت کامل در دسترس نیست.',
  },
  planned: {
    label: 'برنامه‌ریزی‌شده',
    tone: 'muted',
    hint: 'هنوز ساخته نشده — صفحه یا دکمه‌ای برای آن وجود ندارد.',
  },
};

// گروه‌ها آینهٔ NAV_GROUPS در utils/constants.js هستند (بازآرایی M11/WS4):
// همان هفت عنوان، به ترتیبِ روزِ کاری مطب — میز کار ← مراقبت بیمار ← تشخیص
// و درمان ← دستیار و دانش ← مطب و مالی ← مدیریت و گزارش ← تنظیمات — و بخشِ
// «برنامه‌ریزی‌شده» در انتها. این دو فهرست باید با هم هم‌گام بمانند.
export const PRODUCT_GROUPS = [
  {
    id: 'work',
    title: 'میز کار',
    modules: [
      {
        id: 'dashboard', title: 'داشبورد', icon: 'dashboard',
        status: 'ready', path: '/', module: 'dashboard',
        note: 'شاخص‌های امروز مطب، نوبت‌های امروز، فید فعالیت، هشدار انبار و کارت هشدار پیگیری نتایج — آگاه از مجوز کاربر.',
        evidence: 'frontend/src/components/dashboard/DashboardScreen.jsx',
      },
      {
        id: 'roadmap', title: 'نقشهٔ محصول (همین صفحه)', icon: 'map',
        status: 'ready', path: '/roadmap', module: null,
        note: 'وضعیت صریح همهٔ حوزه‌ها — همین صفحه‌ای که می‌بینید.',
        evidence: 'frontend/src/components/roadmap/RoadmapScreen.jsx',
      },
    ],
  },
  {
    id: 'care',
    title: 'مراقبت بیمار',
    modules: [
      {
        id: 'patients', title: 'بیماران و پرونده‌ها', icon: 'groups',
        status: 'ready', path: '/patients', module: 'patients',
        note: 'پروندهٔ کامل: سوابق پزشکی، شرح حال ساختاریافته، فایل‌ها (تصویر/مدرک)، بیمه و سقف سالانه.',
        evidence: 'frontend/src/components/patients/ · backend/src/routes/patients.js',
      },
      {
        id: 'medical-history', title: 'شرح حال پزشکی ساختاریافته', icon: 'assignment',
        status: 'ready', path: '/patients', module: 'patients',
        note: 'فرم شرح حال عمومی چندگزینه‌ای در پروندهٔ بیمار: شکایت، سابقهٔ بیماری/جراحی، دارو، آلرژی، خانوادگی، اجتماعی و مرور سیستم‌ها — ذخیرهٔ ساختاریافته با بازگشت دقیق انتخاب‌ها.',
        evidence: 'frontend/src/components/patients/tabs/MedicalHistoryTab.jsx · backend/src/modules/medical-history/ · migration 024',
      },
      {
        id: 'patient_portal', title: 'پرتال بیمار', icon: 'forum',
        status: 'ready', path: '/patient-portal', module: 'patients',
        note: 'صندوق ورودی سمت مطب برای آنچه بیمار از پرتالِ خودش می‌فرستد: پیام‌ها، درخواست‌های نوبت (پذیرش/رد با دلیل) و علائم خوداظهاری — M11 + QA زنده 2026-11-10.',
        evidence: 'frontend/src/components/portal/PortalInboxScreen.jsx · backend/src/modules/portal/',
      },
      {
        id: 'appointments', title: 'نوبت‌دهی', icon: 'calendar_month',
        status: 'ready', path: '/appointments', module: 'appointments',
        note: 'تقویم نوبت با وضعیت‌ها (انجام/لغو/عدم حضور) و انتساب پزشک.',
        evidence: 'frontend/src/components/appointments/ · backend/src/routes/appointments.js',
      },
      {
        id: 'inpatient-handover', title: 'بستری و تحویل شیفت', icon: 'local_hotel',
        status: 'ready', module: 'patients', path: '/inpatient',
        note: 'پذیرش/ترخیص با دفترچهٔ تحویل شیفتِ append-only (migration 045) و راند روزانهٔ چاپی — فعال ۲۰۲۶-۱۱-۰۸.',
        evidence: 'migration 045 · /api/inpatient · /inpatient',
      },
      {
        id: 'external-referrals', title: 'ارجاع و پیگیری بیرونی', icon: 'outbound',
        status: 'ready', module: 'patients', path: '/patients',
        note: 'دفتر ارجاع‌های بیرونی (آزمایش/تصویربرداری/متخصص) در پروندهٔ بیمار: ثبت ارسال، تعیین تکلیف با نتیجهٔ بازگشتی — M16/E10.2. نتیجهٔ برگشتی مرجع است؛ ثبتِ رسمی در پرونده، اقدامِ آگاهانهٔ پزشک.',
        evidence: 'frontend/src/components/patients/tabs/ReferralsTab.jsx · backend/src/modules/referrals/ · migration 050',
      },
      {
        id: 'dental-chart', title: 'نمودار و طرح درمان دندان', icon: 'dentistry',
        status: 'ready', module: 'patients', path: '/patients', specialty: 'dental',
        note: 'نمودار دندان و طرح درمان دندان‌پزشکی — فقط در پروفایل مطبِ دندان‌پزشکی نمایش داده می‌شود (تنظیمات ← پروفایل مطب). در مطب عمومی پنهان است ولی داده‌ها سر جای خود می‌مانند.',
        evidence: 'frontend/src/components/patients/tabs/ChartTab.jsx · TreatmentTab.jsx · tooth_records / treatment_plans',
      },
    ],
  },
  {
    id: 'clinical',
    title: 'تشخیص و درمان',
    modules: [
      {
        id: 'workstation', title: 'میز کار بالینی', icon: 'monitor_heart',
        status: 'ready', path: '/workstation', module: 'patients',
        note: 'برد بالینی چندبیماره: بیمارانی که پزشکِ واردشده مسئولشان است، با شمارنده‌های توجهِ هر بیمار و گردش کارِ کار/مسئولیت.',
        evidence: 'frontend/src/components/workstation/ · backend/src/modules/workstation/',
      },
      {
        id: 'encounters', title: 'ویزیت‌های بالینی (Encounters)', icon: 'event_note',
        status: 'ready', path: '/encounters', module: 'patients',
        note: 'ثبت جلسهٔ ویزیت (شکایت، یادداشت، ارزیابی، طرح اقدام، پیگیری) مستقل از نوبت و طرح درمان؛ اتصال اختیاری به نوبت و علائم حیاتی اختیاری برای هر ویزیت.',
        evidence: 'frontend/src/components/encounters/ · backend/src/modules/encounters/ · migration 023',
      },
      {
        id: 'lab-followup', title: 'پیگیری نتایج آزمایش و تصویربرداری', icon: 'lab_profile',
        status: 'ready', path: '/lab-followup', module: 'patients',
        note: 'از درخواست تا بستن: صف نتایج بررسی‌نشده/غیرطبیعی، بازبینی با اقدام ثبت‌شده، کارهای پیگیری با موعد و عقب‌افتاده‌ها. علامت‌گذاری غیرطبیعی با پزشک است، نه تشخیص خودکار.',
        evidence: 'frontend/src/components/lab-followup/ · backend/src/modules/lab-followup/ · migration 025',
      },
      {
        id: 'lab-trends', title: 'روند مقادیر عددی آزمایش‌ها و تحلیل دستیار', icon: 'monitoring',
        status: 'ready', path: '/patients', module: 'patients',
        note: 'ثبت اختیاری مقدار عددی/واحد/محدودهٔ مرجع هنگام ثبت نتیجه، نمودار روند هر شاخص (نقاط غیرطبیعی + محدودهٔ مرجع) در پروندهٔ بیمار، و «تحلیل روند آزمایش‌ها» با دستیار هوشمند — پیشنهاد است، تصمیم با پزشک.',
        evidence: 'frontend/src/components/lab-followup/TrendChart.jsx · LabReviewModal.jsx · GET /api/lab-followup/trends · POST /api/assistant/lab-review',
      },
      {
        id: 'followup-plans', title: 'برنامه‌های پیگیری و چک‌آپ دوره‌ای', icon: 'event_repeat',
        status: 'ready', module: 'patients', path: '/patients',
        note: 'برنامه‌های تکرارشوندهٔ بازگشت بیمار (فاصلهٔ روزمحور) در پرونده — از M3 فعال، در نقشه جا افتاده بود.',
        evidence: 'frontend/src/components/followup-plans/FollowupPlansSection.jsx · backend/src/modules/followup-plans/ · migration 035',
      },
      {
        id: 'medications', title: 'دارو و نسخه', icon: 'prescriptions',
        status: 'ready', path: '/prescriptions', module: 'patients',
        note: 'نسخهٔ هر بیمار با کاتالوگ داروهای ژنریک، موتور هشدار تداخل دارویی و برگهٔ چاپی نسخه (M4 + M4.1، غنی‌سازی M6/M7) — هشدارْ اطلاع‌رسانی است و سدِ مسیر نیست؛ تصمیم با پزشک.',
        evidence: 'frontend/src/components/prescriptions/ · backend/src/modules/prescriptions/',
      },
    ],
  },
  {
    id: 'knowledge',
    title: 'دستیار و دانش',
    modules: [
      {
        id: 'knowledge', title: 'کتابخانهٔ دانش و فلوچارت', icon: 'menu_book',
        status: 'ready', path: '/knowledge', module: null,
        note: 'مطالب دانش نسخه‌بندی‌شده، منابع استنادی و فلوچارت‌های بالینی؛ شخصی یا مشترکِ کارکنان.',
        evidence: 'frontend/src/components/knowledge/ · backend/src/modules/knowledge/ · migrations 022/040',
      },
      {
        id: 'patient-education', title: 'آموزش بیمار (اشتراک دانش)', icon: 'school',
        status: 'ready', path: '/knowledge', module: null,
        note: 'اشتراکِ آگاهانهٔ مطلب دانش با بیمار در پرتال — به‌صورت SNAPSHOT (عنوان/متن/منابع در لحظهٔ اشتراک کپی می‌شوند؛ ویرایش‌های بعدی سند داخلی هرگز به بیمار نمی‌رسد) — M16/D6 با بازبینی حریم خصوصی.',
        evidence: 'backend/src/modules/education/ · migration 051 · پرتال ← آموزش سلامت',
      },
      {
        id: 'pharmacopoeia', title: 'دارونامه (مرجع دارویی)', icon: 'medication',
        status: 'ready', path: '/pharmacopoeia', module: null,
        note: 'مرور ۲۵۵ داروی کاتالوگ با دوز استاندارد، عوارض کلاس با ذکر منبع، همهٔ تداخل‌ها با شاهد و لینک‌های مرجع — همان داده‌های موتور هشدار، فقط‌خواندنی؛ آگاه می‌کند، تجویز نمی‌کند — M15.',
        evidence: 'frontend/src/components/pharmacopoeia/ · GET /api/prescriptions/drugs/:key',
      },
      {
        id: 'assistant', title: 'دستیار هوشمند و صحت‌سنجی', icon: 'auto_awesome',
        status: 'ready', path: null, module: null,
        note: 'دستیار بالینی (Groq ابری، رداکشن‌شناسایی‌زدایی پیش از ارسال)، پیش‌نویس شرح‌حال، تحلیل روند آزمایش و صحت‌سنجی ادعاهای بالینی با مقالات زندهٔ PubMed/DailyMed — از M1 فعال، در نقشه جا افتاده بود.',
        evidence: 'frontend/src/components/assistant/ · backend/src/modules/assistant/ · verifySources.js',
      },
      {
        id: 'desk', title: 'وظایف شخصی (میز کار)', icon: 'space_dashboard',
        status: 'ready', path: '/desk', module: null,
        note: 'تسک‌های شخصی و قالب‌های متنی نسخه‌بندی‌شده؛ متعلق به کاربر، بدون مجوز ماژول.',
        evidence: 'frontend/src/components/clinical-desk/ClinicalDeskScreen.jsx · backend/src/modules/tasks/routes.js',
      },
    ],
  },
  {
    id: 'clinic-admin',
    title: 'مطب و مالی',
    modules: [
      {
        id: 'finance', title: 'مالی و تراکنش‌ها', icon: 'payments',
        status: 'ready', path: '/finance', module: 'finance',
        note: 'دریافت‌ها و مطالبات، اتصال به طرح درمان، انتساب پزشک.',
        evidence: 'frontend/src/components/finance/ · backend/src/routes/transactions.js',
      },
      {
        id: 'invoices', title: 'سند فاکتور رسمی', icon: 'receipt_long',
        status: 'ready', path: '/finance', module: 'finance',
        note: 'فاکتور شماره‌دار قابل‌چاپ برای بیمار/بیمه با ردیف‌های ریز و جمعِ محاسبه‌شدهٔ سرور — مکمل تراکنش‌ها (M16/E10.4)؛ صدور/لغوِ سند هیچ ریال از دفتر پول جابه‌جا نمی‌کند. نسخهٔ صادره در پرتال بیمار هم دیده می‌شود.',
        evidence: 'frontend/src/components/finance/InvoiceManagerModal.jsx · prints/InvoicePrint.jsx · backend/src/modules/invoices/ · migration 049',
      },
      {
        id: 'insurance', title: 'بیمه', icon: 'verified_user',
        status: 'ready', path: '/insurance', module: 'insurance',
        note: 'بیمه‌گران (پایه/تکمیلی)، درصد پوشش و سقف، و دفتر مطالبات. ثبتِ مطالبهٔ تازه به طرح درمان گره خورده و مربوط به مطب دندان‌پزشکی است.',
        evidence: 'frontend/src/components/insurance/ · backend/src/routes/insuranceClaims.js',
      },
      {
        id: 'services', title: 'خدمات و تعرفه‌ها', icon: 'request_quote',
        status: 'ready', path: '/services', module: 'services',
        note: 'فهرست خدمات با قیمت و فعال/غیرفعال‌سازی.',
        evidence: 'frontend/src/components/services/ · backend/src/routes/services.js',
      },
      {
        id: 'inventory', title: 'انبار و تدارکات', icon: 'inventory_2',
        status: 'ready', path: '/inventory', module: 'inventory',
        note: 'مواد و موجودی، گردش ورود/خروج، تاریخچهٔ مصرف در درمان.',
        evidence: 'frontend/src/components/inventory/ · backend/src/routes/inventory.js',
      },
    ],
  },
  {
    id: 'reports',
    title: 'مدیریت و گزارش',
    modules: [
      {
        id: 'reports', title: 'گزارش‌ها و خروجی اکسل', icon: 'monitoring',
        status: 'ready', path: '/reports', module: 'reports',
        note: 'شش گزارش تجمیعی (درآمد، درمان، خدمات پرتکرار، رشد بیمار، نوبت، عملکرد پزشک) + خروجی اکسل چندبخشی.',
        evidence: 'frontend/src/components/reports/ · backend/src/routes/reports.js · reportExport.js',
      },
      {
        id: 'staff', title: 'پرسنل و حساب‌کتاب', icon: 'badge',
        status: 'ready', path: '/staff', module: 'staff',
        note: 'کارکنان، مرخصی/کسورات/پاداش/مساعده، پیام مستقیم و ساخت حساب ورود.',
        evidence: 'frontend/src/components/staff/ · backend/src/routes/staff.js',
      },
      {
        id: 'users', title: 'کاربران، نقش‌ها و ماتریس دسترسی', icon: 'admin_panel_settings',
        status: 'ready', path: '/users', module: 'users',
        note: 'کاربران و نقش‌ها با سطوح چهارگانه (بدون دسترسی تا کامل) برای هر ماژول.',
        evidence: 'frontend/src/components/users/PermissionsGrid.jsx · backend/src/routes/permissions.js',
      },
    ],
  },
  {
    id: 'system',
    title: 'تنظیمات',
    modules: [
      {
        id: 'backup-settings', title: 'تنظیمات و پشتیبان‌گیری', icon: 'settings',
        status: 'ready', path: '/settings', module: null, adminOnly: true,
        note: 'پروفایل و ترجیحات، پشتیبان‌گیری کامل رمزنگاری‌شده و بازیابی، و پروفایل مطب (فقط مدیر).',
        evidence: 'frontend/src/components/settings/BackupCard.jsx · backend/src/routes/backup.js',
      },
      {
        id: 'about', title: 'دربارهٔ برنامه', icon: 'info',
        status: 'ready', path: '/about', module: null, adminOnly: true,
        note: 'اطلاعات نسخه و راهنمای نقش‌ها (فقط مدیر).',
        evidence: 'frontend/src/components/about/AboutScreen.jsx',
      },
    ],
  },
  // M16: the «برنامه‌ریزی‌شده» group is GONE — everything the product ever
  // declared (E10.2 ارجاع بیرونی، E10.4 فاکتور رسمی، D6 آموزش بیمار، چارت
  // دندان) shipped in the M16 framework round. If a planned module ever
  // appears again, bring this group back with its RoadmapScreen pins.
];
// M17 — a module may declare `specialty: 'dental'`: it belongs to a dental
// clinic only and is hidden — and not counted — everywhere else. The map must
// stay honest: what a clinic cannot open, it is not told it has.
export function visibleProductGroups({ isDental = false } = {}) {
  if (isDental) return PRODUCT_GROUPS;
  return PRODUCT_GROUPS
    .map((group) => ({ ...group, modules: group.modules.filter((m) => !m.specialty) }))
    .filter((group) => group.modules.length > 0);
}

export function productMapCounts({ isDental = false } = {}) {
  const counts = { ready: 0, staged: 0, dev: 0, planned: 0 };
  for (const group of visibleProductGroups({ isDental })) {
    for (const m of group.modules) counts[m.status] += 1;
  }
  return counts;
}
