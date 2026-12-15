import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { boot, randomPassword, patientFilesDir } from './helpers.js';

// S05 (مسیر A): the remaining PHI read surfaces follow the caller's patient
// read scope — clinical file bytes, the detail payload's clinical sub-objects,
// per-patient treatment plans (+ the per-plan materials deep link), and the
// treatments section of the Excel export. Demographics stay module-gated.

let t;
let pA, pB;
let docA; // doctor with an encounter on pA (scope source: encounters.created_by)
let nurseB; // assistant watching pB (scope source: patient_watchlist)
let fileA = {}, fileB = {};
let planA, planB;
const FILE_BYTES = Buffer.from('S05-scope-png-payload-0123456789abcdef');
const TREAT_A = 'SECRET-TREAT-PA';
const TREAT_B = 'SECRET-TREAT-PB';
const NAME_A = 'بیمار-سطح-پا';
const NAME_B = 'بیمار-سطح-پب';

const FILES_ROOT = path.resolve(patientFilesDir);

// Seed a file row + on-disk byte payload under the clinical-files root. The
// filename is server-shaped hex (same shape the upload route generates) and
// the resolved path is containment-checked against the root before any write.
function seedFile(patientId, label) {
  const name = `p${patientId}_0_${crypto.randomBytes(4).toString('hex')}.png`;
  const abs = path.resolve(FILES_ROOT, name);
  if (!abs.startsWith(FILES_ROOT + path.sep)) throw new Error('seed filename escaped the files root');
  fs.writeFileSync(abs, FILE_BYTES);
  const info = t.db
    .prepare('INSERT INTO patient_files (patient_id, name, file_type, icon, file_path, mime) VALUES (?, ?, ?, ?, ?, ?)')
    .run(patientId, label, 'رادیوگرافی', 'radiology', name, 'image/png');
  return { id: Number(info.lastInsertRowid), path: abs };
}

function seedPlan(patientId, treatment) {
  const info = t.db
    .prepare(
      `INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '11', ?, 100, 'proposed', '2026-10-01')`
    )
    .run(patientId, treatment);
  return Number(info.lastInsertRowid);
}

// Inflate every deflate entry of the hand-rolled xlsx ZIP so assertions can
// grep the sheet XML (the writer uses inline strings, method 8).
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
  pA = t.makePatient(NAME_A);
  pB = t.makePatient(NAME_B);

  docA = t.makeUser('doc_scope_a', 'doctor', randomPassword());
  t.db
    .prepare(`INSERT INTO encounters (patient_id, encounter_date, chief_complaint, clinical_note, created_by, status) VALUES (?, '2026-10-01', 'c', 'n', ?, 'completed')`)
    .run(pA, docA.id);

  nurseB = t.makeUser('nurse_watch_b', 'assistant', randomPassword());
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(nurseB.id, pB);

  fileA = seedFile(pA, 'رادیو پا');
  fileB = seedFile(pB, 'رادیو پب');
  planA = seedPlan(pA, TREAT_A);
  planB = seedPlan(pB, TREAT_B);
});

after(async () => {
  fs.rmSync(fileA.path, { force: true });
  fs.rmSync(fileB.path, { force: true });
  await t.stop();
});

test('out-of-scope patients:view: file bytes, treatment plans and materials deep link all deny', async () => {
  const u = t.makeUser('acc_no_scope', 'accountant', randomPassword());
  const c = t.client();
  await c.login(u.username, u.password);

  const fileRes = await c.api('GET', `/api/patients/${pA}/files/${fileA.id}/content`);
  assert.equal(fileRes.status, 403, 'file content is scope-bounded');

  const plansRes = await c.api('GET', `/api/patients/${pA}/treatment-plans`);
  assert.equal(plansRes.status, 403, 'treatment plans are scope-bounded');

  const matRes = await c.api('GET', `/api/patients/treatment-plans/${planA}/materials`);
  assert.equal(matRes.status, 403, 'materials deep link cannot bypass the per-patient bound');

  const foreignPlan = await c.api('GET', `/api/patients/treatment-plans/${planB}/materials`);
  assert.equal(foreignPlan.status, 403);
});

