export const TOOTH_STATUS = {
  healthy: { label: 'سالم', color: '#ffffff', fg: '#46585f' },
  caries: { label: 'پوسیدگی', color: '#e5534b', fg: '#fff' },
  filling: { label: 'ترمیم', color: '#3a7bd5', fg: '#fff' },
  rct: { label: 'عصب‌کشی', color: '#7a5cbf', fg: '#fff' },
  crown: { label: 'روکش', color: '#d9a23b', fg: '#fff' },
  implant: { label: 'ایمپلنت', color: '#0f9d8f', fg: '#fff' },
  extracted: { label: 'کشیده شده', color: '#aeb9bd', fg: '#fff' },
};

export const TREATMENT_STATUS = {
  proposed: { label: 'پیشنهادی', tone: 'muted', bg: '#eef2f3', fg: '#6b7c83' },
  in_progress: { label: 'شروع شده', tone: 'info', bg: '#e7f1fb', fg: '#2f6cc4' },
  done: { label: 'تکمیل شده', tone: 'success', bg: '#e7f5ec', fg: '#2c8a52' },
  cancelled: { label: 'لغو شده', tone: 'danger', bg: '#fdeceb', fg: '#cc3d34' },
};

export const APPT_STATUS = {
  scheduled: { label: 'در انتظار', tone: 'info', bg: '#e7f1fb', fg: '#2f6cc4' },
  done: { label: 'انجام شد', tone: 'success', bg: '#e7f5ec', fg: '#2c8a52' },
  cancelled: { label: 'لغو شده', tone: 'danger', bg: '#fdeceb', fg: '#cc3d34' },
  no_show: { label: 'عدم حضور', tone: 'warn', bg: '#fdf0e6', fg: '#c2671f' },
};

// «ویزیت‌های بالینی» — a visit draft is editable until it is marked complete;
// deliberately just two states (no signing/verification workflow in v1).
export const ENCOUNTER_STATUS = {
  draft: { label: 'پیش‌نویس', tone: 'info' },
  completed: { label: 'تکمیل‌شده', tone: 'success' },
};

// «پیگیری نتایج» — blueprint stage 2. Statuses, categories, priorities and
// the recorded review actions. Work priorities (عادی/م important/فوریِ کاری)
// are workload labels, never clinical triage claims.
export const LAB_REQUEST_STATUS = {
  ordered: { label: 'ثبت‌شده', tone: 'info' },
  sample_given: { label: 'نمونه گرفته شد', tone: 'purple' },
  pending_result: { label: 'در انتظار نتیجه', tone: 'warn' },
  result_ready: { label: 'نتیجه آماده', tone: 'danger' },
  closed: { label: 'بسته‌شده', tone: 'muted' },
};

export const LAB_CATEGORY = {
  lab: { label: 'آزمایش' },
  imaging: { label: 'تصویربرداری' },
  other: { label: 'سایر' },
};

export const LAB_REVIEW_ACTION = {
  action_needed: { label: 'اقدام لازم', tone: 'danger' },
  repeat: { label: 'تکرار آزمایش', tone: 'warn' },
  followup: { label: 'پیگیری در تاریخ مشخص', tone: 'info' },
  refer: { label: 'ارجاع', tone: 'purple' },
  no_action: { label: 'عدم نیاز به اقدام (با دلیل)', tone: 'muted' },
};

export const FOLLOWUP_PRIORITY = {
  normal: { label: 'عادی', tone: 'muted' },
  important: { label: 'مهم', tone: 'warn' },
  urgent_work: { label: 'فوریِ کاری', tone: 'danger' },
};

// Recurrence presets for quick-entry (workstation mission §4): one click sets
// the interval; the next occurrence spawns only at completion time.
export const TASK_REPEAT_PRESETS = [
  { minutes: 60, label: 'هر ۱ ساعت' },
  { minutes: 120, label: 'هر ۲ ساعت' },
  { minutes: 240, label: 'هر ۴ ساعت' },
  { minutes: 360, label: 'هر ۶ ساعت' },
  { minutes: 720, label: 'هر ۱۲ ساعت' },
  { minutes: 1440, label: 'روزانه' },
];

export const AVATAR_PALETTE = [
  ['#e8f3f6', '#1b7f9e'],
  ['#f0ecf9', '#7a5cbf'],
  ['#e7f5ec', '#2c8a52'],
  ['#fdf0e6', '#c2671f'],
  ['#fdecec', '#cc3d34'],
  ['#e9eef6', '#3a5fa5'],
];

