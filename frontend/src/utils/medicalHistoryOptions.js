// «شرح حال پزشکی» — the shared option catalog for the structured history
// form. The KEYS mirror backend/src/modules/medical-history/schema.js 1:1
// (that file whitelists exactly these machine keys); the LABELS are the
// product wording shown in the form. This is a documentation aid for general
// outpatient history-taking — options describe complaints/findings only and
// never imply a diagnosis or treatment.

export const CC_CATEGORIES = [
  { key: 'pain', label: 'درد' },
  { key: 'fever_chills', label: 'تب/لرز' },
  { key: 'weakness_fatigue', label: 'ضعف/خستگی' },
  { key: 'headache_dizziness', label: 'سردرد/سرگیجه' },
  { key: 'respiratory', label: 'علائم تنفسی' },
  { key: 'cardiac', label: 'علائم قلبی' },
  { key: 'gastrointestinal', label: 'علائم گوارشی' },
  { key: 'urinary', label: 'علائم ادراری' },
  { key: 'skin', label: 'مشکلات پوستی' },
  { key: 'neurological', label: 'علائم عصبی' },
  { key: 'mood_sleep', label: 'علائم خلق/خواب' },
  { key: 'chronic_followup', label: 'پیگیری بیماری مزمن' },
  { key: 'checkup', label: 'بررسی سلامت/چکاپ' },
  { key: 'other', label: 'سایر' },
];

export const ASSOC_SYMPTOMS = [
  { key: 'fever', label: 'تب' },
  { key: 'weight_loss', label: 'کاهش وزن' },
  { key: 'night_sweats', label: 'عرق شبانه' },
  { key: 'appetite_loss', label: 'بی‌اشتهایی' },
  { key: 'chills', label: 'لرز' },
  { key: 'nausea', label: 'تهوع' },
  { key: 'vomiting', label: 'استفراغ' },
  { key: 'dizziness', label: 'سرگیجه' },
  { key: 'palpitation', label: 'تپش قلب' },
  { key: 'shortness_of_breath', label: 'تنگی نفس' },
];

export const ONSET_OPTIONS = [
  { key: 'sudden', label: 'ناگهانی' },
  { key: 'gradual', label: 'تدریجی' },
];
export const COURSE_OPTIONS = [
  { key: 'improving', label: 'بهترشونده' },
  { key: 'stable', label: 'ثابت' },
  { key: 'worsening', label: 'بدترشونده' },
  { key: 'relapsing', label: 'عودکننده' },
];

// --- v2 (2026-11-02) — additive keys; the backend accepts them only when the
// client explicitly saves schemaVersion 2 (a v1 payload rejects them as
// unknown keys — no forced upgrade).

export const DURATION_UNITS = [
  { key: 'hour', label: 'ساعت' },
  { key: 'day', label: 'روز' },
  { key: 'week', label: 'هفته' },
  { key: 'month', label: 'ماه' },
  { key: 'year', label: 'سال' },
];

export const CC_TIMING = [
  { key: 'constant', label: 'مداوم' },
  { key: 'intermittent', label: 'متناوب' },
  { key: 'morning', label: 'صبحگاهی' },
  { key: 'nocturnal', label: 'شبانه' },
  { key: 'exertional', label: 'با فعالیت' },
];

// وضعیت هر مورد جزئیات سابقهٔ بیماری (itemDetails).
export const PM_DETAIL_STATUS = [
  { key: 'active', label: 'فعال' },
  { key: 'controlled', label: 'کنترل‌شده' },
  { key: 'resolved', label: 'برطرف‌شده' },
  { key: 'unclear', label: 'نامشخص' },
];

export const MENOPAUSE_STATUS = [
  { key: 'pre', label: 'پیش از یائسگی' },
  { key: 'peri', label: 'حول یائسگی' },
  { key: 'post', label: 'یائسگی' },
  { key: 'unclear', label: 'نامشخص' },
];