test('out-of-scope patients:view: detail keeps demographics but clinical sub-objects arrive empty', async () => {
  const u = t.makeUser('acc_detail', 'accountant', randomPassword());
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/api/patients/${pA}`);
  assert.equal(res.status, 200, 'demographics stay module-gated (front-desk split)');
  const detail = await res.json();
  assert.equal(detail.name, NAME_A);
  for (const key of ['conditions', 'allergies', 'medications', 'history', 'files', 'doctors']) {
    assert.deepEqual(detail[key], [], `${key} must be empty for an out-of-scope caller`);
  }
});

test('in-scope doctor (encounter on pA): file streams byte-identical, plans and materials readable', async () => {
  const c = t.client();
  await c.login(docA.username, docA.password);

  const fileRes = await c.api('GET', `/api/patients/${pA}/files/${fileA.id}/content`);
  assert.equal(fileRes.status, 200);
  assert.ok(FILE_BYTES.equals(Buffer.from(await fileRes.arrayBuffer())), 'byte-identical content');

  const plansRes = await c.api('GET', `/api/patients/${pA}/treatment-plans`);
  assert.equal(plansRes.status, 200);
  const plans = await plansRes.json();
  assert.ok(plans.some((p) => p.treatment === TREAT_A), 'own plan is listed');

  const matRes = await c.api('GET', `/api/patients/treatment-plans/${planA}/materials`);
  assert.equal(matRes.status, 200, 'in-scope deep link works');

  const detailRes = await c.api('GET', `/api/patients/${pA}`);
  const detail = await detailRes.json();
  assert.ok(detail.files.length >= 1, 'in-scope caller sees the file list');
});

test('watchlist grants the read scope (self-service source): assistant watches pB', async () => {
  const c = t.client();
  await c.login(nurseB.username, nurseB.password);

  const fileRes = await c.api('GET', `/api/patients/${pB}/files/${fileB.id}/content`);
  assert.equal(fileRes.status, 200);

  const detailRes = await c.api('GET', `/api/patients/${pB}`);
  const detail = await detailRes.json();
  assert.ok(detail.files.length >= 1, 'watchlisted patient files are listed');
});

test('unknown plan id denies the same way (no existence signal)', async () => {
  const c = t.client();
  await c.login(docA.username, docA.password);
  const res = await c.api('GET', '/api/patients/treatment-plans/999999/materials');
  assert.equal(res.status, 403);
});

test('Excel export: treatments section follows the caller patient read scope', async () => {
  const c = t.client();
  await c.login(docA.username, docA.password); // scope: pA only

  const res = await c.api('GET', '/api/reports/export?sections=treatments');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const buffer = Buffer.from(await res.arrayBuffer());
  assert.equal(buffer.subarray(0, 2).toString('latin1'), 'PK', 'xlsx zip container');

  const text = xlsxText(buffer);
  assert.ok(text.includes(TREAT_A), 'in-scope treatment row exported');
  assert.ok(!text.includes(TREAT_B), "out-of-scope patient treatment row is dropped");
  assert.ok(text.includes(NAME_A), 'in-scope patient name exported');
  assert.ok(!text.includes(NAME_B), 'out-of-scope patient name absent from the workbook');
});

test('Excel export: a role with reports:view but zero scope exports an empty treatments sheet', async () => {
  const u = t.makeUser('acc_export', 'accountant', randomPassword());
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', '/api/reports/export?sections=treatments');
  assert.equal(res.status, 200);
  const text = xlsxText(Buffer.from(await res.arrayBuffer()));
  assert.ok(!text.includes(TREAT_A) && !text.includes(TREAT_B), 'no treatment rows without scope');
});
