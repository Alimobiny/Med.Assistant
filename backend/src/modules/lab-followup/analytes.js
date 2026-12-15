// واژه‌نامهٔ آنالیت‌های آزمایشگاه (research pass 2026-11-02، پیشنهاد ۳) —
// the LOCAL canonical analyte dictionary that stops lab-trend fragmentation:
// «قند خون ناشتا» / «FBS» / «Fasting Glucose» are three spellings of ONE
// analyte and must land on ONE trend line.
//
// Doctrine:
//   * Pragmatic and LOCAL — LOINC in spirit, not a LOINC import. `loinc`
//     carries the well-known code where it was certain at curation time;
//     '' means "no certain code yet" (full LOINC mapping stays optional and
//     later — nothing here fetches or validates against any external list).
//   * The dictionary only ever GROUPS and LABELS. It never interprets values,
//     never compares against reference ranges and never infers abnormality —
//     the §5 rule of migrations 025/033 applies unchanged.
//   * `unit` is a display hint for humans (what Iranian labs usually print);
//     the stored unit of each result stays the source of truth for charts.
//   * Matching is EXACT on the normalized form (below) — deliberately not
//     substring/prefix. A composite title like «CBC و CRP» or «آزمایش ویزیت الف»
//     maps to NOTHING ('' analyte_key) and keeps grouping by its own title,
//     exactly as before this dictionary existed.
//
// Deterministic, zero dependencies, safe to import anywhere (no DB import).

// Titles are normalized to a COMPACT CANONICAL FORM before comparison:
//   1. lowercase (Latin; Persian has no case);
//   2. Arabic homoglyphs fold to Persian: ي→ی, ك→ک;
//   3. Persian (۰-۹) and Arabic-Indic (٠-٩) digits map to ASCII 0-9, so
//      «HbA۱c» equals "HbA1c";
//   4. combining marks (ٔ ؤ اعراب) are dropped;
//   5. everything that is not an ASCII letter/digit or an Arabic-block letter
//      is dropped — spaces, punctuation, ZWNJ (نیم‌فاصله), brackets, dashes.
//      So «تری‌گلیسیرید» == «تری گلیسیرید» == «تریگلیسیرید» and
//      "F.B.S" == "FBS". Two spellings collide ONLY if their bare letter
//      sequences are identical, which keeps the match set auditable.
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeTitle(value) {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9\u0600-\u06FF]/g, '');
}

