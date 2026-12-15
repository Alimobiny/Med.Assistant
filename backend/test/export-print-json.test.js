import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// M11.2: format=json on GET /api/reports/export — the print-preview feed for
// «پیش‌نمایش چاپ (PDF)» in the settings card. The json must be the SAME export
// as the xlsx (one shared builder in reportExport.js), so these tests pin:
//   • the exact shape: { generatedAt (utcStamp-shaped), range, sections[] }
//     with sections in registry order, column display titles, and rows as
//     string arrays aligned to columns (numbers keep digits, null → '');
//   • the same two-gate design as the xlsx (route reports:view + per-section
//     module; a section the caller can't view is silently dropped, and a
//     selection of ONLY forbidden sections is the same 403);
//   • the finance strip for roles without finance:view (patients money
//     columns and summary money rows vanish, exactly like the workbook);
//   • date-range filtering (echoed range, reversed swap, empty-but-present
//     sections) and the S05 treatments patient-scope filter (no role bypass).
// The byte-identical xlsx default (no format param / unknown format value)
// stays pinned here too — the branch must not disturb it.

let t;
const PNAME = 'بیمار-م11-چاپ';
const PAT_PHONE = '09120005501';
const PAT_NID = '0020030040';
const APPT_DATE = '2026-10-18';
const TXN_DESC = 'پرداخت م11-چاپ';
const TXN_AMOUNT = 210;
const PLAN_IN = 'ترمیم داخل-دامنه م11'; // patient the hygienist watches
const PLAN_OUT = 'ترمیم خارج-دامنه م11'; // patient nobody watches
let patientId; // created by reception — owns the appointment/transaction/PLAN_IN
let patientOutId; // owns PLAN_OUT only
let higId; // hygienist user — watchlist row on patientId, nothing on patientOutId

before(async () => {
  t = await boot();

  const mk = async (username, role) => {
    const u = t.makeUser(username, role, randomPassword());
    const c = t.client();
    await c.login(u.username, u.password);
    return { u, c };
  };
  //   role        | reports | why this file needs it
  //   admin       | full    | registry-order/shape pins; scope no-bypass (sees NO treatment row)
  //   doctor      | view    | finance:view contrast — money columns STAY in json
  //   reception   | view    | appointments+finance for the range/echo pins
  //   hygienist   | view    | patients:edit + finance:none — the strip; treatments scope
  const admin = await mk('admin_m11j', 'admin');
  const doc = await mk('doc_m11j', 'doctor');
  const rec = await mk('rec_m11j', 'reception');
  const hig = await mk('hig_m11j', 'hygienist');
  higId = hig.u.id;
  t.clients = { cAdmin: admin.c, cDoc: doc.c, cRec: rec.c, cHig: hig.c };

  const patRes = await rec.c.api('POST', '/api/patients', { name: PNAME, phone: PAT_PHONE, nationalId: PAT_NID });
  assert.equal(patRes.status, 201, 'patient fixture created');
  patientId = (await patRes.json()).id;
  patientOutId = t.makePatient('بیمار-م11-خارج');

  await rec.c.api('POST', '/api/appointments', { patientId, date: APPT_DATE, time: '11:00', treatment: 'ویزیت م11' });
  await rec.c.api('POST', '/api/transactions', { amount: TXN_AMOUNT, type: 'in', patientId, description: TXN_DESC });

  // Two treatment plans (S09/s10 precedent: direct insert) — one per patient.
  t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '36', ?, 300, 'proposed', ?)`)
    .run(patientId, PLAN_IN, APPT_DATE);
  t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '46', ?, 400, 'proposed', ?)`)
    .run(patientOutId, PLAN_OUT, APPT_DATE);

  // The hygienist's ONLY read-scope relation: a watchlist row on patientId.
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(higId, patientId);
});

after(async () => {
  await t.stop();
});

async function exportJson(client, query) {
  const res = await client.api('GET', `/api/reports/export?${query}&format=json`);
  assert.equal(res.status, 200, `json export ${query} must succeed for this caller`);
  assert.ok(res.headers.get('content-type').includes('application/json'), 'json export answers application/json');
  return res.json();
}

// --- shape, order, stringification ---------------------------------------------