export function avatarColors(seed) {
  const n = typeof seed === 'number' ? seed : String(seed).length;
  return AVATAR_PALETTE[n % AVATAR_PALETTE.length];
}

// ترتیبِ تخت با ترتیب گروه‌های NAV_GROUPS (پایین‌تر) هم‌راستاست و داشبورد همیشه
// اول است — homePathFor در ProtectedRoute اولین آیتمِ قابل‌مشاهده را برمی‌گرداند،
// پس جابه‌جایی ناشیانهٔ این فهرست مسیر فرود کاربرِ محروم را عوض می‌کند.
export const NAV_ITEMS = [
  { id: 'dashboard', path: '/', label: 'داشبورد', icon: 'dashboard', module: 'dashboard' },
  // «نقشهٔ محصول» — the honest module-status map (what exists, what waits on
  // the commit gate, what is planned). Informational: login only, always
  // visible, exactly like the personal workspace items below.
  { id: 'roadmap', path: '/roadmap', label: 'نقشهٔ محصول', icon: 'map', module: null },
  { id: 'patients', path: '/patients', label: 'بیماران', icon: 'groups', module: 'patients' },
  // «پرتال بیمار» (M11) — the staff-side inbox for what patients send in from
  // their own portal: messages, appointment requests and self-reported vitals.
  // Shares the patients module with «بیماران» (a patient-facing surface), so it
  // MUST stay after it in this list: the permission grids resolve their row
  // label from the FIRST item of each module.
  { id: 'patient-portal', path: '/patient-portal', label: 'پرتال بیمار', icon: 'forum', module: 'patients' },
  { id: 'appointments', path: '/appointments', label: 'نوبت‌دهی', icon: 'calendar_month', module: 'appointments' },
  // «بستری و تحویل شیفت» — the admissions board with the append-only shift
  // handover ledger (the LAST planned sidebar item, M5 flip 2026-11-08): a
  // GP/dental clinic's occasional hold-under-observation, one-way lifecycle
  // (active → discharged, no reactivate). Gated on the patients module like
  // the other clinical surfaces.
  { id: 'inpatient', path: '/inpatient', label: 'بستری و تحویل شیفت', icon: 'local_hotel', module: 'patients' },
  // «میز کار بالینی» — the multi-patient clinical board: every patient the
  // signed-in clinician is responsible for, with per-patient attention counts
  // and the task/responsibility workflow. Gated on the patients module like
  // the other clinical surfaces.
  { id: 'workstation', path: '/workstation', label: 'میز کار بالینی', icon: 'monitor_heart', module: 'patients' },
  // «ویزیت‌های بالینی» — visit records per patient (complaint, note,
  // assessment, plan, follow-up). Gated on the patients module like the tooth
  // chart and treatment plans: a visit belongs to the patient's record.
  { id: 'encounters', path: '/encounters', label: 'ویزیت‌های بالینی', icon: 'event_note', module: 'patients' },
  // «پیگیری نتایج» — lab/imaging follow-up queue (blueprint stage 2).
  { id: 'lab-followup', path: '/lab-followup', label: 'پیگیری نتایج', icon: 'lab_profile', module: 'patients' },
  // «دارو و نسخه» — prescriptions per patient with the curated drug-interaction
  // warning engine (M4): warnings are informational only, never block — the
  // physician decides (the app-wide assistant doctrine, applied to pharmacology).
  { id: 'medications', path: '/prescriptions', label: 'دارو و نسخه', icon: 'prescriptions', module: 'patients' },
  // «کتابخانهٔ دانش» — the user's PERSONAL clinical knowledge library
  // (knowledge items + cited sources). Same personal-workspace contract as
  // the desk: login only, always visible.
  { id: 'knowledge', path: '/knowledge', label: 'کتابخانهٔ دانش', icon: 'menu_book', module: null },
  // «دارونامه» — the browsable drug reference (M15): standard doses, class
  // side effects, every interaction rule and reference links. Static
  // pharmacology with no patient data, so it follows the knowledge-library
  // contract (login only, module: null — always visible).
  { id: 'pharmacopoeia', path: '/pharmacopoeia', label: 'دارونامه', icon: 'medication', module: null },
  // «میز کار» is the user's PERSONAL workspace (tasks + text templates): no
  // clinic module permission gates it, so it carries module: null — always
  // visible in the sidebar, and excluded from the permission grids (which only
  // iterate items that have a module).
  { id: 'desk', path: '/desk', label: 'کارهای شخصی', icon: 'space_dashboard', module: null },
  { id: 'finance', path: '/finance', label: 'مالی', icon: 'payments', module: 'finance' },
  { id: 'insurance', path: '/insurance', label: 'بیمه', icon: 'verified_user', module: 'insurance' },
  { id: 'services', path: '/services', label: 'خدمات و تعرفه', icon: 'request_quote', module: 'services' },
  { id: 'inventory', path: '/inventory', label: 'انبار', icon: 'inventory_2', module: 'inventory' },
  { id: 'reports', path: '/reports', label: 'گزارش‌ها', icon: 'monitoring', module: 'reports' },
  { id: 'staff', path: '/staff', label: 'پرسنل', icon: 'badge', module: 'staff' },
  { id: 'users', path: '/users', label: 'کاربران و دسترسی', icon: 'admin_panel_settings', module: 'users' },
  // Settings/backup is self-service for the signed-in user (admin-only parts
  // gate themselves inside the screen).
  { id: 'settings', path: '/settings', label: 'تنظیمات و پشتیبان‌گیری', icon: 'settings', module: null },
];