// The ~30 GP-common analytes (Iranian primary-care panels). Labels are the
// canonical DISPLAY names the trend line and the assistant prompt show —
// Persian where Persian is canonical, the Latin abbreviation where Iranian
// lab printouts use it. glucose_fasting and hemoglobin labels are the plain
// titles the existing suites already display, so a mapped trend's title is
// byte-identical to what those tests pin.
export const ANALYTES = [
  {
    key: 'glucose_fasting', label: 'قند خون ناشتا', loinc: '1558-6', unit: 'mg/dL',
    match: ['قند خون ناشتا', 'قند ناشتا', 'قند صبحگاهی', 'FBS', 'Fasting Glucose', 'Fasting Blood Glucose', 'Fasting Blood Sugar', 'Fasting Plasma Glucose', 'FPG'],
  },
  {
    key: 'glucose_random', label: 'قند خون', loinc: '2339-0', unit: 'mg/dL',
    match: ['قند خون', 'قند تصادفی', 'قند خون تصادفی', 'Glucose', 'Blood Glucose', 'Blood Sugar', 'Random Glucose', 'Random Blood Sugar', 'Random Blood Glucose', 'RBS'],
  },
  {
    key: 'hba1c', label: 'هموگلوبین گلیکوزیله', loinc: '4548-4', unit: '%',
    match: ['هموگلوبین گلیکوزیله', 'هموگلوبین گلیکاته', 'هموگلوبین گلیکاسیته', 'هموگلوبین A1c', 'HbA1c', 'Hemoglobin A1c', 'Glycated Hemoglobin', 'Glycosylated Hemoglobin', 'A1c'],
  },
  {
    key: 'hemoglobin', label: 'هموگلوبین', loinc: '718-7', unit: 'g/dL',
    match: ['هموگلوبین', 'هموگلوبین خون', 'Hemoglobin', 'HGB', 'Hb'],
  },
  {
    key: 'wbc', label: 'لکوسیت', loinc: '6690-2', unit: '×10^9/L',
    match: ['لکوسیت', 'شمارش لکوسیت', 'گویچه سفید', 'WBC', 'WBC Count', 'White Blood Cell', 'White Blood Cells', 'Leukocytes', 'Leukocyte Count'],
  },
  {
    key: 'platelets', label: 'پلاکت', loinc: '777-3', unit: '×10^9/L',
    match: ['پلاکت', 'شمارش پلاکت', 'Platelets', 'Platelet', 'Platelet Count', 'PLT', 'Thrombocytes'],
  },
  {
    key: 'hematocrit', label: 'هماتوکریت', loinc: '4544-3', unit: '%',
    match: ['هماتوکریت', 'Hematocrit', 'HCT'],
  },
  {
    key: 'mcv', label: 'MCV', loinc: '787-2', unit: 'fL',
    match: ['حجم متوسط گویچه سرخ', 'حجم متوسط گلبول قرمز', 'میانگین حجم گلبول قرمز', 'MCV', 'Mean Corpuscular Volume'],
  },
  {
    key: 'creatinine', label: 'کراتینین', loinc: '2160-0', unit: 'mg/dL',
    match: ['کراتینین', 'کراتینین خون', 'Creatinine', 'Serum Creatinine'],
  },
  {
    key: 'bun', label: 'اوره', loinc: '6299-2', unit: 'mg/dL',
    match: ['اوره', 'اوره خون', 'نیتروژن اوره خون', 'نیتروژن اوره', 'BUN', 'Blood Urea Nitrogen', 'Urea Nitrogen', 'Urea'],
  },
  {
    key: 'uric_acid', label: 'اسید اوریک', loinc: '3084-1', unit: 'mg/dL',
    match: ['اسید اوریک', 'اوریک اسید', 'Uric Acid', 'Serum Uric Acid', 'Urate'],
  },
  {
    key: 'cholesterol_total', label: 'کلسترول توتال', loinc: '2093-3', unit: 'mg/dL',
    match: ['کلسترول', 'کلسترول توتال', 'کلسترول کل', 'Cholesterol', 'Total Cholesterol', 'TC'],
  },
  {
    key: 'cholesterol_ldl', label: 'کلسترول LDL', loinc: '13457-7', unit: 'mg/dL',
    match: ['کلسترول بد', 'کلسترول LDL', 'LDL', 'LDL Cholesterol', 'Cholesterol LDL', 'LDL-C', 'Low Density Lipoprotein'],
  },
  {
    key: 'cholesterol_hdl', label: 'کلسترول HDL', loinc: '2085-9', unit: 'mg/dL',
    match: ['کلسترول خوب', 'کلسترول HDL', 'HDL', 'HDL Cholesterol', 'Cholesterol HDL', 'HDL-C', 'High Density Lipoprotein'],
  },
  {
    key: 'triglycerides', label: 'تری‌گلیسیرید', loinc: '2571-8', unit: 'mg/dL',
    match: ['تری گلیسیرید', 'تریگلیسیرید', 'Triglycerides', 'Triglyceride', 'Serum Triglyceride', 'TG', 'Trig'],
  },
  {
    key: 'alt', label: 'ALT', loinc: '1742-6', unit: 'U/L',
    match: ['ALT', 'SGPT', 'Alanine Aminotransferase', 'Alanine Transaminase', 'آلانین آمینوترانسفراز', 'آلانین ترانسفراز'],
  },
  {
    key: 'ast', label: 'AST', loinc: '1920-8', unit: 'U/L',
    match: ['AST', 'SGOT', 'Aspartate Aminotransferase', 'Aspartate Transaminase', 'آسپارتات آمینوترانسفراز'],
  },
  {
    key: 'alp', label: 'فسفاتاز قلیایی', loinc: '6768-6', unit: 'U/L',
    match: ['فسفاتاز قلیایی', 'ALP', 'Alkaline Phosphatase', 'Alk Phos'],
  },
  {
    key: 'bilirubin_total', label: 'بیلی‌روبین توتال', loinc: '1975-2', unit: 'mg/dL',
    match: ['بیلی روبین', 'بیلی روبین توتال', 'بیلی روبین کل', 'Bilirubin', 'Total Bilirubin', 'Bilirubin Total', 'TBIL'],
  },
  {
    key: 'tsh', label: 'TSH', loinc: '3016-3', unit: 'mIU/L',
    match: ['TSH', 'Thyroid Stimulating Hormone', 'Thyrotropin', 'هورمون محرک تیروئید', 'هورمون محرکه تیروئید'],
  },
  {
    key: 'ft4', label: 'T4 آزاد', loinc: '3024-7', unit: 'ng/dL',
    match: ['FT4', 'Free T4', 'T4 Free', 'Free Thyroxine', 'Thyroxine Free', 'T4 آزاد', 'تیروکسین آزاد'],
  },
  {
    key: 'iron', label: 'آهن سرم', loinc: '2502-3', unit: 'µg/dL',
    match: ['آهن', 'آهن خون', 'آهن سرم', 'Iron', 'Serum Iron', 'FE'],
  },
  {
    key: 'ferritin', label: 'فریتین', loinc: '2276-4', unit: 'ng/mL',
    match: ['فریتین', 'فرریتین', 'Ferritin'],
  },
  {
    // 25-OH vitamin D: the mass/volume LOINC family has several members
    // (total vs D3, mass vs molar); none was certain enough at curation
    // time, so loinc stays empty by the dictionary's own rule.
    key: 'vitamin_d', label: 'ویتامین D', loinc: '', unit: 'ng/mL',
    match: ['ویتامین D', 'ویتامین دی', 'Vitamin D', 'Vit D', '25 Hydroxyvitamin D', '25-Hydroxyvitamin D', '25 OH Vitamin D', '25 OH D'],
  },
  {
    key: 'crp', label: 'CRP', loinc: '1988-5', unit: 'mg/L',
    match: ['CRP', 'C Reactive Protein', 'C-Reactive Protein', 'HS CRP', 'HSCRP', 'High Sensitivity C Reactive Protein', 'سی آر پی'],
  },
  {
    key: 'esr', label: 'ESR', loinc: '4537-7', unit: 'mm/hr',
    match: ['ESR', 'Erythrocyte Sedimentation Rate', 'Sedimentation Rate', 'Sed Rate', 'سرعت رسوب خون', 'سرعت رسوب گلبول قرمز', 'سرعت رسوب گلبول های قرمز', 'سرعت ته نشینی'],
  },
  {
    key: 'sodium', label: 'سدیم', loinc: '2951-2', unit: 'mmol/L',
    match: ['سدیم', 'سدیم سرم', 'Sodium', 'NA'],
  },
  {
    key: 'potassium', label: 'پتاسیم', loinc: '2823-3', unit: 'mmol/L',
    match: ['پتاسیم', 'پتاسیم سرم', 'Potassium', 'K'],
  },
  {
    key: 'calcium', label: 'کلسیم', loinc: '17861-6', unit: 'mg/dL',
    match: ['کلسیم', 'کلسیم سرم', 'کلسیم توتال', 'Calcium', 'Total Calcium', 'CA'],
  },
  {
    key: 'psa', label: 'PSA', loinc: '2857-1', unit: 'ng/mL',
    match: ['PSA', 'PSA Total', 'Prostate Specific Antigen', 'آنتی ژن اختصاصی پروستات', 'آنتی ژن پروستات'],
  },
  {
    // Albuminuria screening: uACR and its common shorthands share ONE trend
    // line by design (the task's own grouping); the entry's unit is the
    // ratio's usual print, individual results keep their own stored units.
    key: 'uacr', label: 'نسبت آلبومین به کراتینین ادرار', loinc: '9318-7', unit: 'mg/g',
    match: ['نسبت آلبومین به کراتینین ادرار', 'آلبومین ادرار', 'آلبومین ادراری', 'میکروآلبومین', 'UACR', 'ACR', 'Urine Albumin', 'Urine Microalbumin', 'Microalbumin', 'Albumin Creatinine Ratio', 'Urine Albumin Creatinine Ratio', 'Microalbumin Creatinine Ratio'],
  },
];

// Lookup structures, built ONCE at import: normalized-variant → entry, and
// key → entry. First entry wins if a variant ever repeated — the integrity
// test in test/lab-analyte.test.js pins that this never happens.
const MATCH_INDEX = new Map();
for (const analyte of ANALYTES) {
  for (const variant of analyte.match) {
    const normalized = normalizeTitle(variant);
    if (normalized !== '' && !MATCH_INDEX.has(normalized)) MATCH_INDEX.set(normalized, analyte);
  }
}

const BY_KEY = new Map(ANALYTES.map((analyte) => [analyte.key, analyte]));

// The canonical-grouping entry point: a request TITLE resolves to its
// analyte's { key, label } — or null when the title is not in the dictionary
// (unmapped titles keep grouping by their own trimmed title, exactly as
// before migration 038).
export function canonicalAnalyteKey(title) {
  const normalized = normalizeTitle(title);
  if (normalized === '') return null;
  const analyte = MATCH_INDEX.get(normalized);
  return analyte ? { key: analyte.key, label: analyte.label } : null;
}

// Reverse lookup for readers that already hold a stored analyte_key (the
// trend builder below): the dictionary entry, or null for ''/unknown keys.
export function analyteByKey(key) {
  return BY_KEY.get(key) || null;
}
