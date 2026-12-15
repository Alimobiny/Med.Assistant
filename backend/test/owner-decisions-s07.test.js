import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { boot, randomPassword } from './helpers.js';

// S07 — characterization tests for the six FINAL owner decisions (OD-S06-01…06,
// all option A: keep current behavior). Each test pins what the code DOES
// today so a future change shows up as a diff against a deliberate owner
// choice — none of these assertions blesses the behavior as secure; the
// accepted risks live in the S07 reports (02/03).
//
// Covered here (the previously ZERO-coverage pins from the S06 gap list):
//   OD-S06-01  Excel §patients — module-gated, unscoped, identifiers included
//   OD-S06-02  roster/search — nationalId returned and searchable for patients:view
//   OD-S06-03  /api/insurers/:id/detail — single insurance:view gate, full roster
//   OD-S06-04  elevated clinical grant — warn-only (health 200 + grantWarnings>0)
//   OD-S06-06  front-desk intake (scope sources 4/5) — recorder reads own intake,
//              bounded to exactly those patients
//   backup     /api/backup/export keeps its admin-only gate for non-admin roles
// OD-S06-05 (trust anchor) has no new test on purpose: its boundary is already
// pinned by boot-integrity-s05 (structural fail-closed + no-throw on a
// compatible swap) and backup-restore-policy/s05 (clinical grant filter +
// append-only audit merge) — duplicating them here would assert nothing new.

let t;
let pA, pB;
let reception; // front-desk role that records intake (OD-S06-06)
const NID_A = 'S07-NID-CANARY-0012345678';
const PHONE_A = 'S07-PHONE-987654';
const TREAT_A = 'S07-SECRET-TREATMENT';
let insurerId;

// Inflate every deflate entry of the hand-rolled xlsx ZIP so assertions can
// grep the sheet XML (same helper as phi-surface-s05 — the writer uses inline
// strings, method 8).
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
  pA = t.makePatient('بیمار-تصمیم-س07-آ');
  pB = t.makePatient('بیمار-تصمیم-س07-ب');
  t.db
    .prepare('UPDATE patients SET national_id = ?, phone = ?, address = ? WHERE id = ?')
    .run(NID_A, PHONE_A, 'S07-ADDR-CANARY', pA);

  // A treatment plan on pA: the same accountant export must DROP it (scope)
  // while KEEPING pA's demographics in §patients — that contrast IS the pin.
  t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '11', ?, 100, 'proposed', '2026-10-01')`)
    .run(pA, TREAT_A);

  // The insurer is created through the real API (accountant holds insurance:edit)
  // and pA attached to it, so the insurer-detail roster carries the canaries.
  const acc = t.makeUser('acc_s07_seed', 'accountant', randomPassword());
  const cAcc = t.client();
  await cAcc.login(acc.username, acc.password);
  const insRes = await cAcc.api('POST', '/api/insurers', {
    name: 'بیمه-س07',
    type: 'supplementary',
    coveragePercent: 70,
    annualCeiling: 5000,
  });
  insurerId = (await insRes.json()).id;
  t.db.prepare('UPDATE patients SET insurer_id = ?, insurance_number = ? WHERE id = ?').run(insurerId, 'S07-INS-NUM', pA);

  reception = t.makeUser('front_s07', 'reception', randomPassword());
});

after(async () => {
  await t.stop();
});

// --- OD-S06-01 (owner choice A): the patients Excel section stays module-gated and unscoped

test('OD-S06-01: out-of-scope accountant exports the FULL patients sheet (nationalId/phone) while treatments stays scope-filtered', async () => {
  const u = t.makeUser('acc_exp_s07', 'accountant', randomPassword()); // reports:view+ patients:view, zero scope
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', '/api/reports/export?sections=patients,treatments');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const buffer = Buffer.from(await res.arrayBuffer());
  assert.equal(buffer.subarray(0, 2).toString('latin1'), 'PK', 'xlsx zip container');

  const text = xlsxText(buffer);
  assert.ok(text.includes(NID_A), '§patients carries the nationalId of a patient outside the caller scope');
  assert.ok(text.includes(PHONE_A), '§patients carries the phone column');
  assert.ok(!text.includes(TREAT_A), 'the same caller gets NO treatment rows (scope, S05 A3) — the contrast is the pin');
});

test('OD-S06-01: non-finance roles keep the identifiers; only the money columns are stripped', async () => {
  const u = t.makeUser('hig_exp_s07', 'hygienist', randomPassword()); // patients:edit + reports:view, finance:none
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', '/api/reports/export?sections=patients');
  assert.equal(res.status, 200);
  const text = xlsxText(Buffer.from(await res.arrayBuffer()));
  assert.ok(text.includes(NID_A), 'demographic identifiers survive for non-finance roles');
  assert.ok(!text.includes('مانده بدهی'), 'the balance money column is stripped without finance:view');
});

test('OD-S06-01: the section stays module-gated — patients:none never sees §patients', async () => {
  const u = t.makeUser('inv_exp_s07', 'inventory_manager', randomPassword()); // reports:view but patients:none
  const c = t.client();
  await c.login(u.username, u.password);

  const list = await c.api('GET', '/api/reports/export/sections');
  assert.equal(list.status, 200);
  const ids = (await list.json()).sections.map((s) => s.id);
  assert.ok(!ids.includes('patients'), 'the checkbox list omits §patients for patients:none');

  const res = await c.api('GET', '/api/reports/export?sections=patients');
  assert.equal(res.status, 403, 'requesting only a forbidden section denies');
});

// --- OD-S06-02 (owner choice A): roster/search stays module-gated with nationalId exposed

test('OD-S06-02: assistant (patients:view) sees the roster with nationalId and can search BY the national id', async () => {
  const u = t.makeUser('asst_s07', 'assistant', randomPassword());
  const c = t.client();
  await c.login(u.username, u.password);

  const roster = await c.api('GET', '/api/patients');
  assert.equal(roster.status, 200);
  const rows = await roster.json();
  const rowA = rows.find((p) => p.id === pA);
  assert.ok(rowA, 'patient listed');
  assert.equal(rowA.nationalId, NID_A, 'nationalId is part of the list payload');
  assert.equal(rowA.phone, PHONE_A, 'phone is part of the list payload');

  // The query string matches nothing in name/code/phone — finding pA proves
  // national_id itself is a search key at the lowest access level.
  const search = await c.api('GET', `/api/patients?q=${encodeURIComponent('S07-NID-CANARY')}`);
  assert.equal(search.status, 200);
  const hits = await search.json();
  assert.ok(hits.some((p) => p.id === pA), 'partial national id finds the patient');
});

// --- OD-S06-03 (owner choice A): insurer detail keeps the single insurance:view gate

test('OD-S06-03: insurance:view alone returns the full patient roster of the insurer', async () => {
  const u = t.makeUser('acc_ins_s07', 'accountant', randomPassword()); // insurance:edit ⇒ view
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/api/insurers/${insurerId}/detail`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.insurer.id, insurerId);
  const rowA = body.patients.find((p) => p.id === pA);
  assert.ok(rowA, 'the insurer roster lists the patient');
  assert.equal(rowA.insuranceNumber, 'S07-INS-NUM', 'insurance number exposed in the roster');
  assert.ok(Array.isArray(body.claims), 'claims list present');
});