// پرچم‌های هشدار — دستهٔ شکایت (redFlags).
export const RED_FLAG_CATEGORIES = [
  { key: 'headache', label: 'سردرد' },
  { key: 'chestPain', label: 'درد قفسهٔ سینه' },
  { key: 'weightLoss', label: 'کاهش وزن' },
  { key: 'dyspnea', label: 'تنگی نفس' },
  { key: 'bleeding', label: 'خون‌ریزی' },
  { key: 'other', label: 'سایر' },
];

export const RED_FLAG_PRESENT = [
  { key: 'no', label: 'خیر' },
  { key: 'yes', label: 'بله' },
  { key: 'unknown', label: 'نامشخص' },
];

// Past medical history — grouped only for the UI; the stored document keeps a
// flat item list.
export const PM_GROUPS = [
  {
    title: 'قلب و عروق',
    items: [
      { key: 'hypertension', label: 'پرفشاری خون' },
      { key: 'cad_anginf_mis', label: 'بیماری عروق کرونر/آنژین/سابقه سکته قلبی' },
      { key: 'heart_failure', label: 'نارسایی قلب' },
      { key: 'arrhythmia', label: 'آریتمی' },
      { key: 'stroke_tia', label: 'سکته مغزی/TIA' },
      { key: 'pad', label: 'بیماری عروق محیطی' },
    ],
  },
  {
    title: 'غدد و متابولیک',
    items: [
      { key: 'diabetes', label: 'دیابت' },
      { key: 'thyroid_disease', label: 'بیماری تیروئید' },
      { key: 'dyslipidemia', label: 'چربی خون' },
      { key: 'obesity_metabolic', label: 'چاقی/اختلال متابولیک' },
    ],
  },
  {
    title: 'تنفسی',
    items: [
      { key: 'asthma', label: 'آسم' },
      { key: 'copd', label: 'COPD/برونشیت مزمن' },
      { key: 'other_lung', label: 'سایر بیماری ریوی' },
    ],
  },
  {
    title: 'کلیه و ادرار',
    items: [
      { key: 'ckd', label: 'بیماری مزمن کلیه' },
      { key: 'kidney_stone', label: 'سنگ کلیه' },
      { key: 'other_urinary', label: 'بیماری مهم ادراری' },
    ],
  },
  {
    title: 'کبد و گوارش',
    items: [
      { key: 'liver_hepatitis', label: 'بیماری کبدی/هپاتیت' },
      { key: 'reflux_ulcer', label: 'رفلاکس/زخم' },
      { key: 'ibd_other_gi', label: 'بیماری التهابی روده یا مهم گوارشی' },
    ],
  },
  {
    title: 'عصبی',
    items: [
      { key: 'epilepsy', label: 'صرع/تشنج' },
      { key: 'migraine', label: 'میگرن' },
      { key: 'neuropathy', label: 'نوروپاتی' },
      { key: 'other_neuro', label: 'اختلال عصبی مهم' },
    ],
  },
  {
    title: 'خونی و انعقادی',
    items: [
      { key: 'anemia', label: 'کم‌خونی' },
      { key: 'bleeding_disorder', label: 'اختلال خون‌ریزی' },
      { key: 'dvt_pe', label: 'لخته/DVT/PE' },
      { key: 'coagulopathy', label: 'اختلال انعقاد' },
    ],
  },
  {
    title: 'ایمنی و روماتولوژی',
    items: [
      { key: 'autoimmune', label: 'بیماری خودایمنی' },
      { key: 'rheumatologic', label: 'بیماری روماتولوژیک' },
      { key: 'immunodeficiency_transplant', label: 'نقص ایمنی/پیوند' },
    ],
  },
  {
    title: 'سلامت روان (حساس)',
    sensitive: true,
    items: [
      { key: 'depression', label: 'افسردگی' },
      { key: 'anxiety', label: 'اضطراب' },
      { key: 'bipolar_other', label: 'دوقطبی یا وضعیت مرتبط دیگر' },
    ],
  },
  {
    title: 'عفونت‌های مهم',
    items: [
      { key: 'tb', label: 'سل' },
      { key: 'hiv', label: 'HIV' },
      { key: 'viral_hepatitis', label: 'هپاتیت ویروسی' },
      { key: 'other_chronic_infection', label: 'سایر عفونت‌های مزمن/مهم' },
    ],
  },
  {
    title: 'سرطان و سایر',
    items: [
      { key: 'cancer', label: 'سرطان/بدخیمی' },
      { key: 'other_major', label: 'بیماری مهم دیگر' },
    ],
  },
];

