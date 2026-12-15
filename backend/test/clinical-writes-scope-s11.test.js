import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot, patientFilesDir } from './helpers.js';

// S11 → S13 (updated at the S12-B decision lock): characterization of the
// WRITE paths for per-patient clinical sub-objects (routes/patients.js).
// The S04/S05 patient read scope guards the READS (tooth chart, file bytes,
// plans, materials — phi-surface-s05.test.js). Until S11 the writes were
// module-gated only (patients:edit/full) — the recorded S05/S06 design; S11
// pinned that former behavior as observed fact. S13 (OD-S11-01, decision
// doc 01_S12B_DECISIONS.md) deliberately REVERSED it: every write/delete on
// an existing patient's clinical sub-objects now also requires a valid
// patient relationship (inPatientScope / planOwnerInScope), admin included.
//
// These tests pin the real behavior — nothing here is weakened to look green:
//  * the negative layers that DO exist: anonymous 401, patients:none 403 and
//    patients:view-without-edit 403 leave the whole database byte-identical;
//  * existence checks answer 404 with no side effects and no name leakage —
//    including the plan/material deep links that used to return a silent
//    {ok:true} no-op (AUDIT-01 closed the false-success gap);
//  * out-of-scope module holders are DENIED (403) on writes and destructive
//    routes alike, with before/after table diffs proving nothing landed;
//  * writing is NOT a scope source for these tables: an unrelated writer
//    still cannot read the clinical surfaces (reads stay scope-bounded).

let t;
let pIn, pOther;
let docIn, docOut, asst, invm, admin;
let cIn, cOut, cAsst, cInv, cAdm;
let condIn, allerIn, medIn, fileIn, condOther, fileOther;
let planIn, planMat, planOther, item;
const NAME_IN = 'بیمار-س۱۱-داخل-دامنه';
const NAME_OTHER = 'بیمار-س۱۱-بیرون-دامنه';

// Clinical-files root, resolved once. Upload assertions only ever touch a
// path the upload route ITSELF stored in this same test run, and every read
// goes through the same containment check phi-surface-s05.test.js uses.
const FILES_ROOT = path.resolve(patientFilesDir);
function containedFilePath(storedName) {
  const abs = path.resolve(FILES_ROOT, storedName);
  if (abs !== FILES_ROOT && !abs.startsWith(FILES_ROOT + path.sep)) {
    throw new Error(`stored file path escaped the clinical-files root: ${storedName}`);
  }
  return abs;
}

// Anonymous-but-CSRF-passing client options: a matching dc_csrf cookie+header
// pair lets the request through the csrf layer (csrf.js double-submit) so the
// test reaches the auth layer of the write path itself (401, not the csrf 403
// an empty-handed anonymous POST would get first).
const ANON_CSRF = { extraCookie: 'dc_csrf=s11-anon', headers: { 'X-CSRF-Token': 's11-anon' } };

// Whole-database fingerprint (every user table's rows, hashed). The mission
// requires negative tests to compare DB state before/after a request, not
// only its status code — a denied write must leave nothing behind anywhere.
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

