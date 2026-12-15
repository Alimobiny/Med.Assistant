// Drug-interaction warning engine — PURE module (no DB, no express, no app boot).
// Clinical decision support only: it WARNS, never decides. The physician is
// always the final authority in prescribing.
//
// Data source: ./interactions.json (a selective, educational set of
// well-established interactions — it is NOT comprehensive by design).
//
// Honesty contract: a drug name the engine cannot resolve produces NO warning,
// but is reported as `null` in `resolved`. The API layer is expected to surface
// that to the physician (e.g. «دارو در فهرست شناخته‌شده نیست») — the engine
// itself deliberately stays silent rather than guessing.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(readFileSync(join(__dirname, 'interactions.json'), 'utf8'));

// Class-level side-effect summaries (./classEffects.json): brief Persian
// rewritings of FDA-label adverse-reaction highlights for the 40 most-prescribed
// classes. Advisory display data only — the engine never reasons on it; a class
// missing here simply yields null (same honesty contract as CLASS_LABELS).
const classEffectsDataset = JSON.parse(readFileSync(join(__dirname, 'classEffects.json'), 'utf8'));
const CLASS_EFFECTS = new Map(
  (Array.isArray(classEffectsDataset.classes) ? classEffectsDataset.classes : []).map((c) => [c.class, c])
);

// Fixed closing sentence required on every warning text (detail and advice).
const CLOSING = 'این هشدار صرفاً یادآور است؛ مرجع نهایی تجویز پزشک است.';

// 'contraindicated' (ردهٔ X — ممنوع/اجتناب از ترکیب) outranks every other
// tier: checker-canonical "Avoid combination" pairs (sildenafil×nitrate, etc.).
const SEVERITY_RANK = { contraindicated: 4, major: 3, moderate: 2, minor: 1 };

// Persian display labels for the severity tiers — the warnings carry the raw
// English key (the API contract since day one); the دارونامه detail surface
// adds this label so the reference screen never has to hardcode its own map.
const SEVERITY_LABELS = {
  contraindicated: 'ممنوع هم‌مصرفی (رده X)',
  major: 'شدید',
  moderate: 'متوسط',
  minor: 'خفیف',
};