test('json shape: sections in registry order, column display titles, generatedAt stamp, range null', async () => {
  // Deliberately unordered request: the answer follows the SECTIONS registry.
  const body = await exportJson(t.clients.cAdmin, 'sections=transactions,summary,patients');

  assert.deepEqual(
    body.sections.map((s) => s.id),
    ['summary', 'patients', 'transactions'],
    'registry order regardless of the request order'
  );
  assert.deepEqual(body.sections[0].title, 'خلاصهٔ کلی');
  assert.deepEqual(body.sections[0].columns, ['شاخص', 'مقدار'], 'columns are the display headers');

  // generatedAt is utcStamp-shaped: raw UTC `at`, Jalali `date`, local `time`.
  assert.match(body.generatedAt.at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.match(body.generatedAt.date, /^\d{4}\/\d{2}\/\d{2}$/);
  assert.match(body.generatedAt.time, /^\d{2}:\d{2}$/);

  // No range requested → null (not {from:null,to:null}).
  assert.equal(body.range, null);

  // Rows are arrays aligned to columns, every cell a string.
  for (const s of body.sections) {
    for (const row of s.rows) {
      assert.ok(Array.isArray(row), `row of §${s.id} is an array`);
      assert.equal(row.length, s.columns.length, `row of §${s.id} aligns with its columns`);
      for (const cell of row) assert.equal(typeof cell, 'string', `cell of §${s.id} is stringified`);
    }
  }
  assert.ok(!JSON.stringify(body).includes('undefined'), 'no cell ever stringifies to "undefined"');

  // A known count lands digit-exact: تعداد کل بیماران = the DB's patient count.
  const nPatients = t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  const summaryRow = body.sections[0].rows.find((r) => r[0] === 'تعداد کل بیماران');
  assert.ok(summaryRow, 'summary carries the patient-count metric');
  assert.equal(summaryRow[1], String(nPatients), 'numbers keep their digits, stringified');
});

test('json cells: the seeded transaction keeps 210 as a string; the empty outgo cell is \'\'', async () => {
  const body = await exportJson(t.clients.cRec, 'sections=transactions');
  const txn = body.sections[0];
  const row = txn.rows.find((r) => r.includes(TXN_DESC));
  assert.ok(row, 'seeded transaction row present');
  assert.equal(row[txn.columns.indexOf('دریافت')], String(TXN_AMOUNT), 'income cell keeps digits');
  assert.equal(row[txn.columns.indexOf('پرداخت/عودت')], '', 'null amount stringifies to empty, never "null"');
});

test('default format stays the byte-identical xlsx; an unknown format value falls back to xlsx', async () => {
  for (const q of ['sections=staff', 'sections=staff&format=pdf']) {
    const res = await t.clients.cAdmin.api('GET', `/api/reports/export?${q}`);
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      `${q} answers xlsx`
    );
  }
});

// --- the same gates as the xlsx --------------------------------------------------

test('gates: a section the caller lacks is 403 alone; a mixed selection silently drops it', async () => {
  // hygienist: staff:none — §staff alone is the xlsx's 403, json identical.
  const denied = await t.clients.cHig.api('GET', '/api/reports/export?sections=staff&format=json');
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error, /دسترسی ندارید/);

  const body = await exportJson(t.clients.cHig, 'sections=staff,patients');
  assert.deepEqual(
    body.sections.map((s) => s.id),
    ['patients'],
    'forbidden §staff dropped, allowed §patients still exported — never an error'
  );
});

test('finance strip: without finance:view the patients money columns and summary money rows vanish; doctor keeps them', async () => {
  const stripped = await exportJson(t.clients.cHig, 'sections=summary,patients');
  const sum = stripped.sections.find((s) => s.id === 'summary');
  const pats = stripped.sections.find((s) => s.id === 'patients');
  for (const money of ['جمع درمان', 'تخفیف', 'سهم بیمه', 'پرداخت‌شده', 'مانده بدهی']) {
    assert.ok(!pats.columns.includes(money), `§patients column «${money}» stripped`);
  }
  assert.ok(!sum.rows.some((r) => r[0].includes('دریافتی')), '§summary money metrics stripped');
  assert.ok(sum.rows.some((r) => r[0] === 'تعداد کل بیماران'), 'non-money summary metrics stay');

  // doctor (finance:view) — same request, columns intact.
  const full = await exportJson(t.clients.cDoc, 'sections=summary,patients');
  assert.ok(full.sections.find((s) => s.id === 'patients').columns.includes('مانده بدهی'));
  assert.ok(full.sections.find((s) => s.id === 'summary').rows.some((r) => r[0] === 'مجموع دریافتی (تومان)'));
});

// --- date range -------------------------------------------------------------------

test('range: echoed when given, an excluding window empties the rows but keeps the section', async () => {
  const body = await exportJson(t.clients.cRec, 'sections=appointments&from=2026-01-01&to=2026-01-05');
  const appt = body.sections[0];
  assert.deepEqual(body.range, { from: '2026-01-01', to: '2026-01-05' }, 'range echoed back');
  assert.equal(appt.id, 'appointments');
  assert.ok(appt.columns.length > 0, 'columns survive an empty result');
  assert.equal(appt.rows.length, 0, 'the 2026-10-18 appointment is outside the window');
});

test('range: a reversed from/to is swapped (rows kept); non-ISO garbage means no range at all', async () => {
  const swapped = await exportJson(t.clients.cRec, 'sections=appointments&from=2030-01-01&to=2020-01-01');
  assert.deepEqual(swapped.range, { from: '2020-01-01', to: '2030-01-01' });
  assert.ok(
    swapped.sections[0].rows.some((r) => r.includes(PAT_PHONE)),
    'reversed range is normalized, the appointment included'
  );

  const garbage = await exportJson(t.clients.cRec, 'sections=appointments&from=not-a-date');
  assert.equal(garbage.range, null, 'shape-invalid input is ignored, not a 400');
});

// --- the treatments patient scope (S05 Path A) --------------------------------------

test('treatments scope: only in-scope rows survive — and no role bypasses it, admin included', async () => {
  // hygienist watches patientId only → PLAN_IN yes, PLAN_OUT no.
  const hig = await exportJson(t.clients.cHig, 'sections=treatments');
  const flat = hig.sections[0].rows.map((r) => r.join(' ')).join('\n');
  assert.equal(hig.sections[0].rows.length, 1, 'exactly the watched patient\'s plan');
  assert.ok(flat.includes(PLAN_IN), 'in-scope treatment row present');
  assert.ok(!flat.includes(PLAN_OUT), 'out-of-scope treatment row dropped');

  // admin holds every module grant yet has NO scope relation to either patient.
  const adm = await exportJson(t.clients.cAdmin, 'sections=treatments');
  assert.equal(adm.sections[0].rows.length, 0, 'admin gets the same clinical read scope — no rows without a relation');
});