// Hand-rolled multipart body — POST /:id/files is the only multipart write in
// the module and no prior test needed one.
function multipartBody(fields, file) {
  const boundary = `----s11${crypto.randomBytes(8).toString('hex')}`;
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

// Every write path under test in this file (routes/patients.js), aimed at
// real fixture rows so a gate failure is the ONLY thing that can stop them.
function writeTargets() {
  return [
    ['POST', `/api/patients/${pIn}/conditions`, { value: 'S11-SWEEP' }],
    ['DELETE', `/api/patients/${pIn}/conditions/${condIn.id}`, undefined],
    ['POST', `/api/patients/${pIn}/allergies`, { value: 'S11-SWEEP' }],
    ['DELETE', `/api/patients/${pIn}/allergies/${allerIn.id}`, undefined],
    ['POST', `/api/patients/${pIn}/medications`, { value: 'S11-SWEEP' }],
    ['DELETE', `/api/patients/${pIn}/medications/${medIn.id}`, undefined],
    ['POST', `/api/patients/${pIn}/history`, { title: 'S11-SWEEP' }],
    ['POST', `/api/patients/${pIn}/files`, { name: 'S11-SWEEP' }],
    ['DELETE', `/api/patients/${pIn}/files/${fileIn.id}`, undefined],
    ['PUT', `/api/patients/${pIn}/tooth-chart/36`, { status: 'caries' }],
    ['POST', `/api/patients/${pIn}/treatment-plans`, { treatment: 'S11-SWEEP', cost: 1 }],
    ['PUT', `/api/patients/treatment-plans/${planIn}`, { cost: 999 }],
    ['PATCH', `/api/patients/treatment-plans/${planIn}/cycle`, {}],
    ['POST', `/api/patients/treatment-plans/${planIn}/materials`, { inventoryItemId: item.id, qty: 1 }],
    ['DELETE', `/api/patients/treatment-plans/${planIn}/materials/999999`, undefined],
    ['DELETE', `/api/patients/treatment-plans/${planIn}`, undefined],
  ];
}

const uploadedForCleanup = [];

before(async () => {
  t = await boot();
  pIn = t.makePatient(NAME_IN);
  pOther = t.makePatient(NAME_OTHER);

  docIn = t.makeUser('s11_docin', 'doctor'); // authored an encounter on pIn → in scope
  docOut = t.makeUser('s11_docout', 'doctor'); // zero responsibility rows → out of scope everywhere
  asst = t.makeUser('s11_asst', 'assistant'); // patients:view only
  invm = t.makeUser('s11_invm', 'inventory_manager'); // patients:none
  admin = t.makeUser('s11_adm', 'admin'); // patients:full, no clinical relations

  cIn = t.client(); cOut = t.client(); cAsst = t.client(); cInv = t.client(); cAdm = t.client();
  for (const [c, u] of [[cIn, docIn], [cOut, docOut], [cAsst, asst], [cInv, invm], [cAdm, admin]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }

  // docIn's read scope on pIn comes from an authored encounter (source 4,
  // utils/patientScope.js) — seeded directly so the fixture writes nothing
  // to activity_log behind the tests' backs.
  t.db
    .prepare(`INSERT INTO encounters (patient_id, encounter_date, chief_complaint, clinical_note, created_by, status) VALUES (?, '2026-10-01', 'S11', 'S11-SECRET-NOTE', ?, 'completed')`)
    .run(pIn, docIn.id);

  // Real sub-object rows on both patients for the delete paths.
  condIn = { id: Number(t.db.prepare('INSERT INTO patient_conditions (patient_id, value) VALUES (?, ?)').run(pIn, 'S11-COND-IN').lastInsertRowid) };
  allerIn = { id: Number(t.db.prepare('INSERT INTO patient_allergies (patient_id, value) VALUES (?, ?)').run(pIn, 'S11-ALLERGY-IN').lastInsertRowid) };
  medIn = { id: Number(t.db.prepare('INSERT INTO patient_medications (patient_id, value) VALUES (?, ?)').run(pIn, 'S11-MED-IN').lastInsertRowid) };
  fileIn = { id: Number(t.db.prepare(`INSERT INTO patient_files (patient_id, name, file_type, icon) VALUES (?, 'S11-FILE-IN', 'مدرک', 'description')`).run(pIn).lastInsertRowid) };
  condOther = { id: Number(t.db.prepare('INSERT INTO patient_conditions (patient_id, value) VALUES (?, ?)').run(pOther, 'S11-COND-OTHER').lastInsertRowid) };
  fileOther = { id: Number(t.db.prepare(`INSERT INTO patient_files (patient_id, name, file_type, icon) VALUES (?, 'S11-FILE-OTHER', 'مدرک', 'description')`).run(pOther).lastInsertRowid) };

  const planSeed = t.db.prepare(
    `INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '11', ?, 100, 'proposed', '2026-10-01')`
  );
  planIn = Number(planSeed.run(pIn, 'S11-SECRET-PLAN-IN').lastInsertRowid);
  planMat = Number(planSeed.run(pIn, 'S11-PLAN-MAT').lastInsertRowid);
  planOther = Number(planSeed.run(pOther, 'S11-PLAN-OTHER').lastInsertRowid);

  item = {
    id: Number(t.db.prepare(`INSERT INTO inventory_items (name, qty, unit, price) VALUES ('S11-ماده', 10, 'عدد', 5)`).run().lastInsertRowid),
  };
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

test('write sweep — patients:none (inventory_manager): 403 everywhere, DB byte-identical', async () => {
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

test('out-of-scope editor is denied (OD-S11-01): condition/allergy/medication/history/file writes leave the DB byte-identical', async () => {
  // docOut has no relationship with pIn whatsoever. S13 added the write-scope
  // gate to these module-gated-only routes; the denial must be a clean 403
  // with the whole database byte-identical.
  const before = tableFingerprints();
  assert.equal((await cOut.api('POST', `/api/patients/${pIn}/conditions`, { value: 'S11-OUT-CONDITION' })).status, 403);
  assert.equal((await cOut.api('POST', `/api/patients/${pIn}/allergies`, { value: 'S11-OUT-ALLERGY' })).status, 403);
  assert.equal((await cOut.api('POST', `/api/patients/${pIn}/medications`, { value: 'S11-OUT-MED' })).status, 403);
  assert.equal((await cOut.api('POST', `/api/patients/${pIn}/history`, { title: 'S11-OUT-HISTORY' })).status, 403);
  assert.equal((await cOut.api('POST', `/api/patients/${pIn}/files`, { name: 'S11-OUT-FILE-META' })).status, 403);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'denied writes leave no trace anywhere');

  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM patient_conditions WHERE patient_id = ? AND value = ?').get(pIn, 'S11-OUT-CONDITION').c, 0, 'no condition row landed');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM patient_files WHERE patient_id = ? AND name = ?').get(pIn, 'S11-OUT-FILE-META').c, 0, 'no file-metadata row landed');
});

test('out-of-scope editor is denied on the tooth chart and the treatment-plan writes/deep links', async () => {
  const before = tableFingerprints();
  const planCostBefore = t.db.prepare('SELECT cost FROM treatment_plans WHERE id = ?').get(planIn).cost;
  const tooth = await cOut.api('PUT', `/api/patients/${pIn}/tooth-chart/36`, { status: 'caries' });
  assert.equal(tooth.status, 403);

  const plan = await cOut.api('POST', `/api/patients/${pIn}/treatment-plans`, { treatment: 'S11-OUT-PLAN', cost: 50 });
  assert.equal(plan.status, 403);
  // A denied POST never yields the id the later calls would target — probe the
  // deep links against the seeded plans instead (both belong to pIn).
  assert.equal((await cOut.api('PUT', `/api/patients/treatment-plans/${planIn}`, { cost: 999 })).status, 403);
  assert.equal((await cOut.api('PATCH', `/api/patients/treatment-plans/${planIn}/cycle`, {})).status, 403);

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no chart/plan table moved');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM tooth_records WHERE patient_id = ? AND tooth_number = 36').get(pIn).c, 0, 'no tooth record landed');
  assert.equal(t.db.prepare('SELECT cost FROM treatment_plans WHERE id = ?').get(planIn).cost, planCostBefore, 'plan cost untouched');
});

test('out-of-scope editor cannot upload real file bytes (multipart): no disk write under the clinical-files dir', async () => {
  const png = Buffer.from('89504e470d0a1a0a-s11-out-of-scope-png-bytes');
  const filesBefore = new Set(fs.existsSync(FILES_ROOT) ? fs.readdirSync(FILES_ROOT) : []);
  const { body, headers } = multipartBody(
    { fileType: 'رادیوگرافی', name: 'S11-OUT-FILE-BYTES' },
    { filename: 's11.png', mime: 'image/png', data: png }
  );
  const res = await cOut.api('POST', `/api/patients/${pIn}/files`, body, { headers });
  assert.equal(res.status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM patient_files WHERE patient_id = ? AND name = ?').get(pIn, 'S11-OUT-FILE-BYTES').c, 0, 'no DB row landed');
  const filesAfter = new Set(fs.existsSync(FILES_ROOT) ? fs.readdirSync(FILES_ROOT) : []);
  assert.deepEqual([...filesAfter].filter((f) => !filesBefore.has(f)), [], 'no bytes were written to the clinical-files dir');
});

test('out-of-scope editor cannot consume inventory through the plan-materials deep link (qty + movement untouched)', async () => {
  const qtyBefore = t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty;
  const before = tableFingerprints();
  const res = await cOut.api('POST', `/api/patients/treatment-plans/${planMat}/materials`, { inventoryItemId: item.id, qty: 3 });
  assert.equal(res.status, 403);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no consumption, no movement');
  assert.equal(t.db.prepare('SELECT qty FROM inventory_items WHERE id = ?').get(item.id).qty, qtyBefore, 'stock untouched');
  const movement = t.db.prepare('SELECT COUNT(*) AS c FROM inventory_movements WHERE item_id = ? AND patient_id = ?').get(item.id, pIn).c;
  assert.equal(movement, 0, 'no movement row names the out-of-scope patient');
});

test('destructive writes: view 403; edit 403; out-of-scope admin (full) is ALSO denied — no role bypass; unknown plan id answers 404', async () => {
  assert.equal((await cAsst.api('DELETE', `/api/patients/${pIn}/conditions/${condIn.id}`)).status, 403, 'view-only cannot delete a condition');
  assert.equal((await cOut.api('DELETE', `/api/patients/treatment-plans/${planMat}`)).status, 403, 'patients:edit cannot delete a plan (full required)');

  const before = tableFingerprints();
  const res = await cAdm.api('DELETE', `/api/patients/treatment-plans/${planMat}`);
  assert.equal(res.status, 403, 'admin holds zero patient scope on pIn — the module level alone no longer decides (OD-S11-01)');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'plan, materials and stock all untouched');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS c FROM treatment_plans WHERE id = ?').get(planMat).c, 1, 'the plan survived');

  // AUDIT-01: the false-success no-op is closed — an unknown id is a 404, not
  // a silent {ok:true}.
  const beforeNoop = tableFingerprints();
  const noop = await cAdm.api('DELETE', '/api/patients/treatment-plans/999999');
  assert.equal(noop.status, 404);
  assert.deepEqual(changedTables(beforeNoop, tableFingerprints()), [], 'nothing happened');
});

test('out-of-scope editor cannot delete another patient\'s rows: mismatched ids answer 404, matching ids answer 403 — nothing is destroyed', async () => {
  // The DELETE statements filter on (id AND patient_id); with S13 a mismatched
  // pair is a 404 (record-with-this-patient not found) and a matching pair is
  // a scope denial (403) — either way every row survives.
  const before = tableFingerprints();
  const r1 = await cOut.api('DELETE', `/api/patients/${pIn}/conditions/${condOther.id}`);
  assert.equal(r1.status, 404);
  assert.ok(t.db.prepare('SELECT 1 FROM patient_conditions WHERE id = ?').get(condOther.id), 'pOther\'s condition survived the mismatch');
  const r2 = await cOut.api('DELETE', `/api/patients/${pIn}/files/${fileOther.id}`);
  assert.equal(r2.status, 404);
  assert.ok(t.db.prepare('SELECT 1 FROM patient_files WHERE id = ?').get(fileOther.id), 'pOther\'s file row survived the mismatch');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'both mismatched deletes changed nothing at all');

  // …and the MATCHING patient id is a scope denial too: the destructive gap
  // (module-gate-only deletes) is closed by OD-S11-01.
  const beforeReal = tableFingerprints();
  assert.equal((await cOut.api('DELETE', `/api/patients/${pIn}/conditions/${condIn.id}`)).status, 403);
  assert.equal((await cOut.api('DELETE', `/api/patients/${pIn}/files/${fileIn.id}`)).status, 403);
  assert.deepEqual(changedTables(beforeReal, tableFingerprints()), [], 'denied deletes left nothing behind');
  assert.ok(t.db.prepare('SELECT 1 FROM patient_conditions WHERE id = ?').get(condIn.id), 'pIn\'s condition survived');
  assert.ok(t.db.prepare('SELECT 1 FROM patient_files WHERE id = ?').get(fileIn.id), 'pIn\'s file row survived');
});