// Persian presentation labels for drug classes. Primarily consumed by the
// allergy/condition warning builders; listDrugs() reuses the same table so
// the autocomplete surface and the warnings never disagree about a class name.
// A class missing here falls back to its raw key (never a blank label).
const CLASS_LABELS = {
  sulfonamide: 'سولفونامیدی',
  penicillin: 'پنی‌سیلینی',
  cephalosporin: 'سفالوسپورینی',
  nsaid: 'ضدالتهاب غیراستروئیدی (NSAID)',
  corticosteroid: 'کورتیکواستروئید',
  anticoagulant: 'ضدانعقاد خون',
  antiplatelet: 'ضدپلاکت',
  arb: 'مسدودکنندهٔ گیرندهٔ آنژیوتانسین (ARB)',
  acei: 'مهارکنندهٔ آنزیم مبدل آنژیوتانسین (ACEI)',
  ccb: 'مسدودکنندهٔ کانال کلسیم',
  'beta-blocker': 'بتابلاکر',
  thiazide: 'دیورتیک تیازیدی',
  'potassium-sparing': 'دیورتیک پس‌انداز‌کنندهٔ پتاسیم',
  statin: 'کاهندهٔ چربی خون (استاتین)',
  biguanide: 'بی‌گوانید',
  sulfonylurea: 'سولفونیل‌اوره',
  insulin: 'انسولین',
  macrolide: 'ماکرولیدی',
  fluoroquinolone: 'فلوروکینولونی',
  nitroimidazole: 'نیتروایمیدازولی',
  lincosamide: 'لینکوزامیدی',
  tetracycline: 'تراسایکلینی',
  analgesic: 'مسکن',
  'azole-antifungal': 'ضدقارچ آزولی',
  ppi: 'مهارکنندهٔ پمپ پروتون',
  benzodiazepine: 'بنزودیازپین',
  opioid: 'مخدر (اوپیوئید)',
  'thyroid-hormone': 'هورمون تیروئید',
  'cardiac-glycoside': 'گلیکوزید قلبی',
  'mood-stabilizer': 'تثبیت‌کنندهٔ خلق',
  antifolate: 'ضدفولات',
  antiepileptic: 'ضدتشنج',
  'pde5-inhibitor': 'مهارکنندهٔ PDE5',
  triptan: 'تریپتان (ضدمیگرن)',
  bisphosphonate: 'بی‌فسفونات',
  'potassium-supplement': 'مکمل پتاسیم',
  'calcium-supplement': 'مکمل کلسیم',
  nitrate: 'نیترات',
  antigout: 'ضدنقرس',
  // --- classes added with the 250+ drug catalog expansion (generic-only) ---
  'ccb-nondhp': 'مسدودکنندهٔ کانال کلسیم غیر دی‌هیدروپیریدینی',
  'diuretic-loop': 'دیورتیک لوپ',
  'alpha-blocker': 'مسدودکنندهٔ گیرندهٔ آلفا',
  antiarrhythmic: 'ضدآریتمی',
  'central-alpha2-agonist': 'محرک مرکزی گیرندهٔ آلفا-۲',
  fibrate: 'فیبرات (کاهندهٔ تری‌گلیسیرید)',
  'cholesterol-absorption-inhibitor': 'مهارکنندهٔ جذب کلسترول',
  doac: 'ضدانعقاد خوراکی جدید (DOAC)',
  lmwh: 'هپارین با وزن مولکولی پایین',
  meglitinide: 'مگلیتینید',
  thiazolidinedione: 'تیازولیدین‌دیون',
  'alpha-glucosidase-inhibitor': 'مهارکنندهٔ آلفاگلوکوزیداز',
  'dpp4-inhibitor': 'مهارکنندهٔ DPP-4',
  'sglt2-inhibitor': 'مهارکنندهٔ SGLT2',
  'glp1-agonist': 'محرک گیرندهٔ GLP-1',
  antithyroid: 'ضدتیروئید',
  aminoglycoside: 'آمینوگلیکوزیدی',
  glycopeptide: 'گلیکوپپتید',
  carbapenem: 'کارباپنم',
  oxazolidinone: 'اگزازولیدینون',
  'anti-tuberculosis': 'ضدسل',
  antiviral: 'ضدویروس',
  antimalarial: 'ضدمالاریا',
  anthelmintic: 'ضدکرم',
  'urinary-antiseptic': 'ضدعفونت ادراری',
  'polyene-antifungal': 'ضدقارچ پلی‌نی',
  'allylamine-antifungal': 'ضدقارچ آلیل‌آمینی',
  ssri: 'مهارکنندهٔ انتخابی بازجذب سروتونین (SSRI)',
  snri: 'مهارکنندهٔ بازجذب سروتونین-نوراپی‌نفرین (SNRI)',
  tca: 'ضدافسردگی سه‌حلقه‌ای (TCA)',
  maoi: 'مهارکنندهٔ مونوآمین اکسیداز (MAOI)',
  'atypical-antidepressant': 'ضدافسردگی آتیپیک',
  'atypical-antipsychotic': 'ضدروان‌پریشی نسل جدید',
  'typical-antipsychotic': 'ضدروان‌پریشی کلاسیک',
  'z-drug': 'خواب‌آور غیربنزودیازپینی (Z-drug)',
  gabapentinoid: 'گاباپنتینوئید (ضدنوروپاتی)',
  antiparkinson: 'ضدپارکینسون',
  'cholinesterase-inhibitor': 'مهارکنندهٔ کولین‌استراز',
  'nmda-antagonist': 'مهارکنندهٔ گیرندهٔ NMDA',
  'cns-stimulant': 'محرک دستگاه عصبی مرکزی',
  'muscle-relaxant': 'شل‌کنندهٔ عضله',
  'ergot-alkaloid': 'آلکالوید ارگوت (ضدمیگرن)',
  'beta2-agonist': 'محرک گیرندهٔ بتا-۲ (گشادکنندهٔ برونش)',
  'anticholinergic-bronchodilator': 'گشادکنندهٔ برونش آنتی‌کولینرژیک',
  'inhaled-corticosteroid': 'کورتیکواستروئید استنشاقی',
  'leukotriene-antagonist': 'مهارکنندهٔ لکوتریین',
  methylxanthine: 'متیل‌گزانتین',
  mucolytic: 'خلط‌آور و موکولیتیک',
  'h2-blocker': 'مسدودکنندهٔ گیرندهٔ H2',
  'antiemetic-prokinetic': 'ضدتهوع و محرک حرکت معده',
  prokinetic: 'محرک حرکت گوارش (پروکینتیک)',
  '5ht3-antagonist': 'مهارکنندهٔ سروتونین 5-HT3 (ضدتهوع)',
  antidiarrheal: 'ضداسهال',
  'laxative-osmotic': 'ملین اسمزی',
  'laxative-stimulant': 'ملین محرک',
  antispasmodic: 'ضداسپاسم (کرام‌رها)',
  cytoprotective: 'محافظ مخاط گوارش',
  aminosalicylate: 'آمینوسالیسیلات (۵-ASA)',
  'bile-acid-analog': 'آنالوگ اسید صفراوی',
  immunosuppressant: 'سرکوب‌کنندهٔ ایمنی',
  'xanthine-oxidase-inhibitor': 'مهارکنندهٔ گزانتین‌اکسیداز',
  '5-alpha-reductase-inhibitor': 'مهارکنندهٔ ۵-آلفا ردوکتاز',
  antimuscarinic: 'آنتی‌موسکارینی',
  'beta3-agonist': 'محرک گیرندهٔ بتا-۳ (مثانه)',
  contraceptive: 'ضدبارداری هورمونی',
  progestin: 'پروژسترون (پروژستین)',
  estrogen: 'استروژن',
  'prostaglandin-analog': 'آنالوگ پروستاگلاندین',
  'antihistamine-nonsedating': 'آنتی‌هیستامین غیرخواب‌آور',
  'antihistamine-sedating': 'آنتی‌هیستامین خواب‌آور',
  sympathomimetic: 'سیمپاتومیمتیک (آدرنرژیک)',
  'carbonic-anhydrase-inhibitor': 'مهارکنندهٔ آنهیدراز کربنیک',
  'nasal-decongestant': 'گشادکنندهٔ بینی',
  'topical-antibiotic': 'آنتی‌بیوتیک موضعی',
  retinoid: 'رتینوئید',
  keratolytic: 'لایه‌بردار (کراتولیتیک) موضعی',
  scabicide: 'ضدجرب',
  'local-anesthetic': 'بی‌حس‌کنندهٔ موضعی',
  'general-anesthetic': 'بیهوش‌کنندهٔ عمومی',
  'nm-blocker': 'مسدودکنندهٔ نوروماسکولار',
  'opioid-antagonist': 'آنتی‌اگونیست مخدر (پادزهر)',
  vitamin: 'ویتامین',
  'vitamin-k': 'ویتامین K',
  'iron-supplement': 'مکمل آهن',
  antacid: 'ضداسید معده',
  crystalloid: 'محلول کریستالوئید وریدی',
  'oral-rehydration-solution': 'محلول درمان کم‌آبی خوراکی (ORS)',
  'alkalinizing-agent': 'عامل قلیایی‌کننده',
};

