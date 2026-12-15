import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
// analytes.js is dependency-free (no db import) — the ONLY src module this
// file may import statically before boot(); everything else goes through the
// booted app (the 2026-11-01 isolation discipline documented in
// scripts/run-tests.mjs and assistant-lab.test.js).
import { ANALYTES, canonicalAnalyteKey, normalizeTitle } from '../src/modules/lab-followup/analytes.js';

// «کلید آنالیت canonical» (مهاجرت 03۸) — the local analyte dictionary stops
// lab-trend fragmentation: «قند خون ناشتا» / «FBS» / «Fasting Glucose» are
// ONE analyte, so their numeric results must share ONE trend line. These
// tests pin the dictionary itself, the normalization (homoglyphs, digits,
// punctuation), the server-computed write path (create/update/reject), the
// merged trend payload (analyteKey/label) and the untouched v1 behavior for
// unmapped titles.

let t;
let c;
let patientId;

before(async () => {
  t = await boot();
  const me = t.makeUser('ladoc', 'doctor');
  patientId = t.makePatient('بیمار کلید آنالیت');
  c = t.client();
  const res = await c.login(me.username, me.password);
  assert.equal(res.status, 200);
});

after(async () => {
  await t.stop();
});

// --- the dictionary itself ---------------------------------------------------

test('dictionary integrity: ≥30 entries, unique keys, no normalized-variant collisions', () => {
  assert.ok(ANALYTES.length >= 30, `expected ~30 analytes, found ${ANALYTES.length}`);

  const keys = new Set();
  const variants = new Map(); // normalized variant → analyte key (first owner wins)
  for (const analyte of ANALYTES) {
    assert.match(analyte.key, /^[a-z0-9_]+$/, `key format: ${analyte.key}`);
    assert.ok(!keys.has(analyte.key), `duplicate key ${analyte.key}`);
    keys.add(analyte.key);
    assert.ok(analyte.label.trim().length > 0, `${analyte.key}: label`);
    assert.ok(analyte.unit.trim().length > 0, `${analyte.key}: unit`);
    assert.ok(Array.isArray(analyte.match) && analyte.match.length > 0, `${analyte.key}: match list`);
    assert.ok(analyte.loinc === '' || /^\d{1,5}-\d$/.test(analyte.loinc), `${analyte.key}: loinc shape`);
    for (const variant of analyte.match) {
      const normalized = normalizeTitle(variant);
      assert.ok(normalized !== '', `${analyte.key}: variant "${variant}" normalizes to nothing`);
      const owner = variants.get(normalized);
      assert.ok(
        owner === undefined || owner === analyte.key,
        `variant "${variant}" (${analyte.key}) collides with ${owner} on "${normalized}"`
      );
      variants.set(normalized, analyte.key);
    }
  }

  // The GP anchors the task named — one canonical key each.
  for (const key of ['glucose_fasting', 'hba1c', 'hemoglobin', 'wbc', 'platelets', 'hematocrit', 'mcv',
    'creatinine', 'bun', 'uric_acid', 'cholesterol_total', 'cholesterol_ldl', 'cholesterol_hdl',
    'triglycerides', 'alt', 'ast', 'alp', 'bilirubin_total', 'tsh', 'ft4', 'iron', 'ferritin',
    'vitamin_d', 'crp', 'esr', 'sodium', 'potassium', 'calcium', 'psa', 'uacr']) {
    assert.ok(keys.has(key), `dictionary misses ${key}`);
  }
});

