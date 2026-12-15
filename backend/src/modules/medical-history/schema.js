// «شرح حال پزشکی» — server-side validator for the structured history form.
// Mirrors modules/knowledge/contentSchema.js: strict whitelist, enum checks,
// length caps, and the mutual-exclusion rules the mission demands. The option
// LABELS live in the frontend (utils/medicalHistoryOptions.js); this file only
// knows the machine keys, so label wording can evolve without a migration.

// Versioning is IN the JSON document, not the database: the row keeps whatever
// version the writer sent (schema_version column), so v2 needs no migration.
// v1 remains the BASE version — an untouched document still saves as v1 (no
// forced upgrade); v2 (2026-11-02) is purely additive and its keys are
// accepted ONLY when the client explicitly sends schemaVersion:2.
export const HISTORY_SCHEMA_VERSION = 1;
export const SUPPORTED_HISTORY_VERSIONS = [1, 2];

const cap = (max) => (v) => typeof v === 'string' && v.trim().length <= max;

function str(max) {
  return { check: (v) => v === '' || cap(max)(v), normalize: (v) => String(v ?? '').trim() };
}

function enumIn(list) {
  return { check: (v) => v === '' || list.includes(v), normalize: (v) => String(v ?? '') };
}

// Numeric-or-empty rule: '' → emptyAs (null for durationValue, '' for the
// ''|number fields), otherwise a finite number inside [min, max].
function num(min, max, emptyAs = null) {
  return { num: [min, max], emptyAs };
}

// '' or exactly four digits — Gregorian (1967) and Jalali (1394) both fit.
const year4 = () => ({
  check: (v) => v.trim() === '' || /^\d{4}$/.test(v.trim()),
  normalize: (v) => String(v ?? '').trim(),
});