/**
 * Character-level normalization shared by all matchers:
 * lowercase; unify Arabic yeh/kaf and yeh-with-hamza to Persian yeh, and kaf forms
 * to Persian kaf; unify alef variants; strip ZWNJ (نیم‌فاصله) and diacritics.
 */
function normalizeChars(input) {
  if (typeof input !== 'string') return '';
  return input
    .toLowerCase()
    .replace(/[\u064A\u0626]/g, '\u06CC') // arabic yeh / yeh-hamza -> farsi yeh
    .replace(/\u0643/g, '\u06A9') // arabic kaf -> farsi kaf
    .replace(/[\u0622\u0623\u0625]/g, '\u0627') // alef madda/hamza variants -> alef
    .replace(/\u200c/g, '') // zero-width non-joiner
    .replace(/[\u064B-\u065F]/g, ''); // arabic diacritics
}

/**
 * Characters that sit BETWEEN the parts of one name: whitespace, the hyphen
 * and dash family, slash and backslash. Name matching drops them, so a
 * combination typed with a space («آموکسی‌سیلین کلاوولانات») is the same name
 * as the catalog's «آموکسی‌سیلین-کلاوولانات» — it used to fall through to its
 * first component. The whole-word checks look at the ORIGINAL neighbours,
 * where every one of these is still a boundary.
 */
const SEPARATORS = /[\s\-‐‑‒–—/\\]/;
const SEPARATORS_G = /[\s\-‐‑‒–—/\\]/g;

/** Drug-name matching: normalization + all separators removed, so «گلی بنکلامید»
 *  equals «گلی‌بنکلامید» and «warfarin 5 mg» still contains «warfarin». */
function normalize(input) {
  return normalizeChars(input).replace(SEPARATORS_G, '').trim();
}

/** Chart-string normalization for regex rules (allergy/condition patterns keep
 *  their spaces): whitespace collapsed to a single space instead of removed. */
function normalizeLoose(input) {
  return normalizeChars(input).replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Dataset indexes (built once at import).
// ---------------------------------------------------------------------------
const DRUGS = Array.isArray(dataset.drugs) ? dataset.drugs : [];
const BY_KEY = new Map(DRUGS.map((d) => [d.key, d]));

const NAME_ENTRIES = [];
for (const drug of DRUGS) {
  for (const name of drug.names || []) {
    NAME_ENTRIES.push({ norm: normalize(name), raw: name, key: drug.key });
  }
}

// Exact-match map (first name wins so dataset order is authoritative).
const EXACT = new Map();
for (const entry of NAME_ENTRIES) {
  if (!EXACT.has(entry.norm)) EXACT.set(entry.norm, entry.key);
}

// Longest-first list for containment matching (deterministic: longest name wins).
const BY_LENGTH_DESC = [...NAME_ENTRIES].sort(
  (x, y) => y.norm.length - x.norm.length
);

function shape(key) {
  const drug = BY_KEY.get(key);
  return drug ? { key: drug.key, class: drug.class } : null;
}

/**
 * Position-aware twin of normalize(): the same normalized text, plus for each
 * of its characters the index it came from in the input — so a match found in
 * the normalized text can look at its ORIGINAL neighbours. Character-for-
 * character equivalent to normalize() (pinned: every catalog name still
 * resolves to its own drug).
 */
function normalizeWithMap(input) {
  if (typeof input !== 'string') return { source: '', text: '', idx: [] };
  const source = input.toLowerCase();
  let text = '';
  const idx = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\u064A' || ch === '\u0626') text += '\u06CC';
    else if (ch === '\u0643') text += '\u06A9';
    else if (ch === '\u0622' || ch === '\u0623' || ch === '\u0625') text += '\u0627';
    else if (ch === '\u200C' || /[\u064B-\u065F]/.test(ch) || SEPARATORS.test(ch)) continue;
    else text += ch;
    idx.push(i);
  }
  return { source, text, idx };
}

const isLetter = (ch) => ch !== undefined && /\p{L}/u.test(ch);

/**
 * Does `name` occur in the normalized query as WHOLE WORDS — with no letter
 * directly before or after it in the original string? Spaces, ZWNJ, digits
 * and punctuation are boundaries, so «متفورمین‌هیدروکلراید» and «warfarin 5mg»
 * both match while «اسپیرینولاکتات» — a misspelling of spironolactone, NOT
 * aspirin followed by text — does not.
 */
function occursAsWholeWords({ source, text, idx }, name) {
  let from = 0;
  for (;;) {
    const at = text.indexOf(name, from);
    if (at < 0) return false;
    const before = source[idx[at] - 1];
    const after = source[idx[at + name.length - 1] + 1];
    if (!isLetter(before) && !isLetter(after)) return true;
    from = at + 1;
  }
}

/** Is the whole query a whole word inside this dataset name (original spelling)? */
function queryIsWholeWordOf(entry, q) {
  entry.map ??= normalizeWithMap(entry.raw);
  return occursAsWholeWords(entry.map, q);
}

