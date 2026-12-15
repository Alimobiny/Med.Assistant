import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { boot, randomPassword } from './helpers.js';

// S09 (Wave B): regression coverage for the previously untested surfaces that
// carry patient identifiers at "administrative" module levels. These are
// CHARACTERIZATION tests: each pins the access contract exactly as the code
// behaves today (all owner decisions OD-S06-01/02/03 are final option A —
// "keep current behavior"), so a future policy change shows up as a diff
// against a deliberate choice. None of these tests blesses the behavior as
// secure; the accepted risks live in the S07/S09 reports.
//
//   1. Excel §patients export — auth gate, error responses, full column set
//   2. /api/insurers/:id/detail — auth, error responses, roster/claims payload
//   3. /api/patients list + search — module gate, sensitive-field payload
//   4. module-gated admin surfaces that embed patient names:
//      /api/appointments, /api/transactions, /api/insurance-claims,
//      /api/inventory/:id/movements — the module permission alone is the gate;
//      no patients-module check stands behind it (documented gap, pinned here
//      as-is, per the mission: test the contract, do not invent policy).

let t;
let pA;
const NID = 'S09-NID-CANARY-0040050060';
const PHONE = 'S09-PHONE-112233';
const ADDR = 'S09-ADDR-CANARY';
const INS_NUM = 'S09-INS-NUM-77';
const APPT_DATE = '2026-10-18';
let insurerId;
let planId;
let itemId;
let apptOnlyRole; // custom role: appointments:view and NOTHING else
let insViewRole; // custom role: insurance:view and NOTHING else

function xlsxText(buffer) {
  const out = [];
  let i = 0;
  while (i < buffer.length - 30) {
    if (buffer.readUInt32LE(i) !== 0x04034b50) { i += 1; continue; }
    const method = buffer.readUInt16LE(i + 8);
    const compSize = buffer.readUInt32LE(i + 18);
    const nameLen = buffer.readUInt16LE(i + 26);
    const extraLen = buffer.readUInt16LE(i + 28);
    const start = i + 30 + nameLen + extraLen;
    if (compSize > 0 && buffer.length >= start + compSize) {
      const chunk = buffer.subarray(start, start + compSize);
      try {
        out.push(method === 8 ? zlib.inflateRawSync(chunk).toString('utf8') : chunk.toString('utf8'));
      } catch { /* not a stored entry we care about */ }
    }
    i = start + compSize;
  }
  return out.join('\n');
}

