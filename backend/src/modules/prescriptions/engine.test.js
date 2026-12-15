// Pure module tests for the drug-interaction engine.
// Run: node --test src/modules/prescriptions/engine.test.js
// No app boot, no DB — imports only ./engine.js and node builtins.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { resolveDrug, resolveDrugStrict, checkPrescription, checkActiveSet, listDrugs, classEffectsFor, drugDetail, nameShadowPairs, guessableWords, refusedNameWords } from './engine.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(
  readFileSync(join(__dirname, 'interactions.json'), 'utf8')
);
const classEffectsDataset = JSON.parse(
  readFileSync(join(__dirname, 'classEffects.json'), 'utf8')
);

const FIXED = 'این هشدار صرفاً یادآور است؛ مرجع نهایی تجویز پزشک است.';

const rx = (drugName, extra = {}) => ({ drugName, ...extra });

test('warfarin x ibuprofen (Persian names) -> major drug-drug', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('وارفارین', { dose: '۵ میلی‌گرم' }),
    active: [rx('ایبوپروفن')],
  });
  assert.equal(resolved.candidate, 'warfarin');
  assert.deepEqual(resolved.active, ['ibuprofen']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'major');
  assert.ok(warnings[0].title.includes('وارفارین'));
  assert.ok(warnings[0].title.includes('ایبوپروفن'));
});

// Flip (catalog de-branding): the brand aliases (برفن و هم‌تایه‌هایش) were
// removed from the dataset, so resolution now runs through generic names only.
test('warfarin x Latin generic «ibuprofen» resolves (nsaid class) -> major', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('وارفارین'),
    active: [rx('ibuprofen')],
  });
  assert.deepEqual(resolved.active, ['ibuprofen']);
  assert.equal(resolveDrug('ibuprofen').class, 'nsaid');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'major');
  assert.equal(warnings[0].kind, 'drug-drug');
});

test('drug-drug fires in both directions (candidate is the nsaid side)', () => {
  const { warnings } = checkPrescription({
    candidate: rx('ایبوپروفن'),
    active: [rx('وارفارین')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'major');
});

test('ketorolac (nsaid class member) x warfarin -> major via class rule', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('کتورولاک'),
    active: [rx('warfarin')],
  });
  assert.equal(resolved.candidate, 'ketorolac');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'major');
});

test('cotrimoxazole with chart allergy «حساسیت به سولفونامیدها» -> major drug-allergy', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('کوتریموکسازول'),
    allergies: ['حساسیت به سولفونامیدها'],
  });
  assert.equal(resolved.candidate, 'cotrimoxazole');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-allergy');
  assert.equal(warnings[0].severity, 'major');
});

// Flip (catalog de-branding): «باکتریم» brand removed — generic name carries the test.
test('allergy shorthand «سولفا» matches sulfonamide rule (generic «کوتریموکسازول»)', () => {
  const { warnings } = checkPrescription({
    candidate: rx('کوتریموکسازول'),
    allergies: ['سولفا'],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-allergy');
  assert.equal(warnings[0].severity, 'major');
});

test('ibuprofen with condition «پرفشاری خون (HTN)» -> moderate drug-condition', () => {
  const { warnings } = checkPrescription({
    candidate: rx('ایبوپروفن'),
    conditions: ['پرفشاری خون (HTN)'],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-condition');
  assert.equal(warnings[0].severity, 'moderate');
});

test('metformin x losartan -> no interaction', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('متفورمین'),
    active: [rx('لوزارتان')],
  });
  assert.equal(resolved.candidate, 'metformin');
  assert.deepEqual(resolved.active, ['losartan']);
  assert.deepEqual(warnings, []);
});

test('unresolvable candidate -> no warnings, resolved.candidate is null', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('داروی آزمایشی ناشناخته'),
    active: [rx('وارفارین')],
  });
  assert.equal(resolved.candidate, null);
  assert.deepEqual(warnings, []);
});

test('unresolvable active med -> preserved as null in resolved.active, no warnings', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('آموکسی‌سیلین'),
    active: [rx('قرص گیاهی X')],
  });
  assert.equal(resolved.candidate, 'amoxicillin');
  assert.deepEqual(resolved.active, [null]);
  assert.deepEqual(warnings, []);
});

// Flip (catalog de-branding): dedupe now proven with Persian + Latin generic
// spellings of the same drug (برفن brand no longer exists in the dataset).
test('dedup: same pair via two active entries (Persian + Latin generic) yields one warning', () => {
  const { warnings } = checkPrescription({
    candidate: rx('وارفارین'),
    active: [rx('ایبوپروفن'), rx('ibuprofen')],
  });
  const dd = warnings.filter((w) => w.kind === 'drug-drug');
  assert.equal(dd.length, 1);
  assert.equal(dd[0].severity, 'major');
});

test('severity ordering: major before moderate, stable sort', () => {
  const { warnings } = checkPrescription({
    candidate: rx('وارفارین'),
    active: [rx('استامینوفن'), rx('آسپرین'), rx('پردنیزولون')],
  });
  assert.ok(warnings.length >= 3);
  // Rank-table pin — conscious flip with the X tier: 'contraindicated' now
  // ranks 4, ABOVE major (3). Mirrors SEVERITY_RANK in engine.js.
  const ranks = warnings.map((w) => ({ contraindicated: 4, major: 3, moderate: 2, minor: 1 }[w.severity]));
  const sorted = [...ranks].sort((a, b) => b - a);
  assert.deepEqual(ranks, sorted);
  assert.equal(warnings[0].severity, 'major');
});

