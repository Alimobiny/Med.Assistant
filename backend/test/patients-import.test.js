import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot } from './helpers.js';

// Patient bulk import (POST /api/patients/import) — full HTTP flow: the
// two-phase contract (preview writes nothing, commit inserts only the valid
// non-duplicate rows in one transaction), the create-route parity of the
// stored values, header aliases, unknown-column warnings, duplicate rules,
// the gates and every file-level guard (size, encoding, xlsx, row cap).
let t;
let c; // reception — patients:edit
let viewer; // assistant — patients:view only
let recep;
let mod;
let jalaliToIso;

const ANON_CSRF = { extraCookie: 'dc_csrf=pi-anon', csrf: 'pi-anon' };

// Hand-rolled multipart body (same helper shape as patients-file-orphan).
function multipartBody(fields, file) {
  const boundary = `----pi${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
  chunks.push(file.data);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}

function importCsv(client, mode, csv, opts = {}) {
  const data = Buffer.isBuffer(csv) ? csv : Buffer.from(csv, 'utf8');
  const { body, headers } = multipartBody({ mode }, { filename: 'patients.csv', mime: 'text/csv', data });
  return client.api('POST', '/api/patients/import', body, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
}
const json = async (resPromise) => (await resPromise).json();

const patientCount = () => t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
const rowByName = (name) => t.db.prepare('SELECT * FROM patients WHERE name = ?').get(name);
const listed = async (q) => (await c.api('GET', `/api/patients?q=${encodeURIComponent(q)}`)).json();

before(async () => {
  t = await boot();
  recep = t.makeUser('pi_recep', 'reception');
  const asst = t.makeUser('pi_asst', 'assistant');
  c = t.client();
  assert.equal((await c.login(recep.username, recep.password)).status, 200);
  viewer = t.client();
  assert.equal((await viewer.login(asst.username, asst.password)).status, 200);
  // Imported after boot (helpers' rule): pure parser helpers + the converter.
  mod = await import('../src/modules/patients/import.js');
  ({ jalaliToIso } = await import('../src/utils/jalaali.js'));
});

after(async () => {
  await t.stop();
});

test('preview validates every row and writes nothing', async () => {
  const csv = 'نام,کد ملی,تلفن,تاریخ تولد,جنسیت\nپیش‌نمایش یک,1000000001,09130000001,1368-05-12,مرد\nپیش‌نمایش دو,,,1370/13/01,زن\n';
  const before = patientCount();
  const res = await importCsv(c, 'preview', csv);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(patientCount(), before, 'preview wrote nothing');
  assert.deepEqual(body.summary, { total: 2, valid: 1, invalid: 1, duplicates: 0 });
  assert.deepEqual(body.rows.map((r) => [r.n, r.name, r.ok, r.duplicate]), [
    [2, 'پیش‌نمایش یک', true, false],
    [3, 'پیش‌نمایش دو', false, false],
  ]);
  assert.deepEqual(body.rows[0].errors, []);
  assert.ok(body.rows[1].errors.some((e) => e.includes('تاریخ تولد معتبر نیست')));
  assert.deepEqual(body.ignoredColumns, []);
});

test('commit creates only the valid rows — visible via the list API — and logs one activity line', async () => {
  const csv =
    'نام,کد ملی,تلفن,تاریخ تولد,جنسیت,نشانی,شغل,کد بیمه\n' +
    'ثبت شده الف,۰۰۱۲۳۴۵۶۷۸,0912 123 4567,۱۳۶۸/۰۵/۱۲,مرد,تهران,معلم,INS-1\n' +
    'ثبت شده ب,,09121112233,,female,,,\n' +
    ',2000000002,,,,,,\n';
  const before = patientCount();
  const res = await importCsv(c, 'commit', csv);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.created, 2);
  assert.equal(body.skippedInvalid, 1);
  assert.equal(body.skippedDuplicate, 0);
  assert.deepEqual(body.errors.map((e) => e.n), [4]);
  assert.ok(body.errors[0].errors.includes('نام بیمار الزامی است.'));
  assert.equal(patientCount(), before + 2);

  const [a] = await listed('ثبت شده الف');
  assert.equal(a.nationalId, '0012345678', 'Persian digits normalized like the create route');
  assert.equal(a.phone, '09121234567', 'spaces stripped like the create route');
  assert.equal(a.birthDate, '1368/05/12');
  assert.equal(a.sex, 'مرد');
  assert.deepEqual([a.address, a.job, a.insuranceNumber], ['تهران', 'معلم', 'INS-1']);
  assert.match(a.code, /^\d+$/, 'chart code generated like the create route');
  const [b] = await listed('ثبت شده ب');
  assert.equal(b.sex, 'زن');
  assert.equal(b.nationalId, '—');

  const log = t.db.prepare('SELECT user_id, action FROM activity_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(log.user_id, recep.id);
  assert.ok(log.action.includes('2 پرونده بیمار'));
});

test('a CSV row is stored exactly as the create route stores the same input', async () => {
  const api = await c.api('POST', '/api/patients', {
    name: 'همسان فرم', nationalId: '3000000003', phone: '09133000003', birthDate: '1365/01/31',
    sex: 'مرد', address: 'اصفهان', job: 'مهندس', insuranceNumber: 'B-77',
  });
  assert.equal(api.status, 201);
  const body = await json(importCsv(c, 'commit', 'name,nationalId,phone,birthDate,sex,address,job,insuranceNumber\nهمسان فایل,3000000004,09133000004,1365/01/31,male,اصفهان,مهندس,B-77\n'));
  assert.equal(body.created, 1);
  // eslint-disable-next-line no-unused-vars
  const strip = ({ id, code, name, national_id, phone, created_at, updated_at, ...rest }) => rest;
  assert.deepEqual(strip(rowByName('همسان فایل')), strip(rowByName('همسان فرم')));
});

test('duplicates: existing nationalId / phone (legacy formatting too) and in-file repeats are flagged, then skipped', async () => {
  assert.equal((await c.api('POST', '/api/patients', { name: 'بیمار قدیمی', nationalId: '4000000004', phone: '09144000004' })).status, 201);
  t.db.prepare("INSERT INTO patients (code, name, phone) VALUES ('PI-LEGACY', 'بیمار قدیمی دو', '0914-400-0005')").run();
  const csv =
    'نام,کد ملی,تلفن\n' +
    'تکراری کد ملی,4000000004,09144000099\n' +
    'تکراری تلفن,4000000099,09144000004\n' +
    'تکراری تلفن قدیمی,,09144000005\n' +
    'یکتای تازه,4000000100,09144000100\n' +
    'تکرار درون فایل,4000000100,\n';
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.summary, { total: 5, valid: 1, invalid: 0, duplicates: 4 });
  assert.deepEqual(pre.rows.map((r) => r.duplicate), [true, true, true, false, true]);
  assert.ok(pre.rows[0].errors[0].includes('کد ملی') && pre.rows[0].errors[0].includes('«بیمار قدیمی»'));
  assert.ok(pre.rows[1].errors[0].includes('شماره موبایل'));
  assert.ok(pre.rows[2].errors[0].includes('«بیمار قدیمی دو»'), 'legacy 0914-400-0005 matched after normalization');
  assert.ok(pre.rows[4].errors[0].includes('ردیف 5'), 'in-file repeat names the first row');

  const before = patientCount();
  const com = await json(importCsv(c, 'commit', csv));
  assert.deepEqual([com.created, com.skippedDuplicate, com.skippedInvalid], [1, 4, 0]);
  assert.deepEqual(com.errors.map((e) => [e.n, e.duplicate]), [[2, true], [3, true], [4, true], [6, true]]);
  assert.equal(patientCount(), before + 1);
  assert.ok(rowByName('یکتای تازه'));
  assert.equal(rowByName('تکراری کد ملی'), undefined);
  // Re-committing the same file is now a no-op: everything collides.
  const again = await json(importCsv(c, 'commit', csv));
  assert.deepEqual([again.created, again.skippedDuplicate], [0, 5]);
});

test('row status: a row that is invalid AND colliding counts as invalid, still flagged duplicate', async () => {
  const csv = 'نام,کد ملی,تلفن\nهر دو ایراد,4000000004,123\nفقط تکراری,4000000004,\n';
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.summary, { total: 2, valid: 0, invalid: 1, duplicates: 1 });
  assert.deepEqual(pre.rows.map((r) => [r.status, r.ok, r.duplicate]), [['invalid', false, true], ['duplicate', false, true]]);
  assert.equal(pre.rows[0].errors.length, 2, 'validation error + collision reason');
  const com = await json(importCsv(c, 'commit', csv));
  assert.deepEqual([com.created, com.skippedInvalid, com.skippedDuplicate], [0, 1, 1]);
  assert.deepEqual(com.errors.map((e) => e.status), ['invalid', 'duplicate']);
});

test('bad Jalali birth dates are row errors (format, non-existent day, Gregorian year) and never stored', async () => {
  const csv = 'نام,تاریخ تولد\nتاریخ الف,13700615\nتاریخ ب,1370/06/32\nتاریخ ج,1989-08-03\nتاریخ د,1368-05-12\n';
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.rows.map((r) => r.ok), [false, false, false, true]);
  for (const r of pre.rows.slice(0, 3)) assert.ok(r.errors.some((e) => e.includes('تاریخ تولد معتبر نیست')), `row ${r.n}`);
  const com = await json(importCsv(c, 'commit', csv));
  assert.deepEqual([com.created, com.skippedInvalid], [1, 3]);
  assert.equal(rowByName('تاریخ د').birth_date, jalaliToIso('1368-05-12'));
  assert.equal(rowByName('تاریخ ب'), undefined);
});

test('header aliases: English, case/space/underscore variants, Arabic ي/ك and ZWNJ all map', async () => {
  const english = ' Full Name ,NATIONAL_ID,Mobile,Birth Date,GENDER,Address,job,Insurance Number\nالیاس انگلیسی,5000000005,09155000005,1360-01-01,Male,شیراز,راننده,X9\n';
  const persian = 'نام و نام خانوادگی,كد ملي,شماره\u200c تماس,تاریخ\u200cتولد,جنسیت\nالیاس فارسی,5000000006,09155000006,1361/02/02,آقا\n';
  for (const csv of [english, persian]) {
    const pre = await json(importCsv(c, 'preview', csv));
    assert.deepEqual(pre.ignoredColumns, [], 'every header recognised');
    assert.equal(pre.summary.valid, 1);
    assert.equal((await json(importCsv(c, 'commit', csv))).created, 1);
  }
  const e = rowByName('الیاس انگلیسی');
  assert.deepEqual([e.national_id, e.phone, e.sex, e.address, e.job, e.insurance_number], ['5000000005', '09155000005', 'مرد', 'شیراز', 'راننده', 'X9']);
  assert.equal(e.birth_date, jalaliToIso('1360-01-01'));
  const p = rowByName('الیاس فارسی');
  assert.deepEqual([p.national_id, p.phone, p.sex], ['5000000006', '09155000006', 'مرد']);
});

test('unknown columns: warned on rows that carry a value, ignored, row still imported', async () => {
  const csv = 'ردیف,نام,رنگ مو,تلفن\n1,ناشناخته الف,مشکی,09166000001\n2,ناشناخته ب,,09166000002\n3,,,\n';
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.ignoredColumns, ['ردیف', 'رنگ مو']);
  assert.equal(pre.summary.total, 2, 'a row with values only in unknown columns is skipped');
  assert.deepEqual(pre.rows.map((r) => [r.ok, r.warnings.length]), [[true, 2], [true, 1]]);
  assert.ok(pre.rows[0].warnings.some((w) => w.includes('«رنگ مو»') && w.includes('نادیده')));
  assert.equal((await json(importCsv(c, 'commit', csv))).created, 2);
});

test('sex is normalized like the create route: synonyms map, empty → زن, unknown is a row error', async () => {
  const csv = 'نام,جنسیت\nجنس الف,male\nجنس ب,F\nجنس ج,آقا\nجنس د,\nجنس ه,نامشخص\n';
  const com = await json(importCsv(c, 'commit', csv));
  assert.deepEqual([com.created, com.skippedInvalid], [4, 1]);
  assert.deepEqual(['جنس الف', 'جنس ب', 'جنس ج', 'جنس د'].map((n) => rowByName(n).sex), ['مرد', 'زن', 'مرد', 'زن']);
  assert.ok(com.errors[0].errors.some((e) => e.includes('جنسیت')));
});

test('gates: 401 without a session, 403 for a patients:view role — nothing written', async () => {
  const csv = 'نام\nدروازه\n';
  const before = patientCount();
  const anon = t.client();
  const r401 = await importCsv(anon, 'commit', csv, { extraCookie: ANON_CSRF.extraCookie, headers: { 'X-CSRF-Token': ANON_CSRF.csrf } });
  assert.equal(r401.status, 401);
  const r403 = await importCsv(viewer, 'commit', csv);
  assert.equal(r403.status, 403);
  assert.ok((await r403.json()).error.includes('دسترسی'));
  assert.equal(patientCount(), before);
});

test('a file over 2 MB is a 413 with a Persian message', async () => {
  const before = patientCount();
  const res = await importCsv(c, 'commit', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
  assert.equal(res.status, 413);
  assert.ok((await res.json()).error.includes('2 مگابایت'));
  assert.equal(patientCount(), before);
});

test('a UTF-8 BOM is stripped', async () => {
  const csv = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('نام,تلفن\r\nبا نشانه بایت,09177000001\r\n', 'utf8')]);
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.ignoredColumns, []);
  assert.deepEqual(pre.rows.map((r) => [r.name, r.ok]), [['با نشانه بایت', true]]);
});

test('quoted CSV: delimiters, doubled quotes and line breaks inside quotes; CRLF; Persian-locale «؛» separator', async () => {
  const csv = 'نام,نشانی,شغل\r\n"نقل قول, الف","تهران، خیابان آزادی, پلاک 12","کارمند ""ارشد"""\r\n"نقل قول ب","خط اول\r\nخط دوم",\r\n';
  const pre = await json(importCsv(c, 'preview', csv));
  assert.deepEqual(pre.rows.map((r) => [r.n, r.name, r.ok]), [[2, 'نقل قول, الف', true], [3, 'نقل قول ب', true]]);
  assert.equal((await json(importCsv(c, 'commit', csv))).created, 2);
  const a = rowByName('نقل قول, الف');
  assert.equal(a.address, 'تهران، خیابان آزادی, پلاک 12');
  assert.equal(a.job, 'کارمند "ارشد"');
  assert.equal(rowByName('نقل قول ب').address, 'خط اول\r\nخط دوم');

  const semi = 'نام؛تلفن؛نشانی\nجداکننده فارسی؛09188000001؛"قم؛ میدان"\n';
  assert.equal((await json(importCsv(c, 'commit', semi))).created, 1);
  assert.equal(rowByName('جداکننده فارسی').address, 'قم؛ میدان');
});

test('row cap: 500 rows preview fine, 501 rows are rejected as a whole', async () => {
  const file = (k) => `نام,تلفن\n${Array.from({ length: k }, (_, i) => `انبوه ${i},0919${String(i).padStart(7, '0')}`).join('\n')}\n`;
  const ok = await importCsv(c, 'preview', file(500));
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).summary, { total: 500, valid: 500, invalid: 0, duplicates: 0 });
  const before = patientCount();
  const over = await importCsv(c, 'commit', file(501));
  assert.equal(over.status, 400);
  const { error } = await over.json();
  assert.ok(error.includes('500') && error.includes('501'));
  assert.equal(patientCount(), before);
});

test('file-level guards: Windows-1256, xlsx, no name column, header-only, broken quote, >100 columns → 400 with guidance', async () => {
  const cases = [
    [Buffer.from([0xe4, 0xc7, 0xe3, 0x2c, 0x0a, 0xd1, 0xd6, 0xc7, 0x0a]), 'CSV UTF-8'], // «نام,\nرضا» in Windows-1256
    [Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]), 'این فایل اکسل است'],
    ['تلفن\n09121234567\n', 'ستون «نام»'],
    ['نام,تلفن\n', 'هیچ ردیف'],
    ['نام,نشانی\nگیومه باز,"تهران\n', 'گیومه'],
    [`نام,${Array.from({ length: 100 }, (_, i) => `c${i}`).join(',')}\nزیاد\n`, 'بیش از 100 ستون'],
  ];
  const before = patientCount();
  for (const [data, needle] of cases) {
    const res = await importCsv(c, 'preview', data);
    assert.equal(res.status, 400, needle);
    assert.ok((await res.json()).error.includes(needle), needle);
  }
  assert.equal(patientCount(), before);
});

test('request guards: an unknown mode or a missing file is a 400', async () => {
  const bad = await importCsv(c, 'dry-run', 'نام\nحالت\n');
  assert.equal(bad.status, 400);
  const noFile = await c.api('POST', '/api/patients/import', { mode: 'preview' });
  assert.equal(noFile.status, 400);
  assert.ok((await noFile.json()).error.includes('فایل CSV'));
});

test('parser unit: quoting rules, record separators, bounds and delimiter detection', () => {
  assert.deepEqual(mod.parseCsv('a,b\r\n"x, y","he said ""hi"""\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(mod.parseCsv('a\rb\n\nc'), [['a'], ['b'], [], ['c']], 'a blank line is one empty record');
  assert.deepEqual(mod.parseCsv('a,"",c\n"",x'), [['a', '', 'c'], ['', 'x']]);
  assert.deepEqual(mod.parseCsv('a,\n,,,\n,,b'), [['a', ''], [], ['', '', 'b']], 'delimiter-only lines collapse; data lines keep every cell');
  assert.deepEqual(mod.parseCsv('x,  "q, r"  ,y'), [['x', 'q, r  ', 'y']], 'spaces before an opening quote are allowed');
  assert.deepEqual(mod.parseCsv(''), []);
  assert.throws(() => mod.parseCsv('a,"b\n'), /گیومه/);
  assert.throws(() => mod.parseCsv('h\n1\n2\n3\n', ',', 3), /بیش از 3/, 'runaway files stop at maxRecords');
  assert.doesNotThrow(() => mod.parseCsv('h\n,\n,\n,\n1\n2\n', ',', 3), 'blank lines do not count toward maxRecords');
  assert.deepEqual(
    ['name,phone\n', 'نام;تلفن\n', 'نام؛تلفن؛کد ملی\n', 'a\tb\n', 'name\n', '"a;b",c\n'].map(mod.detectDelimiter),
    [',', ';', '؛', '\t', ',', ',']
  );
});

test('Excel used-range padding: delimiter-only rows and trailing untitled header cells are ignored', async () => {
  const csv = `نام,تلفن,,,\nحاشیه اکسل,09199999999,,,\n${',,,,\n'.repeat(100000)}`;
  const res = await importCsv(c, 'preview', csv);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.summary, { total: 1, valid: 1, invalid: 0, duplicates: 0 });
  assert.deepEqual(body.rows[0].warnings, []);
  assert.deepEqual(body.ignoredColumns, []);
});

test('M17: the import never reuses a deleted patient\'s chart code — it is 1000 + the row\'s own id', async () => {
  // The import derived the code from MAX(id) + 1. Delete the patient with the
  // highest id and the next import handed that patient's code to a stranger:
  // ids are never reused (AUTOINCREMENT), so the old code had to stay gone too.
  const doomed = t.makePatient('بیمار کد موقت');
  // An API-style numeric code, so the old rule would reproduce it exactly:
  // 1000 + MAX(id) + 1 after the delete = this very code.
  const doomedCode = String(1000 + doomed);
  t.db.prepare('UPDATE patients SET code = ? WHERE id = ?').run(doomedCode, doomed);
  t.db.prepare('DELETE FROM patients WHERE id = ?').run(doomed);

  const csv = 'نام,کد ملی,تلفن\nبیمار ایمپورت کد یک,1000000061,09130000061\n';
  const res = await importCsv(c, 'commit', csv);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).created, 1);

  const imported = t.db.prepare("SELECT id, code FROM patients WHERE national_id = '1000000061'").get();
  assert.equal(imported.id, doomed + 1, 'AUTOINCREMENT never reuses the deleted id');
  assert.equal(imported.code, String(1000 + imported.id), 'the code follows the row id — not MAX(id) + 1');
  assert.notEqual(imported.code, doomedCode, 'the deleted patient\'s code is not reused');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE code = ?').get(doomedCode).n, 0, 'and nobody else carries it');
});
