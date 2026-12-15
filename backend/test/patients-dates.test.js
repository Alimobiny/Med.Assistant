import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// Data integrity: invalid Jalali dates on patient create/update used to be
// stored as NULL silently — jalaliToIso returns null for anything it cannot
// parse, and the route passed that null straight into the column, so the
// doctor believed the date had been saved. A non-empty value that does not
// convert is now a 400 naming the field; EMPTY stays allowed (the fields are
// optional and jalaliToIso deliberately maps empty to null for other callers).
let t;
let c;
let jalaliToIso;

before(async () => {
  t = await boot();
  const doc = t.makeUser('pd_doc', 'doctor'); // doctor carries patients:edit
  c = t.client();
  assert.equal((await c.login(doc.username, doc.password)).status, 200);
  // Imported after boot (helpers' rule): the converter under test, for the
  // expected-value assertions below.
  ({ jalaliToIso } = await import('../src/utils/jalaali.js'));
});

after(async () => {
  await t.stop();
});

const countByName = (name) => t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE name = ?').get(name).n;
const rowOf = (id) => t.db.prepare('SELECT birth_date, insurance_expiry FROM patients WHERE id = ?').get(id);

test('create: unparseable birth date is a 400 naming the field, and no row is created', async () => {
  const res = await c.api('POST', '/api/patients', { name: 'بیمار تاریخ نامعتبر', birthDate: '13700615' });
  assert.equal(res.status, 400);
  const { error } = await res.json();
  assert.ok(error.includes('تاریخ تولد'), 'the field is named');
  assert.ok(error.includes('معتبر نیست'), 'says the date is invalid');
  assert.equal(countByName('بیمار تاریخ نامعتبر'), 0, 'no row was created');
});

test('create: unparseable insurance expiry is a 400 naming the field', async () => {
  const res = await c.api('POST', '/api/patients', { name: 'بیمار بیمه نامعتبر', insuranceExpiry: 'نامعتبر' });
  assert.equal(res.status, 400);
  const { error } = await res.json();
  assert.ok(error.includes('تاریخ انقضای بیمه'));
  assert.ok(error.includes('معتبر نیست'));
  assert.equal(countByName('بیمار بیمه نامعتبر'), 0);
});

test('create: empty dates stay allowed and stored as NULL', async () => {
  const res = await c.api('POST', '/api/patients', { name: 'بیمار بدون تاریخ', birthDate: '', insuranceExpiry: '' });
  assert.equal(res.status, 201);
  const row = rowOf((await res.json()).id);
  assert.equal(row.birth_date, null, 'empty birth date is NULL, not an error');
  assert.equal(row.insurance_expiry, null, 'empty expiry is NULL, not an error');
});

test('create: a valid Jalali birth date is stored as its ISO equivalent', async () => {
  const res = await c.api('POST', '/api/patients', { name: 'بیمار تاریخ معتبر', birthDate: '۱۳۷۰/۰۶/۱۵' });
  assert.equal(res.status, 201);
  const row = rowOf((await res.json()).id);
  assert.equal(row.birth_date, jalaliToIso('۱۳۷۰/۰۶/۱۵'));
  assert.match(row.birth_date, /^\d{4}-\d{2}-\d{2}$/, 'canonical ISO in the DB');
});

test('update: unparseable birth date is a 400 and keeps the stored value untouched', async () => {
  const create = await c.api('POST', '/api/patients', { name: 'بیمار ویرایش تاریخ', birthDate: '1370/06/15' });
  const id = (await create.json()).id;
  const storedBefore = rowOf(id).birth_date;

  const res = await c.api('PUT', `/api/patients/${id}`, { name: 'بیمار ویرایش تاریخ', birthDate: '15/06/1370' });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error.includes('تاریخ تولد'));
  assert.equal(rowOf(id).birth_date, storedBefore, 'the stored date is unchanged');
});

test('update: unparseable insurance expiry is a 400; a valid one replaces the stored value', async () => {
  const create = await c.api('POST', '/api/patients', { name: 'بیمار ویرایش بیمه', insuranceExpiry: '1404/12/29' });
  const id = (await create.json()).id;
  assert.equal(rowOf(id).insurance_expiry, jalaliToIso('1404/12/29'));

  const bad = await c.api('PUT', `/api/patients/${id}`, { name: 'بیمار ویرایش بیمه', insuranceExpiry: '14041229' });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error.includes('تاریخ انقضای بیمه'));
  assert.equal(rowOf(id).insurance_expiry, jalaliToIso('1404/12/29'), 'unchanged after the rejected edit');

  const good = await c.api('PUT', `/api/patients/${id}`, { name: 'بیمار ویرایش بیمه', insuranceExpiry: '1405/01/10' });
  assert.equal(good.status, 200);
  assert.equal(rowOf(id).insurance_expiry, jalaliToIso('1405/01/10'));
});

test('update: an empty insurance expiry still clears the stored date (allowed empty)', async () => {
  const create = await c.api('POST', '/api/patients', { name: 'بیمار پاک کردن بیمه', insuranceExpiry: '1404/12/29' });
  const id = (await create.json()).id;
  const res = await c.api('PUT', `/api/patients/${id}`, { name: 'بیمار پاک کردن بیمه', insuranceExpiry: '' });
  assert.equal(res.status, 200);
  assert.equal(rowOf(id).insurance_expiry, null, 'explicit empty clears the date');
});

// بستن یافتهٔ بازماندهٔ P2 (2026-11-03): jalaali-js روز ناموجود را «می‌غلتاند»
// (1370/6/32 → ISO معتبرِ جابه‌جاشده)؛ چک دور-برگردان isValidJalaliDate حالا
// چنین ورودی‌هایی را ۴۰۰ می‌کند، نه تاریخِ غلطِ ساکت.
test('out-of-range Jalali days (e.g. 32nd) are rejected, not rolled over', async () => {
  const bad = await c.api('POST', '/api/patients', { name: 'بیمار سی‌ودوم', birthDate: '1370/6/32' });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error.includes('تاریخ تولد'));

  const created = await c.api('POST', '/api/patients', { name: 'بیمار سالم' });
  const putId = (await created.json()).id;
  const badPut = await c.api('PUT', `/api/patients/${putId}`, { birthDate: '1403/7/31' });
  assert.equal(badPut.status, 400, 'مهر ۳۱ روز دارد، نه ۳۱اُم آخر');

  const leapOk = await c.api('POST', '/api/patients', { name: 'بیمار کبیسه', birthDate: '1403/12/30' });
  assert.equal(leapOk.status, 201, '۳۰ اسفندِ سال کبیسه معتبر است');
});
