import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot, patientFilesDir } from './helpers.js';
import { WRITE_SCOPE_DENIED } from '../src/utils/patientScope.js';

// S13 (OD-S11-01, گزینهٔ C) — the write-scope gate on the clinical
// sub-resources of routes/patients.js, plus the X4 first-intake exception on
// medical-history. Layers proven here, outermost first:
//   * anonymous → 401 (CSRF echo passes, auth fails) — DB byte-identical;
//   * module gate → 403 (patients:none; patients:view without edit);
//   * write scope → 403 for a patients:edit/full holder with NO patient
//     relation — doctor AND admin alike (no role bypass) — DB byte-identical
//     through every denial (whole-database fingerprints, not status codes);
//   * an in-scope editor (watchlist self-service / encounter authorship)
//     writes normally, including the plan deep links via planOwnerInScope;
//   * X4: the FIRST medical-history row keeps the module gate alone; once a
//     row exists, updating it by a stranger is 403;
//   * AUDIT-01: the three formerly false-success deletes answer 404 for
//     nonexistent/mismatched ids ({ok:true} only after a real delete), the
//     file delete verifies the file belongs to that patient, and the
//     previously-unaudited destructive routes now leave an activity-log row;
//   * input guards (400/404) keep their exact semantics in front of the gate.

let t;
let pFix, pFlow, pX4, pEnc, pOther;
let docIn, docOut, docStr1, docStr2, docEnc, asst, invm, admin, adminIn;
let cIn, cOut, cStr1, cStr2, cEnc, cAsst, cInv, cAdm, cAdmIn;
let condFix, allerFix, medFix, fileFix, condOther, planFix, planMatFix, materialFix, item;
const NAME_FIX = 'بیمار-س۱۳-دامنه';
const NAME_OTHER = 'بیمار-س۱۳-بیگانه';
const PLAN_SECRET = 'S13-SECRET-PLAN';

// Anonymous-but-CSRF-passing client options (same trick as the S11 files): a
// matching dc_csrf cookie+header pair passes the double-submit layer so the
// request reaches the auth layer of the write path itself (401, not csrf 403).
const ANON_CSRF = { extraCookie: 'dc_csrf=s13-anon', headers: { 'X-CSRF-Token': 's13-anon' } };

// Whole-database fingerprint (every user table's rows, hashed): a denied write
// must leave nothing behind anywhere — compared before/after every denial.
function tableFingerprints() {
  const names = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .filter((n) => /^[a-z_]+$/.test(n))
    .sort();
  const out = {};
  for (const n of names) {
    out[n] = crypto.createHash('sha256').update(JSON.stringify(t.db.prepare(`SELECT * FROM ${n}`).all())).digest('hex');
  }
  return out;
}
function changedTables(before, after) {
  return Object.keys(before).filter((k) => before[k] !== after[k]);
}