export const TRI_STATE = [
  { key: 'no', label: 'خیر' },
  { key: 'yes', label: 'بله' },
  { key: 'unclear', label: 'نامشخص' },
];

export const MED_KINDS = [
  { key: 'prescription', label: 'تجویزی' },
  { key: 'otc', label: 'بدون نسخه' },
  { key: 'supplement', label: 'مکمل/ویتامین' },
  { key: 'herbal', label: 'گیاهی' },
];

export const ADHERENCE = [
  { key: 'as_prescribed', label: 'طبق دستور' },
  { key: 'sometimes_forgets', label: 'گاهی فراموش می‌کند' },
  { key: 'irregular', label: 'مصرف نامنظم' },
  { key: 'possible_side_effect', label: 'عارضهٔ احتمالی' },
  { key: 'unclear', label: 'نامشخص' },
];

export const ALLERGY_STATUSES = [
  { key: 'none', label: 'ندارد' },
  { key: 'has', label: 'دارد' },
  { key: 'unclear', label: 'نامشخص' },
  { key: 'not_asked', label: 'پرسیده نشده' },
];

export const ALLERGY_CATEGORIES = [
  { key: 'drug', label: 'دارویی' },
  { key: 'food', label: 'غذایی' },
  { key: 'latex_other', label: 'لاتکس/مادهٔ دیگر' },
];

export const ALLERGY_REACTIONS = [
  { key: 'urticaria', label: 'کهیر' },
  { key: 'swelling', label: 'تورم' },
  { key: 'breathing_difficulty', label: 'تنگی نفس' },
  { key: 'gi_symptoms', label: 'علائم گوارشی' },
  { key: 'anaphylaxis', label: 'واکنش شدید/آنافیلاکسی' },
  { key: 'other', label: 'واکنش دیگر' },
];

export const SEVERITIES = [
  { key: 'mild', label: 'خفیف' },
  { key: 'moderate', label: 'متوسط' },
  { key: 'severe', label: 'شدت بالا' },
  { key: 'unclear', label: 'نامشخص' },
];

export const FAM_CONDITIONS = [
  { key: 'diabetes', label: 'دیابت' },
  { key: 'hypertension', label: 'پرفشاری خون' },
  { key: 'early_heart_disease', label: 'بیماری قلبی زودرس' },
  { key: 'stroke', label: 'سکته مغزی' },
  { key: 'cancer', label: 'سرطان' },
  { key: 'hereditary_genetic', label: 'بیماری ارثی/ژنتیکی' },
  { key: 'kidney_disease', label: 'بیماری کلیوی' },
  { key: 'other_major', label: 'بیماری مهم دیگر' },
];

export const RELATIONS = [
  { key: 'parent', label: 'والد' },
  { key: 'sibling', label: 'خواهر/برادر' },
  { key: 'child', label: 'فرزند' },
  { key: 'other', label: 'سایر' },
];

export const SMOKING = [
  { key: 'never', label: 'هرگز' },
  { key: 'former', label: 'قبلاً' },
  { key: 'current', label: 'فعلی' },
  { key: 'unclear', label: 'نامشخص' },
];