const CC_CATEGORIES = [
  'pain', 'fever_chills', 'weakness_fatigue', 'headache_dizziness', 'respiratory',
  'cardiac', 'gastrointestinal', 'urinary', 'skin', 'neurological', 'mood_sleep',
  'chronic_followup', 'checkup', 'other',
];
const ASSOC_SYMPTOMS = [
  'fever', 'weight_loss', 'night_sweats', 'appetite_loss', 'chills',
  'nausea', 'vomiting', 'dizziness', 'palpitation', 'shortness_of_breath',
];
// Exported only so the prescription-context test can pin PM_ITEM_LABELS
// against this list (a new key without a label would silently go unseen by
// the prescribing engine).
export const PM_ITEMS = [
  // cardiovascular
  'hypertension', 'cad_anginf_mis', 'heart_failure', 'arrhythmia', 'stroke_tia', 'pad',
  // endocrine / metabolic
  'diabetes', 'thyroid_disease', 'dyslipidemia', 'obesity_metabolic',
  // respiratory
  'asthma', 'copd', 'other_lung',
  // renal / urinary
  'ckd', 'kidney_stone', 'other_urinary',
  // liver / GI
  'liver_hepatitis', 'reflux_ulcer', 'ibd_other_gi',
  // neurologic
  'epilepsy', 'migraine', 'neuropathy', 'other_neuro',
  // hematologic
  'anemia', 'bleeding_disorder', 'dvt_pe', 'coagulopathy',
  // immune / rheumatology
  'autoimmune', 'rheumatologic', 'immunodeficiency_transplant',
  // mental health (sensitive)
  'depression', 'anxiety', 'bipolar_other',
  // notable infections
  'tb', 'hiv', 'viral_hepatitis', 'other_chronic_infection',
  // oncology / other
  'cancer', 'other_major',
];
// برچسب دوزبانیِ هر آیتم سابقهٔ بیماری — ورودی موتور هشدار نسخه (M17، ۱۴۰۵/آذر).
// The structured history stores PM items as machine keys; the prescription
// engine (modules/prescriptions) matches chart strings by regex against the
// conditions a patient carries. Before this map the engine only ever saw the
// LEGACY free-text `patient_conditions` rows, so a disease recorded here —
// the richer, newer form — was invisible at prescribing time (two sources of
// truth; the M17 review's P0). Every label carries the Persian AND the Latin
// term so a rule pattern written in either language fires. Labels are display
// strings too (the prescriptions banner lists them), so keep them clinical and
// plain. A new PM_ITEMS key MUST be added here as well — test
// prescriptions-context pins the two lists against each other.
export const PM_ITEM_LABELS = Object.freeze({
  hypertension: 'فشار خون بالا / پرفشاری خون (hypertension)',
  cad_anginf_mis: 'بیماری عروق کرونر / آنژین / سابقهٔ سکتهٔ قلبی',
  heart_failure: 'نارسایی قلبی (heart failure)',
  arrhythmia: 'آریتمی قلبی',
  stroke_tia: 'سابقهٔ سکتهٔ مغزی / حملهٔ ایسکمیک گذرا (TIA)',
  pad: 'بیماری شریان‌های محیطی',
  diabetes: 'دیابت (diabetes)',
  thyroid_disease: 'بیماری تیروئید',
  dyslipidemia: 'دیس‌لیپیدمی (چربی خون بالا)',
  obesity_metabolic: 'چاقی / سندرم متابولیک',
  asthma: 'آسم',
  copd: 'بیماری انسدادی مزمن ریه (COPD)',
  other_lung: 'بیماری ریوی دیگر',
  ckd: 'بیماری مزمن کلیه / نارسایی کلیه (CKD)',
  kidney_stone: 'سنگ کلیه',
  other_urinary: 'بیماری ادراری دیگر',
  liver_hepatitis: 'بیماری کبدی / هپاتیت',
  reflux_ulcer: 'رفلاکس معده-مری / زخم گوارشی (peptic ulcer)',
  ibd_other_gi: 'بیماری التهابی روده / بیماری گوارشی دیگر',
  epilepsy: 'صرع / تشنج',
  migraine: 'میگرن',
  neuropathy: 'نوروپاتی',
  other_neuro: 'بیماری عصبی دیگر',
  anemia: 'کم‌خونی (anemia)',
  bleeding_disorder: 'اختلال خونریزی',
  dvt_pe: 'سابقهٔ ترومبوز وریدی / آمبولی ریه',
  coagulopathy: 'اختلال انعقاد (کواگولوپاتی)',
  autoimmune: 'بیماری خودایمنی',
  rheumatologic: 'بیماری روماتولوژیک',
  immunodeficiency_transplant: 'نقص ایمنی / سابقهٔ پیوند',
  depression: 'افسردگی',
  anxiety: 'اضطراب',
  bipolar_other: 'دوقطبی / اختلال خلقی دیگر',
  tb: 'سل (توبرکلوز)',
  hiv: 'HIV (ویروس نقص ایمنی)',
  viral_hepatitis: 'هپاتیت ویروسی',
  other_chronic_infection: 'عفونت مزمن دیگر',
  cancer: 'سرطان / بدخیمی',
  other_major: 'بیماری مهم دیگر',
});

