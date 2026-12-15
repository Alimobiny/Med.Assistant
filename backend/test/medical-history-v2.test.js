import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «شرح حال پزشکی» نسخهٔ ۲ (2026-11-02) — لایهٔ افزودنی روی همان اندپوینت و
// همان جدول (نسخه در خودِ JSON است، بدون مهاجرت). قراردادهای تحت تست:
//   * v2 فقط با schemaVersion:2 صریح پذیرفته می‌شود؛ سند v1 دقیقاً مثل قبل
//     اعتبارسنجی و «تمیز» ذخیره می‌شود (بدون ارتقای اجباری)؛
//   * کلیدهای v2 در payload نسخهٔ ۱ «ناشناخته»اند → 400 (همان انضباط
//     whitelist سخت‌گیرانه برای هر چیز دیگر)؛
//   * فهرست‌های enum، سقف‌های عددی/نویسه‌ای و سقف ردیف‌ها برای هر فیلد
//     جدید همان صلابت v1 را دارند؛
//   * redFlags چک‌لیست هشدارِ دستهٔ شکایت است — مکمل قضاوت پزشک، نه جایگزین.

let t;
let c;
let me;
let patientId;
let otherPatientId;

before(async () => {
  t = await boot();
  me = t.makeUser('mh2doctor', 'doctor');
  patientId = t.makePatient('بیمار شرح حال v2 یک');
  otherPatientId = t.makePatient('بیمار شرح حال v2 دو');

  // S04 (Path A): خواندن/نوشتن پروندهٔ بالینی در patientScope است — رابطه از
  // مسیر مجاز watchlist برقرار می‌شود تا گیت واقعاً تست شود نه دور زدن.
  const watch = t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)');
  watch.run(me.id, patientId);
  watch.run(me.id, otherPatientId);

  c = t.client();
  const res = await c.login(me.username, me.password);
  assert.equal(res.status, 200);
});

after(async () => {
  await t.stop();
});