export const YES_NO_PREF = [
  { key: 'no', label: 'خیر' },
  { key: 'former', label: 'قبلاً' },
  { key: 'current', label: 'فعلی' },
  { key: 'prefer_not', label: 'ترجیح می‌دهم پاسخ ندهم' },
];

export const ACTIVITY = [
  { key: 'low', label: 'کم' },
  { key: 'moderate', label: 'متوسط' },
  { key: 'high', label: 'زیاد' },
];

export const DIET = [
  { key: 'balanced', label: 'متعادل' },
  { key: 'needs_review', label: 'نیازمند بررسی' },
  { key: 'unclear', label: 'نامشخص' },
];

export const SLEEP = [
  { key: 'satisfactory', label: 'رضایت‌بخش' },
  { key: 'problematic', label: 'مشکل‌دار' },
  { key: 'unclear', label: 'نامشخص' },
];

export const ROS_SYSTEMS = [
  {
    key: 'general', title: 'عمومی',
    symptoms: [
      { key: 'fever', label: 'تب' },
      { key: 'unintended_weight_loss', label: 'کاهش وزن ناخواسته' },
      { key: 'fatigue', label: 'خستگی' },
      { key: 'chills', label: 'لرز' },
      { key: 'appetite_loss', label: 'بی‌اشتهایی' },
    ],
  },
  {
    key: 'eyes_ears_throat', title: 'چشم / گوش / گلو',
    symptoms: [
      { key: 'vision_change', label: 'تغییر بینایی' },
      { key: 'eye_redness_pain', label: 'قرمزی/درد چشم' },
      { key: 'hearing_change', label: 'تغییر شنوایی' },
      { key: 'sore_throat', label: 'گلودرد' },
      { key: 'ear_pain', label: 'درد گوش' },
    ],
  },
  {
    key: 'cardiovascular', title: 'قلبی-عروقی',
    symptoms: [
      { key: 'chest_pain', label: 'درد قفسه سینه' },
      { key: 'palpitation', label: 'تپش قلب' },
      { key: 'leg_swelling', label: 'ورم پا' },
      { key: 'syncope', label: 'غش' },
      { key: 'exercise_intolerance', label: 'تحمل نکردن فعالیت' },
    ],
  },
  {
    key: 'respiratory', title: 'تنفسی',
    symptoms: [
      { key: 'cough', label: 'سرفه' },
      { key: 'shortness_of_breath', label: 'تنگی نفس' },
      { key: 'wheeze', label: 'خس‌خس' },
      { key: 'sputum', label: 'خلط' },
      { key: 'hemoptysis', label: 'خلط خونی' },
    ],
  },
  {
    key: 'gastrointestinal', title: 'گوارشی',
    symptoms: [
      { key: 'nausea', label: 'تهوع' },
      { key: 'vomiting', label: 'استفراغ' },
      { key: 'abdominal_pain', label: 'درد شکم' },
      { key: 'diarrhea', label: 'اسهال' },
      { key: 'constipation', label: 'یبوست' },
      { key: 'heartburn', label: 'سوزش سردل' },
      { key: 'blood_in_stool', label: 'خون در مدفوع' },
    ],
  },
  {
    key: 'genitourinary', title: 'ادراری-تناسلی',
    symptoms: [
      { key: 'dysuria', label: 'سوزش ادرار' },
      { key: 'frequency', label: 'تکرر ادرار' },
      { key: 'urgency', label: 'فوریت ادرار' },
      { key: 'incontinence', label: 'بی‌اختیاری' },
      { key: 'hematuria', label: 'خون در ادرار' },
      { key: 'flank_pain', label: 'درد پهلو' },
    ],
  },
  {
    key: 'musculoskeletal', title: 'عضلانی-اسکلتی',
    symptoms: [
      { key: 'joint_pain', label: 'درد مفصل' },
      { key: 'joint_swelling', label: 'تورم مفصل' },
      { key: 'muscle_pain', label: 'درد عضله' },
      { key: 'back_pain', label: 'درد کمر' },
      { key: 'morning_stiffness', label: 'خشگی صبحگاهی' },
    ],
  },
  {
    key: 'skin', title: 'پوستی',
    symptoms: [
      { key: 'rash', label: 'بثورات' },
      { key: 'itching', label: 'خارش' },
      { key: 'wound_healing_problem', label: 'مشکل ترمیم زخم' },
      { key: 'skin_discoloration', label: 'تغییر رنگ پوست' },
      { key: 'hair_loss', label: 'ریزش مو' },
    ],
  },
  {
    key: 'neurological', title: 'عصبی',
    symptoms: [
      { key: 'headache', label: 'سردرد' },
      { key: 'dizziness', label: 'سرگیجه' },
      { key: 'numbness', label: 'بی‌حسی' },
      { key: 'weakness', label: 'ضعف' },
      { key: 'seizure', label: 'تشنج' },
      { key: 'memory_change', label: 'تغییر حافظه' },
    ],
  },
  {
    key: 'endocrine', title: 'غددی',
    symptoms: [
      { key: 'heat_cold_intolerance', label: 'عدم تحمل گرما/سرما' },
      { key: 'excessive_thirst', label: 'تشنگی زیاد' },
      { key: 'frequent_urination', label: 'پرادراری' },
      { key: 'tremor', label: 'لرزش' },
      { key: 'neck_mass', label: 'توده گردن' },
    ],
  },
  {
    key: 'hematologic', title: 'خونی/لنفاوی',
    symptoms: [
      { key: 'easy_bruising', label: 'کبودی راحت' },
      { key: 'bleeding_tendency', label: 'تمایل به خون‌ریزی' },
      { key: 'pallor', label: 'رنگ‌پریدگی' },
      { key: 'lymph_node_swelling', label: 'بزرگی غدد لنفاوی' },
    ],
  },
  {
    key: 'psychiatric', title: 'روانی',
    symptoms: [
      { key: 'sleep_problem', label: 'مشکل خواب' },
      { key: 'mood_change', label: 'تغییر خلق' },
      { key: 'anxiety', label: 'اضطراب' },
      { key: 'sadness', label: 'غم/ناراحتی' },
      { key: 'concentration_problem', label: 'مشکل تمرکز' },
    ],
  },
];