// Words that do not name a substance. Reverse containment would bind them to
// whichever catalog name happens to contain them («اسپری» sits inside
// «اسپرین»; «سولفات» alone became ferrous sulfate, «نرمال» became normal
// saline, «نیترات» one arbitrary nitrate). Some of these were already
// refused — but only because several names happened to carry them; listing
// them makes the refusal a decision, so removing one catalog entry can never
// turn «سدیم» into a drug. Stored normalized, like the query they are
// compared with.
const NON_DRUG_WORDS = new Set(
  [
    // dosage forms and routes
    'اسپری', 'کپسول', 'شربت', 'آمپول', 'ویال', 'قطره', 'محلول', 'سوسپانسیون', 'افشانه',
    'قرص', 'تابلت', 'ژل', 'پماد', 'کرم', 'پودر', 'شیاف', 'تحت‌زبانی', 'استنشاقی',
    'موضعی', 'واژینال', 'چشمی', 'خوراکی', 'درمان',
    'tablet', 'capsule', 'syrup', 'solution', 'cream', 'ointment', 'topical', 'vaginal', 'oral',
    // salts, vehicles, adjectives — both spellings of the catalog
    'اسید', 'استیل', 'استات', 'سدیم', 'پتاسیم', 'منیزیم', 'آلومینیوم', 'کلسیم',
    'کلراید', 'کلرید', 'کربنات', 'بی‌کربنات', 'سولفات', 'هیدروکسید', 'نیترات',
    'نرمال', 'نیمه‌نرمال', 'ضدبارداری', 'ترکیبی', 'اتینیل', 'میکرونیزه',
    'acid', 'sodium', 'chloride', 'carbonate', 'sulfate', 'hydroxide', 'nitrate',
    'normal', 'combined', 'contraceptive', 'salts', 'rehydration', 'micronized', 'vitamin',
    // shared INN stems and affixes
    'ویتامین', 'متیل', 'اکسی', 'هیدروکسی', 'آموکسی', 'سیلین', 'پتیلین',
    'فلوکساسین', 'سایکلین', 'دوپا', 'لاکتون',
  ].map(normalize)
);

/**
 * Steps 1–2, shared by both resolvers: the exact (normalized) name, then a
 * dataset name (>= 4 chars) occurring inside the query as whole words —
 * «وارفارین ۵ میلی‌گرم» is warfarin with its dose. Longest name first, so
 * «آموکسی‌سیلین-کلاوولانات» is the combination and not its component.
 * Returns a drug key, or null.
 */
function resolveByExactOrWholeWords(rawName) {
  const exactKey = EXACT.get(normalize(rawName));
  if (exactKey) return exactKey;

  const q = normalizeWithMap(rawName);
  if (q.text.length < 4) return null;
  for (const entry of BY_LENGTH_DESC) {
    if (entry.norm.length >= 4 && occursAsWholeWords(q, entry.norm)) return entry.key;
  }
  return null;
}

/**
 * Resolve a raw drug string to { key, class } | null via the dataset's names.
 * Steps 1–2 as above, plus one loose step:
 *
 *  3. the query (>= 4 chars) is a whole word inside exactly ONE dataset name —
 *     the family word «پنی‌سیلین» for the one penicillin whose name carries it.
 *     Three guards, each earned: refused when more than one drug owns a
 *     containing name («ویتامین» lives in B1, B12 and D alike — picking one is
 *     a guess); refused for a word that names no substance («اسپری», «سولفات»,
 *     «نرمال» — see NON_DRUG_WORDS); refused when the query is embedded in a
 *     longer run of letters («ترتینوئین» inside «ایزوترتینوئین»). A typo'd
 *     alias once let «آسپیرین» reach spironolactone through this step, and
 *     «پروژسترون» reached medroxyprogesterone — a different drug — until
 *     progesterone became a catalog entry of its own. nameShadowPairs() and
 *     guessableWords() are pinned so that cannot recur unnoticed.
 */
export function resolveDrug(rawName) {
  const found = resolveByExactOrWholeWords(rawName);
  if (found) return shape(found);

  const q = normalize(rawName);
  if (q.length >= 4 && !NON_DRUG_WORDS.has(q)) {
    let owner = null;
    for (const entry of BY_LENGTH_DESC) {
      if (entry.norm.length >= 4 && entry.norm.includes(q) && queryIsWholeWordOf(entry, q)) {
        if (owner && owner !== entry.key) return null;
        owner = entry.key;
      }
    }
    if (owner) return shape(owner);
  }

  return null;
}

/**
 * Audit helper (pure): every pair of drugs where one drug's name appears
 * INSIDE another drug's name — «shorterKey>longerKey», sorted. Each pair is a
 * place where the loose resolver's step 3 can reach the longer drug for an
 * input equal to the shorter name, should the exact step ever miss. The test
 * suite pins the list, so a new pair is a reviewed decision, never an accident.
 */
export function nameShadowPairs() {
  const out = new Set();
  for (const a of NAME_ENTRIES) {
    if (a.norm.length < 4) continue;
    for (const b of NAME_ENTRIES) {
      if (a.key !== b.key && b.norm.includes(a.norm)) out.add(`${a.key}>${b.key}`);
    }
  }
  return [...out].sort();
}

/**
 * Audit helper (pure): every word (>= 4 letters) that sits inside a catalog
 * name but is NOT itself a catalog name — i.e. every input for which step 3
 * still resolves a drug — as { word: key }, sorted. The shadow pin above
 * cannot see these: they are not catalog names. Most are harmless fragments
 * of exactly one name («کلشی» → colchicine); the dangerous ones were whole
 * substances in their own right (پروژسترون, سالیسیلیک اسید) or words that
 * name no substance at all (salts, forms, adjectives — NON_DRUG_WORDS). The
 * test suite pins the list: a new word here is a reviewed decision.
 */