const TRI_STATE = ['no', 'yes', 'unclear'];
const MED_KINDS = ['prescription', 'otc', 'supplement', 'herbal'];
const ADHERENCE = ['as_prescribed', 'sometimes_forgets', 'irregular', 'possible_side_effect', 'unclear'];
const ALLERGY_STATUSES = ['none', 'has', 'unclear', 'not_asked'];
const ALLERGY_CATEGORIES = ['drug', 'food', 'latex_other'];
const ALLERGY_REACTIONS = ['urticaria', 'swelling', 'breathing_difficulty', 'gi_symptoms', 'anaphylaxis', 'other'];
const SEVERITIES = ['mild', 'moderate', 'severe', 'unclear'];
const FAM_CONDITIONS = [
  'diabetes', 'hypertension', 'early_heart_disease', 'stroke', 'cancer',
  'hereditary_genetic', 'kidney_disease', 'other_major',
];
const RELATIONS = ['parent', 'sibling', 'child', 'other'];
const SMOKING = ['never', 'former', 'current', 'unclear'];
const YES_NO_PREF = ['no', 'former', 'current', 'prefer_not'];
const ACTIVITY = ['low', 'moderate', 'high'];
const DIET = ['balanced', 'needs_review', 'unclear'];
const SLEEP = ['satisfactory', 'problematic', 'unclear'];
const ROS_SYSTEMS = [
  'general', 'eyes_ears_throat', 'cardiovascular', 'respiratory', 'gastrointestinal',
  'genitourinary', 'musculoskeletal', 'skin', 'neurological', 'endocrine', 'hematologic', 'psychiatric',
];
const ROS_SYMPTOMS = {
  general: ['fever', 'unintended_weight_loss', 'fatigue', 'chills', 'appetite_loss'],
  eyes_ears_throat: ['vision_change', 'eye_redness_pain', 'hearing_change', 'sore_throat', 'ear_pain'],
  cardiovascular: ['chest_pain', 'palpitation', 'leg_swelling', 'syncope', 'exercise_intolerance'],
  respiratory: ['cough', 'shortness_of_breath', 'wheeze', 'sputum', 'hemoptysis'],
  gastrointestinal: ['nausea', 'vomiting', 'abdominal_pain', 'diarrhea', 'constipation', 'heartburn', 'blood_in_stool'],
  genitourinary: ['dysuria', 'frequency', 'urgency', 'incontinence', 'hematuria', 'flank_pain'],
  musculoskeletal: ['joint_pain', 'joint_swelling', 'muscle_pain', 'back_pain', 'morning_stiffness'],
  skin: ['rash', 'itching', 'wound_healing_problem', 'skin_discoloration', 'hair_loss'],
  neurological: ['headache', 'dizziness', 'numbness', 'weakness', 'seizure', 'memory_change'],
  endocrine: ['heat_cold_intolerance', 'excessive_thirst', 'frequent_urination', 'tremor', 'neck_mass'],
  hematologic: ['easy_bruising', 'bleeding_tendency', 'pallor', 'lymph_node_swelling'],
  psychiatric: ['sleep_problem', 'mood_change', 'anxiety', 'sadness', 'concentration_problem'],
};
const ROS_STATUS = ['not_reported', 'positive', 'not_asked'];

// v2 (2026-11-02) additive option lists — machine keys only; the Persian
// labels live in the frontend catalog exactly like every list above.
const DURATION_UNITS = ['hour', 'day', 'week', 'month', 'year'];
const CC_TIMING = ['constant', 'intermittent', 'morning', 'nocturnal', 'exertional'];
const PM_DETAIL_STATUS = ['active', 'controlled', 'resolved', 'unclear'];
const MENOPAUSE_STATUS = ['pre', 'peri', 'post', 'unclear'];
const RED_FLAG_CATEGORIES = ['headache', 'chestPain', 'weightLoss', 'dyspnea', 'bleeding', 'other'];
const RED_FLAG_PRESENT = ['no', 'yes', 'unknown'];

// --- helpers -------------------------------------------------------------
function fail(error) {
  return { ok: false, error };
}

function parseEnumList(value, list, max, label) {
  if (!Array.isArray(value)) return fail(`${label} نامعتبر است.`);
  if (value.length > max) return fail(`${label} تعداد موارد بیش از حد مجاز است.`);
  const seen = new Set();
  for (const v of value) {
    if (!list.includes(v)) return fail(`${label} شامل مقدار نامعتبر است.`);
    if (seen.has(v)) return fail(`${label} مقدار تکراری دارد.`);
    seen.add(v);
  }
  return { ok: true, value };
}