export const ROS_STATUS = [
  { key: 'not_reported', label: 'بدون علامت گزارش‌شده' },
  { key: 'positive', label: 'علائم مثبت' },
  { key: 'not_asked', label: 'پرسیده نشده' },
];

// §9 — context-dependent block, shown only for female patients (never required).
export const PREGNANCY_STATUS = [
  { key: 'pregnant', label: 'باردار' },
  { key: 'not_pregnant', label: 'باردار نیست' },
  { key: 'unclear', label: 'نامشخص' },
];

// §10 — who gave the history and how dependable it is.
export const HISTORY_SOURCE = [
  { key: 'patient', label: 'خود بیمار' },
  { key: 'family', label: 'خانواده' },
  { key: 'caretaker', label: 'مراقب' },
  { key: 'records', label: 'پرونده/مدارک قبلی' },
  { key: 'other', label: 'سایر' },
];

export const HISTORY_RELIABILITY = [
  { key: 'reliable', label: 'قابل اعتماد' },
  { key: 'partially_reliable', label: 'تا حدی قابل اعتماد' },
  { key: 'unreliable', label: 'غیرقابل اعتماد' },
  { key: 'not_assessed', label: 'ارزیابی نشده' },
];

export const VACCINATION = [
  { key: 'recorded', label: 'ثبت‌شده/کامل' },
  { key: 'incomplete', label: 'ناقص' },
  { key: 'unknown', label: 'اطلاع دقیق نیست' },
];