// Hand-rolled multipart body for the real-bytes upload path (same helper
// shape as clinical-writes-scope-s11).
function multipartBody(fields, file) {
  const boundary = `----s13${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
    chunks.push(file.data);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}

const FILES_ROOT = path.resolve(patientFilesDir);
const uploadedForCleanup = [];

// Every gated write path in routes/patients.js, aimed at real fixture rows on
// pFix so the scope gate is the ONLY thing that can stop them.
function writeTargets() {
  return [
    ['POST', `/api/patients/${pFix}/conditions`, { value: 'S13-SWEEP' }],
    ['DELETE', `/api/patients/${pFix}/conditions/${condFix.id}`, undefined],
    ['POST', `/api/patients/${pFix}/allergies`, { value: 'S13-SWEEP' }],
    ['DELETE', `/api/patients/${pFix}/allergies/${allerFix.id}`, undefined],
    ['POST', `/api/patients/${pFix}/medications`, { value: 'S13-SWEEP' }],
    ['DELETE', `/api/patients/${pFix}/medications/${medFix.id}`, undefined],
    ['POST', `/api/patients/${pFix}/history`, { title: 'S13-SWEEP' }],
    ['POST', `/api/patients/${pFix}/files`, { name: 'S13-SWEEP' }],
    ['DELETE', `/api/patients/${pFix}/files/${fileFix.id}`, undefined],
    ['PUT', `/api/patients/${pFix}/tooth-chart/36`, { status: 'filling' }],
    ['POST', `/api/patients/${pFix}/treatment-plans`, { treatment: 'S13-SWEEP', cost: 1 }],
    ['PUT', `/api/patients/treatment-plans/${planFix}`, { cost: 999 }],
    ['PATCH', `/api/patients/treatment-plans/${planFix}/cycle`, {}],
    ['POST', `/api/patients/treatment-plans/${planMatFix}/materials`, { inventoryItemId: item.id, qty: 1 }],
    ['DELETE', `/api/patients/treatment-plans/${planFix}/materials/${materialFix.id}`, undefined],
  ];
}

before(async () => {
  t = await boot();
  pFix = t.makePatient(NAME_FIX);
  pOther = t.makePatient(NAME_OTHER);
  pFlow = t.makePatient('بیمار-س۱۳-گردش');
  pX4 = t.makePatient('بیمار-س۱۳-شرح‌حال');
  pEnc = t.makePatient('بیمار-س۱۳-ویزیت');

  docIn = t.makeUser('s13_docin', 'doctor'); // watchlist self-service → in scope on pFix/pFlow
  docOut = t.makeUser('s13_docout', 'doctor'); // zero responsibility rows → out of scope everywhere
  docStr1 = t.makeUser('s13_str1', 'doctor'); // X4: records the first history row on pX4
  docStr2 = t.makeUser('s13_str2', 'doctor'); // X4 negative: a second stranger
  docEnc = t.makeUser('s13_docenc', 'doctor'); // gains scope by authoring an encounter (source 4)
  asst = t.makeUser('s13_asst', 'assistant'); // patients:view only
  invm = t.makeUser('s13_invm', 'inventory_manager'); // patients:none
  admin = t.makeUser('s13_adm', 'admin'); // patients:full, no clinical relations
  adminIn = t.makeUser('s13_admin', 'admin'); // patients:full + watchlist on pFlow

  cIn = t.client(); cOut = t.client(); cStr1 = t.client(); cStr2 = t.client();
  cEnc = t.client(); cAsst = t.client(); cInv = t.client(); cAdm = t.client(); cAdmIn = t.client();
  for (const [c, u] of [[cIn, docIn], [cOut, docOut], [cStr1, docStr1], [cStr2, docStr2], [cEnc, docEnc], [cAsst, asst], [cInv, invm], [cAdm, admin], [cAdmIn, adminIn]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }

  // Real sub-object rows on pFix (seeded directly, S11 style, so the fixtures
  // write nothing to activity_log behind the tests' backs).
  condFix = { id: Number(t.db.prepare('INSERT INTO patient_conditions (patient_id, value) VALUES (?, ?)').run(pFix, 'S13-COND').lastInsertRowid) };
  allerFix = { id: Number(t.db.prepare('INSERT INTO patient_allergies (patient_id, value) VALUES (?, ?)').run(pFix, 'S13-ALLERGY').lastInsertRowid) };
  medFix = { id: Number(t.db.prepare('INSERT INTO patient_medications (patient_id, value) VALUES (?, ?)').run(pFix, 'S13-MED').lastInsertRowid) };
  fileFix = { id: Number(t.db.prepare(`INSERT INTO patient_files (patient_id, name, file_type, icon) VALUES (?, 'S13-FILE', 'مدرک', 'description')`).run(pFix).lastInsertRowid) };
  condOther = { id: Number(t.db.prepare('INSERT INTO patient_conditions (patient_id, value) VALUES (?, ?)').run(pOther, 'S13-COND-OTHER').lastInsertRowid) };
  t.db.prepare(`INSERT INTO tooth_records (patient_id, tooth_number, status) VALUES (?, 36, 'caries')`).run(pFix);

  const planSeed = t.db.prepare(
    `INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '11', ?, 100, 'proposed', '2026-10-01')`
  );
  planFix = Number(planSeed.run(pFix, PLAN_SECRET).lastInsertRowid);
  planMatFix = Number(planSeed.run(pFix, 'S13-PLAN-MAT').lastInsertRowid);

  item = { id: Number(t.db.prepare(`INSERT INTO inventory_items (name, qty, unit, price) VALUES ('S13-ماده', 100, 'عدد', 5)`).run().lastInsertRowid) };
  materialFix = { id: Number(t.db.prepare('INSERT INTO treatment_materials (treatment_plan_id, inventory_item_id, qty, unit_cost) VALUES (?, ?, 1, 5)').run(planFix, item.id).lastInsertRowid) };

  // Scope relations established the honest way, through the real APIs:
  // watchlist self-service (source 1) and encounter authorship (source 4).
  assert.equal((await cIn.api('POST', '/api/workstation/watchlist', { patientId: pFix })).status, 201);
  assert.equal((await cIn.api('POST', '/api/workstation/watchlist', { patientId: pFlow })).status, 201);
  assert.equal((await cAdmIn.api('POST', '/api/workstation/watchlist', { patientId: pFlow })).status, 201);
  assert.equal((await cEnc.api('POST', '/api/encounters', { patientId: pEnc, chiefComplaint: 'S13-INTAKE', status: 'completed' })).status, 201);
});

after(async () => {
  for (const p of uploadedForCleanup) fs.rmSync(p, { force: true });
  await t.stop();
});

test('write sweep — anonymous (csrf echo passes, auth fails): 401 everywhere, DB byte-identical', async () => {
  const anon = t.client();
  for (const [method, url, body] of writeTargets()) {
    const before = tableFingerprints();
    const res = await anon.api(method, url, body, ANON_CSRF);
    assert.equal(res.status, 401, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('write sweep — patients:none (inventory_manager): 403 everywhere, DB byte-identical (module gate stays outer)', async () => {
  for (const [method, url, body] of writeTargets()) {
    const before = tableFingerprints();
    const res = await cInv.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('write sweep — patients:view without edit (assistant): 403 everywhere, DB byte-identical', async () => {
  for (const [method, url, body] of writeTargets()) {
    const before = tableFingerprints();
    const res = await cAsst.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('write sweep — out-of-scope editor (doctor, patients:edit, no relation): 403 + the uniform Persian denial, DB byte-identical', async () => {
  for (const [method, url, body] of writeTargets()) {
    const before = tableFingerprints();
    const res = await cOut.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.equal((await res.json()).error, WRITE_SCOPE_DENIED, `${method} ${url} answers the shared write-scope denial`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
});

test('no role bypasses the write scope — admin (patients:full, no relation) denied on writes and the plan delete', async () => {
  const calls = [
    ['POST', `/api/patients/${pFix}/conditions`, { value: 'S13-ADM' }],
    ['PUT', `/api/patients/${pFix}/tooth-chart/36`, { status: 'filling' }],
    ['POST', `/api/patients/treatment-plans/${planMatFix}/materials`, { inventoryItemId: item.id, qty: 1 }],
    ['DELETE', `/api/patients/treatment-plans/${planFix}`, undefined],
  ];
  for (const [method, url, body] of calls) {
    const before = tableFingerprints();
    const res = await cAdm.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url} — the full module grant does not replace the relation`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }
  assert.ok(t.db.prepare('SELECT 1 FROM treatment_plans WHERE id = ?').get(planFix), 'the plan survived the admin delete attempt');
});