test('canonicalization: Persian/English/punctuation/case variants resolve to one analyte', () => {
  const expected = { key: 'glucose_fasting', label: 'قند خون ناشتا' };
  for (const title of ['قند خون ناشتا', '  قند ناشتا ', 'قند صبحگاهی', 'FBS', 'fbs', 'F.B.S', '(FBS)',
    'Fasting  Glucose', 'Fasting Blood Sugar.', 'FASTING BLOOD GLUCOSE', 'Fasting Plasma Glucose', 'FPG']) {
    assert.deepEqual(canonicalAnalyteKey(title), expected, `variant "${title}"`);
  }

  // A couple of neighbors resolve to their own keys, not glucose.
  assert.equal(canonicalAnalyteKey('قند خون').key, 'glucose_random');
  assert.equal(canonicalAnalyteKey('RBS').key, 'glucose_random');
  assert.equal(canonicalAnalyteKey('CrEaTiNiNe').key, 'creatinine');
  assert.equal(canonicalAnalyteKey('کراتینین خون').key, 'creatinine');
  assert.equal(canonicalAnalyteKey('TSH').key, 'tsh');
  assert.equal(canonicalAnalyteKey('هموگلوبین').key, 'hemoglobin');
  // The pinned display label — mapped trend titles stay byte-identical with
  // what lab-trends/assistant-lab suites already show.
  assert.equal(canonicalAnalyteKey('هموگلوبین').label, 'هموگلوبین');
});

test('normalization: Arabic homoglyphs (ي/ك), Persian digits, ZWNJ and combining marks collapse', () => {
  // Arabic yeh/kaf typed instead of Persian ی/ک — same word, same analyte.
  assert.equal(canonicalAnalyteKey('كراتينين').key, 'creatinine', 'Arabic ك/ي fold to ک/ی');
  assert.equal(canonicalAnalyteKey('كلسيم').key, 'calcium');

  // Persian digit inside the Latin acronym: HbA۱c == HbA1c.
  assert.equal(canonicalAnalyteKey('HbA۱c').key, 'hba1c');
  assert.equal(canonicalAnalyteKey('25 OH D').key, 'vitamin_d');

  // ZWNJ (نیم‌فاصله) vs space vs glued — one compact form.
  assert.equal(canonicalAnalyteKey('تری‌گلیسیرید').key, 'triglycerides');
  assert.equal(canonicalAnalyteKey('تری گلیسیرید').key, 'triglycerides');
  assert.equal(canonicalAnalyteKey('تریگلیسیرید').key, 'triglycerides');
  // Hamza-on-he (گویچهٔ) is a combining mark — it must vanish.
  assert.equal(normalizeTitle('گویچهٔ سرخ'), normalizeTitle('گویچه سرخ'));
  assert.equal(canonicalAnalyteKey('حجم متوسط گویچهٔ سرخ').key, 'mcv');
});

test('unmapped titles → null: composite panels and free text are never forced into the dictionary', () => {
  for (const title of ['CBC و CRP', 'کشت خون', 'سونوگرافی', 'آزمایش ویزیت الف', 'HbA1c و FBS', 'پروفایل چربی کامل', '', '   ', 'x']) {
    assert.equal(canonicalAnalyteKey(title), null, `"${title}" must stay unmapped`);
  }
  assert.equal(canonicalAnalyteKey(null), null, 'defensive: non-string input');
  assert.equal(canonicalAnalyteKey(123), null);
});

// --- the write path ------------------------------------------------------------

test('write path: analyte_key is computed server-side on create and recomputed on every update; the title itself never changes', async () => {
  const created = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'قند خون ناشتا' });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  // node:sqlite rows are null-prototype — copy into a plain object for deepEqual.
  const row = () => {
    const r = t.db.prepare('SELECT title, analyte_key AS k FROM service_requests WHERE id = ?').get(id);
    return { title: r.title, k: r.k };
  };

  assert.deepEqual(row(), { title: 'قند خون ناشتا', k: 'glucose_fasting' }, 'mapped on create, display stays the request title');

  // Rename to another spelling of the SAME analyte — key stays, title follows.
  assert.equal((await c.api('PUT', `/api/lab-followup/requests/${id}`, { title: 'FBS' })).status, 200);
  assert.deepEqual(row(), { title: 'FBS', k: 'glucose_fasting' }, 'script change keeps the canonical key');

  // Rename to a DIFFERENT analyte — the key follows the final title.
  assert.equal((await c.api('PUT', `/api/lab-followup/requests/${id}`, { title: 'TSH' })).status, 200);
  assert.deepEqual(row(), { title: 'TSH', k: 'tsh' });

  // Rename to an unmapped title — back to '' (title grouping).
  assert.equal((await c.api('PUT', `/api/lab-followup/requests/${id}`, { title: 'کشت خون' })).status, 200);
  assert.deepEqual(row(), { title: 'کشت خون', k: '' });

  // An unmapped title starts at '' as well.
  const unmapped = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'آزمایش ویزیت الف' });
  assert.equal(unmapped.status, 201);
  const { id: id2 } = await unmapped.json();
  assert.equal(t.db.prepare('SELECT analyte_key AS k FROM service_requests WHERE id = ?').get(id2).k, '');
});