// فهرست تختِ همهٔ آیتم‌های سابقهٔ بیماری (برای ویرایشگر itemDetails — همان
// کلیدهایی که سرور می‌پذیرد؛ گروه‌بندی فقط برای چیدمان چک‌لیست است).
export const PM_ALL_ITEMS = PM_GROUPS.flatMap((g) => g.items);

// An empty document — every value explicitly UNSET: no preselected positive,
// negative or "healthy" answers anywhere (product rule). شامل کلیدهای v2 هم
// هست (خالی) تا فرم همیشه controlled بماند؛ هنگام ذخیره، اگر هیچ فیلد v2
// پر نباشد نسخهٔ v1 تمیز فرستاده می‌شود (toV1Payload).
export function emptyHistory() {
  return {
    chiefComplaint: {
      category: '', otherDetail: '', symptoms: [], onset: '', course: '', severity: null,
      location: '', aggravating: '', relieving: '', note: '',
      character: '', radiation: '', durationValue: null, durationUnit: '', timing: '',
    },
    pastMedical: { items: [], noneKnown: false, unclear: false, otherDetail: '', itemDetails: [] },
    surgical: { surgeries: '', entries: [], hospitalizations: '', hospNote: '', trauma: '', transfusion: '', vaccination: '', vaccinationNote: '' },
    medications: { status: '', entries: [], adherence: '', stoppedNote: '' },
    allergies: { status: '', entries: [], },
    family: { entries: [], noneKnown: false, unclear: false },
    social: { smoking: '', smokingDetail: '', alcohol: '', substances: '', substanceDetail: '', activity: '', diet: '', sleep: '', occupation: '', packYears: '' },
    ros: Object.fromEntries(ROS_SYSTEMS.map((s) => [s.key, { status: '', symptoms: [] }])),
    womensHealth: { pregnancyStatus: '', lmpApprox: '', note: '', menopauseStatus: '', gravidity: '', parity: '' },
    historyMeta: { source: '', reliability: '' },
    redFlags: { category: '', checked: [] },
    note: '',
  };
}

// آیا سند از هیچ فیلد v2 استفاده کرده؟ (۰ معتبر است — فقط «خالی» یعنی بلااستفاده)
export function usesV2Fields(doc) {
  const cc = doc.chiefComplaint || {};
  const wh = doc.womensHealth || {};
  return !!(
    cc.character || cc.radiation || cc.timing || cc.durationUnit ||
    (cc.durationValue !== '' && cc.durationValue != null) ||
    (doc.pastMedical?.itemDetails || []).length > 0 ||
    (doc.social?.packYears !== '' && doc.social?.packYears != null) ||
    wh.menopauseStatus ||
    (wh.gravidity !== '' && wh.gravidity != null) ||
    (wh.parity !== '' && wh.parity != null) ||
    doc.redFlags?.category ||
    (doc.redFlags?.checked || []).length > 0 ||
    (doc.medications?.entries || []).some((e) => e.indication || e.atcCode)
  );
}

// همان سند بدون کلیدهای v2 — برای ذخیرهٔ تمیزِ v1 وقتی هیچ فیلد افزوده استفاده
// نشده (سرور v1 را با کلیدهای v2 رد می‌کند؛ ارتقای اجباری وجود ندارد).
export function toV1Payload(doc) {
  const { character, radiation, durationValue, durationUnit, timing, ...cc } = doc.chiefComplaint;
  const { itemDetails, ...pm } = doc.pastMedical;
  const { packYears, ...social } = doc.social;
  const { menopauseStatus, gravidity, parity, ...wh } = doc.womensHealth;
  const { redFlags, ...v1 } = doc;
  return {
    ...v1,
    chiefComplaint: cc,
    pastMedical: pm,
    social,
    womensHealth: wh,
    medications: {
      ...doc.medications,
      entries: (doc.medications.entries || []).map(({ indication, atcCode, ...e }) => e),
    },
  };
}

export const labelFor = (options, key) => options.find((o) => o.key === key)?.label || key;