test('tooth chart: the out-of-scope write is denied while the in-scope read stays byte-consistent', async () => {
  const before = await (await cIn.api('GET', `/api/patients/${pFix}/tooth-chart`)).json();
  assert.equal(before['36'], 'caries');

  assert.equal((await cOut.api('GET', `/api/patients/${pFix}/tooth-chart`)).status, 403, 'out-of-scope read still denied');
  const res = await cOut.api('PUT', `/api/patients/${pFix}/tooth-chart/36`, { status: 'filling' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, WRITE_SCOPE_DENIED);

  const after = await (await cIn.api('GET', `/api/patients/${pFix}/tooth-chart`)).json();
  assert.deepEqual(after, before, 'the denied write changed nothing the in-scope reader sees');
});

test('plan deep links (PUT/PATCH/materials): out-of-scope editor denied, nothing consumed or restored', async () => {
  const qtyBefore = t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty;
  const before = tableFingerprints();

  assert.equal((await cOut.api('PUT', `/api/patients/treatment-plans/${planFix}`, { cost: 999 })).status, 403);
  assert.equal((await cOut.api('PATCH', `/api/patients/treatment-plans/${planFix}/cycle`, {})).status, 403);
  assert.equal((await cOut.api('POST', `/api/patients/treatment-plans/${planMatFix}/materials`, { inventoryItemId: item.id, qty: 3 })).status, 403);
  assert.equal((await cOut.api('DELETE', `/api/patients/treatment-plans/${planFix}/materials/${materialFix.id}`)).status, 403);

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no plan row, no stock, no movement changed');
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty, qtyBefore, 'stock untouched');
  assert.equal(t.db.prepare('SELECT status FROM treatment_plans WHERE id = ?').get(planFix).status, 'proposed', 'cycle not advanced');
  assert.ok(t.db.prepare('SELECT 1 FROM treatment_materials WHERE id = ?').get(materialFix.id), 'the material row survived');
});