test('cross-patient materials deep link: a material of planOther under planIn\'s path answers 404 and changes nothing', async () => {
  const matOther = Number(t.db
    .prepare('INSERT INTO treatment_materials (treatment_plan_id, inventory_item_id, qty, unit_cost) VALUES (?, ?, 1, 5)')
    .run(planOther, item.id).lastInsertRowid);
  const before = tableFingerprints();
  const res = await cOut.api('DELETE', `/api/patients/treatment-plans/${planIn}/materials/${matOther}`);
  assert.equal(res.status, 404);
  assert.deepEqual(changedTables(before, tableFingerprints()), []);
  assert.ok(t.db.prepare('SELECT 1 FROM treatment_materials WHERE id = ?').get(matOther), 'planOther\'s material survived');
});

test('nonexistent patient id: every creator answers 404, DB identical, error names no patient', async () => {
  const before = tableFingerprints();
  const calls = [
    ['POST', '/api/patients/999999/conditions', { value: 'S11-GHOST' }],
    ['POST', '/api/patients/999999/history', { title: 'S11-GHOST' }],
    ['POST', '/api/patients/999999/files', { name: 'S11-GHOST' }],
    ['PUT', '/api/patients/999999/tooth-chart/36', { status: 'caries' }],
    ['POST', '/api/patients/999999/treatment-plans', { treatment: 'S11-GHOST', cost: 1 }],
  ];
  for (const [method, url, body] of calls) {
    const res = await cOut.api(method, url, body);
    assert.equal(res.status, 404, `${method} ${url}`);
    const text = JSON.stringify(await res.json());
    assert.equal(text.includes('S11-GHOST'), false, 'no echo of the attempted payload');
    assert.equal(text.includes(NAME_IN) || text.includes(NAME_OTHER), false, 'no other patient is named');
  }
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'ghost writes changed nothing');
});