export function guessableWords() {
  const out = new Map();
  for (const drug of DRUGS) {
    for (const name of drug.names) {
      for (const word of name.split(/[^\p{L}]+/u)) {
        const w = normalize(word);
        if (w.length >= 4 && !EXACT.has(w) && !out.has(w)) {
          const hit = resolveDrug(w);
          if (hit) out.set(w, hit.key);
        }
      }
    }
  }
  return Object.fromEntries([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Audit helper (pure): the OTHER side of the same coin — every word inside a
 * catalog name that NON_DRUG_WORDS refuses, as { word: [keys of the drugs
 * whose names carry it] }, sorted. Each entry is a word that would otherwise
 * have been «guessable» above; the test suite pins the list, so the refusal
 * of «سولفات» or «normal» is a reviewed decision with its owners named, and a
 * new denied word inside a future catalog name fails the pin until reviewed.
 */
export function refusedNameWords() {
  const out = new Map();
  for (const drug of DRUGS) {
    for (const name of drug.names) {
      for (const word of name.split(/[^\p{L}]+/u)) {
        const w = normalize(word);
        if (w.length >= 4 && !EXACT.has(w) && NON_DRUG_WORDS.has(w)) {
          if (!out.has(w)) out.set(w, new Set());
          out.get(w).add(drug.key);
        }
      }
    }
  }
  return Object.fromEntries([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([w, keys]) => [w, [...keys].sort()]));
}

/**
 * Strict variant of resolveDrug for ALLERGY chart strings: only the two
 * reliable steps — the exact (normalized) name, or a dataset name appearing
 * inside the chart string as whole words («آلوپورینول ۱۰۰ — کهیر»). Step 3 of
 * resolveDrug (the QUERY appearing inside a longer dataset name) is
 * deliberately skipped: an allergy entry is a whole substance name, and
 * letting a short chart string match a fragment of a longer drug would raise
 * false «حساسیت به همین دارو» warnings — the one place a false positive costs
 * the most trust.
 */
export function resolveDrugStrict(rawName) {
  const found = resolveByExactOrWholeWords(rawName);
  return found ? shape(found) : null;
}

/**
 * Class-level side-effect summary for a class key: the classEffects.json entry
 * for that class as { common, serious } (display strings, Persian), or null for
 * an unknown/uncovered class. Only the two display fields are exposed — the
 * provenance note (sourceNote) stays dataset-internal. Pure.
 */
export function classEffectsFor(classKey) {
  const entry = CLASS_EFFECTS.get(classKey);
  if (!entry) return null;
  return { common: entry.common, serious: entry.serious };
}

/**
 * The dataset's drug list for autocomplete / pickers: [{ key, names, class,
 * classLabel, commonDose, indication, classEffects }]. Names are the dataset's
 * own strings, deduplicated and in dataset order (first name = the display
 * name warnings use); classLabel is the Persian class label (falls back to the
 * raw class key); commonDose is the dataset's standard adult dose string (''
 * when absent — never null — so UIs can prefill a dose field without a guard);
 * indication is the dataset's short Persian «what is it for» phrase ('' when
 * absent, same never-null contract); classEffects is { common, serious }|null
 * from classEffectsFor(d.class) — the 40 most-prescribed classes carry it,
 * every other class honestly null. Pure — reads only the module-local
 * datasets, so routes.js can expose it without owning the data.
 */
export function listDrugs() {
  return DRUGS.map((d) => ({
    key: d.key,
    names: [...new Set(d.names || [])],
    class: d.class,
    classLabel: CLASS_LABELS[d.class] || d.class,
    commonDose: typeof d.commonDose === 'string' ? d.commonDose : '',
    indication: typeof d.indication === 'string' ? d.indication : '',
    classEffects: classEffectsFor(d.class),
    // M15: per-drug interaction tally over the same rule set drugDetail()
    // walks (see interactionCounts) — lets the list badge a drug without
    // fetching every detail.
    interactionCount: interactionCounts().get(d.key) || zeroCounts(),
  }));
}

// ---------------------------------------------------------------------------
// دارونامه — the pharmacopoeia reference surface (GET /drugs/:key, M15).
// Same datasets the warning engine reasons on, presented read-only for the
// staff reference screen: one drug's full picture (class effects with the
// provenance note, every interaction rule it takes part in, its class's
// allergy/condition chart patterns) plus ready-made reference-search links.
// Pure like everything else in this module.
// ---------------------------------------------------------------------------

// Class-level side-effect summary WITH the provenance note. listDrugs()
// deliberately exposes only { common, serious } (display strings — the note
// stays dataset-internal there); the دارونامه detail is exactly the place
// the source note belongs, because a reference screen is where a reader asks
// «این خلاصه از کجاست؟».
function classEffectsFull(classKey) {
  const entry = CLASS_EFFECTS.get(classKey);
  if (!entry) return null;
  return { common: entry.common, serious: entry.serious, sourceNote: entry.sourceNote };
}

// Reference-search links for one drug, built from its primary Latin name (the
// first name in names[] that starts with an ASCII letter — the catalog's
// convention is names[0] Persian display name, then the Latin generic).
// Same URL patterns as the assistant's verifySources linksFor() (src/modules/
// assistant/verifySources.js, linksFor): query-string search pages the CLIENT
// opens — the server never requests these addresses. This is a small local
// copy rather than an import because the dependency arrow already points the
// other way (verifySources imports THIS module's resolveDrug) and because the
// shape differs (a {label, url} list for the reference UI, not verifySources'
// keyed object). If a pattern changes, change it in both places.
function referenceLinks(drug) {
  const latin = (drug.names || []).find((n) => typeof n === 'string' && /^[a-z]/i.test(n));
  if (!latin) return []; // every catalog entry carries a Latin generic; honest empty otherwise
  const enc = encodeURIComponent(latin);
  return [
    { label: 'PubMed', url: `https://pubmed.ncbi.nlm.nih.gov/?term=${enc}` },
    { label: 'Google Scholar', url: `https://scholar.google.com/scholar?q=${enc}` },
    { label: 'NICE — راهنماهای بالینی انگلستان', url: `https://www.nice.org.uk/search?q=${enc}` },
    { label: 'WHO IRIS — نشریات سازمان جهانی بهداشت', url: `https://iris.who.int/search?query=${enc}` },
    { label: 'StatPearls (NCBI Books)', url: `https://www.ncbi.nlm.nih.gov/books/?term=${enc}` },
    { label: 'DailyMed — برچسب دارویی FDA', url: `https://dailymed.nlm.nih.gov/dailymed/search.cfm?labeltype=all&query=${enc}` },
  ];
}

// Every interaction rule the drug takes part in, with the OTHER side spelled
// out. Matching mirrors the warning engine exactly: matchesSide() on
// { key, class } — key-for-drug-type, class-for-class-type — so a rule counts
// for metformin through its key AND for sildenafil through its pde5-inhibitor
// class. A rule the drug matches on BOTH sides (none exists today) is listed
// once, with side b as the counterpart.
function rulesForDrug(drug) {
  const resolved = { key: drug.key, class: drug.class };
  const out = [];
  for (const rule of INTERACTIONS) {
    const matchesA = matchesSide(resolved, rule.a, rule.aType);
    const matchesB = matchesSide(resolved, rule.b, rule.bType);
    if (!matchesA && !matchesB) continue;
    const other = matchesA ? { type: rule.bType, key: rule.b } : { type: rule.aType, key: rule.a };
    out.push({ rule, other });
  }
  // Same tier order the warnings use (severitySort): contraindicated first,
  // minor last; stable within a tier so dataset order stays deterministic.
  return out.sort((x, y) => (SEVERITY_RANK[y.rule.severity] ?? 0) - (SEVERITY_RANK[x.rule.severity] ?? 0));
}

function zeroCounts() {
  return { contraindicated: 0, major: 0, moderate: 0, minor: 0, total: 0 };
}

// Per-drug interaction tallies for the list endpoint, computed once per
// process (the rules × 255 drugs matrix is trivial, but there is no reason to
// redo it per request). Cached at module scope next to the loaded datasets.
let INTERACTION_COUNTS = null;
function interactionCounts() {
  if (INTERACTION_COUNTS) return INTERACTION_COUNTS;
  const map = new Map();
  for (const d of DRUGS) {
    const counts = zeroCounts();
    for (const { rule } of rulesForDrug(d)) {
      if (rule.severity in counts) counts[rule.severity] += 1;
      counts.total += 1;
    }
    map.set(d.key, counts);
  }
  INTERACTION_COUNTS = map;
  return map;
}

// The other side of a rule, labeled for display: a drug-type side gets the
// dataset's Persian display name (names[0], same as the warning titles); a
// class-type side gets the Persian class label with the raw key as fallback —
// the same fallback contract as classLabel in listDrugs().
function otherRef(other) {
  const label = other.type === 'drug' ? displayName(other.key) : CLASS_LABELS[other.key] || other.key;
  return { type: other.type, key: other.key, label };
}

// One drug's full دارونامه entry, or null for an unknown key (the route
// turns that into the Persian 404). The allergy/condition lists carry the
// CHART PATTERNS that apply to this drug verbatim ({ pattern, drugClass,
// [drug], severity, advice }): a reference reader wants to see what the engine
// would react to, not a sanitized subset — unlike warnings, nothing here
// depends on a patient. `drug` is present only on drug-key rules (a rule that
// narrows a class to ONE of its members, e.g. valproate in pregnancy).
export function drugDetail(key) {
  const drug = BY_KEY.get(key);
  if (!drug) return null;

  const pick = (r) => {
    const out = { pattern: r.pattern, drugClass: r.drugClass, severity: r.severity, advice: r.advice };
    if (r.drug) out.drug = r.drug;
    return out;
  };
  const allergyRules = ALLERGY_RULES.filter((r) => ruleAppliesTo(r, drug)).map(pick);
  const conditionRules = CONDITION_RULES.filter((r) => ruleAppliesTo(r, drug)).map(pick);

  return {
    key: drug.key,
    names: [...new Set(drug.names || [])],
    class: drug.class,
    classLabel: CLASS_LABELS[drug.class] || drug.class,
    commonDose: typeof drug.commonDose === 'string' ? drug.commonDose : '',
    indication: typeof drug.indication === 'string' ? drug.indication : '',
    classEffects: classEffectsFull(drug.class),
    interactions: rulesForDrug(drug).map(({ rule, other }) => ({
      other: otherRef(other),
      severity: rule.severity,
      severityLabel: SEVERITY_LABELS[rule.severity] || rule.severity,
      mechanism: rule.mechanism,
      advice: rule.advice,
      evidence: rule.evidence,
    })),
    allergyRules,
    conditionRules,
    links: referenceLinks(drug),
  };
}

// Does the resolved drug satisfy one side of an interaction rule?
function matchesSide(resolved, ref, type) {
  if (!resolved || !ref) return false;
  return type === 'class' ? resolved.class === ref : resolved.key === ref;
}

// Does one of the patient's allergy strings name EXACTLY this resolved drug
// (strict resolution — see resolveDrugStrict)? M17 catch-all for allergies to
// a specific member of a class the class-level rules do not cover.
function exactAllergyMatch(resolved, allergyList) {
  if (!resolved) return false;
  return allergyList.some((s) => {
    const hit = resolveDrugStrict(s);
    return hit !== null && hit.key === resolved.key;
  });
}

function displayName(key) {
  const drug = BY_KEY.get(key);
  return drug && drug.names && drug.names.length ? drug.names[0] : key;
}

function matchesAnyPattern(pattern, chartStrings) {
  if (!pattern) return false;
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    return false;
  }
  return chartStrings.some(
    (s) => typeof s === 'string' && (re.test(s) || re.test(normalizeLoose(s)))
  );
}

// ---------------------------------------------------------------------------
// Hoisted rule tables + shared warning builders.
// Both entry points (checkPrescription, checkActiveSet) emit byte-identical
// warning texts through these builders.
// ---------------------------------------------------------------------------
const INTERACTIONS = Array.isArray(dataset.interactions) ? dataset.interactions : [];
const ALLERGY_RULES = Array.isArray(dataset.allergyRules) ? dataset.allergyRules : [];
const CONDITION_RULES = Array.isArray(dataset.conditionRules)
  ? dataset.conditionRules
  : [];

function drugDrugWarning(rule, firstKey, secondKey) {
  return {
    severity: rule.severity,
    kind: 'drug-drug',
    title: `تداخل دارویی: ${displayName(firstKey)} و ${displayName(secondKey)}`,
    detail: `${rule.mechanism} ${CLOSING}`,
    advice: `${rule.advice} ${CLOSING}`,
    // The resolved dataset keys this warning is about (canonical pair) — lets
    // callers map a warning back to specific chart rows without string-matching
    // the Persian title (the API agent's friction #3, closed 2026-11-05).
    drugs: [firstKey, secondKey],
  };
}

function allergyWarning(rule, key) {
  const label = CLASS_LABELS[rule.drugClass] || rule.drugClass;
  return {
    severity: rule.severity,
    kind: 'drug-allergy',
    title: `هشدار حساسیت دارویی: ${displayName(key)} (کلاس ${label})`,
    detail: `${displayName(key)} به کلاس دارویی ${label} تعلق دارد که با سابقه حساسیت ثبت‌شده بیمار مرتبط است. ${CLOSING}`,
    advice: `${rule.advice} ${CLOSING}`,
    drugs: [key],
  };
}

function conditionWarning(rule, key) {
  const label = CLASS_LABELS[rule.drugClass] || rule.drugClass;
  return {
    severity: rule.severity,
    kind: 'drug-condition',
    title: `هشدار شرایط بیمار: ${displayName(key)} (کلاس ${label})`,
    detail: `${displayName(key)} از کلاس ${label} است و در شرایط بالینی ثبت‌شده بیمار باید با احتیاط مصرف شود. ${CLOSING}`,
    advice: `${rule.advice} ${CLOSING}`,
    drugs: [key],
  };
}

// M17 — «حساسیت به خودِ دارو». The class rules above only cover four
// families; an allergy recorded to a specific member of any OTHER class
// (allopurinol, metronidazole, tramadol, …) used to produce NO warning when
// that very drug was prescribed. This builder is the catch-all: the chart
// string resolves (strictly) to the same drug as the candidate.
function exactAllergyWarning(key) {
  return {
    severity: 'major',
    kind: 'drug-allergy',
    title: `حساسیت ثبت‌شده به همین دارو: ${displayName(key)}`,
    detail: `در پروندهٔ این بیمار برای خودِ «${displayName(key)}» حساسیت ثبت شده است. ${CLOSING}`,
    advice: `از تجویز همین دارو خودداری شود و داروی جایگزین از کلاس دیگری انتخاب گردد. ${CLOSING}`,
    drugs: [key],
  };
}

// Does a chart (allergy/condition) rule apply to a resolved drug? A rule is
// either class-wide (drugClass only) or narrowed to ONE member (`drug` key —
// its drugClass still names the family for display and referential checks).
function ruleAppliesTo(rule, resolved) {
  if (!rule || !resolved) return false;
  return rule.drug ? resolved.key === rule.drug : resolved.class === rule.drugClass;
}

function severitySort(warnings) {
  return warnings.sort(
    (x, y) => (SEVERITY_RANK[y.severity] ?? 0) - (SEVERITY_RANK[x.severity] ?? 0)
  );
}

function chartStrings(value) {
  return (Array.isArray(value) ? value : []).filter((s) => typeof s === 'string');
}

/**
 * The full prescription safety check.
 *
 * candidate/active are { drugName, dose?, frequency? };
 * allergies/conditions are plain strings (whatever the patient chart holds).
 *
 * Returns {
 *   resolved: { candidate: key|null, active: [key|null, ...] },
 *   warnings: [{ severity, kind: 'drug-drug'|'drug-allergy'|'drug-condition',
 *                title, detail, advice }]
 * }
 * Warnings are sorted major > moderate > minor (stable), deduplicated, and the
 * arrays are never null.
 */
export function checkPrescription({
  candidate,
  active = [],
  allergies = [],
  conditions = [],
} = {}) {
  const cand = candidate ? resolveDrug(candidate.drugName ?? candidate) : null;

  const activeList = Array.isArray(active) ? active : [];
  const actives = activeList.map((a) => (a ? resolveDrug(a.drugName ?? a) : null));

  const allergyList = chartStrings(allergies);
  const conditionList = chartStrings(conditions);

  const warnings = [];
  const seen = new Set();
  const push = (dedupKey, warning) => {
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    warnings.push(warning);
  };

  if (cand) {
    // ----- exact-drug allergy (M17): the chart names THIS drug -----
    // Fires before the class rules; when it fires, the class-level allergy
    // rules for the same drug are skipped — one precise warning, not two
    // overlapping ones.
    const exactAllergy = exactAllergyMatch(cand, allergyList);
    if (exactAllergy) push(`da:exact:${cand.key}`, exactAllergyWarning(cand.key));

    // ----- drug-drug: candidate x every resolved active medication -----
    INTERACTIONS.forEach((rule, ruleIdx) => {
      actives.forEach((act) => {
        if (!act) return;
        const forward =
          matchesSide(cand, rule.a, rule.aType) && matchesSide(act, rule.b, rule.bType);
        const reverse =
          matchesSide(cand, rule.b, rule.bType) && matchesSide(act, rule.a, rule.aType);
        if (!forward && !reverse) return;
        const pairKey = [cand.key, act.key].sort().join('+');
        push(`dd:${ruleIdx}:${pairKey}`, drugDrugWarning(rule, cand.key, act.key));
      });
    });

    // ----- drug-allergy: candidate's class vs patient's allergy strings -----
    ALLERGY_RULES.forEach((rule, ruleIdx) => {
      if (exactAllergy) return;
      if (!ruleAppliesTo(rule, cand)) return;
      if (!matchesAnyPattern(rule.pattern, allergyList)) return;
      push(`da:${ruleIdx}:${cand.key}`, allergyWarning(rule, cand.key));
    });

    // ----- drug-condition: candidate vs patient's condition strings -----
    CONDITION_RULES.forEach((rule, ruleIdx) => {
      if (!ruleAppliesTo(rule, cand)) return;
      if (!matchesAnyPattern(rule.pattern, conditionList)) return;
      push(`dc:${ruleIdx}:${cand.key}`, conditionWarning(rule, cand.key));
    });
  }

  return {
    resolved: {
      candidate: cand ? cand.key : null,
      active: actives.map((a) => (a ? a.key : null)),
    },
    warnings: severitySort(warnings),
  };
}

/**
 * All-pairs sweep over an active set (no single candidate). Semantics identical
 * to calling checkPrescription per candidate, but each drug-drug pair evaluated
 * ONCE with a canonical (sorted-keys) title, and drug-allergy/condition rules
 * fired once per drug. Same warning shape; sorted major > moderate > minor.
 *
 * Notes:
 * - Two entries resolving to the same drug (e.g. generic «ایبوپروفن» + brand
 *   «برفن») are NOT a pair: no self-interaction, and pairs they both take part
 *   in collapse into a single warning via the canonical dedup key.
 * - Unresolvable entries are skipped (never crash) and reported as null.
 *
 * Returns { resolved: [key|null, ...], warnings: [...] }.
 */
export function checkActiveSet({ active = [], allergies = [], conditions = [] } = {}) {
  const activeList = Array.isArray(active) ? active : [];
  const resolvedList = activeList.map((a) => (a ? resolveDrug(a.drugName ?? a) : null));

  const allergyList = chartStrings(allergies);
  const conditionList = chartStrings(conditions);

  const warnings = [];
  const seen = new Set();
  const push = (dedupKey, warning) => {
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    warnings.push(warning);
  };

  // ----- drug-drug: every unordered pair of DISTINCT resolved drugs -----
  for (let i = 0; i < resolvedList.length; i++) {
    const di = resolvedList[i];
    if (!di) continue;
    for (let j = i + 1; j < resolvedList.length; j++) {
      const dj = resolvedList[j];
      if (!dj || dj.key === di.key) continue;
      INTERACTIONS.forEach((rule, ruleIdx) => {
        const forward =
          matchesSide(di, rule.a, rule.aType) && matchesSide(dj, rule.b, rule.bType);
        const reverse =
          matchesSide(di, rule.b, rule.bType) && matchesSide(dj, rule.a, rule.aType);
        if (!forward && !reverse) return;
        // Canonical pair: sorted keys -> identical title whichever way round the
        // two drugs appear in the active list (no mirrored duplicates).
        const [k1, k2] = [di.key, dj.key].sort();
        push(`dd:${ruleIdx}:${k1}+${k2}`, drugDrugWarning(rule, k1, k2));
      });
    }
  }

  // ----- drug-allergy / drug-condition: once per matching resolved drug -----
  for (const d of resolvedList) {
    if (!d) continue;
    // Exact-drug allergy first (M17); it replaces this drug's class-level
    // allergy rules — same contract as checkPrescription.
    const exactAllergy = exactAllergyMatch(d, allergyList);
    if (exactAllergy) push(`da:exact:${d.key}`, exactAllergyWarning(d.key));
    ALLERGY_RULES.forEach((rule, ruleIdx) => {
      if (exactAllergy) return;
      if (!ruleAppliesTo(rule, d)) return;
      if (!matchesAnyPattern(rule.pattern, allergyList)) return;
      push(`da:${ruleIdx}:${d.key}`, allergyWarning(rule, d.key));
    });
    CONDITION_RULES.forEach((rule, ruleIdx) => {
      if (!ruleAppliesTo(rule, d)) return;
      if (!matchesAnyPattern(rule.pattern, conditionList)) return;
      push(`dc:${ruleIdx}:${d.key}`, conditionWarning(rule, d.key));
    });
  }

  return {
    resolved: resolvedList.map((d) => (d ? d.key : null)),
    warnings: severitySort(warnings),
  };
}