test('in-scope editor (watchlist self-service) runs the full clinical write lifecycle', async () => {
  assert.equal((await cIn.api('GET', `/api/patients/${pFlow}/tooth-chart`)).status, 200, 'precondition: docIn really is in scope on pFlow');

  const cond = await cIn.api('POST', `/api/patients/${pFlow}/conditions`, { value: 'S13-FLOW-COND' });
  assert.equal(cond.status, 201);
  const condFlowId = t.db.prepare('SELECT id FROM patient_conditions WHERE patient_id = ? AND value = ?').get(pFlow, 'S13-FLOW-COND').id;

  assert.equal((await cIn.api('POST', `/api/patients/${pFlow}/history`, { title: 'S13-FLOW-HIST' })).status, 201);
  assert.equal((await cIn.api('POST', `/api/patients/${pFlow}/files`, { name: 'S13-FLOW-FILE' })).status, 201, 'metadata-only file entry');

  // Real bytes through the multipart path — the upload must land on disk only
  // for an in-scope editor.
  const png = Buffer.from('89504e470d0a1a0a-s13-in-scope-png-bytes');
  const { body, headers } = multipartBody(
    { fileType: 'رادیوگرافی', name: 'S13-FLOW-BYTES' },
    { filename: 's13.png', mime: 'image/png', data: png }
  );
  const up = await cIn.api('POST', `/api/patients/${pFlow}/files`, body, { headers });
  assert.equal(up.status, 201);
  const upRow = t.db.prepare('SELECT id, file_path FROM patient_files WHERE patient_id = ? AND name = ?').get(pFlow, 'S13-FLOW-BYTES');
  assert.ok(upRow?.file_path, 'upload stored a server-generated file path');
  const abs = path.resolve(FILES_ROOT, upRow.file_path);
  assert.ok(abs === FILES_ROOT || abs.startsWith(FILES_ROOT + path.sep), 'stored path stays inside the clinical-files root');
  uploadedForCleanup.push(abs);
  assert.ok(fs.existsSync(abs) && fs.readFileSync(abs).equals(png), 'byte-identical payload on disk');

  assert.equal((await cIn.api('DELETE', `/api/patients/${pFlow}/files/${upRow.id}`)).status, 200, 'in-scope file delete');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM patient_files WHERE id = ?').get(upRow.id).c, 0, 'the row is really gone');

  const tooth = await cIn.api('PUT', `/api/patients/${pFlow}/tooth-chart/46`, { status: 'filling' });
  assert.equal(tooth.status, 200);
  assert.equal((await tooth.json())['46'], 'filling');

  const plan = await cIn.api('POST', `/api/patients/${pFlow}/treatment-plans`, { treatment: 'S13-FLOW-PLAN', cost: 100 });
  assert.equal(plan.status, 201);
  const planFlow = (await plan.json()).id;

  const edit = await cIn.api('PUT', `/api/patients/treatment-plans/${planFlow}`, { cost: 123 });
  assert.equal(edit.status, 200);
  assert.equal((await edit.json()).cost, 123, 'in-scope deep-link edit works');

  const cycle = await cIn.api('PATCH', `/api/patients/treatment-plans/${planFlow}/cycle`, {});
  assert.equal(cycle.status, 200);
  assert.equal((await cycle.json()).status, 'in_progress');

  const mat = await cIn.api('POST', `/api/patients/treatment-plans/${planFlow}/materials`, { inventoryItemId: item.id, qty: 2 });
  assert.equal(mat.status, 201);
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty, 98, 'stock deducted by the in-scope consumption');
  const matFlowId = (await mat.json()).id;
  assert.equal((await cIn.api('DELETE', `/api/patients/treatment-plans/${planFlow}/materials/${matFlowId}`)).status, 200, 'in-scope material delete');
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty, 100, 'stock restored');

  assert.equal((await cIn.api('DELETE', `/api/patients/${pFlow}/conditions/${condFlowId}`)).status, 200, 'in-scope med-record delete');

  // Plan delete needs patients:full — the related admin performs it.
  assert.equal((await cAdmIn.api('DELETE', `/api/patients/treatment-plans/${planFlow}`)).status, 200);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM treatment_plans WHERE id = ?').get(planFlow).c, 0, 'the plan is really gone');

  // AUDIT-01: the previously-unaudited destructive routes now leave a trail
  // (same logActivity text patterns — canaries only, no extra PHI).
  const logHas = (fragment) => t.db.prepare('SELECT COUNT(*) AS c FROM activity_log WHERE action LIKE ?').get(`%${fragment}%`).c >= 1;
  assert.ok(logHas('«S13-FLOW-BYTES»'), 'file delete logged');
  assert.ok(logHas('طرح درمان «S13-FLOW-PLAN» را از پرونده'), 'plan delete logged');
  assert.ok(logHas('S13-FLOW-PLAN» را به «in_progress»'), 'status-cycle change logged');
  assert.ok(logHas('S13-FLOW-COND» را از پروندهٔ پزشکی'), 'med-record delete logged');
  assert.ok(logHas('«S13-ماده» مصرف‌شده در درمان «S13-FLOW-PLAN»'), 'material delete logged');
});