before(async () => {
  t = await boot();

  // --- the patient carrying every canary -------------------------------------
  pA = t.makePatient('بیمار-س09-آ');
  t.db
    .prepare('UPDATE patients SET national_id = ?, phone = ?, address = ? WHERE id = ?')
    .run(NID, PHONE, ADDR, pA);

  const admin = t.makeUser('admin_b_s09', 'admin', randomPassword());
  const cAdmin = t.client();
  await cAdmin.login(admin.username, admin.password);

  const acc = t.makeUser('acc_b_s09', 'accountant', randomPassword()); // insurance:edit
  const cAcc = t.client();
  await cAcc.login(acc.username, acc.password);

  const rec = t.makeUser('rec_b_s09', 'reception', randomPassword()); // appointments/finance:edit
  const cRec = t.client();
  await cRec.login(rec.username, rec.password);

  const asst = t.makeUser('asst_b_s09', 'assistant', randomPassword()); // inventory:edit
  const cAsst = t.client();
  await cAsst.login(asst.username, asst.password);

  // Insurer via the real API, patient attached (S07 pattern).
  const insRes = await cAcc.api('POST', '/api/insurers', {
    name: 'بیمه-س09',
    type: 'supplementary',
    coveragePercent: 60,
    annualCeiling: 4000,
  });
  insurerId = (await insRes.json()).id;
  t.db.prepare('UPDATE patients SET insurer_id = ?, insurance_number = ? WHERE id = ?').run(insurerId, INS_NUM, pA);

  // A treatment plan with insurance coverage → backs the claim fixture.
  const planInfo = t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, insurance_covered, status, planned_date) VALUES (?, '21', 'ترمیم س09', 200, 80, 'proposed', ?)`)
    .run(pA, APPT_DATE);
  planId = Number(planInfo.lastInsertRowid);

  // Row fixtures through the real write paths.
  await cRec.api('POST', '/api/appointments', { patientId: pA, date: APPT_DATE, time: '10:30', treatment: 'ویزیت س09' });
  await cRec.api('POST', '/api/transactions', { amount: 150, type: 'in', patientId: pA, description: 'پرداخت س09' });
  await cAcc.api('POST', '/api/insurance-claims', { treatmentPlanId: planId, amount: 80, note: 'س09' });

  const itemRes = await cAsst.api('POST', '/api/inventory', { name: 'کالای س09', qty: 10, price: 5 });
  itemId = (await itemRes.json()).id;
  await cAsst.api('POST', `/api/inventory/${itemId}/movement`, { qty: 1, type: 'out', reason: 'مصرف س09', patientId: pA });

  // Custom roles: exactly one module, zero patients access — built through the
  // audited governance path so no test writes permissions by hand.
  const mkRole = async (label, module) => {
    const created = await cAdmin.api('POST', '/api/roles', { label });
    const key = (await created.json()).role.key;
    const set = await cAdmin.api('PUT', '/api/permissions', { role: key, module, access: 'view' });
    assert.equal(set.status, 200, `custom role ${label} seeded`);
    return key;
  };
  apptOnlyRole = await mkRole('س09 فقط نوبت‌ها', 'appointments');
  insViewRole = await mkRole('س09 فقط بیمه', 'insurance');

  const apptUser = t.makeUser('u_appt_s09', apptOnlyRole, randomPassword());
  const cAppt = t.client();
  await cAppt.login(apptUser.username, apptUser.password);
  t.clients = { cAdmin, cAcc, cRec, cAsst, cAppt };

  const insUser = t.makeUser('u_ins_s09', insViewRole, randomPassword());
  const cIns = t.client();
  await cIns.login(insUser.username, insUser.password);
  t.clients.cIns = cIns;
});

after(async () => {
  await t.stop();
});

// --- 1. Excel §patients export (OD-S06-01: module-gated, unscoped, full columns)

test('export: anonymous callers are rejected on both export endpoints', async () => {
  const c = t.client();
  assert.equal((await c.api('GET', '/api/reports/export?sections=patients')).status, 401);
  assert.equal((await c.api('GET', '/api/reports/export/sections')).status, 401);
});

test('export §patients: accountant workbook carries nationalId, phone, address AND insurance number', async () => {
  const res = await t.clients.cAcc.api('GET', '/api/reports/export?sections=patients');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const text = xlsxText(Buffer.from(await res.arrayBuffer()));
  assert.ok(text.includes(NID), 'nationalId column value exported (OD-S06-01 keeps it)');
  assert.ok(text.includes(PHONE), 'phone column value exported');
  assert.ok(text.includes(ADDR), 'address column value exported');
  assert.ok(text.includes(INS_NUM), 'insurance number column value exported');
});

test('export error contract: empty selection → 400, wholly-forbidden selection → 403', async () => {
  const empty = await t.clients.cAcc.api('GET', '/api/reports/export?sections=,,');
  assert.equal(empty.status, 400);
  assert.match((await empty.json()).error, /حداقل یک بخش/);

  const none = await t.clients.cAcc.api('GET', '/api/reports/export?sections=national_secrets');
  assert.equal(none.status, 403, 'requesting only unknown/forbidden sections denies');
});

// --- 2. /api/insurers/:id/detail (OD-S06-03: single insurance:view gate, full roster)

test('insurer detail: anonymous → 401; unknown or malformed id → 404 (never a roster)', async () => {
  const c = t.client();
  assert.equal((await c.api('GET', `/api/insurers/${insurerId}/detail`)).status, 401);
  // 404s need an authenticated caller with the module — the gate runs before
  // the existence check, so anonymous stays 401 regardless of the id.
  assert.equal((await t.clients.cIns.api('GET', '/api/insurers/999999/detail')).status, 404, 'unknown id');
  assert.equal((await t.clients.cIns.api('GET', '/api/insurers/abc/detail')).status, 404, 'non-numeric id');
});

test('insurer detail: roster row shape and claims with patient/treatment names (insurance:view alone)', async () => {
  const res = await t.clients.cIns.api('GET', `/api/insurers/${insurerId}/detail`);
  assert.equal(res.status, 200, 'insurance:view is the only gate (custom role has no patients row at all)');
  const body = await res.json();
  assert.equal(body.insurer.id, insurerId);

  const row = body.patients.find((p) => p.id === pA);
  assert.ok(row, 'patient on the roster');
  assert.equal(row.name, 'بیمار-س09-آ');
  assert.equal(row.code, t.db.prepare('SELECT code FROM patients WHERE id = ?').get(pA).code);
  assert.equal(row.insuranceNumber, INS_NUM);
  assert.equal(typeof row.usedCeiling, 'number');

  const claim = body.claims.find((c) => c.patientName === 'بیمار-س09-آ');
  assert.ok(claim, 'claim row present');
  assert.equal(claim.treatmentName, 'ترمیم س09');
  assert.equal(claim.amount, 80);
  assert.ok(['submitted', 'pending', 'approved', 'paid'].includes(claim.status));
});

// --- 3. /api/patients list + search (OD-S06-02: module gate, sensitive fields in payload)

test('patients list: anonymous → 401; patients:none → 403 (module gate)', async () => {
  const c = t.client();
  assert.equal((await c.api('GET', '/api/patients')).status, 401);
  const inv = t.makeUser('inv_b_s09', 'inventory_manager', randomPassword()); // patients:none
  const cInv = t.client();
  await cInv.login(inv.username, inv.password);
  assert.equal((await cInv.api('GET', '/api/patients')).status, 403);
});

test('patients list: lowest clinical role sees nationalId/phone/address on the roster row', async () => {
  const asst2 = t.makeUser('asst2_b_s09', 'assistant', randomPassword());
  const c = t.client();
  await c.login(asst2.username, asst2.password);
  const rows = await (await c.api('GET', '/api/patients')).json();
  const rowA = rows.find((p) => p.id === pA);
  assert.ok(rowA);
  assert.equal(rowA.nationalId, NID);
  assert.equal(rowA.phone, PHONE);
  assert.equal(rowA.address, ADDR);
});

test('patients search: phone and code are search keys; a no-hit query is an empty 200, not an error', async () => {
  const asst3 = t.makeUser('asst3_b_s09', 'assistant', randomPassword());
  const c = t.client();
  await c.login(asst3.username, asst3.password);

  const byPhone = await (await c.api('GET', `/api/patients?q=${encodeURIComponent(PHONE.slice(0, 9))}`)).json();
  assert.ok(byPhone.some((p) => p.id === pA), 'phone fragment finds the patient');

  const code = t.db.prepare('SELECT code FROM patients WHERE id = ?').get(pA).code;
  const byCode = await (await c.api('GET', `/api/patients?q=${encodeURIComponent(code)}`)).json();
  assert.ok(byCode.some((p) => p.id === pA), 'patient code is a search key');

  const none = await c.api('GET', '/api/patients?q=S09-NO-SUCH-TOKEN');
  assert.equal(none.status, 200);
  assert.deepEqual(await none.json(), []);
});

test('patients detail: patients:view alone returns the full demographic payload incl. nationalId', async () => {
  const asst4 = t.makeUser('asst4_b_s09', 'assistant', randomPassword());
  const c = t.client();
  await c.login(asst4.username, asst4.password);
  const res = await c.api('GET', `/api/patients/${pA}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.nationalId, NID);
  assert.equal(body.phone, PHONE);
});