test('OD-S06-03: insurance:none denies the detail route (module gate intact)', async () => {
  const u = t.makeUser('hig_ins_s07', 'hygienist', randomPassword()); // insurance:none
  const c = t.client();
  await c.login(u.username, u.password);
  const res = await c.api('GET', `/api/insurers/${insurerId}/detail`);
  assert.equal(res.status, 403);
});

// --- OD-S06-04 (owner choice A): elevated clinical grants warn, never block

test('OD-S06-04: an elevated clinical grant surfaces as grantWarnings in health while the server keeps serving', async () => {
  const c = t.client(); // /api/health is unauthenticated by design

  const before = await (await c.api('GET', '/api/health')).json();
  assert.equal(before.ok, true);
  assert.equal(before.grantWarnings, 0, 'baseline is clean');

  const ins = t.db
    .prepare(`INSERT INTO role_permissions (role, module, access) VALUES ('reception', 'clinical_override', 'edit')`)
    .run();
  try {
    const res = await c.api('GET', '/api/health');
    assert.equal(res.status, 200, 'warn-only: the server still serves (no hard gate)');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.grantWarnings >= 1, 'the elevated grant is counted, visible — not enforced');
  } finally {
    t.db.prepare('DELETE FROM role_permissions WHERE rowid = ?').run(Number(ins.lastInsertRowid));
  }

  const after = await (await c.api('GET', '/api/health')).json();
  assert.equal(after.grantWarnings, 0, 'cleanup restores the baseline');
});

// --- OD-S06-06 (owner choice A): front-desk intake keeps granting read scope (sources 4/5), bounded

test('OD-S06-06: reception records medical history → reads it back; no relation → 403; encounter intake grants the same', async () => {
  const c = t.client();
  await c.login(reception.username, reception.password);

  // Before any relation: pA is a stranger to this receptionist.
  assert.equal((await c.api('GET', `/api/patients/${pA}/medical-history`)).status, 403, 'no relation yet');

  // Source 5: recording the structured history puts the patient in scope.
  const put = await c.api('PUT', `/api/patients/${pA}/medical-history`, {
    data: { chiefComplaint: { category: 'checkup' } },
  });
  assert.equal(put.status, 200);
  const read = await c.api('GET', `/api/patients/${pA}/medical-history`);
  assert.equal(read.status, 200, 'the recorder reads the history they just wrote');
  assert.equal((await read.json()).patientId, pA);

  // Source 4: authoring an encounter for pB does the same for pB.
  const enc = await c.api('POST', '/api/encounters', {
    patientId: pB,
    chiefComplaint: 'شکایت ثبت پذیرش',
    clinicalNote: 'S07-INTAKE-NOTE',
    status: 'completed',
  });
  assert.ok(enc.status === 200 || enc.status === 201, 'front desk may author intake (patients:edit module gate)');
  assert.equal((await c.api('GET', `/api/patients/${pB}/medical-history`)).status, 200, 'encounter author in scope');

  // The boundary stays: a patient with no relation is still denied, and so is
  // another patients:view user with no relation at all.
  const pC = t.makePatient('بیمار-تصمیم-س07-پ');
  assert.equal((await c.api('GET', `/api/patients/${pC}/medical-history`)).status, 403, 'scope is exactly the recorded patients');

  const other = t.makeUser('acc_scope_s07', 'accountant', randomPassword());
  const cOther = t.client();
  await cOther.login(other.username, other.password);
  assert.equal((await cOther.api('GET', `/api/patients/${pA}/medical-history`)).status, 403, 'non-recorder still denied');
});

// --- backup export (b): the documented scope exception keeps its admin-only gate

test('backup export stays admin-only: accountant gets 403', async () => {
  const u = t.makeUser('acc_bak_s07', 'accountant', randomPassword());
  const c = t.client();
  await c.login(u.username, u.password);
  const res = await c.api('GET', '/api/backup/export');
  assert.equal(res.status, 403, 'requireAdmin denies non-admin personas');
});