test('encounter authorship (scope source 4) is enough to write the patient\'s clinical data', async () => {
  const res = await cEnc.api('POST', `/api/patients/${pEnc}/conditions`, { value: 'S13-ENC-COND' });
  assert.equal(res.status, 201);
  assert.ok(t.db.prepare('SELECT 1 FROM patient_conditions WHERE patient_id = ? AND value = ?').get(pEnc, 'S13-ENC-COND'));
});

test('X4: first medical-history intake keeps the module gate; an existing row is scope-bounded', async () => {
  // No row yet: docStr1 has no relation and cannot even READ the history…
  assert.equal((await cStr1.api('GET', `/api/patients/${pX4}/medical-history`)).status, 403, 'read still needs the relation');
  // …but the FIRST intake is allowed on the module gate alone (OD-S06-06).
  const first = await cStr1.api('PUT', `/api/patients/${pX4}/medical-history`, { data: { chiefComplaint: { category: 'checkup' } } });
  assert.equal(first.status, 200);
  assert.equal((await cStr1.api('GET', `/api/patients/${pX4}/medical-history`)).status, 200, 'the recorder reads it back (source 5)');

  // A second stranger updating the EXISTING row: 403, nothing written.
  const before = tableFingerprints();
  const stranger = await cStr2.api('PUT', `/api/patients/${pX4}/medical-history`, { data: { chiefComplaint: { category: 'pain' } } });
  assert.equal(stranger.status, 403);
  assert.equal((await stranger.json()).error, WRITE_SCOPE_DENIED);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'the denied update changed nothing');

  // The recorder may keep editing (in scope through updated_by).
  const again = await cStr1.api('PUT', `/api/patients/${pX4}/medical-history`, { data: { chiefComplaint: { category: 'pain' } } });
  assert.equal(again.status, 200);

  // Input validation keeps running in front of the gate: even an out-of-scope
  // caller gets the plain 400 for a malformed document, not the scope 403.
  assert.equal((await cStr2.api('PUT', `/api/patients/${pX4}/medical-history`, { data: { diagnosis: {} } })).status, 400);
});