// --- section parsers -----------------------------------------------------
const SECTIONS = {
  chiefComplaint: {
    fields: {
      category: enumIn(CC_CATEGORIES),
      otherDetail: str(200),
      symptoms: { list: [ASSOC_SYMPTOMS, 10] },
      onset: enumIn(['sudden', 'gradual']),
      course: enumIn(['improving', 'stable', 'worsening', 'relapsing']),
      severity: { int: [0, 10] },
      location: str(120),
      aggravating: str(200),
      relieving: str(200),
      note: str(500),
    },
  },
  pastMedical: {
    fields: {
      items: { list: [PM_ITEMS, 40] },
      noneKnown: { bool: true },
      unclear: { bool: true },
      otherDetail: str(200),
    },
    exclude: (v) => v.noneKnown && v.items.length > 0,
    excludeError: 'در سابقهٔ بیماری‌ها، «هیچ‌کدام شناخته‌شده نیست» نمی‌تواند همراه انتخاب‌های دیگر بماند.',
  },
  surgical: {
    fields: {
      surgeries: enumIn(TRI_STATE),
      entries: { rows: [{ type: str(80), year: str(10) }], max: 10 },
      hospitalizations: enumIn(TRI_STATE),
      hospNote: str(200),
      trauma: enumIn(TRI_STATE),
      transfusion: enumIn(TRI_STATE),
      vaccination: enumIn(['recorded', 'incomplete', 'unknown']),
      vaccinationNote: str(200),
    },
  },
  medications: {
    fields: {
      status: enumIn(TRI_STATE),
      entries: { rows: [{ name: str(120), dose: str(60), frequency: str(60), kind: enumIn(MED_KINDS) }], max: 20 },
      adherence: enumIn(ADHERENCE),
      stoppedNote: str(300),
    },
  },
  allergies: {
    fields: {
      status: enumIn(ALLERGY_STATUSES),
      entries: { rows: [{ allergen: str(80), category: enumIn(ALLERGY_CATEGORIES), reaction: enumIn(ALLERGY_REACTIONS), severity: enumIn(SEVERITIES), note: str(200) }], max: 20 },
    },
  },
  family: {
    fields: {
      entries: { rows: [{ condition: enumIn(FAM_CONDITIONS), relation: enumIn(RELATIONS), ageAtOnset: str(10) }], max: 15 },
      noneKnown: { bool: true },
      unclear: { bool: true },
    },
    exclude: (v) => v.noneKnown && v.entries.length > 0,
    excludeError: 'در سابقهٔ خانوادگی، «بدون سابقهٔ شناخته‌شده» نمی‌تواند همراه موارد انتخاب‌شده بماند.',
  },
  social: {
    fields: {
      smoking: enumIn(SMOKING),
      smokingDetail: str(120),
      alcohol: enumIn(YES_NO_PREF),
      substances: enumIn(YES_NO_PREF),
      substanceDetail: str(120),
      activity: enumIn(ACTIVITY),
      diet: enumIn(DIET),
      sleep: enumIn(SLEEP),
      occupation: str(120),
    },
  },
  ros: { ros: true },
  note: { note: true },
  // §9 of the product spec: context-dependent fields shown ONLY when clinically
  // appropriate (the UI shows this section for female patients); never a hard
  // requirement. Stored as '' when not applicable/asked.
  womensHealth: {
    fields: {
      pregnancyStatus: enumIn(['pregnant', 'not_pregnant', 'unclear']),
      lmpApprox: str(60),
      note: str(500),
    },
  },
  // §10: source/reliability of the history (who gave it, how dependable).
  historyMeta: {
    fields: {
      source: enumIn(['patient', 'family', 'caretaker', 'records', 'other']),
      reliability: enumIn(['reliable', 'partially_reliable', 'unreliable', 'not_assessed']),
    },
  },
};