test('invalid tooth number: 400 guard, DB identical', async () => {
  const before = tableFingerprints();
  const res = await cOut.api('PUT', `/api/patients/${pIn}/tooth-chart/99`, { status: 'caries' });
  assert.equal(res.status, 400);
  assert.deepEqual(changedTables(before, tableFingerprints()), []);
});

test('writing does NOT grant the read scope: after his own writes, docOut still cannot read pIn\'s clinical surfaces', async () => {
  // patientScope.js sources 1–5 are watchlist/tasks/requests/encounters/
  // medical-history — conditions, plans, files and tooth records are not
  // sources, so the writer stays a non-reader (the S05 read/write asymmetry).
  assert.equal((await cOut.api('GET', `/api/patients/${pIn}/tooth-chart`)).status, 403);
  assert.equal((await cOut.api('GET', `/api/patients/${pIn}/treatment-plans`)).status, 403);
  const detail = await cOut.api('GET', `/api/patients/${pIn}`);
  assert.equal(detail.status, 200, 'demographics stay module-gated');
  const body = await detail.json();
  assert.deepEqual(body.conditions, [], 'clinical sub-objects arrive empty out of scope');
});

test('positive control: the in-scope editor writes and reads normally', async () => {
  const res = await cIn.api('POST', `/api/patients/${pIn}/conditions`, { value: 'S11-IN-SCOPE-CONDITION' });
  assert.equal(res.status, 201);
  assert.equal((await cIn.api('GET', `/api/patients/${pIn}/tooth-chart`)).status, 200);
  assert.equal((await cIn.api('GET', `/api/patients/${pIn}/treatment-plans`)).status, 200);
});

test('denial bodies leak no patient names and no clinical canaries', async () => {
  const samples = [
    await cAsst.api('DELETE', `/api/patients/${pIn}/conditions/${allerIn.id}`),
    await cInv.api('POST', `/api/patients/${pIn}/treatment-plans`, { treatment: 'S11-PROBE', cost: 1 }),
    await cOut.api('DELETE', `/api/patients/treatment-plans/${planOther}`),
    await cOut.api('GET', `/api/patients/${pOther}/tooth-chart`),
  ];
  for (const res of samples) {
    const text = JSON.stringify(await res.json());
    assert.ok([403, 404].includes(res.status), `expected a denial, got ${res.status}`);
    assert.equal(text.includes(NAME_IN) || text.includes(NAME_OTHER), false, 'no patient name in the error');
    assert.equal(text.includes('S11-SECRET-PLAN') || text.includes('S11-PROBE'), false, 'no clinical payload echo');
  }
});
