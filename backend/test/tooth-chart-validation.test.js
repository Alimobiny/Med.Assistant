import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
// The frontend's chart vocabulary — a pure constants module (no React, no
// fetch), imported here for ONE purpose: to pin the two copies together. The
// drift this guards against was real: the backend had no whitelist, and the
// scope tests were writing «filled»/«decay» — words the UI has no swatch for,
// so such a tooth was silently drawn as healthy.
import { TOOTH_STATUS } from '../../frontend/src/utils/constants.js';

// M17 — the dental chart's input guards. Until now the tooth number was
// checked only as 11 ≤ n ≤ 85 (19 and 29 were stored — numbers that exist
// nowhere in a mouth) and the status was whatever text arrived.

let t;
let cDoc;
let isValidFdi, TOOTH_STATUSES;

before(async () => {
  t = await boot();
  const doctor = t.makeUser('tc_doc', 'doctor');
  cDoc = t.client();
  assert.equal((await cDoc.login(doctor.username, doctor.password)).status, 200);
  ({ isValidFdi, TOOTH_STATUSES } = await import('../src/routes/patients/tooth-chart.js'));
});

after(async () => {
  await t.stop();
});

test('ONE vocabulary, two copies: the backend whitelist is exactly the frontend\'s TOOTH_STATUS keys', () => {
  assert.deepEqual([...TOOTH_STATUSES].sort(), Object.keys(TOOTH_STATUS).sort());
});

test('FDI numbering: every real tooth passes, numbers that exist nowhere in a mouth are rejected', () => {
  const all = [];
  for (let quadrant = 1; quadrant <= 4; quadrant += 1) for (let tooth = 1; tooth <= 8; tooth += 1) all.push(quadrant * 10 + tooth);
  for (let quadrant = 5; quadrant <= 8; quadrant += 1) for (let tooth = 1; tooth <= 5; tooth += 1) all.push(quadrant * 10 + tooth);
  for (const fdi of all) assert.equal(isValidFdi(fdi), true, `FDI ${fdi}`);
  assert.equal(all.length, 52, '32 permanent + 20 deciduous');

  // The old guard (11..85) stored every one of these.
  for (const bad of [19, 29, 39, 49, 59, 69, 79, 10, 20, 56, 66, 76, 86, 99, 9, 0, 11.5, NaN, '36', null]) {
    assert.equal(isValidFdi(bad), false, `${bad} must be rejected`);
  }
});

test('the chart rejects a non-FDI tooth and a status outside the vocabulary, before any scope decision', async () => {
  const patientId = t.makePatient('بیمار گارد چارت');
  const enc = await cDoc.api('POST', '/api/encounters', { patientId, chiefComplaint: 'ویزیت گارد چارت', status: 'completed' });
  assert.equal(enc.status, 201);
  const chart = (tooth, status) => cDoc.api('PUT', `/api/patients/${patientId}/tooth-chart/${tooth}`, { status });
  const storedRows = () => t.db.prepare('SELECT COUNT(*) AS n FROM tooth_records WHERE patient_id = ?').get(patientId).n;

  assert.equal((await chart(19, 'caries')).status, 400, 'tooth 19 does not exist');
  assert.equal((await chart('0x24', 'caries')).status, 400, 'two digits, not a JavaScript number literal');
  assert.equal((await chart(36, 'filled')).status, 400, 'the old fixtures\' word is not in the vocabulary');
  assert.equal((await chart(36, 'healthy-but-different')).status, 400);
  assert.equal((await chart(36, undefined)).status, 400);
  assert.equal((await chart(36, ['caries'])).status, 400);
  assert.equal(storedRows(), 0, 'nothing stored by a rejected request');

  // Every word of the vocabulary is accepted, permanent and deciduous alike.
  for (const status of Object.keys(TOOTH_STATUS)) {
    assert.equal((await chart(36, status)).status, 200, status);
    assert.equal((await chart(74, status)).status, 200, `deciduous 74 / ${status}`);
  }
  assert.equal((await chart(36, 'healthy')).status, 200, 'healthy clears the row');
  assert.equal(storedRows(), 1, 'only the deciduous record is left');
});

test('the guards keep their order: unknown patient 404, bad tooth 400, then the write scope 403', async () => {
  const patientId = t.makePatient('بیمار ترتیب گارد');
  const stranger = t.makeUser('tc_stranger', 'doctor');
  const cOut = t.client();
  assert.equal((await cOut.login(stranger.username, stranger.password)).status, 200);

  assert.equal((await cOut.api('PUT', '/api/patients/999999/tooth-chart/36', { status: 'caries' })).status, 404);
  assert.equal((await cOut.api('PUT', `/api/patients/${patientId}/tooth-chart/99`, { status: 'caries' })).status, 400, 'input validation still precedes scope');
  // A valid request from a doctor with no relation to the patient is denied by the scope.
  assert.equal((await cOut.api('PUT', `/api/patients/${patientId}/tooth-chart/36`, { status: 'caries' })).status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM tooth_records WHERE patient_id = ?').get(patientId).n, 0);
});