// ---------------------------------------------------------------------------
// بازآرایی ناوبری (M11/WS4) — تصمیم مالک: «طبقه‌بندی امکانات خوب نیست».
// هفت حوزهٔ جدید، به ترتیبِ روزِ کاری مطب: میز کار ← مراقبت بیمار ← تشخیص
// و درمان ← دستیار و دانش ← مطب و مالی ← مدیریت و گزارش ← تنظیمات. کارِ
// بالینیِ روزمره بالای منو می‌ماند و «مطب و مالی» (مالی/بیمه/خدمات/انبار)
// مثل قبل با جداکنندهٔ بصری از کار بالینی جدا می‌شود تا پول و درمان هرگز
// قاطی نشوند. گروه‌های تک‌آیتمی (مثل تنظیمات) در سایدبار فشرده می‌شوند —
// سایدبار را ببینید.
//
// Items marked planned: true are future capabilities shown muted WITHOUT a
// link — nothing dead or fake is clickable. They are excluded from the flat
// NAV_ITEMS (and therefore from permission grids and home-path resolution).
const _navItem = (id) => NAV_ITEMS.find((it) => it.id === id);

export const NAV_GROUPS = [
  {
    id: 'work',
    title: 'میز کار',
    itemIds: ['dashboard', 'roadmap'],
    planned: [],
  },
  {
    id: 'care',
    title: 'مراقبت بیمار',
    itemIds: ['patients', 'patient-portal', 'appointments', 'inpatient'],
    // M5 flip (2026-11-08): «بستری و تحویل شیفت» SHIPPED — no planned item
    // remains anywhere; the planned-rendering machinery stays for the next one.
    planned: [],
  },
  {
    id: 'clinical',
    title: 'تشخیص و درمان',
    itemIds: ['workstation', 'encounters', 'lab-followup', 'medications'],
    planned: [],
  },
  {
    id: 'knowledge',
    title: 'دستیار و دانش',
    itemIds: ['knowledge', 'pharmacopoeia', 'desk'],
    planned: [],
  },
  {
    id: 'clinic-admin',
    title: 'مطب و مالی',
    separated: true,
    itemIds: ['finance', 'insurance', 'services', 'inventory'],
    planned: [],
  },
  {
    id: 'reports',
    title: 'مدیریت و گزارش',
    itemIds: ['reports', 'staff', 'users'],
    planned: [],
  },
  {
    id: 'system',
    title: 'تنظیمات',
    itemIds: ['settings'],
    planned: [],
  },
].map((g) => ({ ...g, items: g.itemIds.map(_navItem).filter(Boolean) }));

export const ROLE_LABELS = {
  admin: 'مدیر مطب',
  doctor: 'پزشک',
  reception: 'پذیرش',
  assistant: 'دستیار',
};

export const INSURER_PRESETS = ['#1b7f9e', '#2c8a52', '#7a5cbf', '#c2671f', '#3a7bd5', '#cc3d34'];

export const INSURER_TYPES = {
  basic: { label: 'پایه', tone: 'info', color: '#0f8fae', bg: '#e6f4f7' },
  supplementary: { label: 'تکمیلی', tone: 'purple', color: '#7a5cd0', bg: '#f0ecfb' },
};

