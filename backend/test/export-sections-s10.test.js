import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { boot, randomPassword } from './helpers.js';

// S10: characterization coverage for the Excel export sections that were still
// untested after S09 (S06 inventory §3 / S09 report §5.1): §staff (staff
// national IDs), §appointments (patient phones), §transactions, §claims,
// §movements and §activity. Every test pins the contract exactly as
// reportExport.js behaves today — none of them blesses the behavior as secure.
// The two-gate design being pinned: the route demands reports:view, and each
// section additionally demands its own module (activity: users + admin persona;
// sections the caller lacks are silently dropped, never errored on).
//
// Notable pins this file records (current behavior, deliberate):
//   - §staff salary is NOT stripped for roles without finance:view (only
//     §patients/§treatments money columns go through sanitizeForNonFinance).
//   - §movements names the patient for a role with patients:none.
//   - §activity is admin-persona-only and exports action text that embeds
//     patient names (the activity_log action strings) plus usernames.

let t;
const STAFF_NAME = 'پرسنل-س10';
const STAFF_NID = '0040050060';
const STAFF_PHONE = '09120004005';
const SALARY = 9876543;
const PNAME = 'بیمار-س10-آ';
const PAT_PHONE = '09120004006';
const PAT_NID = '0070080090';
const APPT_DATE = '2026-10-18';
const ITEM_NAME = 'کالای-س10';
let staffNoLoginId; // staff row WITHOUT a linked account (for the 400 path is messages' job; here just data)
let patientId;
let itemId;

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

async function workbook(client, query) {
  const res = await client.api('GET', `/api/reports/export?${query}`);
  assert.equal(res.status, 200, `export ${query} must succeed for this caller`);
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return xlsxText(Buffer.from(await res.arrayBuffer()));
}