test('AUDIT-01: the three formerly false-success deletes answer 404 for unknown ids — never {ok:true}', async () => {
  const calls = [
    [cIn, 'DELETE', `/api/patients/${pFix}/conditions/999999`],
    [cIn, 'DELETE', `/api/patients/${pFix}/files/999999`],
    [cAdmIn, 'DELETE', '/api/patients/treatment-plans/999999'],
  ];
  for (const [c, method, url] of calls) {
    const before = tableFingerprints();
    const res = await c.api(method, url, undefined);
    assert.equal(res.status, 404, `${method} ${url}`);
    const body = await res.json();
    assert.ok(body.error && !body.ok, `${url} answers an error, never ok:true`);
    assert.deepEqual(changedTables(before, tableFingerprints()), [], `${method} ${url} must leave the DB untouched`);
  }

  // Belongs-to-that-patient verification: a real row reached through the
  // WRONG patient's path finds nothing and answers 404, rows survive.
  const before = tableFingerprints();
  const m1 = await cIn.api('DELETE', `/api/patients/${pOther}/conditions/${condFix.id}`);
  assert.equal(m1.status, 404, 'a condition of pFix under pOther\'s path is not found');
  const m2 = await cIn.api('DELETE', `/api/patients/${pOther}/files/${fileFix.id}`);
  assert.equal(m2.status, 404, 'a file of pFix under pOther\'s path is not found');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'mismatched deletes changed nothing');
  assert.ok(t.db.prepare('SELECT 1 FROM patient_conditions WHERE id = ?').get(condFix.id), 'the condition survived');
  assert.ok(t.db.prepare('SELECT 1 FROM patient_files WHERE id = ?').get(fileFix.id), 'the file survived');
});

test('input guards keep their exact semantics in front of the scope gate (400/404 unchanged)', async () => {
  const before = tableFingerprints();
  assert.equal((await cIn.api('POST', `/api/patients/${pFix}/conditions`, {})).status, 400, 'missing value');
  assert.equal((await cIn.api('POST', `/api/patients/${pFix}/history`, {})).status, 400, 'missing title');
  assert.equal((await cIn.api('POST', `/api/patients/${pFix}/treatment-plans`, {})).status, 400, 'missing treatment');
  assert.equal((await cIn.api('PUT', `/api/patients/${pFix}/tooth-chart/99`, { status: 'caries' })).status, 400, 'invalid tooth number — even for the in-scope editor');
  assert.equal((await cOut.api('PUT', `/api/patients/${pFix}/tooth-chart/99`, { status: 'caries' })).status, 400, 'input validation still precedes the scope gate');
  assert.equal((await cIn.api('POST', `/api/patients/treatment-plans/${planFix}/materials`, { inventoryItemId: item.id, qty: 0 })).status, 400, 'invalid qty');
  assert.equal((await cIn.api('POST', `/api/patients/treatment-plans/${planFix}/materials`, { inventoryItemId: 999999, qty: 1 })).status, 404, 'unknown inventory item');

  // Nonexistent patient: the creators keep answering 404 (existence check
  // before the scope gate — unchanged semantics), with no echo.
  for (const url of [
    '/api/patients/999999/conditions',
    '/api/patients/999999/history',
    '/api/patients/999999/files',
    '/api/patients/999999/treatment-plans',
  ]) {
    const payload = url.endsWith('/history') ? { title: 'S13-GHOST' } : url.endsWith('/files') ? { name: 'S13-GHOST' } : url.endsWith('/conditions') ? { value: 'S13-GHOST' } : { treatment: 'S13-GHOST', cost: 1 };
    const res = await cOut.api('POST', url, payload);
    assert.equal(res.status, 404, `POST ${url}`);
    assert.equal((JSON.stringify(await res.json())).includes('S13-GHOST'), false, 'no payload echo');
  }
  assert.equal((await cOut.api('PUT', '/api/patients/999999/tooth-chart/36', { status: 'caries' })).status, 404, 'unknown patient on the chart');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'all the rejected inputs changed nothing');
});

test('denial bodies leak no patient names and no clinical canaries', async () => {
  const samples = [
    await cOut.api('POST', `/api/patients/${pFix}/conditions`, { value: 'S13-PROBE' }),
    await cAdm.api('DELETE', `/api/patients/treatment-plans/${planFix}`),
    await cStr2.api('PUT', `/api/patients/${pX4}/medical-history`, { data: { chiefComplaint: { category: 'checkup' } } }),
    await cOut.api('PUT', `/api/patients/${pFix}/tooth-chart/36`, { status: 'filling' }),
  ];
  for (const res of samples) {
    assert.equal(res.status, 403, 'expected the scope denial');
    const text = JSON.stringify(await res.json());
    assert.equal(text.includes(NAME_FIX) || text.includes(NAME_OTHER), false, 'no patient name in the error');
    assert.equal(text.includes(PLAN_SECRET) || text.includes('S13-PROBE'), false, 'no clinical payload echo');
  }
});