// A representative valid v1 document (same shape as medical-history.test.js).
function validDoc(overrides = {}) {
  return {
    chiefComplaint: {
      category: 'pain',
      otherDetail: '',
      symptoms: ['fever'],
      onset: 'gradual',
      course: 'worsening',
      severity: 7,
      location: 'پهلو',
      aggravating: 'حرکت',
      relieving: 'استراحت',
      note: '',
    },
    pastMedical: {
      items: ['hypertension', 'diabetes'],
      noneKnown: false,
      unclear: false,
      otherDetail: '',
    },
    surgical: {
      surgeries: 'no',
      entries: [],
      hospitalizations: 'no',
      hospNote: '',
      trauma: '',
      transfusion: 'no',
      vaccination: '',
      vaccinationNote: '',
    },
    medications: {
      status: 'yes',
      entries: [{ name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription' }],
      adherence: 'as_prescribed',
      stoppedNote: '',
    },
    allergies: { status: 'none', entries: [] },
    family: { entries: [], noneKnown: true, unclear: false },
    social: {
      smoking: 'current',
      smokingDetail: 'یک بسته در روز',
      alcohol: 'no',
      substances: 'no',
      substanceDetail: '',
      activity: 'low',
      diet: 'balanced',
      sleep: 'satisfactory',
      occupation: 'کارمند',
    },
    ros: Object.fromEntries(
      ['general', 'eyes_ears_throat', 'cardiovascular', 'respiratory', 'gastrointestinal', 'genitourinary',
        'musculoskeletal', 'skin', 'neurological', 'endocrine', 'hematologic', 'psychiatric'].map((k) => [k, { status: '', symptoms: [] }])
    ),
    womensHealth: { pregnancyStatus: 'not_pregnant', lmpApprox: '', note: '' },
    historyMeta: { source: 'patient', reliability: 'reliable' },
    note: '',
    ...overrides,
  };
}

// The v2 overlay — every additive field filled with a representative value.
function v2Doc() {
  const doc = validDoc();
  doc.chiefComplaint = {
    ...doc.chiefComplaint,
    character: 'سوزشی',
    radiation: 'به پشت',
    durationValue: 6,
    durationUnit: 'hour',
    timing: 'constant',
  };
  doc.pastMedical = {
    ...doc.pastMedical,
    itemDetails: [{ item: 'hypertension', yearDiagnosed: '2019', status: 'controlled', note: 'پیگیری با دارو' }],
  };
  doc.medications = {
    ...doc.medications,
    entries: [{ name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription', indication: 'دیابت نوع ۲', atcCode: 'A10BA02' }],
  };
  doc.social = { ...doc.social, packYears: 20 };
  doc.womensHealth = { ...doc.womensHealth, menopauseStatus: 'post', gravidity: 3, parity: 2 };
  doc.redFlags = { category: 'chestPain', checked: [{ flag: 'درد قفسهٔ سینه در حالت فعلی', present: 'no' }] };
  return doc;
}

function save(doc, version, id = patientId) {
  return c.api('PUT', `/api/patients/${id}/medical-history`, { schemaVersion: version, data: doc });
}

test('v2: ذخیرهٔ کامل همهٔ فیلدهای جدید + بازخوانی مو‌به‌مو (roundtrip)', async () => {
  const res = await save(v2Doc(), 2, otherPatientId);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.updatedBy, me.id);

  assert.equal(saved.data.chiefComplaint.character, 'سوزشی');
  assert.equal(saved.data.chiefComplaint.radiation, 'به پشت');
  assert.equal(saved.data.chiefComplaint.durationValue, 6);
  assert.equal(saved.data.chiefComplaint.durationUnit, 'hour');
  assert.equal(saved.data.chiefComplaint.timing, 'constant');

  assert.deepEqual(saved.data.pastMedical.itemDetails, [
    { item: 'hypertension', yearDiagnosed: '2019', status: 'controlled', note: 'پیگیری با دارو' },
  ]);
  assert.deepEqual(saved.data.medications.entries[0], {
    name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription',
    indication: 'دیابت نوع ۲', atcCode: 'A10BA02',
  });
  assert.equal(saved.data.social.packYears, 20);
  assert.equal(saved.data.womensHealth.menopauseStatus, 'post');
  assert.equal(saved.data.womensHealth.gravidity, 3);
  assert.equal(saved.data.womensHealth.parity, 2);
  assert.deepEqual(saved.data.redFlags, {
    category: 'chestPain',
    checked: [{ flag: 'درد قفسهٔ سینه در حالت فعلی', present: 'no' }],
  });

  // ردیف DB هم نسخهٔ ۲ را نگه می‌دارد (نسخه در خودِ سند است، ستون جدا).
  const row = t.db.prepare('SELECT schema_version FROM patient_medical_history WHERE patient_id = ?').get(otherPatientId);
  assert.equal(row.schema_version, 2);

  const got = await (await c.api('GET', `/api/patients/${otherPatientId}/medical-history`)).json();
  assert.equal(got.schemaVersion, 2);
  assert.equal(got.data.chiefComplaint.durationValue, 6);
});

test('v1: سند بدون فیلدهای v2 دقیقاً مثل قبل ذخیره می‌شود — بدون ارتقای اجباری', async () => {
  const res = await save(validDoc(), 1);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.schemaVersion, 1);
  // سند v1 هیچ کلید v2 نمی‌گیرد — شکل ذخیره‌شده همان v1ِ تمیز است.
  assert.ok(!('character' in saved.data.chiefComplaint), 'chiefComplaint نباید کلید v2 بگیرد');
  assert.ok(!('itemDetails' in saved.data.pastMedical));
  assert.ok(!('packYears' in saved.data.social));
  assert.ok(!('menopauseStatus' in saved.data.womensHealth));
  assert.ok(!('redFlags' in saved.data));
  assert.deepEqual(saved.data.medications.entries[0], { name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription' });

  // حتی سند v1 بدون کلید schemaVersion (مثل تمام فراخوان‌های موجود) معتبر است.
  const noVersion = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { data: validDoc() });
  assert.equal(noVersion.status, 200);
  assert.equal((await noVersion.json()).schemaVersion, 1);
});

test('v1 با کلیدهای v2 → 400 (پذیرشِ نسخه‌مشروط؛ whitelist برای بقیه دست‌نخورده)', async () => {
  let doc = validDoc();
  doc.chiefComplaint = { ...doc.chiefComplaint, character: 'سوزشی' };
  let res = await save(doc, 1);
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error.includes('ناشناخته'));

  doc = validDoc();
  doc.redFlags = { category: 'headache', checked: [] };
  res = await save(doc, 1);
  assert.equal(res.status, 400);

  doc = validDoc();
  doc.medications.entries = [{ name: 'آسپرین', dose: '', frequency: '', kind: 'otc', indication: 'پیشگیری' }];
  res = await save(doc, 1);
  assert.equal(res.status, 400);
});

test('v2: کلیدهای غایب جدید مقدار خالی می‌گیرند (پیش‌فرض، نه منفی بالینی)', async () => {
  const doc = validDoc();
  doc.chiefComplaint = { category: 'checkup' }; // فقط یک فیلد v1 — بقیه پیش‌فرض
  const res = await save(doc, 2);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.data.chiefComplaint.character, '');
  assert.equal(saved.data.chiefComplaint.durationValue, null);
  assert.equal(saved.data.chiefComplaint.durationUnit, '');
  assert.deepEqual(saved.data.pastMedical.itemDetails, []);
  assert.equal(saved.data.social.packYears, '');
  assert.equal(saved.data.womensHealth.gravidity, '');
  assert.deepEqual(saved.data.redFlags, { category: '', checked: [] });
});

test('v2: enum های نامعتبر رد می‌شوند (durationUnit/timing/menopauseStatus)', async () => {
  let doc = v2Doc();
  doc.chiefComplaint.durationUnit = 'decade';
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.chiefComplaint.timing = 'always';
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.womensHealth.menopauseStatus = 'maybe';
  assert.equal((await save(doc, 2)).status, 400);
});

test('v2: itemDetails — آیتم خارج از فهرست PM و سال/وضعیت/سقف نامعتبر → 400', async () => {
  let doc = v2Doc();
  doc.pastMedical.itemDetails = [{ item: 'tooth_decay', yearDiagnosed: '', status: '', note: '' }];
  assert.equal((await save(doc, 2)).status, 400, 'آیتم باید کلید فهرست PM باشد');

  doc = v2Doc();
  doc.pastMedical.itemDetails = [{ item: 'diabetes', yearDiagnosed: '14', status: '', note: '' }];
  assert.equal((await save(doc, 2)).status, 400, 'سال باید ۴ رقم یا خالی باشد');

  doc = v2Doc();
  doc.pastMedical.itemDetails = [{ item: 'diabetes', yearDiagnosed: '', status: 'chronic', note: '' }];
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.pastMedical.itemDetails = Array.from({ length: 41 }, () => ({ item: 'diabetes', yearDiagnosed: '', status: '', note: '' }));
  assert.equal((await save(doc, 2)).status, 400, 'حداکثر ۴۰ ردیف');
});

test('v2: redFlags — present/category نامعتبر، کلید ناشناخته و سقف ۳۰ → 400', async () => {
  let doc = v2Doc();
  doc.redFlags = { category: 'chestPain', checked: [{ flag: 'سنوپه', present: 'maybe' }] };
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.redFlags = { category: 'fever', checked: [] };
  assert.equal((await save(doc, 2)).status, 400, 'دسته فقط از فهرست شش‌گانه');

  doc = v2Doc();
  doc.redFlags = { category: 'headache', checked: [{ flag: 'x', present: '', severity: 3 }] };
  assert.equal((await save(doc, 2)).status, 400, 'کلید ناشناخته در ردیف');

  doc = v2Doc();
  doc.redFlags = { category: 'headache', checked: Array.from({ length: 31 }, () => ({ flag: 'x', present: 'no' })) };
  assert.equal((await save(doc, 2)).status, 400, 'حداکثر ۳۰ مورد');
});

test('v2: سقف‌های عددی و نویسه‌ای (durationValue/packYears/gravidity/parity و indication/atcCode)', async () => {
  let doc = v2Doc();
  doc.chiefComplaint.durationValue = 1001;
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.chiefComplaint.durationValue = 'quickly';
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.social.packYears = 501;
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.womensHealth.gravidity = 31;
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.womensHealth.parity = -1;
  assert.equal((await save(doc, 2)).status, 400);

  doc = v2Doc();
  doc.medications.entries = [{
    name: 'آسپرین', dose: '۸۰', frequency: 'روزانه', kind: 'otc',
    indication: 'x'.repeat(201), atcCode: 'B01AC06',
  }];
  assert.equal((await save(doc, 2)).status, 400, 'indication حداکثر ۲۰۰ نویسه');

  doc = v2Doc();
  doc.medications.entries = [{
    name: 'آسپرین', dose: '۸۰', frequency: 'روزانه', kind: 'otc',
    indication: 'پیشگیری', atcCode: 'x'.repeat(21),
  }];
  assert.equal((await save(doc, 2)).status, 400, 'atcCode حداکثر ۲۰ نویسه');
});

test('v2: صفر مقدار معتبر است و نسخه‌های نامعتبر همچنان 400', async () => {
  // صفر پاسخ بالینی معتبر است (G0، پک-سال صفر) — نباید با «خالی» اشتباه شود.
  const doc = v2Doc();
  doc.chiefComplaint.durationValue = 0;
  doc.social.packYears = 0;
  doc.womensHealth.gravidity = 0;
  doc.womensHealth.parity = 0;
  const res = await save(doc, 2);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.data.chiefComplaint.durationValue, 0);
  assert.equal(saved.data.social.packYears, 0);
  assert.equal(saved.data.womensHealth.gravidity, 0);

  for (const bad of [3, 99, '2']) {
    const r = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { schemaVersion: bad, data: validDoc() });
    assert.equal(r.status, 400, `schemaVersion ${JSON.stringify(bad)} باید 400 باشد`);
  }
});