before(async () => {
  t = await boot();

  const mk = async (username, role) => {
    const u = t.makeUser(username, role, randomPassword());
    const c = t.client();
    await c.login(u.username, u.password);
    return c;
  };
  //   role        | reports | own section modules needed here
  //   admin       | full    | everything (§activity)
  //   doctor      | view    | staff:view, finance:view, insurance:view (§staff via doctor!)
  //   reception   | view    | appointments:edit, finance:edit, insurance:edit
  //   accountant  | full    | finance:full, insurance:edit, patients:view
  //   inventory_manager | view | inventory:full, patients/appointments/staff:none
  //   assistant   | none    | inventory:edit (route-level reports gate should 403)
  //   hygienist   | view    | finance:none, insurance:none
  const cAdmin = await mk('admin_x_s10', 'admin');
  const cDoc = await mk('doc_x_s10', 'doctor');
  const cRec = await mk('rec_x_s10', 'reception');
  const cAcc = await mk('acc_x_s10', 'accountant');
  const cInv = await mk('inv_x_s10', 'inventory_manager');
  const cAsst = await mk('asst_x_s10', 'assistant');
  const cHig = await mk('hig_x_s10', 'hygienist');
  t.clients = { cAdmin, cDoc, cRec, cAcc, cInv, cAsst, cHig };

  // Custom role: staff:view + reports:view and NOTHING else — the finance-less
  // §staff viewer (reports:view is the route gate, staff:view the section gate).
  const roleCreated = await cAdmin.api('POST', '/api/roles', { label: 'س10 فقط پرسنل' });
  const staffOnlyKey = (await roleCreated.json()).role.key;
  assert.equal((await cAdmin.api('PUT', '/api/permissions', { role: staffOnlyKey, module: 'reports', access: 'view' })).status, 200);
  assert.equal((await cAdmin.api('PUT', '/api/permissions', { role: staffOnlyKey, module: 'staff', access: 'view' })).status, 200);
  const staffOnlyUser = t.makeUser('u_staffonly_s10', staffOnlyKey, randomPassword());
  const cStaffOnly = t.client();
  await cStaffOnly.login(staffOnlyUser.username, staffOnlyUser.password);
  t.clients.cStaffOnly = cStaffOnly;

  // Staff row through the real API — carries the national-ID/phone/salary
  // canaries and seeds an activity row naming this staff member.
  const staffRes = await cAdmin.api('POST', '/api/staff', {
    name: STAFF_NAME,
    role: 'دستیار',
    nationalId: STAFF_NID,
    phone: STAFF_PHONE,
    salary: SALARY,
  });
  assert.equal(staffRes.status, 201, 'staff fixture created');
  staffNoLoginId = (await staffRes.json()).id;

  // Patient through the real write path — its creation logs the §activity
  // action string that embeds the patient name.
  const patRes = await cRec.api('POST', '/api/patients', {
    name: PNAME,
    phone: PAT_PHONE,
    nationalId: PAT_NID,
  });
  assert.equal(patRes.status, 201, 'patient fixture created');
  patientId = (await patRes.json()).id;

  await cRec.api('POST', '/api/appointments', { patientId, date: APPT_DATE, time: '11:00', treatment: 'ویزیت س10' });
  await cRec.api('POST', '/api/transactions', { amount: 210, type: 'in', patientId, description: 'پرداخت س10' });

  // Claim fixture: insurer via API, plan via direct insert (S09 precedent),
  // claim through the real API.
  const insRes = await cAcc.api('POST', '/api/insurers', { name: 'بیمه-س10', type: 'supplementary', coveragePercent: 50, annualCeiling: 3000 });
  t.db.prepare('UPDATE patients SET insurer_id = ?, insurance_number = ? WHERE id = ?').run((await insRes.json()).id, 'S10-INS-9', patientId);
  const planInfo = t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, insurance_covered, status, planned_date) VALUES (?, '36', 'ترمیم س10', 300, 90, 'proposed', ?)`)
    .run(patientId, APPT_DATE);
  await cAcc.api('POST', '/api/insurance-claims', { treatmentPlanId: Number(planInfo.lastInsertRowid), amount: 90, note: 'س10' });

  const itemRes = await cAsst.api('POST', '/api/inventory', { name: ITEM_NAME, qty: 8, price: 4, lowAt: 5 });
  itemId = (await itemRes.json()).id;
  await cAsst.api('POST', `/api/inventory/${itemId}/movement`, { qty: 1, type: 'out', reason: 'مصرف س10', patientId });
});

after(async () => {
  await t.stop();
});

// --- entry gates --------------------------------------------------------------

test('export: anonymous callers are rejected on both export endpoints', async () => {
  const c = t.client();
  assert.equal((await c.api('GET', '/api/reports/export?sections=staff')).status, 401);
  assert.equal((await c.api('GET', '/api/reports/export/sections')).status, 401);
});

test('export: a role without reports:view is denied at the route level even for sections it owns', async () => {
  // assistant holds inventory:edit (so §movements is "its" section) but has
  // reports:none — the route gate answers 403 before any section logic runs.
  assert.equal((await t.clients.cAsst.api('GET', '/api/reports/export?sections=movements')).status, 403);
  assert.equal((await t.clients.cAsst.api('GET', '/api/reports/export/sections')).status, 403);
});

// --- §staff (module: staff) ---------------------------------------------------

test('§staff: doctor (staff:view, reports:view) workbook carries staff nationalId and phone', async () => {
  const list = await (await t.clients.cDoc.api('GET', '/api/reports/export/sections')).json();
  assert.ok(list.sections.some((s) => s.id === 'staff'), 'staff section visible in doctor checkbox list');

  const text = await workbook(t.clients.cDoc, 'sections=staff');
  assert.ok(text.includes(STAFF_NID), 'staff national ID exported');
  assert.ok(text.includes(STAFF_PHONE), 'staff phone exported');
});

test('§staff: salary survives for a finance-less role — sanitizeForNonFinance never targets this section', async () => {
  // Custom role with staff:view and nothing else (built via the audited
  // governance path): no finance grant at all, yet the salary column stays —
  // the money strip only covers patients/treatments/summary (MONEY_COLUMNS).
  const text = await workbook(t.clients.cStaffOnly, 'sections=staff');
  assert.ok(text.includes(STAFF_NID), 'staff national ID exported');
  assert.ok(text.includes(String(SALARY)), 'staff salary exported without any finance grant');
});

test('§staff: reports:view without staff:view drops the section — 403 alone, absent from the list', async () => {
  const list = await (await t.clients.cInv.api('GET', '/api/reports/export/sections')).json();
  assert.ok(!list.sections.some((s) => s.id === 'staff'), 'inventory_manager sees no staff checkbox');
  const res = await t.clients.cInv.api('GET', '/api/reports/export?sections=staff');
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /دسترسی ندارید/);
});

// --- §appointments (module: appointments) — patient phone column --------------

test('§appointments: reception workbook carries patient name, code and phone', async () => {
  const code = t.db.prepare('SELECT code FROM patients WHERE id = ?').get(patientId).code;
  const text = await workbook(t.clients.cRec, 'sections=appointments');
  assert.ok(text.includes(PNAME), 'patient name exported');
  assert.ok(text.includes(PAT_PHONE), 'patient phone exported');
  assert.ok(text.includes(code), 'patient code exported');
});

test('§appointments: appointments:none role cannot export the section', async () => {
  assert.equal((await t.clients.cInv.api('GET', '/api/reports/export?sections=appointments')).status, 403);
});

// --- §transactions (module: finance) — name+code only, no phone column --------

test('§transactions: finance workbook carries patient name and code but has no phone column', async () => {
  const code = t.db.prepare('SELECT code FROM patients WHERE id = ?').get(patientId).code;
  const text = await workbook(t.clients.cRec, 'sections=transactions');
  assert.ok(text.includes(PNAME), 'patient name exported');
  assert.ok(text.includes(code), 'patient code exported');
  assert.ok(!text.includes(PAT_PHONE), 'no phone column exists in the transactions sheet');
});

test('§transactions: finance:none role cannot export the section', async () => {
  assert.equal((await t.clients.cHig.api('GET', '/api/reports/export?sections=transactions')).status, 403);
});

// --- §claims (module: insurance) ----------------------------------------------

test('§claims: accountant workbook carries patient name, code, treatment and insurer', async () => {
  const code = t.db.prepare('SELECT code FROM patients WHERE id = ?').get(patientId).code;
  const text = await workbook(t.clients.cAcc, 'sections=claims');
  assert.ok(text.includes(PNAME), 'patient name exported');
  assert.ok(text.includes(code), 'patient code exported');
  assert.ok(text.includes('ترمیم س10'), 'treatment name exported');
  assert.ok(text.includes('بیمه-س10'), 'insurer name exported');
});

test('§claims: insurance:none role cannot export the section', async () => {
  assert.equal((await t.clients.cHig.api('GET', '/api/reports/export?sections=claims')).status, 403);
});

// --- §movements (module: inventory) — patient name for a patients:none role ---

test('§movements: inventory_manager (patients:none) workbook names the patient the stock was used on', async () => {
  const text = await workbook(t.clients.cInv, 'sections=movements');
  assert.ok(text.includes(ITEM_NAME), 'item name exported');
  assert.ok(text.includes(PNAME), 'patient name exported to a patients:none role');
});

// --- §activity (module: users + admin persona) --------------------------------

test('§activity: admin workbook exports action text embedding patient/staff names plus usernames', async () => {
  const text = await workbook(t.clients.cAdmin, 'sections=activity');
  assert.ok(text.includes(PNAME), 'patient name rides inside the logged action string');
  assert.ok(text.includes(STAFF_NAME), 'staff name rides inside the logged action string');
  assert.ok(text.includes('rec_x_s10'), 'acting username is a column in the sheet');
});

test('§activity: admin-persona-only — non-admin roles neither see nor can request it', async () => {
  const list = await (await t.clients.cAcc.api('GET', '/api/reports/export/sections')).json();
  assert.ok(!list.sections.some((s) => s.id === 'activity'), 'accountant checkbox list omits activity');
  assert.equal((await t.clients.cAcc.api('GET', '/api/reports/export?sections=activity')).status, 403);
});

// --- selection semantics + range handling --------------------------------------

test('mixed selection: forbidden sections are silently dropped, allowed ones still export', async () => {
  // accountant: claims yes, staff no (staff:none) — 200 with claims content,
  // no error, no staff sheet.
  const text = await workbook(t.clients.cAcc, 'sections=staff,claims');
  assert.ok(text.includes(PNAME), 'claims content present');
  assert.ok(!text.includes(STAFF_NID), 'dropped staff sheet leaves no national ID behind');
});

test('range: a reversed from/to is swapped (data kept); non-ISO garbage is ignored, regex-valid far dates filter', async () => {
  const swapped = await workbook(t.clients.cRec, `sections=appointments&from=2030-01-01&to=2020-01-01`);
  assert.ok(swapped.includes(PAT_PHONE), 'reversed range is normalized, appointment included');

  const garbage = await workbook(t.clients.cRec, 'sections=appointments&from=not-a-date');
  assert.ok(garbage.includes(PAT_PHONE), 'non-ISO date input is ignored, not a 400');

  // Characterization: the ISO check is shape-only — 9999-99-99 passes \\d{2}
  // and therefore acts as a real (emptying) filter rather than being rejected.
  const far = await t.clients.cRec.api('GET', '/api/reports/export?sections=appointments&from=9999-99-99');
  assert.equal(far.status, 200, 'shape-valid far date is still a 200');
  assert.ok(!xlsxText(Buffer.from(await far.arrayBuffer())).includes(PAT_PHONE), 'but it filters every row out');
});

test('range: an excluding window filters the appointment row out', async () => {
  const text = await workbook(t.clients.cRec, 'sections=appointments&from=2026-01-01&to=2026-01-05');
  assert.ok(!text.includes(PAT_PHONE), 'appointment outside the window is not exported');
});