function parseSection(raw, spec, label) {
  const out = {};
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) return fail(`${label} نامعتبر است.`);
    const unknown = Object.keys(raw).filter((k) => !Object.prototype.hasOwnProperty.call(spec.fields, k));
    if (unknown.length > 0) return fail(`${label}: فیلد ناشناخته ${unknown[0]}`);
  }
  for (const [key, rule] of Object.entries(spec.fields || {})) {
    const value = raw ? raw[key] : undefined;
    if (rule.list) {
      const r = parseEnumList(value === undefined ? [] : value, rule.list[0], rule.list[1], `${label}: ${key}`);
      if (!r.ok) return r;
      out[key] = r.value;
    } else if (rule.rows) {
      const rows = value === undefined ? [] : value;
      if (!Array.isArray(rows) || rows.length > rule.max) return fail(`${label}: ${key} نامعتبر است.`);
      const parsedRows = [];
      for (const row of rows) {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) return fail(`${label}: ${key} نامعتبر است.`);
        const unknown = Object.keys(row).filter((k) => !rule.rows[0][k]);
        if (unknown.length > 0) return fail(`${label}: فیلد ناشناخته ${unknown[0]}`);
        const parsed = {};
        for (const [rk, rrule] of Object.entries(rule.rows[0])) {
          const rv = row[rk] === undefined ? '' : row[rk];
          if (!rrule.check(rv)) return fail(`${label}: مقدار نامعتبر در ${key}`);
          parsed[rk] = rrule.normalize(rv);
        }
        parsedRows.push(parsed);
      }
      out[key] = parsedRows;
    } else if (rule.bool) {
      out[key] = value === true;
    } else if (rule.int) {
      const [min, max] = rule.int;
      const n = value === undefined || value === null || value === '' ? null : Number(value);
      if (n !== null && (!Number.isInteger(n) || n < min || n > max)) return fail(`${label}: شدت باید عدد ${min} تا ${max} باشد.`);
      out[key] = n;
    } else if (rule.num) {
      const [min, max] = rule.num;
      const n = value === undefined || value === null || value === '' ? null : Number(value);
      if (n !== null && (!Number.isFinite(n) || n < min || n > max)) {
        return fail(`${label}: مقدار ${key} باید عددی بین ${min} تا ${max} باشد.`);
      }
      out[key] = n === null ? rule.emptyAs : n;
    } else if (rule.check) {
      const s = value === undefined || value === null ? '' : String(value);
      if (!rule.check(s)) return fail(`${label}: مقدار نامعتبر در ${key}`);
      out[key] = rule.normalize(s);
    }
  }
  if (spec.exclude && spec.exclude(out)) return fail(spec.excludeError);
  return { ok: true, value: out };
}

function parseRos(raw) {
  const out = {};
  for (const sys of ROS_SYSTEMS) {
    const g = raw && typeof raw[sys] === 'object' && raw[sys] !== null ? raw[sys] : {};
    const unknown = Object.keys(g).filter((k) => !['status', 'symptoms'].includes(k));
    if (unknown.length > 0) return fail(`ROS: فیلد ناشناخته ${unknown[0]}`);
    const status = g.status === undefined ? '' : g.status;
    // '' = the group was never touched — allowed and distinct from an explicit
    // «پرسیده نشده»; forcing every system to an explicit answer would fake a
    // completed review the clinician never did.
    if (status !== '' && !ROS_STATUS.includes(status)) return fail('ROS: وضعیت نامعتبر است.');
    const r = parseEnumList(g.symptoms === undefined ? [] : g.symptoms, ROS_SYMPTOMS[sys], 8, `ROS ${sys}`);
    if (!r.ok) return r;
    out[sys] = { status, symptoms: r.value };
  }
  return { ok: true, value: out };
}