test('ACE inhibitor x spironolactone -> major (hyperkalemia)', () => {
  const { warnings } = checkPrescription({
    candidate: rx('انالاپریل'),
    active: [rx('اسپیرینولاکتون')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'major');
});

test('acetaminophen exists in dataset and interacts moderately with warfarin', () => {
  assert.equal(resolveDrug('استامینوفن').key, 'acetaminophen');
  const { warnings } = checkPrescription({
    candidate: rx('وارفارین'),
    active: [rx('استامینوفن')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'moderate');
});

test('statin x clarithromycin (generic names) -> major myopathy risk', () => {
  const { warnings } = checkPrescription({
    candidate: rx('آتورواستاتین'),
    active: [rx('کلاریترومایسین')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'major');
});

test('benzodiazepine x opioid -> major respiratory depression', () => {
  const { warnings } = checkPrescription({
    candidate: rx('آلپرازولام'),
    active: [rx('ترامادول')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'major');
});

test('sildenafil x amlodipine -> minor', () => {
  const { warnings } = checkPrescription({
    candidate: rx('سیلدنافیل'),
    active: [rx('آملودیپین')],
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'minor');
});

test('every warning text ends with the fixed closing sentence', () => {
  const { warnings } = checkPrescription({
    candidate: rx('ایبوپروفن'),
    active: [rx('Warfarin'), rx('انالاپریل')],
    allergies: ['حساسیت به آسپرین'],
    conditions: ['فشار خون بالا', 'دیابت نوع ۲'],
  });
  assert.ok(warnings.length >= 3);
  const kinds = new Set(warnings.map((w) => w.kind));
  assert.ok(kinds.has('drug-drug'));
  assert.ok(kinds.has('drug-allergy'));
  assert.ok(kinds.has('drug-condition'));
  for (const w of warnings) {
    assert.ok(w.detail.endsWith(FIXED), `detail must end with fixed sentence: ${w.detail}`);
    assert.ok(w.advice.endsWith(FIXED), `advice must end with fixed sentence: ${w.advice}`);
  }
});

test('resolveDrug: Latin case-insensitive, returns key and class', () => {
  assert.equal(resolveDrug('WARFARIN').key, 'warfarin');
  assert.equal(resolveDrug('Metformin').key, 'metformin');
  assert.equal(resolveDrug('Metformin').class, 'biguanide');
  assert.equal(resolveDrug('IBUPROFEN').key, 'ibuprofen');
});

test('resolveDrug: Persian spacing and ZWNJ variants match', () => {
  assert.equal(resolveDrug('گلی بنکلامید').key, 'glibenclamide');
  assert.equal(resolveDrug('آموکسی سیلین').key, 'amoxicillin');
  assert.equal(resolveDrug('هیدروکلرتیازید').key, 'hydrochlorothiazide');
});

test('resolveDrug returns null for garbage/empty input', () => {
  assert.equal(resolveDrug(''), null);
  assert.equal(resolveDrug('ویتامین ث'), null);
  assert.equal(resolveDrug(undefined), null);
});

test('arrays are never null; minimal call is safe', () => {
  const { resolved, warnings } = checkPrescription({ candidate: rx('آسپرین') });
  assert.deepEqual(resolved.active, []);
  assert.deepEqual(warnings, []);
  assert.ok(Array.isArray(warnings));
});

test('dataset disclaimer exists verbatim and module never claims completeness', () => {
  assert.equal(
    dataset.disclaimer,
    'فهرست تداخلات، مجموعه‌ای گزینشی و آموزشی از تداخلات شناخته‌شدهٔ بالینی است و جامع نیست.'
  );
  assert.ok(dataset.drugs.length >= 250); // catalog expansion: 59 -> 250+ generic drugs
  assert.ok(dataset.interactions.length >= 100); // 69 original + X/major/moderate additions
});

// ---------------------------------------------------------------------------
// checkActiveSet — all-pairs sweep with canonical (non-mirrored) pair titles
// ---------------------------------------------------------------------------

test('checkActiveSet: warfarin + ibuprofen both active -> exactly ONE major drug-drug', () => {
  const { resolved, warnings } = checkActiveSet({
    active: [rx('وارفارین'), rx('ایبوپروفن')],
  });
  assert.deepEqual(resolved, ['warfarin', 'ibuprofen']);
  const dd = warnings.filter((w) => w.kind === 'drug-drug');
  assert.equal(dd.length, 1);
  assert.equal(dd[0].severity, 'major');
  assert.equal(warnings.length, 1);
});

test('checkActiveSet: canonical sorted-keys title, identical for mirrored input order', () => {
  const a = checkActiveSet({ active: [rx('وارفارین'), rx('ایبوپروفن')] });
  const b = checkActiveSet({ active: [rx('ibuprofen'), rx('Warfarin')] });
  const canonicalTitle = 'تداخل دارویی: ایبوپروفن و وارفارین';
  assert.equal(a.warnings[0].title, canonicalTitle);
  assert.equal(b.warnings[0].title, canonicalTitle);
  assert.equal(a.warnings[0].title, b.warnings[0].title);
});

// Flip (catalog de-branding): duplicate collapse proven via Persian + Latin
// generic spellings of one drug (the old brand alias was removed).
test('checkActiveSet: Persian + Latin generic duplicates collapse into one warning per pair', () => {
  const { resolved, warnings } = checkActiveSet({
    active: [rx('وارفارین'), rx('ایبوپروفن'), rx('ibuprofen')],
  });
  assert.deepEqual(resolved, ['warfarin', 'ibuprofen', 'ibuprofen']);
  const dd = warnings.filter((w) => w.kind === 'drug-drug');
  assert.equal(dd.length, 1);
  assert.equal(dd[0].severity, 'major');
});

test('checkActiveSet: allergy rule fires once per matching drug', () => {
  const { warnings } = checkActiveSet({
    active: [rx('ایبوپروفن'), rx('دیکلوفناک'), rx('متفورمین')],
    allergies: ['حساسیت به آسپرین'],
  });
  const da = warnings.filter((w) => w.kind === 'drug-allergy');
  assert.equal(da.length, 2);
  assert.ok(da.every((w) => w.severity === 'major'));
  const titles = da.map((w) => w.title);
  assert.ok(titles.some((t) => t.includes('ایبوپروفن')));
  assert.ok(titles.some((t) => t.includes('دیکلوفناک')));
  assert.ok(!titles.some((t) => t.includes('متفورمین')));
});

test('checkActiveSet: condition rule fires once per drug even with duplicate chart strings', () => {
  const { warnings } = checkActiveSet({
    active: [rx('ایبوپروفن')],
    conditions: ['پرفشاری خون', 'فشار خون بالا'],
  });
  const dc = warnings.filter((w) => w.kind === 'drug-condition');
  assert.equal(dc.length, 1);
  assert.equal(dc[0].severity, 'moderate');
});

test('checkActiveSet: unresolvable active entry is skipped, not crashed', () => {
  const { resolved, warnings } = checkActiveSet({
    active: [rx('قرص ناشناخته X'), rx('وارفارین'), rx('ایبوپروفن')],
  });
  assert.deepEqual(resolved, [null, 'warfarin', 'ibuprofen']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'major');
});

test('checkActiveSet: fan-out over three drugs yields all distinct pairs, sorted', () => {
  const { warnings } = checkActiveSet({
    active: [rx('وارفارین'), rx('آسپرین'), rx('ایبوپروفن')],
  });
  const dd = warnings.filter((w) => w.kind === 'drug-drug');
  assert.equal(dd.length, 3); // warfarin×aspirin, warfarin×ibuprofen, aspirin×ibuprofen
  // Rank-table pin — conscious flip with the X tier: 'contraindicated' ranks 4,
  // above major (3). Mirrors SEVERITY_RANK in engine.js.
  const ranks = dd.map((w) => ({ contraindicated: 4, major: 3, moderate: 2, minor: 1 }[w.severity]));
  assert.deepEqual(ranks, [...ranks].sort((x, y) => y - x));
});

test('checkActiveSet: warnings keep the exact contract shape and closing sentence', () => {
  const { warnings } = checkActiveSet({
    active: [rx('وارفارین'), rx('آسپرین'), rx('استامینوفن')],
  });
  assert.equal(warnings.length, 2); // warfarin×aspirin (major) + warfarin×acetaminophen (moderate)
  assert.equal(warnings[0].severity, 'major');
  assert.equal(warnings[1].severity, 'moderate');
  for (const w of warnings) {
    // M4.1 flip: the warning contract gained `drugs` (the resolved dataset keys
    // involved) so callers can map warnings to chart rows without title-matching.
    assert.deepEqual(Object.keys(w).sort(), ['advice', 'detail', 'drugs', 'kind', 'severity', 'title']);
    assert.ok(w.detail.endsWith(FIXED));
    assert.ok(w.advice.endsWith(FIXED));
  }
  // drugs: the canonical pair the warning is about, in both directions
  assert.deepEqual([...warnings[0].drugs].sort(), ['aspirin', 'warfarin']);
  assert.ok(warnings[1].drugs.includes('warfarin') && warnings[1].drugs.includes('acetaminophen'));
});

test('drugs field: drug-allergy and drug-condition warnings carry the single resolved key', () => {
  const { warnings } = checkPrescription({
    candidate: rx('کوتریموکسازول'),
    active: [],
    allergies: ['حساسیت به سولفونامیدها'],
    conditions: ['فشار خون بالا'],
  });
  assert.ok(warnings.length >= 1);
  for (const w of warnings) {
    assert.deepEqual(w.drugs, ['cotrimoxazole'], `single-key drugs: ${JSON.stringify(w.drugs)}`);
  }
});

test('checkActiveSet: empty/degenerate inputs -> empty arrays, never null', () => {
  assert.deepEqual(checkActiveSet({}), { resolved: [], warnings: [] });
  assert.deepEqual(checkActiveSet({ active: [rx('قرص ناشناخته')] }), {
    resolved: [null],
    warnings: [],
  });
});

test('checkPrescription remains backward-compatible (candidate-first title, same semantics)', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('وارفارین'),
    active: [rx('ایبوپروفن')],
  });
  assert.equal(resolved.candidate, 'warfarin');
  assert.deepEqual(resolved.active, ['ibuprofen']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].title, 'تداخل دارویی: وارفارین و ایبوپروفن');
});

// ---------------------------------------------------------------------------
// severity tier 'contraindicated' (ردهٔ X — ممنوع/اجتناب از ترکیب)
// ---------------------------------------------------------------------------

// Flip (catalog de-branding): the brand aliases (ویاگرا، سوستاک) were removed
// from the dataset — the same X pair is proven with generic names.
test('sildenafil x nitrate (Persian generics سیلدنافیل + نیتروگلیسیرین) -> contraindicated', () => {
  const { resolved, warnings } = checkPrescription({
    candidate: rx('سیلدنافیل'),
    active: [rx('نیتروگلیسیرین')],
  });
  assert.equal(resolved.candidate, 'sildenafil');
  assert.deepEqual(resolved.active, ['nitroglycerin']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-drug');
  assert.equal(warnings[0].severity, 'contraindicated');
  assert.ok(warnings[0].advice.startsWith('اجتناب از این ترکیب'));
  assert.ok(warnings[0].detail.endsWith(FIXED));
  assert.ok(warnings[0].advice.endsWith(FIXED));
});

test('nitrate class covers both members: nitroglycerin and isosorbide vs sildenafil', () => {
  assert.equal(resolveDrug('نیتروگلیسیرین').class, 'nitrate');
  assert.equal(resolveDrug('ایزوسورباید مونونیترات').class, 'nitrate');
  const { warnings } = checkPrescription({ candidate: rx('سیلدنافیل'), active: [rx('ایزوسورباید مونونیترات')] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'contraindicated');
});

test('X tier sorts ABOVE major: sildenafil×nitrate first, warfarin×ibuprofen after', () => {
  const { warnings } = checkActiveSet({
    active: [rx('ایبوپروفن'), rx('نیتروگلیسیرین'), rx('وارفارین'), rx('سیلدنافیل')],
  });
  assert.equal(warnings.length, 2);
  assert.equal(warnings[0].severity, 'contraindicated');
  assert.deepEqual([...warnings[0].drugs].sort(), ['nitroglycerin', 'sildenafil']);
  assert.equal(warnings[1].severity, 'major');
  assert.deepEqual([...warnings[1].drugs].sort(), ['ibuprofen', 'warfarin']);
});

test('simvastatin x clarithromycin -> contraindicated; atorvastatin stays major (rule narrowed)', () => {
  const sim = checkPrescription({ candidate: rx('سیمواستاتین'), active: [rx('کلاریترومایسین')] });
  assert.equal(sim.warnings.length, 1);
  assert.equal(sim.warnings[0].severity, 'contraindicated');
  // Exactly ONE warning for the pair — the old statin-class major rule was
  // narrowed to atorvastatin so the same mechanism cannot fire twice.
  const ator = checkPrescription({ candidate: rx('آتورواستاتین'), active: [rx('clarithromycin')] });
  assert.equal(ator.warnings.length, 1);
  assert.equal(ator.warnings[0].severity, 'major');
});

test('simvastatin x ketoconazole/itraconazole -> contraindicated; fluconazole stays moderate', () => {
  const k = checkPrescription({ candidate: rx('سیمواستاتین'), active: [rx('کتوکونازول')] });
  assert.equal(k.warnings.length, 1);
  assert.equal(k.warnings[0].severity, 'contraindicated');
  const i = checkPrescription({ candidate: rx('ایتراکونازول'), active: [rx('سیمواستاتین')] });
  assert.equal(i.warnings.length, 1);
  assert.equal(i.warnings[0].severity, 'contraindicated');
  // fluconazole is only a moderate CYP3A4 inhibitor — NOT X for statins.
  const f = checkPrescription({ candidate: rx('سیمواستاتین'), active: [rx('فلوکونازول')] });
  assert.equal(f.warnings.length, 1);
  assert.equal(f.warnings[0].severity, 'moderate');
});

test('colchicine x clarithromycin/ketoconazole/itraconazole -> contraindicated with renal caveat', () => {
  for (const azoleMac of ['کلاریترومایسین', 'کتوکونازول', 'ایتراکونازول']) {
    const { warnings } = checkPrescription({ candidate: rx('کلشیسین'), active: [rx(azoleMac)] });
    assert.equal(warnings.length, 1, `one warning for colchicine × ${azoleMac}`);
    assert.equal(warnings[0].severity, 'contraindicated');
    assert.ok(warnings[0].advice.startsWith('اجتناب از این ترکیب'));
    assert.ok(
      warnings[0].detail.includes('کلیه') || warnings[0].detail.includes('کلیو'),
      'the renal caveat is part of the detail text'
    );
  }
  // fluconazole (moderate CYP3A4, no P-gp inhibition) is honestly only major.
  const f = checkPrescription({ candidate: rx('کولشیسین'), active: [rx('فلوکونازول')] });
  assert.equal(f.warnings.length, 1);
  assert.equal(f.warnings[0].severity, 'major');
});

// Flip (catalog expansion): the X tier grew from 7 to >=15 rules — every one of
// them still a checker-canonical Avoid-Combination pair with the fixed advice prefix.
test('dataset: the X tier is honest — >=15 rules, all advising «اجتناب از این ترکیب»', () => {
  const xRules = dataset.interactions.filter((r) => r.severity === 'contraindicated');
  assert.ok(xRules.length >= 15, `expected >=15 X rules, got ${xRules.length}`);
  for (const r of xRules) {
    assert.ok(r.advice.startsWith('اجتناب از این ترکیب'), JSON.stringify(r));
    assert.ok(r.mechanism.length > 30, 'a real mechanism sentence, not a stub');
  }
});

test('MAOI x SSRI (class x class) -> contraindicated serotonin syndrome', () => {
  const { warnings } = checkPrescription({ candidate: rx('فنل‌زین'), active: [rx('سرترالین')] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'contraindicated');
  assert.ok(warnings[0].advice.startsWith('اجتناب از این ترکیب'));
  // Reverse direction too — and the class sweep catches tranylcypromine as well.
  const rev = checkPrescription({ candidate: rx('فلوکستین'), active: [rx('ترانیل‌سی‌پرومین')] });
  assert.equal(rev.warnings[0].severity, 'contraindicated');
});

test('linezolid (weak MAOI) x SSRI and MAOI x tramadol/meperidine -> contraindicated', () => {
  const lz = checkPrescription({ candidate: rx('لینزولید'), active: [rx('فلوکستین')] });
  assert.equal(lz.warnings[0].severity, 'contraindicated');
  const tr = checkActiveSet({ active: [rx('ترانیل‌سی‌پرومین'), rx('ترامادول')] });
  assert.equal(tr.warnings[0].severity, 'contraindicated');
  const mp = checkActiveSet({ active: [rx('فنل‌زین'), rx('پتیدین')] });
  assert.equal(mp.warnings[0].severity, 'contraindicated');
});

test('ergotamine x macrolide/azole -> contraindicated ergotism; fluconazole honestly moderate', () => {
  for (const inhibitor of ['اریترومایسین', 'کلاریترومایسین', 'کتوکونازول', 'ایتراکونازول']) {
    const { warnings } = checkPrescription({ candidate: rx('ارگوتامین'), active: [rx(inhibitor)] });
    assert.equal(warnings.length, 1, `one warning for ergotamine x ${inhibitor}`);
    assert.equal(warnings[0].severity, 'contraindicated');
    assert.ok(warnings[0].advice.startsWith('اجتناب از این ترکیب'));
  }
  const f = checkPrescription({ candidate: rx('ارگوتامین'), active: [rx('فلوکونازول')] });
  assert.equal(f.warnings[0].severity, 'moderate');
});

test('domperidone x ketoconazole -> contraindicated QT risk; clarithromycin major (disputed, honest tier)', () => {
  const k = checkActiveSet({ active: [rx('دومپریدون'), rx('کتوکونازول')] });
  assert.equal(k.warnings[0].severity, 'contraindicated');
  const c = checkActiveSet({ active: [rx('دومپریدون'), rx('کلاریترومایسین')] });
  assert.equal(c.warnings[0].severity, 'major');
});

test('sumatriptan x MAOI and sumatriptan x ergotamine -> contraindicated', () => {
  const maoi = checkPrescription({ candidate: rx('سوماتریپتان'), active: [rx('فنل‌زین')] });
  assert.equal(maoi.warnings[0].severity, 'contraindicated');
  const ergot = checkPrescription({ candidate: rx('سوماتریپتان'), active: [rx('ارگوتامین')] });
  assert.equal(ergot.warnings[0].severity, 'contraindicated');
});

// Disputed-severity pin: SSRI x tramadol sources disagree between X and major —
// the dataset honestly keeps it MAJOR (X reserved for canonical Avoid-Combination).
test('ssri x tramadol -> major (disputed severity honestly downgraded from X)', () => {
  const { warnings } = checkPrescription({ candidate: rx('سرترالین'), active: [rx('ترامادول')] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'major');
});

// Refusal pin: allopurinol x azathioprine is dose-modify, not canonical avoid —
// X was refused; it lives as a major rule with the dose-reduction advice.
test('allopurinol x azathioprine -> major (X refused: canonical management is dose reduction)', () => {
  const { warnings } = checkActiveSet({ active: [rx('آلوپورینول'), rx('آزاتیوپرین')] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, 'major');
  assert.ok(warnings[0].advice.includes('کاهش'));
});

test('rifampin enzyme induction: x warfarin major, x DOAC major, x contraceptive major', () => {
  for (const partner of ['وارفارین', 'آپیکسابان', 'ریواروکسابان', 'اتینیل‌استرادیول-لوونورژسترل']) {
    const { warnings } = checkPrescription({ candidate: rx('ریفامپین'), active: [rx(partner)] });
    assert.equal(warnings.length, 1, `one warning for rifampin x ${partner}`);
    assert.equal(warnings[0].severity, 'major');
  }
});

test('non-dihydropyridine CCB x beta-blocker/digoxin -> major; amlodipine (dihydropyridine) stays out', () => {
  const ve = checkActiveSet({ active: [rx('وراپامیل'), rx('متوپرولول')] });
  assert.equal(ve.warnings[0].severity, 'major');
  const dz = checkActiveSet({ active: [rx('دیلتیازم'), rx('دیگوکسین')] });
  assert.equal(dz.warnings[0].severity, 'major');
  // amlodipine is a dihydropyridine CCB — it must NOT fire the nDHP rules.
  const am = checkActiveSet({ active: [rx('آملودیپین'), rx('متوپرولول')] });
  assert.deepEqual(am.warnings, []);
});

test('dataset: the drugs backing the X tier are present with their classes', () => {
  const byKey = Object.fromEntries(dataset.drugs.map((d) => [d.key, d]));
  assert.equal(byKey.nitroglycerin.class, 'nitrate');
  assert.equal(byKey.isosorbide.class, 'nitrate');
  assert.equal(byKey.ketoconazole.class, 'azole-antifungal');
  assert.equal(byKey.itraconazole.class, 'azole-antifungal');
  assert.equal(byKey.colchicine.class, 'antigout');
  assert.equal(byKey.simvastatin.class, 'statin'); // pre-existing entry, unchanged
});

// ---------------------------------------------------------------------------
// listDrugs — the autocomplete surface (engine stays the dataset's single owner)
// ---------------------------------------------------------------------------

test('listDrugs: every drug, >=1 deduplicated name, class, a Persian classLabel, commonDose and indication', () => {
  const drugs = listDrugs();
  assert.equal(drugs.length, dataset.drugs.length);
  for (const d of drugs) {
    assert.ok(typeof d.key === 'string' && d.key.length > 0);
    assert.ok(Array.isArray(d.names) && d.names.length >= 1, `${d.key} needs at least one name`);
    assert.equal(new Set(d.names).size, d.names.length, `names must be deduplicated: ${d.key}`);
    assert.ok(typeof d.class === 'string' && d.class.length > 0);
    assert.ok(typeof d.classLabel === 'string' && d.classLabel.length > 0);
    const source = dataset.drugs.find((x) => x.key === d.key);
    assert.deepEqual(d.names, [...new Set(source.names)], `names come verbatim (deduped) from the dataset: ${d.key}`);
    // commonDose rides along for the frontend dose prefill — string, never null.
    assert.equal(typeof d.commonDose, 'string', `commonDose must be a string (may be ''): ${d.key}`);
    // indication rides along for the suggestion row's «کاربرد» line — string,
    // never null (same contract as commonDose).
    assert.equal(typeof d.indication, 'string', `indication must be a string (may be ''): ${d.key}`);
    // M15: interactionCount rides along — the per-drug tally of the rules
    // drugDetail() walks, computed once per process. Shape pinned here; the
    // numbers are cross-checked against the detail in test/drugs-reference.test.js.
    assert.ok(d.interactionCount && typeof d.interactionCount.total === 'number');
    assert.deepEqual(Object.keys(d.interactionCount).sort(), [
      // .sort() is alphabetical — 'minor' sorts before 'moderate' (the OBJECT
      // itself is severity-ordered; this assertion only pins the key set).
      'contraindicated', 'major', 'minor', 'moderate', 'total',
    ]);
    assert.deepEqual(
      Object.keys(d).sort(),
      ['class', 'classEffects', 'classLabel', 'commonDose', 'indication', 'interactionCount', 'key', 'names']
    );
  }
});

test('listDrugs: classLabels cover every class in the dataset — no raw-key fallback', () => {
  const drugs = listDrugs();
  const classes = [...new Set(drugs.map((d) => d.class))];
  for (const cls of classes) {
    const labeled = drugs.find((d) => d.class === cls);
    assert.notEqual(labeled.classLabel, cls, `class ${cls} needs a Persian label, not the raw key`);
    assert.ok(/[\u0600-\u06FF]/.test(labeled.classLabel), `classLabel for ${cls} should be Persian`);
  }
});

// Flip (catalog de-branding): brand names no longer ride along — the catalog
// is generic-only now. The old test asserted ویاگرا/سوستاک/کلاسید presence.
test('listDrugs: generic-only catalog — the old brand aliases are gone', () => {
  const drugs = listDrugs();
  const sildenafil = drugs.find((d) => d.key === 'sildenafil');
  assert.deepEqual(sildenafil.names, ['سیلدنافیل', 'sildenafil']);
  assert.equal(sildenafil.class, 'pde5-inhibitor');
  const nitro = drugs.find((d) => d.key === 'nitroglycerin');
  assert.ok(!nitro.names.includes('سوستاک') && !nitro.names.includes('دروکانتین'));
  const klacid = drugs.find((d) => d.key === 'clarithromycin');
  assert.ok(!klacid.names.includes('کلاسید'));
});

// ---------------------------------------------------------------------------
// Catalog expansion — 250+ generic drugs, commonDose coverage, referential
// integrity, and the hard brand guard.
// ---------------------------------------------------------------------------

test('catalog scale: listDrugs exposes at least 250 drugs', () => {
  const drugs = listDrugs();
  assert.ok(drugs.length >= 250, `expected >=250 drugs, got ${drugs.length}`);
});

test('commonDose: non-empty on >=95% of the catalog', () => {
  const drugs = listDrugs();
  const withDose = drugs.filter((d) => d.commonDose.trim().length > 0);
  const ratio = withDose.length / drugs.length;
  assert.ok(
    ratio >= 0.95,
    `commonDose coverage ${(ratio * 100).toFixed(1)}% (${withDose.length}/${drugs.length}) is below 95%`
  );
});

// Indication coverage pin (2026-11 enrichment): the short Persian «کاربرد»
// phrase must exist on >=95% of the catalog — mirroring the commonDose pin.
// (The backfill covered every entry, so the honest live ratio is 100%.)
test('indication: non-empty Persian phrase on >=95% of the catalog', () => {
  const drugs = listDrugs();
  const withInd = drugs.filter((d) => d.indication.trim().length > 0 && /[\u0600-\u06FF]/.test(d.indication));
  const ratio = withInd.length / drugs.length;
  assert.ok(
    ratio >= 0.95,
    `indication coverage ${(ratio * 100).toFixed(1)}% (${withInd.length}/${drugs.length}) is below 95%`
  );
});

test('referential integrity: every interaction side and rule class resolves in the dataset', () => {
  const drugKeys = new Set(dataset.drugs.map((d) => d.key));
  const classKeys = new Set(dataset.drugs.map((d) => d.class));
  for (const rule of dataset.interactions) {
    for (const [ref, type] of [[rule.a, rule.aType], [rule.b, rule.bType]]) {
      const pool = type === 'class' ? classKeys : drugKeys;
      assert.ok(pool.has(ref), `interaction ref ${type}:${ref} has no drug/class behind it`);
    }
  }
  for (const rule of [...dataset.allergyRules, ...dataset.conditionRules]) {
    assert.ok(classKeys.has(rule.drugClass), `rule drugClass ${rule.drugClass} has no drug behind it`);
  }
});

// ---------------------------------------------------------------------------
// Dataset enrichment pins (2026-11): per-rule evidence provenance + drug
// coverage computed against the live dataset.
// ---------------------------------------------------------------------------

// Evidence backfill pin: every interaction rule carries a non-empty Persian
// `evidence` provenance string. The requirement was X+major rules; the backfill
// covered ALL rules, so the pin is the stronger all-rules assertion.
test('evidence pin: every interaction rule (all X/major/moderate/minor) has non-empty evidence', () => {
  for (const [i, r] of dataset.interactions.entries()) {
    assert.equal(typeof r.evidence, 'string', `rule #${i} (${r.a} x ${r.b}) missing evidence field`);
    assert.ok(r.evidence.trim().length >= 5, `rule #${i} (${r.a} x ${r.b}) evidence is a stub`);
    assert.ok(/[\u0600-\u06FF]/.test(r.evidence), `rule #${i} (${r.a} x ${r.b}) evidence must be Persian`);
  }
});

// Coverage pin: at least 60% of cataloged drugs must appear in >=1 interaction
// rule — directly as a drug ref, or via a class ref covering the drug's class.
// Drugs with no canonical interaction partner stay uncovered BY DESIGN (honesty
// contract); the pin guards against accidental coverage regression.
test('coverage pin: >=60% of drugs appear in >=1 rule (directly or via covered class)', () => {
  const coveredDrugs = dataset.drugs.filter((drug) =>
    dataset.interactions.some(
      (r) =>
        (r.aType === 'drug' && r.a === drug.key) ||
        (r.bType === 'drug' && r.b === drug.key) ||
        (r.aType === 'class' && r.a === drug.class) ||
        (r.bType === 'class' && r.b === drug.class)
    )
  );
  const ratio = coveredDrugs.length / dataset.drugs.length;
  assert.ok(
    ratio >= 0.6,
    `interaction coverage ${(ratio * 100).toFixed(1)}% (${coveredDrugs.length}/${dataset.drugs.length}) is below 60%`
  );
});

test('brand guard: none of the 27 removed brand strings appears in any names array', () => {
  const BRANDS = [
    'سوستاک', 'دروکانتین', 'نیتروکاردین', 'ایزوردیل', 'کومادین', 'برفن', 'کلاسید',
    'فلاژل', 'باکتریم', 'گلوکوفاژ', 'دائونیل', 'دپاکین', 'تگرتول', 'پلاویکس',
    'نورواسک', 'لیپیتور', 'دیفلوکان', 'ویاگرا', 'زناکس', 'فوزاماکس', 'سلبرکس',
    'ناپروزین', 'آموکسیل', 'کو-آموکسی‌کلاو', 'نیازورال', 'اسپورانوکس', 'ایترانکس',
  ];
  const offenders = dataset.drugs.flatMap((d) =>
    d.names.filter((n) => BRANDS.includes(n)).map((n) => `${d.key}: ${n}`)
  );
  assert.deepEqual(offenders, [], `brand names must not return to the catalog: ${offenders.join(', ')}`);
});

// ---------------------------------------------------------------------------
// classEffects — class-level side-effect summaries (FDA-label rewrites) for
// the 40 most-prescribed classes, surfaced through listDrugs/classEffectsFor.
// ---------------------------------------------------------------------------

// Count flip (dataset enrichment, 2026-11): classEffects grew from the original
// 40 most-prescribed classes to >=80 — every >=2-drug class plus the high-risk
// single-drug classes (ergot-alkaloid, cardiac-glycoside, antigout, antifolate,
// mood-stabilizer, glycopeptide, antiarrhythmic, methylxanthine).
test('classEffects dataset: >=80 entries, unique, non-stub Persian text', () => {
  const entries = classEffectsDataset.classes;
  assert.ok(entries.length >= 80, `expected >=80 class entries, got ${entries.length}`);
  const keys = entries.map((c) => c.class);
  assert.equal(new Set(keys).size, keys.length, 'class keys must be unique');
  for (const c of entries) {
    assert.ok(c.common.length >= 20, `${c.class}: common must be a real summary, not a stub`);
    assert.ok(c.serious.length >= 30, `${c.class}: serious must be a real red-flag sentence`);
    assert.ok(/[\u0600-\u06FF]/.test(c.common) && /[\u0600-\u06FF]/.test(c.serious), `${c.class}: Persian text`);
    assert.ok(c.sourceNote.length > 10, `${c.class}: sourceNote must be present (provenance honesty)`);
  }
});

// Coverage pin (dataset enrichment, 2026-11): every class that has two or more
// drugs must carry a classEffects entry — no silently skipped multi-drug class.
test('classEffects dataset: every class with >=2 drugs is covered', () => {
  const classCounts = new Map();
  for (const d of dataset.drugs) classCounts.set(d.class, (classCounts.get(d.class) || 0) + 1);
  const covered = new Set(classEffectsDataset.classes.map((c) => c.class));
  const missing = [...classCounts.entries()].filter(([cls, n]) => n >= 2 && !covered.has(cls));
  assert.deepEqual(missing.map(([cls]) => cls), [], 'multi-drug classes without a classEffects entry');
});

test('classEffects dataset: every key is an existing drug class in interactions.json', () => {
  const classKeys = new Set(dataset.drugs.map((d) => d.class));
  for (const c of classEffectsDataset.classes) {
    assert.ok(classKeys.has(c.class), `classEffects key ${c.class} has no drug behind it in interactions.json`);
  }
});

test('listDrugs carries classEffects {common,serious} for covered classes, null otherwise', () => {
  const drugs = listDrugs();
  const covered = new Set(classEffectsDataset.classes.map((c) => c.class));
  const withEffects = drugs.filter((d) => d.classEffects !== null);
  // Every covered class is represented by its drugs, and only those.
  assert.deepEqual(new Set(withEffects.map((d) => d.class)), covered);
  for (const d of drugs) {
    if (covered.has(d.class)) {
      assert.equal(typeof d.classEffects.common, 'string', `${d.key}: common missing`);
      assert.equal(typeof d.classEffects.serious, 'string', `${d.key}: serious missing`);
      assert.deepEqual(Object.keys(d.classEffects).sort(), ['common', 'serious']);
    } else {
      assert.equal(d.classEffects, null, `${d.key} (class ${d.class}) must honestly be null`);
    }
  }
});

test('classEffectsFor: known class -> {common,serious}; unknown/garbage -> null', () => {
  const nsaid = classEffectsFor('nsaid');
  assert.ok(nsaid && typeof nsaid.common === 'string' && typeof nsaid.serious === 'string');
  assert.deepEqual(Object.keys(nsaid).sort(), ['common', 'serious']);
  // classEffectsFor reads the same table listDrugs uses — spot-check agreement.
  const ibuprofen = listDrugs().find((d) => d.key === 'ibuprofen');
  assert.deepEqual(classEffectsFor('nsaid'), ibuprofen.classEffects);
  assert.equal(classEffectsFor('not-a-real-class'), null);
  assert.equal(classEffectsFor(undefined), null);
  assert.equal(classEffectsFor(''), null);
});

// ---------------------------------------------------------------------------
// openFDA verification pins (docs/clinical/INTERACTION_VERIFICATION.md,
// 2026-11). The verification pass adjusted TEXT on six rules; these pins keep
// those honest wordings from silently reverting. No severity changed.
// ---------------------------------------------------------------------------

test('openFDA pins: DOAC × clarithromycin advice carries the label no-dose-adjustment exception, severity stays major', () => {
  const rule = (a, b) => dataset.interactions.find((r) => r.a === a && r.b === b);
  const api = rule('apixaban', 'clarithromycin');
  const riva = rule('rivaroxaban', 'clarithromycin');
  assert.equal(api.severity, 'major');
  assert.equal(riva.severity, 'major');
  assert.ok(api.advice.includes('معمولاً تنظیم دوز'), 'apixaban advice states the label exception');
  assert.ok(riva.advice.includes('اقدام احتیاطی خاصی لازم نیست'), 'rivaroxaban advice states the label exception');
});

test('openFDA pins: doubt-flags resolved; verification provenance lives in `evidence`, never in the doctor-facing text', () => {
  // The two «نیازمند تأیید منبع» flags were replaced by verification stamps.
  const flagged = dataset.interactions.filter((r) => r.mechanism.includes('نیازمند تأیید منبع'));
  assert.deepEqual(flagged, [], 'no unverified doubt-flags may remain');
  // M17: the stamp used to sit INSIDE `mechanism` — an internal audit note
  // («تأییدشده با برچسب FDA — openFDA، آبان ۱۴۰۵/۲۰۲۶-۱۱») rendered to the
  // physician as part of the warning text. Provenance has its own field: the
  // two verified rules carry it in `evidence`, and no display text does.
  const lithiumNsa = dataset.interactions.find((r) => r.a === 'lithium' && r.b === 'nsaid');
  const nsaSteroid = dataset.interactions.find((r) => r.a === 'nsaid' && r.b === 'corticosteroid');
  for (const r of [lithiumNsa, nsaSteroid]) {
    assert.ok(r, 'rule present');
    assert.ok(r.evidence.includes('برچسب FDA'), `${r.a}×${r.b}: FDA-label provenance kept in evidence`);
    assert.ok(!r.mechanism.includes('تأییدشده با'), `${r.a}×${r.b}: no audit stamp in the mechanism text`);
  }
  assert.deepEqual(
    dataset.interactions.filter((r) => r.mechanism.includes('تأییدشده با')),
    [],
    'no mechanism text carries an audit stamp'
  );
  // Domperidone is not marketed in the US — its rules honestly say so.
  const domKeto = dataset.interactions.find((r) => r.a === 'domperidone' && r.b === 'ketoconazole');
  const domClari = dataset.interactions.find((r) => r.a === 'domperidone' && r.b === 'clarithromycin');
  assert.ok(domKeto.mechanism.includes('برچسب FDA ندارد'));
  assert.ok(domClari.mechanism.includes('برچسب FDA ندارد'));
});

// ---------------------------------------------------------------------------
// M17 (2026-12 review) — the safety gaps the review found and closed.
// ---------------------------------------------------------------------------

test('M17 resolveDrugStrict: exact name or a dataset name inside the chart string — never the fuzzy step 3', () => {
  assert.deepEqual(resolveDrugStrict('آلوپورینول'), { key: 'allopurinol', class: 'xanthine-oxidase-inhibitor' });
  assert.equal(resolveDrugStrict('allopurinol')?.key, 'allopurinol');
  assert.equal(resolveDrugStrict('آلوپورینول ۱۰۰ میلی‌گرم — کهیر')?.key, 'allopurinol', 'name inside a longer chart entry');
  // resolveDrug's step 3 would accept «پنی‌سیلین» as benzylpenicillin (the
  // query appears inside the longer name); the strict resolver must not.
  assert.equal(resolveDrug('پنی‌سیلین')?.key, 'benzylpenicillin', 'sanity: the loose resolver does take step 3');
  assert.equal(resolveDrugStrict('پنی‌سیلین'), null, 'strict resolver skips step 3');
  assert.equal(resolveDrugStrict('سولفا'), null, 'class shorthand is not a drug');
  assert.equal(resolveDrugStrict(''), null);
  assert.equal(resolveDrugStrict(null), null);
  assert.equal(resolveDrugStrict('داروی ناشناخته'), null);
});

test('M17 exact-drug allergy: allergy to the drug itself fires even when no class rule covers it', () => {
  // allopurinol's class has no allergy rule at all — before M17 this produced
  // NO warning.
  const { warnings } = checkPrescription({ candidate: rx('آلوپورینول'), allergies: ['آلوپورینول'] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'drug-allergy');
  assert.equal(warnings[0].severity, 'major');
  assert.deepEqual(warnings[0].drugs, ['allopurinol']);
  assert.ok(warnings[0].title.includes('حساسیت ثبت‌شده به همین دارو'));
  assert.ok(warnings[0].detail.endsWith(FIXED) && warnings[0].advice.endsWith(FIXED));

  // Latin generic spelling and a longer chart entry both resolve strictly.
  for (const chart of ['allopurinol', 'آلوپورینول ۱۰۰ — کهیر پس از مصرف']) {
    const r = checkPrescription({ candidate: rx('آلوپورینول'), allergies: [chart] });
    assert.equal(r.warnings.length, 1, `chart «${chart}»`);
    assert.equal(r.warnings[0].kind, 'drug-allergy');
  }
});

test('M17 exact-drug allergy replaces the class-level allergy warning for the same drug (one precise warning, not two)', () => {
  const { warnings } = checkPrescription({ candidate: rx('آموکسی‌سیلین'), allergies: ['آموکسی‌سیلین'] });
  assert.equal(warnings.length, 1, `expected one warning, got ${warnings.length}`);
  assert.ok(warnings[0].title.includes('حساسیت ثبت‌شده به همین دارو'), 'the precise one wins');

  // A SIBLING of the same class still gets the class-level rule.
  const sibling = checkPrescription({ candidate: rx('آمپی‌سیلین'), allergies: ['آموکسی‌سیلین'] });
  assert.equal(sibling.warnings.length, 1);
  assert.equal(sibling.warnings[0].kind, 'drug-allergy');
  assert.equal(sibling.warnings[0].severity, 'major');
  assert.ok(sibling.warnings[0].title.includes('کلاس پنی‌سیلینی'));
});

test('M17 checkActiveSet: exact-drug allergy fires once for the active drug, class rule for its sibling', () => {
  const { warnings } = checkActiveSet({ active: [rx('مترونیدازول'), rx('آزیترومایسین')], allergies: ['مترونیدازول', 'آزیترومایسین'] });
  assert.equal(warnings.length, 2);
  assert.deepEqual(warnings.map((w) => w.drugs[0]).sort(), ['azithromycin', 'metronidazole']);
  for (const w of warnings) {
    assert.equal(w.kind, 'drug-allergy');
    assert.equal(w.severity, 'major');
    assert.ok(w.title.includes('حساسیت ثبت‌شده به همین دارو'), 'exact wins over the macrolide class rule');
  }
});

test('M17 new class allergy rules: cephalosporin, macrolide, tetracycline, fluoroquinolone, local anesthetic, opioid', () => {
  const cases = [
    ['سفالکسین', 'سفیکسیم', 'major'],            // sibling in cephalosporins
    ['سفالکسین', 'سفالوسپورین‌ها', 'major'],
    ['کلاریترومایسین', 'ماکرولید', 'major'],
    ['دوکسی‌سایکلین', 'دوکسی سایکلین', 'major'], // space variant of the allergy spelling
    ['لووفلوکساسین', 'سیپروفلوکساسین', 'major'],
    ['بیوپیواکائین', 'حساسیت به لیدوکائین', 'major'],
    ['فنتانیل', 'مخدرها', 'moderate'],            // cross-reactivity inside opioids is partial → moderate
  ];
  for (const [cand, chart, severity] of cases) {
    const { warnings } = checkPrescription({ candidate: rx(cand), allergies: [chart] });
    assert.equal(warnings.length, 1, `${cand} × «${chart}»: ${warnings.length} warnings`);
    assert.equal(warnings[0].kind, 'drug-allergy');
    assert.equal(warnings[0].severity, severity, `${cand} × «${chart}»`);
  }
  // Amoxicillin is NOT a cephalosporin: a cephalosporin allergy leaves it alone.
  assert.deepEqual(checkPrescription({ candidate: rx('آموکسی‌سیلین'), allergies: ['سفیکسیم'] }).warnings, []);
  // Paracetamol — the usual safe alternative — stays silent against every new pattern.
  assert.deepEqual(checkPrescription({ candidate: rx('استامینوفن'), allergies: ['سفیکسیم', 'ماکرولید', 'لیدوکائین', 'مخدر'] }).warnings, []);
});

test('M17 pregnancy: contraindicated/major drugs fire from one chart string; pregnancy-safe alternatives stay silent', () => {
  const PREG = ['بارداری'];
  const expect = [
    ['انالاپریل', 'contraindicated'], ['لوزارتان', 'contraindicated'], ['آتورواستاتین', 'contraindicated'],
    ['دوکسی‌سایکلین', 'contraindicated'], ['ایزوترتینوئین', 'contraindicated'], ['آپیکسابان', 'contraindicated'],
    ['ارگوتامین', 'contraindicated'], ['وارفارین', 'contraindicated'], ['متوترکسات', 'contraindicated'],
    ['والپروات', 'contraindicated'], ['میزوپروستول', 'contraindicated'], ['فیناستراید', 'contraindicated'],
    ['ایبوپروفن', 'major'], ['کاربامازپین', 'major'], ['فنی‌توئین', 'major'], ['فنوباربیتال', 'major'],
    ['توپیرامات', 'major'], ['لاموتریژین', 'moderate'],
  ];
  for (const [name, severity] of expect) {
    const { warnings } = checkPrescription({ candidate: rx(name), conditions: PREG });
    assert.equal(warnings.length, 1, `${name}: ${warnings.length} warnings`);
    assert.equal(warnings[0].kind, 'drug-condition');
    assert.equal(warnings[0].severity, severity, `${name} in pregnancy`);
  }
  // The pregnancy-safe / unrelated choices produce nothing.
  for (const name of ['آموکسی‌سیلین', 'متیل‌دوپا', 'لووتیراستام', 'استامینوفن', 'لاتانوپروست', 'پردنیزولون']) {
    assert.deepEqual(checkPrescription({ candidate: rx(name), conditions: PREG }).warnings, [], `${name} must stay silent`);
  }
  // The plain adjective works too (free-text charts: «بیمار باردار است»).
  assert.equal(checkPrescription({ candidate: rx('انالاپریل'), conditions: ['بیمار باردار است'] }).warnings[0]?.severity, 'contraindicated');
  // The rule is a chart-STRING rule: deciding that a patient is pregnant
  // (and never feeding «باردار نیست») is the context layer's job — pinned in
  // test/prescriptions-context.test.js.
});

test('M17 drug-key rules narrow a class to ONE member (no class-wide over-flagging)', () => {
  // Prostaglandin analogs: misoprostol is an abortifacient, the glaucoma eye
  // drop is not — only the drug-key rule fires.
  assert.equal(checkPrescription({ candidate: rx('میزوپروستول'), conditions: ['بارداری'] }).warnings.length, 1);
  assert.deepEqual(checkPrescription({ candidate: rx('لاتانوپروست'), conditions: ['بارداری'] }).warnings, []);
  // Antiepileptics: valproate contraindicated, levetiracetam (the usual
  // pregnancy-friendly choice) silent.
  assert.equal(checkPrescription({ candidate: rx('لووتیراستام'), conditions: ['بارداری'] }).warnings.length, 0);
});

test('M17 renal / cardiac / respiratory conditions from the structured history labels', () => {
  const CKD = 'بیماری مزمن کلیه / نارسایی کلیه (CKD)'; // the PM_ITEM_LABELS string
  assert.equal(checkPrescription({ candidate: rx('ایبوپروفن'), conditions: [CKD] }).warnings[0]?.severity, 'major');
  assert.equal(checkPrescription({ candidate: rx('دیکلوفناک'), conditions: ['CKD stage 3'] }).warnings[0]?.severity, 'major', 'Latin shorthand');
  assert.deepEqual(checkPrescription({ candidate: rx('ایبوپروفن'), conditions: ['سنگ کلیه'] }).warnings, [], 'a kidney STONE is not CKD');
  assert.equal(checkPrescription({ candidate: rx('ناپروکسن'), conditions: ['نارسایی قلبی (heart failure)'] }).warnings[0]?.severity, 'major');
  assert.equal(checkPrescription({ candidate: rx('پروپرانولول'), conditions: ['آسم'] }).warnings[0]?.severity, 'moderate');
  assert.equal(checkPrescription({ candidate: rx('آتنولول'), conditions: ['بیماری انسدادی مزمن ریه (COPD)'] }).warnings[0]?.severity, 'moderate');
});

test('M17 G6PD deficiency (فاویسم — common in Iran)', () => {
  const G = ['کمبود G6PD (فاویسم)'];
  const expect = [
    ['کوتریموکسازول', 'major'], ['نیتروفورانتوئین', 'contraindicated'], ['آسپرین', 'major'], ['سیپروفلوکساسین', 'moderate'],
  ];
  for (const [name, severity] of expect) {
    const { warnings } = checkPrescription({ candidate: rx(name), conditions: G });
    assert.equal(warnings.length, 1, `${name}: ${warnings.length} warnings`);
    assert.equal(warnings[0].severity, severity, `${name} in G6PD deficiency`);
  }
  assert.equal(checkPrescription({ candidate: rx('مترونیدازول'), conditions: ['G6PD deficiency'] }).warnings.length, 0, 'metronidazole: not on the avoid list');
  for (const name of ['آموکسی‌سیلین', 'استامینوفن', 'کلروکین']) {
    assert.deepEqual(checkPrescription({ candidate: rx(name), conditions: G }).warnings, [], `${name} must stay silent`);
  }
});

test('M17 drugDetail: drug-key rules are listed for their drug only', () => {
  const val = drugDetail('valproate').conditionRules.find((r) => r.drug === 'valproate');
  assert.ok(val, 'valproate carries its drug-key pregnancy rule');
  assert.equal(val.drugClass, 'antiepileptic');
  assert.equal(val.severity, 'contraindicated');
  assert.ok(!drugDetail('levetiracetam').conditionRules.some((r) => /باردار/.test(r.pattern)), 'levetiracetam has no pregnancy rule');
  assert.ok(drugDetail('misoprostol').conditionRules.some((r) => r.drug === 'misoprostol'));
  assert.ok(!drugDetail('latanoprost').conditionRules.some((r) => r.drug), 'the eye drop carries no drug-key rule');
  assert.ok(drugDetail('cephalexin').allergyRules.some((r) => r.drugClass === 'cephalosporin'), 'new cephalosporin class rule listed');
  assert.ok(!('drug' in drugDetail('cefazolin').allergyRules[0]), 'class rules carry no drug field');
});

test('M17 dataset integrity: drug-key rules name a real drug of the stated class; patterns compile; no double-fire', () => {
  const byKey = new Map(dataset.drugs.map((d) => [d.key, d]));
  const all = [...dataset.allergyRules, ...dataset.conditionRules];
  for (const r of all) {
    assert.ok(!r.pattern || typeof r.pattern === 'string' && r.pattern.length > 0, 'pattern present');
    assert.doesNotThrow(() => new RegExp(r.pattern, 'i'), `pattern compiles: ${r.pattern}`);
    assert.ok(['contraindicated', 'major', 'moderate', 'minor'].includes(r.severity), `severity tier: ${r.severity}`);
    if (r.drug) {
      const d = byKey.get(r.drug);
      assert.ok(d, `drug-key rule names a real drug: ${r.drug}`);
      assert.equal(d.class, r.drugClass, `${r.drug}: drugClass matches the catalog class`);
    }
  }
  // Two rules with the SAME pattern must never both apply to one drug (a
  // class-wide rule plus a drug-key rule of that class would double-fire).
  for (const list of [dataset.allergyRules, dataset.conditionRules]) {
    for (const d of dataset.drugs) {
      const hits = list.filter((r) => r.pattern && (r.drug ? r.drug === d.key : r.drugClass === d.class));
      const byPattern = new Map();
      for (const r of hits) byPattern.set(r.pattern, (byPattern.get(r.pattern) || 0) + 1);
      for (const [pattern, n] of byPattern) assert.equal(n, 1, `${d.key}: ${n} rules share the pattern «${pattern}»`);
    }
  }
});

test('M17 copy-edit pins: the corrected clinical text cannot silently revert', () => {
  const rule = (a, b) => dataset.interactions.find((r) => r.a === a && r.b === b);
  const metron = rule('warfarin', 'metronidazole');
  assert.ok(metron.mechanism.includes('مترونیدازول با مهار CYP2C9'), 'right drug name AND the mechanism kept');
  assert.ok(metron.advice.includes('قطع مترونیدازول'));
  assert.ok(rule('tizanidine', 'ciprofloxacin').mechanism.includes('CYP1A2'), 'tizanidine is metabolised by CYP1A2');
  // Simvastatin label cap is 10 mg/day with BOTH verapamil and diltiazem.
  assert.ok(rule('ccb-nondhp', 'simvastatin').advice.includes('با وراپامیل و با دیلتیازم از ۱۰ میلی‌گرم'));
  for (const stale of ['بحبان', 'ضرسان', 'CYP1A4', 'اتوتوکسیسیتی']) {
    assert.ok(!JSON.stringify(dataset).includes(stale), `stale wording «${stale}» must not return`);
  }
  assert.equal(byName('گلیمپیرید'), 'glimepiride', 'correct Persian generic resolves');
  assert.equal(byName('دابیگاتران'), 'dabigatran');
  assert.equal(byName('کلرید سدیم'), 'sodium-chloride-09', 'the common ward spelling of normal saline resolves');
});

test('M17 a correct spelling must never bind to a different drug: «آسپیرین» is aspirin, «اسپیرینولاکتون» is spironolactone', () => {
  // The catalog carried «اسپیرینولاکتون» — a misspelling of spironolactone —
  // as that drug's FIRST name. The loose resolver's containment step then bound
  // the correct spelling of aspirin to the diuretic: aspirin prescribed to a
  // patient on warfarin was checked as if it were spironolactone, and aspirin's
  // own interaction was never shown.
  assert.equal(resolveDrug('آسپیرین')?.key, 'aspirin');
  assert.equal(resolveDrugStrict('آسپیرین')?.key, 'aspirin', 'the allergy resolver sees the correct spelling too');
  assert.equal(resolveDrug('اسپیرین ۸۰ میلی‌گرم')?.key, 'aspirin');
  assert.equal(listDrugs().find((d) => d.key === 'spironolactone').names[0], 'اسپیرونولاکتون', 'the display name is the correct spelling');

  // The misspelling stays as a tolerated INPUT alias, second in the list: were
  // it removed, the typo would fall through to step 2 and land on aspirin.
  assert.equal(resolveDrug('اسپیرینولاکتون')?.key, 'spironolactone');
  assert.equal(resolveDrug('اسپیرینو لاکتون ۲۵ میلی‌گرم')?.key, 'spironolactone', 'the longest contained name wins over «اسپیرین»');
  assert.equal(resolveDrugStrict('اسپیرینولاکتون')?.key, 'spironolactone');

  const r = checkPrescription({ candidate: { drugName: 'آسپیرین ۸۰' }, active: [rx('وارفارین')] });
  assert.equal(r.resolved.candidate, 'aspirin');
  assert.ok(r.warnings.some((w) => w.title === 'تداخل دارویی: آسپرین و وارفارین'), 'the real aspirin–warfarin warning is back');
});

test('M17 loose step 3 refuses to guess: many owners, a dosage-form word, a name embedded in a longer word', () => {
  // «ویتامین» sits inside the names of B1, B12 and D — it used to bind to
  // whichever came first.
  assert.equal(resolveDrug('ویتامین'), null);
  // «اسپری» is a form, not a substance — it sits inside «اسپرین».
  assert.equal(resolveDrug('اسپری'), null);
  // «ترتینوئین» is its own substance, embedded in «ایزوترتینوئین» with no
  // word boundary — it used to fire isotretinoin's rules.
  assert.equal(resolveDrug('ترتینوئین'), null);
  // A single owner at a word boundary is still accepted: the class word for
  // the one penicillin whose name carries it, «ویتامین D» for D3.
  assert.equal(resolveDrug('پنی‌سیلین')?.key, 'benzylpenicillin');
  assert.equal(resolveDrug('ویتامین D')?.key, 'cholecalciferol');
});

test('M17 a catalog name counts inside a query only as whole words — a longer misspelling is not that drug plus text', () => {
  // Step 2 used to take any occurrence: both fell through to «اسپیرین» and
  // were checked as aspirin.
  for (const misspelling of ['اسپیرینولاکتات', 'اسپیرینو لکتون']) {
    assert.equal(resolveDrug(misspelling), null, misspelling);
    assert.equal(resolveDrugStrict(misspelling), null, `${misspelling} (allergy resolver)`);
  }
  // Spaces, ZWNJ, digits and punctuation stay boundaries.
  assert.equal(resolveDrug('متفورمین‌هیدروکلراید')?.key, 'metformin');
  assert.equal(resolveDrug('وارفارین ۵ میلی‌گرم')?.key, 'warfarin');
  assert.equal(resolveDrug('warfarin 5mg')?.key, 'warfarin');
  assert.equal(resolveDrug('آلوپورینول ۱۰۰ — کهیر')?.key, 'allopurinol');
});

test('M17 catalog spelling: display names are correct and the common spellings resolve in both resolvers', () => {
  // «نیفدیپین» was the catalog's ONLY Persian name for nifedipine, so the
  // correct spelling did not resolve at all. «مونتلوکاست» is the other common
  // spelling of montelukast.
  assert.equal(listDrugs().find((d) => d.key === 'nifedipine').names[0], 'نیفیدیپین');
  const spellings = [['نیفیدیپین', 'nifedipine'], ['نیفدیپین', 'nifedipine'], ['مونتلوکاست', 'montelukast'], ['مونته‌لوکاست', 'montelukast']];
  for (const [name, key] of spellings) {
    assert.equal(resolveDrug(name)?.key, key, name);
    assert.equal(resolveDrugStrict(name)?.key, key, `${name} (allergy resolver)`);
  }
  // The tolerated spironolactone misspelling may exist ONLY as an input alias:
  // no doctor-facing text carries it.
  for (const rule of dataset.interactions) {
    for (const field of ['mechanism', 'advice', 'evidence']) {
      if (typeof rule[field] === 'string') assert.ok(!rule[field].includes('اسپیرینولاکتون'), `${rule.a}×${rule.b}.${field}`);
    }
  }
  for (const drug of dataset.drugs) {
    for (const field of ['commonDose', 'indication']) {
      assert.ok(!String(drug[field] || '').includes('اسپیرینولاکتون'), `${drug.key}.${field}`);
    }
  }
});

test('M17 every catalog name resolves to its own drug in both resolvers', () => {
  // Pins that the position-aware normalizer behind the whole-word matcher is
  // character-for-character the same as the exact-match normalizer.
  for (const drug of listDrugs()) {
    for (const name of drug.names) {
      assert.equal(resolveDrug(name)?.key, drug.key, name);
      assert.equal(resolveDrugStrict(name)?.key, drug.key, name);
    }
  }
});

test('M17 dataset shadow pin: a drug name inside another drug\'s name is a reviewed exception, never an accident', () => {
  // Each pair: a name of the first drug appears inside a name of the second.
  // Every pair is a real composition or a shared affix — or, for aspirin, the
  // tolerated misspelling pinned above. A new pair means the loose resolver
  // could reach the longer drug for the shorter name: review it before adding.
  const reviewed = [
    'amoxicillin>amoxicillin-clavulanate', // the combination product names its component
    'aspirin>spironolactone', // tolerated misspellings «اسپیرینولاکتون» / «اسپیرین لاکتون»
    'chloroquine>hydroxychloroquine',
    'citalopram>escitalopram',
    'erythromycin>clarithromycin',
    'estradiol>combined-oc', // the combined pill names both hormones
    'levonorgestrel>combined-oc',
    'loperamide>metoclopramide', // shared suffix only
    'magnesium-hydroxide>aluminum-magnesium-antacid',
    'ofloxacin>ciprofloxacin', // shared «floxacin»
    'ofloxacin>levofloxacin',
    'omeprazole>esomeprazole',
    'progesterone>hydroxyprogesterone', // «پروژسترون» inside the caproate's name — a different progestin
    'progesterone>medroxyprogesterone', // a DIFFERENT progestin — see the substance test below
    'salicylic-acid>aspirin', // a topical keratolytic, not aspirin — same test
    'thiamine>cyanocobalamin', // the B-complex name lists B1
  ];
  assert.deepEqual(nameShadowPairs(), [...reviewed].sort());
});

test('M17 a whole substance is never resolved as a fragment of another drug\'s name', () => {
  // Each of these used to be «guessed» by step 3 (or step 2) to whichever drug
  // carried the word — a different drug, checked with the wrong drug's rules.
  const both = (name, key) => {
    assert.equal(resolveDrug(name)?.key, key, name);
    assert.equal(resolveDrugStrict(name)?.key, key, `${name} (allergy resolver)`);
  };
  // Progesterone is its own drug, not «the progestin whose name ends in it».
  both('پروژسترون', 'progesterone');
  both('پروژسترون میکرونیزه ۲۰۰ واژینال', 'progesterone');
  assert.equal(listDrugs().find((d) => d.key === 'progesterone').class, 'progestin');
  // …while the longer name still wins for medroxyprogesterone, ZWNJ or space.
  both('مدروکسی‌پروژسترون', 'medroxyprogesterone');
  both('مدروکسی پروژسترون ۱۰ میلی‌گرم', 'medroxyprogesterone');
  // The caproate is a third progestin: the moment «پروژسترون» became a
  // catalog name, this string resolved to it (the word sits whole inside).
  both('هیدروکسی‌پروژسترون کاپروات ۲۵۰ عضلانی', 'hydroxyprogesterone');
  both('هیدروکسی پروژسترون کاپروات', 'hydroxyprogesterone');
  both('هیدروکسی پروژسترون', 'hydroxyprogesterone');
  // Tolerated input aliases, each naming exactly ONE possible drug.
  for (const [name, key] of [
    ['کلکلسیفرول', 'cholecalciferol'], ['کلسیفریول', 'cholecalciferol'], ['متورولول', 'metoprolol'],
    ['رزوواستاتین', 'rosuvastatin'], ['لووتراستام', 'levetiracetam'],
  ]) {
    both(name, key);
    assert.equal(listDrugs().find((d) => d.key === key).names[0] !== name, true, `${key}: the display name stays the standard spelling`);
  }
  // NOT aliased on purpose: «اسیتالوپرام» reads as both citalopram and
  // escitalopram, and both are in the catalog. Binding it to either would be
  // a guess — it stays unresolved until a pharmacist says which it is.
  assert.equal(resolveDrug('اسیتالوپرام'), null);
  assert.equal(resolveDrugStrict('اسیتالوپرام'), null);
  // Salicylic acid is a topical keratolytic — never aspirin (Reye's, bleeding).
  both('سالیسیلیک اسید', 'salicylic-acid');
  both('اسید سالیسیلیک محلول ۲۰٪', 'salicylic-acid');
  assert.equal(resolveDrug('سالیسیلیک'), null, 'the bare stem now has two owners — refused');
  const acid = listDrugs().find((d) => d.key === 'salicylic-acid');
  assert.equal(acid.class, 'keratolytic', 'not an antiplatelet: no aspirin rule may fire for it');
  assert.equal(acid.classLabel, 'لایه‌بردار (کراتولیتیک) موضعی');
  // The spironolactone misspelling with a space used to reach ASPIRIN in both
  // resolvers; with a hyphen the same.
  both('اسپیرین لاکتون', 'spironolactone');
  both('اسپیرین-لاکتون ۲۵', 'spironolactone');
  // The bare substance name, so every «… ایزوسورباید» wording resolves.
  both('نیترات ایزوسورباید', 'isosorbide');
  // And a prescription written for aspirin is still aspirin.
  both('آسپیرین ۸۰', 'aspirin');
  const r = checkPrescription({ candidate: { drugName: 'سالیسیلیک اسید محلول' }, active: [rx('وارفارین')] });
  assert.equal(r.resolved.candidate, 'salicylic-acid');
  assert.ok(!r.warnings.some((w) => w.title.includes('آسپرین')), 'a wart solution raises no aspirin–warfarin bleeding warning');
});

test('M17 exact match ignores separators', () => {
  // A combination typed with a space is the same name as the catalog's
  // hyphenated one; it used to fall through to its first component.
  assert.equal(resolveDrug('آموکسی‌سیلین کلاوولانات ۶۲۵')?.key, 'amoxicillin-clavulanate');
  assert.equal(resolveDrugStrict('آموکسی‌سیلین کلاوولانات')?.key, 'amoxicillin-clavulanate');
  assert.equal(resolveDrug('لودوپا کاربیدوپا')?.key, 'levodopa-carbidopa');
  // …and the component alone is still just the component.
  assert.equal(resolveDrug('آموکسی‌سیلین ۵۰۰')?.key, 'amoxicillin');
  // Separators stay word boundaries for the whole-word checks. After the
  // hyphen, amoxicillin IS a whole word — so it is the component, not the
  // combination, and not nothing; with no boundary at all it is nothing.
  assert.equal(resolveDrug('آموکسی‌سیلین-کلاوولاناتاسید')?.key, 'amoxicillin');
  assert.equal(resolveDrug('آموکسی‌سیلینکلاوولاناتاسید'), null);
  // (That dropping separators makes no two names equal is covered by the
  // «every catalog name resolves to its own drug» pin above: a collision
  // would hand the second drug's name to the first.)
});

test('M17 words that name no substance are refused — as a decision, not by accident', () => {
  // «سدیم» and «اسید» were refused only because several names carried them:
  // remove one catalog entry and «سدیم» would have become a drug. Each word
  // below is a real catalog name-word, with the drugs whose names carry it.
  const reviewed = {
    acid: ['ascorbic-acid', 'folic-acid', 'salicylic-acid', 'ursodeoxycholic'],
    carbonate: ['calcium'],
    chloride: ['potassium'],
    combined: ['combined-oc'],
    contraceptive: ['combined-oc'],
    hydroxide: ['aluminum-magnesium-antacid', 'magnesium-hydroxide'],
    normal: ['sodium-chloride-09'],
    oral: ['combined-oc', 'oral-rehydration'],
    rehydration: ['oral-rehydration'],
    salts: ['oral-rehydration'],
    sodium: ['sodium-bicarbonate', 'valproate'],
    sulfate: ['ferrous-sulfate'],
    اتینیل: ['combined-oc'],
    استیل: ['acetylcysteine', 'aspirin'],
    اسید: ['amoxicillin-clavulanate', 'ascorbic-acid', 'aspirin', 'folic-acid', 'salicylic-acid', 'ursodeoxycholic', 'valproate'],
    الومینیوم: ['aluminum-magnesium-antacid'],
    اموکسی: ['amoxicillin', 'amoxicillin-clavulanate'],
    اکسی: ['oxybutynin'],
    ترکیبی: ['combined-oc'],
    خوراکی: ['oral-rehydration'],
    درمان: ['oral-rehydration'],
    دوپا: ['methyldopa'],
    سایکلین: ['doxycycline'],
    سدیم: ['sodium-bicarbonate', 'sodium-chloride-09', 'valproate'],
    سولفات: ['ferrous-sulfate'],
    سیلین: ['amoxicillin', 'amoxicillin-clavulanate', 'ampicillin', 'benzylpenicillin'],
    ضدبارداری: ['combined-oc'],
    فلوکساسین: ['moxifloxacin'],
    لاکتون: ['spironolactone'],
    متیل: ['methyldopa', 'methylphenidate'],
    محلول: ['oral-rehydration'],
    منیزیم: ['aluminum-magnesium-antacid', 'magnesium-hydroxide'],
    میکرونیزه: ['progesterone'],
    نرمال: ['sodium-chloride-09'],
    نیترات: ['isosorbide'],
    هیدروکسی: ['hydroxychloroquine', 'hydroxyprogesterone', 'hydroxyzine'],
    هیدروکسید: ['aluminum-magnesium-antacid', 'magnesium-hydroxide'],
    ویتامین: ['cholecalciferol', 'cyanocobalamin', 'phytomenadione', 'pyridoxine', 'thiamine'],
    پتیلین: ['amitriptyline', 'nortriptyline'],
    کربنات: ['calcium', 'lithium', 'sodium-bicarbonate'],
    کلراید: ['sodium-chloride-09'],
    کلرید: ['potassium', 'sodium-chloride-09'],
  };
  assert.deepEqual(refusedNameWords(), reviewed);
  // …and each is really refused by the loose resolver.
  for (const word of Object.keys(reviewed)) {
    assert.equal(resolveDrug(word), null, `«${word}» must not be guessed into a drug`);
  }
  // The same words inside a real prescription still resolve through step 2.
  assert.equal(resolveDrug('نرمال سالین')?.key, 'sodium-chloride-09');
  assert.equal(resolveDrug('کلرید پتاسیم')?.key, 'potassium');
  assert.equal(resolveDrug('قرص ضدبارداری ترکیبی')?.key, 'combined-oc');
  assert.equal(resolveDrug('ویتامین D')?.key, 'cholecalciferol');
});

test('M17 guessable-words pin: every word the loose resolver can still «guess» from is reviewed', () => {
  // The shadow pin above cannot see these — they are not catalog names. Each
  // entry below is a fragment of exactly ONE drug's name, or a component that
  // exists only inside that product (carbidopa, clavulanate). Anything that
  // was a substance in its own right (پروژسترون, سالیسیلیک اسید) became a
  // catalog entry; anything that names no substance went to NON_DRUG_WORDS.
  // One accepted approximation: trimethoprim alone is not in the catalog, so
  // it resolves to cotrimoxazole — that over-warns on the sulfa side and
  // misses none of its real interactions (warfarin, methotrexate).
  const reviewed = {
    aluminum: 'aluminum-magnesium-antacid', ascorbic: 'ascorbic-acid', bicarbonate: 'sodium-bicarbonate',
    calcium: 'calcium',
    caproate: 'hydroxyprogesterone',
    carbidopa: 'levodopa-carbidopa',
    clavulanate: 'amoxicillin-clavulanate',
    dinitrate: 'isosorbide', ferrous: 'ferrous-sulfate', folic: 'folic-acid',
    hydroxyprogesterone: 'hydroxyprogesterone',
    lactate: 'ringer-lactate',
    levodopa: 'levodopa-carbidopa', mononitrate: 'isosorbide', potassium: 'potassium', ringer: 'ringer-lactate',
    salicylic: 'salicylic-acid', saline: 'sodium-chloride-09', sulfamethoxazole: 'cotrimoxazole',
    trimethoprim: 'cotrimoxazole', ursodeoxycholic: 'ursodeoxycholic',
    اسکوربیک: 'ascorbic-acid', امسینولون: 'triamcinolone', امپی: 'ampicillin', اورسودی: 'ursodeoxycholic',
    اکسیکولیک: 'ursodeoxycholic', ایمی: 'imipramine', بنزیل: 'benzylpenicillin', بنکلامید: 'glibenclamide',
    بوتی: 'oxybutynin', ترانیل: 'tranylcypromine', تویین: 'phenytoin', تیدین: 'ranitidine',
    تیواوراسیل: 'propylthiouracil', دوکسی: 'doxycycline', رانی: 'ranitidine', رینگر: 'ringer-lactate',
    سالین: 'sodium-chloride-09', ساکودیل: 'bisacodyl', سولفامتوکسازول: 'cotrimoxazole', سولی: 'solifenacin',
    سیستیین: 'acetylcysteine', فروس: 'ferrous-sulfate', فناکسین: 'solifenacin', فنیدات: 'methylphenidate',
    فولیک: 'folic-acid', لاکتات: 'ringer-lactate', لودوپا: 'levodopa-carbidopa', لوکاست: 'montelukast',
    مازول: 'methimazole', متوپریم: 'cotrimoxazole', مدروکسی: 'medroxyprogesterone', مونته: 'montelukast',
    مونونیترات: 'isosorbide', موکسازول: 'cotrimoxazole', موکسی: 'moxifloxacin', مپیرید: 'glimepiride',
    نفرین: 'epinephrine', نورتری: 'nortriptyline', هیدرامین: 'diphenhydramine', والپروییک: 'valproate',
    پرامین: 'imipramine', پرومین: 'tranylcypromine', پروپیل: 'propylthiouracil', کاربیدوپا: 'levodopa-carbidopa',
    کاپروات: 'hydroxyprogesterone',
    کلازید: 'gliclazide', کلاوولانات: 'amoxicillin-clavulanate', کلاوولانیک: 'amoxicillin-clavulanate',
    کلشی: 'colchicine', کوتری: 'cotrimoxazole',
  };
  assert.deepEqual(guessableWords(), reviewed);
});

function byName(name) {
  return resolveDrugStrict(name)?.key ?? null;
}