test('analyteKey/analyte_key as a client field is rejected as unknown (strictness intact)', async () => {
  const created = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'FBS' });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM service_requests WHERE patient_id = ?').get(patientId).n;

  const post = await c.api('POST', '/api/lab-followup/requests', { patientId, title: 'FBS', analyteKey: 'hba1c' });
  assert.equal(post.status, 400);
  assert.match((await post.json()).error, /analyteKey/);
  const put = await c.api('PUT', `/api/lab-followup/requests/${id}`, { analyte_key: 'hba1c' });
  assert.equal(put.status, 400);
  assert.match((await put.json()).error, /analyte_key/);

  const after = t.db.prepare('SELECT COUNT(*) AS n FROM service_requests WHERE patient_id = ?').get(patientId).n;
  assert.equal(after, before, 'the rejected POST created no row');
  assert.equal(
    t.db.prepare('SELECT analyte_key AS k FROM service_requests WHERE id = ?').get(id).k,
    'glucose_fasting',
    'the rejected PUT changed nothing — the key stays the server-computed one'
  );
});

// --- the trend grouping ----------------------------------------------------------

test('trends: three different scripts of fasting glucose merge into ONE line with analyteKey and canonical label', async () => {
  const p = t.makePatient('بیمار ادغام روند');
  const spellings = [
    { title: 'قند خون ناشتا', valueNum: 92, unit: '' },
    { title: 'FBS', valueNum: 112, unit: 'mg/dL' },
    { title: 'Fasting Blood Sugar', valueNum: 130, refLow: 70, refHigh: 100 },
  ];
  const requestIds = [];
  for (const s of spellings) {
    const reqRes = await c.api('POST', '/api/lab-followup/requests', { patientId: p, title: s.title });
    assert.equal(reqRes.status, 201);
    const { id } = await reqRes.json();
    requestIds.push(id);
    const res = await c.api('POST', `/api/lab-followup/requests/${id}/results`, {
      valueText: `${s.title}: ${s.valueNum}`,
      valueNum: s.valueNum,
      unit: s.unit || undefined,
      refLow: s.refLow,
      refHigh: s.refHigh,
    });
    assert.equal(res.status, 201);
  }

  const res = await c.api('GET', `/api/lab-followup/trends?patientId=${p}`);
  assert.equal(res.status, 200);
  const { trends } = await res.json();
  assert.equal(trends.length, 1, 'the three differently-spelled requests are ONE trend line');
  const [line] = trends;
  assert.equal(line.analyteKey, 'glucose_fasting');
  assert.equal(line.title, 'قند خون ناشتا', 'display title is the dictionary label');
  assert.equal(line.label, 'قند خون ناشتا');
  assert.deepEqual(line.points.map((x) => x.valueNum), [92, 112, 130], 'points merged chronologically');
  assert.deepEqual(line.points.map((x) => x.requestId), requestIds);
  assert.equal(line.min, 92);
  assert.equal(line.max, 130);
  assert.equal(line.unit, 'mg/dL', 'latest non-empty unit wins, as before');
  assert.equal(line.points[2].refLow, 70);
  assert.equal(line.points[2].refHigh, 100);

  // Grouping is metadata only — every request keeps its own typed title.
  const titles = t.db.prepare('SELECT title FROM service_requests WHERE patient_id = ? ORDER BY id').all(p).map((r) => r.title);
  assert.deepEqual(titles, ['قند خون ناشتا', 'FBS', 'Fasting Blood Sugar']);
});