// --- 4. module-gated admin surfaces embedding patient names (contract as-is)

test('appointments: the module gate alone is the contract — appointments:view with NO patients permission still sees names', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/appointments?date=${APPT_DATE}`)).status, 401);

  // Custom role: appointments:view is its ONLY grant above dashboard.
  const res = await t.clients.cAppt.api('GET', `/api/appointments?date=${APPT_DATE}`);
  assert.equal(res.status, 200);
  const rows = await res.json();
  const row = rows.find((r) => r.patientId === pA);
  assert.ok(row, 'appointment listed');
  assert.equal(row.patientName, 'بیمار-س09-آ', 'patient name rides on the module-gated payload');

  const inv = t.makeUser('inv2_b_s09', 'inventory_manager', randomPassword()); // appointments:none
  const cInv = t.client();
  await cInv.login(inv.username, inv.password);
  assert.equal((await cInv.api('GET', `/api/appointments?date=${APPT_DATE}`)).status, 403);
});

test('transactions: finance:view returns patient names; finance:none → 403; anonymous → 401', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/transactions')).status, 401);

  const res = await t.clients.cAcc.api('GET', '/api/transactions');
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.ok(rows.some((r) => r.patientName === 'بیمار-س09-آ'), 'patient name in the finance ledger payload');

  const inv = t.makeUser('inv3_b_s09', 'inventory_manager', randomPassword()); // finance:none
  const cInv = t.client();
  await cInv.login(inv.username, inv.password);
  assert.equal((await cInv.api('GET', '/api/transactions')).status, 403);
});

test('insurance-claims: insurance:view alone (no patients module) lists claims with patient names', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/insurance-claims')).status, 401);

  const res = await t.clients.cIns.api('GET', '/api/insurance-claims');
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.ok(rows.some((r) => r.patientName === 'بیمار-س09-آ'), 'claim rows carry patient names behind the module gate');

  const hig = t.makeUser('hig_b_s09', 'hygienist', randomPassword()); // insurance:none
  const cHig = t.client();
  await cHig.login(hig.username, hig.password);
  assert.equal((await cHig.api('GET', '/api/insurance-claims')).status, 403);
});

test('inventory movements: inventory:view with patients:none still receives patient names — the sharpest existing-role pin', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/inventory/${itemId}/movements`)).status, 401);

  // inventory_manager has patients:NONE — yet the movement log names the patient
  // the consumable was used on. That is today's contract (OD review pending);
  // pinned here so any future tightening shows up as an intentional diff.
  const inv = t.makeUser('inv4_b_s09', 'inventory_manager', randomPassword());
  const cInv = t.client();
  await cInv.login(inv.username, inv.password);
  const res = await cInv.api('GET', `/api/inventory/${itemId}/movements`);
  assert.equal(res.status, 200);
  const rows = await res.json();
  const row = rows.find((r) => r.patientName === 'بیمار-س09-آ');
  assert.ok(row, 'movement row names the patient for a role with patients:none');
  assert.equal(row.type, 'out');
  assert.ok(row.dateDisplay, 'jalali display date present');
});