// Curated list of real Iranian insurers (basic + supplementary) so a clinic can
// add the ones they work with in one click. Coverage % is a typical default for
// dental — the actual figure and annual ceiling depend on each clinic's contract
// and can be edited after adding.
export const INSURER_PRESET_LIST = [
  { name: 'تأمین اجتماعی', type: 'basic', coveragePercent: 60, color: '#1b7f9e' },
  { name: 'بیمه سلامت ایرانیان', type: 'basic', coveragePercent: 60, color: '#2c8a52' },
  { name: 'خدمات درمانی نیروهای مسلح', type: 'basic', coveragePercent: 65, color: '#3a7bd5' },
  { name: 'بیمه ایران', type: 'supplementary', coveragePercent: 80, color: '#2c8a52' },
  { name: 'بیمه دانا', type: 'supplementary', coveragePercent: 80, color: '#7a5cbf' },
  { name: 'بیمه آسیا', type: 'supplementary', coveragePercent: 80, color: '#c2671f' },
  { name: 'بیمه البرز', type: 'supplementary', coveragePercent: 80, color: '#1b7f9e' },
  { name: 'بیمه پارسیان', type: 'supplementary', coveragePercent: 85, color: '#cc3d34' },
  { name: 'بیمه معلم', type: 'supplementary', coveragePercent: 80, color: '#3a7bd5' },
  { name: 'بیمه کوثر', type: 'supplementary', coveragePercent: 80, color: '#2c8a52' },
  { name: 'بیمه ملت', type: 'supplementary', coveragePercent: 80, color: '#c2671f' },
  { name: 'بیمه سامان', type: 'supplementary', coveragePercent: 85, color: '#7a5cbf' },
  { name: 'بیمه دی', type: 'supplementary', coveragePercent: 80, color: '#cc3d34' },
  { name: 'بیمه رازی', type: 'supplementary', coveragePercent: 80, color: '#1b7f9e' },
  { name: 'بیمه پاسارگاد', type: 'supplementary', coveragePercent: 85, color: '#2c8a52' },
  { name: 'بیمه تعاون', type: 'supplementary', coveragePercent: 80, color: '#3a7bd5' },
  { name: 'بیمه «ما»', type: 'supplementary', coveragePercent: 80, color: '#7a5cbf' },
  { name: 'بیمه سرمد', type: 'supplementary', coveragePercent: 80, color: '#c2671f' },
  { name: 'بیمه نوین', type: 'supplementary', coveragePercent: 80, color: '#cc3d34' },
  { name: 'بیمه تجارت‌نو', type: 'supplementary', coveragePercent: 80, color: '#1b7f9e' },
  { name: 'بیمه SOS (کمک‌رسان)', type: 'supplementary', coveragePercent: 90, color: '#3a7bd5' },
];

export const INVENTORY_CATEGORIES = [
  'داروها و اقلام دارویی',
  'ملزومات مصرفی عمومی',
  'ملزومات معاینه و آزمایش',
  'مواد ضدعفونی و sterile',
  'کاغذ و ملزومات اداری',
  'ملزومات تزریقات و نمونه‌گیری',
  'مواد و اقلام مراقبت',
  'تجهیزات و ابزار',
];

export const PAYMENT_METHODS = ['نقدی', 'کارتخوان', 'انتقال بانکی', 'اقساط', 'بیمه'];

export const CLAIM_STATUS = {
  pending: { label: 'در انتظار ثبت', tone: 'muted', bg: '#eef2f3', fg: '#6b7c83' },
  submitted: { label: 'ارسال‌شده', tone: 'info', bg: '#e7f1fb', fg: '#2f6cc4' },
  approved: { label: 'تأییدشده', tone: 'purple', bg: '#f0ecf9', fg: '#7a5cbf' },
  rejected: { label: 'ردشده', tone: 'danger', bg: '#fdeceb', fg: '#cc3d34' },
  paid: { label: 'پرداخت‌شده', tone: 'success', bg: '#e7f5ec', fg: '#2c8a52' },
};

export const ACCESS_LEVELS = {
  none: { label: 'بدون دسترسی', color: '#8a97a0' },
  view: { label: 'فقط مشاهده', color: '#c2711f' },
  edit: { label: 'ثبت و ویرایش', color: '#3a7bd5' },
  full: { label: 'کامل (+ حذف)', color: '#279463' },
};

export const ACCESS_LEVEL_ORDER = ['none', 'view', 'edit', 'full'];