test('trends: unmapped titles keep the v1 behavior — own trimmed title, analyteKey null', async () => {
  const p = t.makePatient('بیمار روند نگاشت‌نشده');
  async function point(title, valueNum) {
    const reqRes = await c.api('POST', '/api/lab-followup/requests', { patientId: p, title });
    const { id } = await reqRes.json();
    const res = await c.api('POST', `/api/lab-followup/requests/${id}/results`, { valueText: 'x', valueNum });
    assert.equal(res.status, 201);
  }
  // Same unmapped title (with padding) → still ONE line via trimmed-title grouping.
  await point('کشت خون', 5);
  await point('  کشت خون  ', 7);
  // A different unmapped title → its own line.
  await point('آزمایش ویژه', 3);

  const res = await c.api('GET', `/api/lab-followup/trends?patientId=${p}`);
  assert.equal(res.status, 200);
  const { trends } = await res.json();
  assert.equal(trends.length, 2);
  const culture = trends.find((x) => x.title === 'کشت خون');
  assert.ok(culture, 'trimmed-title grouping still merges the padded spelling');
  assert.equal(culture.analyteKey, null);
  assert.equal(culture.label, 'کشت خون', 'unmapped label falls back to the request title');
  assert.deepEqual(culture.points.map((x) => x.valueNum), [5, 7]);
  const special = trends.find((x) => x.title === 'آزمایش ویژه');
  assert.ok(special);
  assert.equal(special.analyteKey, null);
  assert.equal(special.points.length, 1);
});

// --- the schema -----------------------------------------------------------------

test('migration 038 applied: analyte_key column and the (patient_id, analyte_key) index exist', async () => {
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM _migrations WHERE name = '038_analyte_key.sql'").get().n, 1);

  const col = t.db.prepare('PRAGMA table_info(service_requests)').all().find((c) => c.name === 'analyte_key');
  assert.ok(col, 'analyte_key column exists');
  assert.equal(col.type, 'TEXT');
  assert.equal(col.notnull, 1, "NOT NULL with '' default — every row carries a grouping key");
  assert.equal(col.dflt_value, "''");

  const idx = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_service_requests_patient_analyte'")
    .get();
  assert.ok(idx, 'patient+analyte index exists');
});


// مرور خلاف‌گر 2026-11-03، یافتهٔ ۱ (بالا): ردیف‌های پیش از 038 (analyte_key='')
// باید از روی عنوان به کلید کانونی نگاشت شوند وگرنه «FBS» قدیمی و
// «قند ناشتا» جدید برای یک بیمار دو خط روند جدا می‌شدند — دقیقاً نقض وعدهٔ
// اصلی دیکشنری روی دادهٔ موجود کلینیک.
test('legacy rows with empty analyte_key merge into the canonical trend by title', async () => {
  const p = t.makePatient('بیمار ادغام قدیمی');
  // درخواست «قدیمی»: مستقیم در DB با analyte_key='' (شبیه ردیف پیش از 038).
  const oldReq = t.db
    .prepare("INSERT INTO service_requests (patient_id, title, category, status, owner_id, analyte_key, ordered_date, created_at) VALUES (?, 'FBS', 'lab', 'result_ready', ?, '', date('now'), datetime('now'))")
    .run(p, c.user?.id ?? null);
  t.db
    .prepare('INSERT INTO lab_results (request_id, value_text, value_num, unit, is_abnormal, source) VALUES (?, ?, ?, ?, 0, ?)')
    .run(Number(oldReq.lastInsertRowid), 'FBS قدیمی', 100, 'mg/dL', 'external');
  // درخواست «جدیدی» که از مسیر API ساخته می‌شود → analyte_key کانونی.
  const newReq = await c.api('POST', '/api/lab-followup/requests', { patientId: p, title: 'قند خون ناشتا' });
  const { id } = await newReq.json();
  await c.api('POST', `/api/lab-followup/requests/${id}/results`, { valueText: 'x', valueNum: 105, unit: 'mg/dL' });

  const res = await c.api('GET', `/api/lab-followup/trends?patientId=${p}`);
  const { trends } = await res.json();
  assert.equal(trends.length, 1, 'یک خط روند برای یک آنالیت — ادغام ردیف قدیمی');
  assert.equal(trends[0].analyteKey, 'glucose_fasting');
  assert.deepEqual(trends[0].points.map((x) => x.valueNum).sort((a, b) => a - b), [100, 105]);
});
