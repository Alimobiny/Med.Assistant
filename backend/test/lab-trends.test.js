import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «روند عددی نتایج» (مهاجرت 033) — numeric lab-result metadata end to end:
// round-trip through POST /requests/:id/results, strict validation, the
// patient trend series (GET /trends) with its trimmed-title grouping, the
// S04 read-scope gate, and the doctrine pin the whole feature hangs on —
// a value outside [refLow, refHigh] NEVER sets is_abnormal by itself.

let t;
let c;
let me;
let stranger;
let strangerClient;
let noneClient;
let patientId;

// Same Persian denial the rest of the module answers scope breaches with.
const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

before(async () => {
  t = await boot();
  me = t.makeUser('ltndoc', 'doctor');
  // A fully authorized doctor with NO relation to the patient — the S04 case:
  // the module grant is not enough, the patient relationship decides.
  stranger = t.makeUser('ltnother', 'doctor');
  const noAccess = t.makeUser('ltnone', 'inventory_manager');
  patientId = t.makePatient('بیمار روند نتایج عددی');

  c = t.client();
  const res = await c.login(me.username, me.password);
  assert.equal(res.status, 200);
  strangerClient = t.client();
  await strangerClient.login(stranger.username, stranger.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

// Create a request (creator becomes owner → in patient scope) and record a
// result on it. Returns { requestId, res } with res left UNCONSUMED so each
// test asserts its own status/body.
async function requestWithResult(title, resultPayload) {
  const reqRes = await c.api('POST', '/api/lab-followup/requests', { patientId, title });
  assert.equal(reqRes.status, 201);
  const { id } = await reqRes.json();
  const res = await c.api('POST', `/api/lab-followup/requests/${id}/results`, resultPayload);
  return { requestId: id, res };
}

test('trends endpoint is gated: unauthenticated 401, no-patients-module 403', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/lab-followup/trends?patientId=${patientId}`)).status, 401);
  assert.equal((await noneClient.api('GET', `/api/lab-followup/trends?patientId=${patientId}`)).status, 403);
});

test('numeric metadata round-trips on create and stays null/empty when omitted', async () => {
  // Full payload — numbers stay numbers, the unit is trimmed before storing.
  const full = await requestWithResult('ویتامین D سرم', {
    valueText: 'Vitamin D 25-OH: 12.5 ng/mL',
    valueNum: 12.5,
    unit: ' ng/mL ',
    refLow: 30,
    refHigh: 100,
    source: 'external',
  });
  assert.equal(full.res.status, 201);
  const body = await full.res.json();
  assert.equal(body.valueNum, 12.5);
  assert.equal(body.unit, 'ng/mL');
  assert.equal(body.refLow, 30);
  assert.equal(body.refHigh, 100);

  const row = t.db.prepare('SELECT value_num, unit, ref_low, ref_high FROM lab_results WHERE id = ?').get(body.id);
  assert.equal(row.value_num, 12.5);
  assert.equal(row.unit, 'ng/mL');
  assert.equal(row.ref_low, 30);
  assert.equal(row.ref_high, 100);

  // Minimal payload — a text-only result keeps working, nulls as null.
  const minimal = await requestWithResult('تصویربرداری', { valueText: 'بدون تغییر نسبت به قبل' });
  assert.equal(minimal.res.status, 201);
  const bare = await minimal.res.json();
  assert.equal(bare.valueNum, null);
  assert.equal(bare.unit, '');
  assert.equal(bare.refLow, null);
  assert.equal(bare.refHigh, null);
});

test('validation: non-numeric valueNum, inverted range, over-long unit, unknown field — all 400', async () => {
  const notNumber = await requestWithResult('اعتبارسنجی الف', { valueText: 'x', valueNum: 'بالا' });
  assert.equal(notNumber.res.status, 400);
  const inverted = await requestWithResult('اعتبارسنجی ب', { valueText: 'x', refLow: 10, refHigh: 4 });
  assert.equal(inverted.res.status, 400);
  const unknownField = await requestWithResult('اعتبارسنجی پ', { valueText: 'x', labName: 'آزمایشگاه' });
  assert.equal(unknownField.res.status, 400);
  const longUnit = await requestWithResult('اعتبارسنجی ت', { valueText: 'x', unit: 'x'.repeat(41) });
  assert.equal(longUnit.res.status, 400);
  const stringBound = await requestWithResult('اعتبارسنجی ث', { valueText: 'x', refLow: 'low' });
  assert.equal(stringBound.res.status, 400);

  // Boundary of the ≤ rule: equal bounds are a valid (degenerate) range.
  const equalBounds = await requestWithResult('دامنهٔ تک‌نقطه‌ای', { valueText: 'x', valueNum: 5, refLow: 5, refHigh: 5 });
  assert.equal(equalBounds.res.status, 201);
});

test('doctrine pin: a value outside the reference range never auto-flags isAbnormal', async () => {
  const { res } = await requestWithResult('کلسیم سرم', {
    valueText: 'Calcium 8 (مرجع 30-100) — خارج از دامنه',
    valueNum: 8,
    refLow: 30,
    refHigh: 100,
    // isAbnormal deliberately NOT set — software must not infer it (§5).
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.valueNum, 8);
  assert.equal(body.isAbnormal, false, 'outside the range and still not flagged');
  const row = t.db.prepare('SELECT is_abnormal FROM lab_results WHERE id = ?').get(body.id);
  assert.equal(row.is_abnormal, 0, 'stored flag stays the manual default 0');
});

test('trends group same-titled requests into one ordered series with min/max and latest unit', async () => {
  // Two SEPARATE requests sharing a (trimmed) title → one trend line; the
  // second title's padding proves grouping happens on the trimmed value.
  const first = await requestWithResult('قند خون ناشتا', {
    valueText: 'FBS 92', valueNum: 92, refLow: 70, refHigh: 100,
  });
  assert.equal(first.res.status, 201);
  const firstBody = await first.res.json();
  const second = await requestWithResult('  قند خون ناشتا  ', {
    valueText: 'FBS 112', valueNum: 112, unit: 'mg/dL', refLow: 70, refHigh: 100,
  });
  assert.equal(second.res.status, 201);
  const secondBody = await second.res.json();

  // A different title with one numeric AND one text-only result — the
  // text-only result must contribute NO point (value_num IS NULL filter).
  const other = await requestWithResult('هموگلوبین', { valueText: 'HGB 13.2', valueNum: 13.2 });
  assert.equal(other.res.status, 201);
  const textOnly = await requestWithResult('هموگلوبین', { valueText: 'توضیح تکمیلی بدون عدد' });
  assert.equal(textOnly.res.status, 201);

  const res = await c.api('GET', `/api/lab-followup/trends?patientId=${patientId}`);
  assert.equal(res.status, 200);
  const { trends } = await res.json();

  const glucose = trends.find((x) => x.title === 'قند خون ناشتا');
  assert.ok(glucose, 'the two same-titled requests merged into one trend');
  assert.equal(glucose.unit, 'mg/dL', 'unit comes from the latest result with a non-empty unit');
  assert.equal(glucose.min, 92);
  assert.equal(glucose.max, 112);
  assert.deepEqual(
    glucose.points.map((p) => p.valueNum),
    [92, 112],
    'points ascend by received_at (id breaks the same-second tie)'
  );
  assert.deepEqual(glucose.points.map((p) => p.requestId), [first.requestId, second.requestId]);
  for (const point of glucose.points) {
    assert.match(point.date, /^\d{4}-\d{2}-\d{2}$/, 'date is the received_at date part');
    assert.equal(typeof point.valueNum, 'number');
    assert.equal(point.isAbnormal, false, 'manual flag passed through verbatim');
  }
  assert.equal(glucose.points[0].resultId, firstBody.id);
  assert.equal(glucose.points[1].resultId, secondBody.id);
  assert.equal(glucose.points[1].refLow, 70);
  assert.equal(glucose.points[1].refHigh, 100);

  const hgb = trends.find((x) => x.title === 'هموگلوبین');
  assert.ok(hgb);
  assert.equal(hgb.points.length, 1, 'the text-only result added no point');
  assert.equal(hgb.min, 13.2);
  assert.equal(hgb.max, 13.2);
});

test('trends scope: the owner reads the series, an unrelated doctor gets the Persian 403', async () => {
  const ownerRes = await c.api('GET', `/api/lab-followup/trends?patientId=${patientId}`);
  assert.equal(ownerRes.status, 200);
  const denied = await strangerClient.api('GET', `/api/lab-followup/trends?patientId=${patientId}`);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, SCOPE_DENIED);

  // A malformed patient id is a 400, not a scope probe.
  assert.equal((await c.api('GET', '/api/lab-followup/trends')).status, 400);
  assert.equal((await c.api('GET', '/api/lab-followup/trends?patientId=abc')).status, 400);
});

test('empty trends: an in-scope patient with no numeric results answers an empty array', async () => {
  const p2 = t.makePatient('بیمار بدون نتیجهٔ عددی');
  const reqRes = await c.api('POST', '/api/lab-followup/requests', { patientId: p2, title: 'کشت خون' });
  assert.equal(reqRes.status, 201);
  const { id } = await reqRes.json();
  const textOnly = await c.api('POST', `/api/lab-followup/requests/${id}/results`, { valueText: 'رشد فلور طبیعی' });
  assert.equal(textOnly.status, 201);

  const res = await c.api('GET', `/api/lab-followup/trends?patientId=${p2}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { trends: [] });
});

test('migration 033 applied: numeric columns exist and assistant_log accepts kind lab_review', async () => {
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM _migrations WHERE name = '033_lab_numeric.sql'").get().n, 1);

  const cols = new Map(t.db.prepare('PRAGMA table_info(lab_results)').all().map((c) => [c.name, c]));
  assert.ok(cols.has('value_num') && cols.get('value_num').type === 'REAL');
  assert.ok(cols.has('unit') && cols.get('unit').type === 'TEXT');
  assert.ok(cols.has('ref_low') && cols.get('ref_low').type === 'REAL');
  assert.ok(cols.has('ref_high') && cols.get('ref_high').type === 'REAL');

  // The rebuilt CHECK: the three 032 kinds still pass AND 'lab_review' is
  // accepted; anything else is refused by the constraint itself. The probe
  // rows are deleted right here — the ONLY sanctioned assistant_log delete
  // in the suite, since its whole purpose is to exercise the CHECK.
  const insert = t.db.prepare("INSERT INTO assistant_log (kind, prompt_version, status) VALUES (?, 'probe', 'ok')");
  for (const kind of ['hp_draft', 'checklist_gaps', 'knowledge_ask', 'lab_review']) {
    const info = insert.run(kind);
    t.db.prepare('DELETE FROM assistant_log WHERE id = ?').run(Number(info.lastInsertRowid));
  }
  assert.throws(() => insert.run('not_a_kind'), /CHECK/i);
});