export const EMPLOYMENT_TYPES = ['تمام‌وقت', 'پاره‌وقت', 'قراردادی', 'ساعتی'];

export const STAFF_STATUS = {
  active: { label: 'شاغل', tone: 'success', bg: '#e8f6ee', fg: '#279463' },
  on_leave: { label: 'در مرخصی', tone: 'warn', bg: '#fdf1e6', fg: '#c2711f' },
  inactive: { label: 'غیرفعال', tone: 'muted', bg: '#edf2f4', fg: '#8a97a0' },
};

// «میز کار» personal task priorities (the personal workspace's own scale —
// unrelated to clinic module permissions).
export const TASK_PRIORITY = {
  low: { label: 'کم', tone: 'muted' },
  normal: { label: 'معمولی', tone: 'info' },
  high: { label: 'زیاد', tone: 'danger' },
};

// «کتابخانهٔ دانش» — the clinical form an item takes. The type picks the
// editor's starter template and the badge the card carries; every type can
// hold every section kind below.
export const KNOWLEDGE_TYPES = {
  note: { label: 'یادداشت بالینی', tone: 'muted' },
  chart: { label: 'چارت تشخیصی', tone: 'info' },
  checklist: { label: 'چک‌لیست', tone: 'success' },
  algorithm: { label: 'الگوریتم', tone: 'purple' },
  flowchart: { label: 'فلوچارت', tone: 'warn' },
};

// Curated starter categories (free text is allowed too) — the same
// preset-plus-datalist pattern INVENTORY_CATEGORIES uses.
export const KNOWLEDGE_CATEGORIES = [
  'داخلی',
  'جراحی',
  'اورژانس',
  'درمانگاهی',
  'آزمایش و تصویربرداری',
  'دارودرمانی',
  'بهداشت و پیشگیری',
  'ارجاع و ارتباطات',
  'یادداشت‌های شخصی',
];

// Section kinds mirror the backend contentSchema whitelist 1:1. Labels are
// what the editor and the rendered detail page show.
export const KNOWLEDGE_SECTIONS = {
  goal: { label: 'مسئله یا هدف بالینی', hint: 'متن آزاد — چه مسئله‌ای را این مطلب حل می‌کند؟' },
  screening: { label: 'پرسش‌های غربالگری و شرح حال', hint: 'فهرست پرسش‌ها' },
  findings: { label: 'علائم، یافته‌ها و شروط تصمیم', hint: 'فهرست یافته‌ها' },
  tests: { label: 'آزمایش‌های پیشنهادی', hint: 'به ترتیب بررسی' },
  branches: { label: 'شاخه‌های تصمیم و اقدامات', hint: 'شرط ← اقدام' },
  exceptions: { label: 'موارد استثنا', hint: 'فهرست استثناها' },
  referrals: { label: 'موارد ارجاع', hint: 'فهرست ارجاع‌ها' },
  checklist: { label: 'چک‌لیست', hint: 'فهرست گام‌ها' },
  notes: { label: 'یادداشت آزاد', hint: 'متن آزاد' },
  flowchart: { label: 'فلوچارت', hint: 'گره‌ها و یال‌های مسیر بالینی — حداکثر یکی برای هر مطلب' },
};

// Flowchart node types mirror the backend flowchartSchema whitelist 1:1.
// Tones reuse the existing dc-badge--* palette.
export const FLOWCHART_NODE_TYPES = {
  start: { label: 'شروع', tone: 'info' },
  action: { label: 'اقدام', tone: 'muted' },
  decision: { label: 'تصمیم', tone: 'purple' },
  referral: { label: 'ارجاع', tone: 'warn' },
  end: { label: 'پایان', tone: 'success' },
};

export const KNOWLEDGE_SOURCE_KINDS = {
  book: { label: 'کتاب' },
  article: { label: 'مقاله' },
  journal: { label: 'مجله' },
  guideline: { label: 'راهنمای بالینی' },
  website: { label: 'وب‌سایت' },
  other: { label: 'سایر' },
};

// Common clinic staff job titles (for the staff form's datalist).
export const STAFF_ROLE_TITLES = [
  'پزشک عمومی',
  'پزشک متخصص',
  'پرستار',
  'دستیار پزشک',
  'دستیار ارشد',
  'مسئول پذیرش',
  'منشی',
  'حسابدار',
  'انباردار',
  'مدیر داخلی',
  'خدمات',
  'تکنسین آزمایشگاه',
];