// --- v2 (2026-11-02) additive overlay --------------------------------------
// The v2 keys ride ON TOP of the v1 sections: same whitelist discipline, same
// enums/caps — they are simply unknown to a v1 payload (rejected there), and a
// v1 document never gains v2 keys on save (no forced upgrade). itemDetails.item
// must be a key of the very same PM list above; medication rows gain only two
// optional strings.
const V2_CC_FIELDS = {
  character: str(200),
  radiation: str(200),
  durationValue: num(0, 1000),
  durationUnit: enumIn(DURATION_UNITS),
  timing: enumIn(CC_TIMING),
};
const V2_ITEM_DETAIL_ROW = {
  item: enumIn(PM_ITEMS),
  yearDiagnosed: year4(),
  status: enumIn(PM_DETAIL_STATUS),
  note: str(300),
};
const V2_MED_ENTRY_FIELDS = { indication: str(200), atcCode: str(20) };

// پرچم‌های هشدار (بخش جدید v2): چک‌لیست هشدارِ دستهٔ شکایت — مکمل قضاوت
// پزشک، نه جایگزین آن. «present» خالی یعنی پرسیده نشده، نه «ندارد»؛
// هیچ پاسخی الزامی نیست و این بخش هرگز سند را «مثبت» اعلام نمی‌کند.
function sectionsFor(version) {
  if (version !== 2) return SECTIONS;
  const medEntries = SECTIONS.medications.fields.entries;
  return {
    ...SECTIONS,
    chiefComplaint: { fields: { ...SECTIONS.chiefComplaint.fields, ...V2_CC_FIELDS } },
    pastMedical: {
      ...SECTIONS.pastMedical,
      fields: { ...SECTIONS.pastMedical.fields, itemDetails: { rows: [V2_ITEM_DETAIL_ROW], max: 40 } },
    },
    medications: {
      ...SECTIONS.medications,
      fields: {
        ...SECTIONS.medications.fields,
        entries: { rows: [{ ...medEntries.rows[0], ...V2_MED_ENTRY_FIELDS }], max: medEntries.max },
      },
    },
    social: { fields: { ...SECTIONS.social.fields, packYears: num(0, 500, '') } },
    womensHealth: {
      fields: {
        ...SECTIONS.womensHealth.fields,
        menopauseStatus: enumIn(MENOPAUSE_STATUS),
        gravidity: num(0, 30, ''),
        parity: num(0, 30, ''),
      },
    },
    redFlags: {
      fields: {
        category: enumIn(RED_FLAG_CATEGORIES),
        checked: { rows: [{ flag: str(200), present: enumIn(RED_FLAG_PRESENT) }], max: 30 },
      },
    },
  };
}

// Validate (and normalize) a whole history document. Unknown sections or
// fields are rejected — a typo'd key surfaces as 400, never silently dropped.
// The optional version (1 default) decides which overlay applies: v2 keys are
// accepted only for an explicit v2 writer.
export function validateHistory(input, version = HISTORY_SCHEMA_VERSION) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return fail('ساختار شرح حال نامعتبر است.');
  }
  const sections = sectionsFor(version);
  const unknown = Object.keys(input).filter((k) => !Object.prototype.hasOwnProperty.call(sections, k));
  if (unknown.length > 0) return fail(`بخش ناشناخته: ${unknown[0]}`);

  const out = {};
  for (const [key, spec] of Object.entries(sections)) {
    if (spec.ros) {
      const r = parseRos(input[key]);
      if (!r.ok) return r;
      out[key] = r.value;
    } else if (spec.note) {
      const s = input[key] === undefined || input[key] === null ? '' : String(input[key]);
      if (s.trim().length > 2000) return fail('یادداشت خلاصه بیش از حد طولانی است.');
      out[key] = s.trim();
    } else {
      const r = parseSection(input[key], spec, key);
      if (!r.ok) return r;
      out[key] = r.value;
    }
  }
  const normalized = JSON.stringify(out);
  if (normalized.length > 65536) return fail('سند شرح حال بیش از حد بزرگ است.');
  return { ok: true, value: out };
}
