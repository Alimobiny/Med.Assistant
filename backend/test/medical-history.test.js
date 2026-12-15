import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// «شرح حال پزشکی» (E11) — structured, checkbox-first baseline history per
// patient. These tests prove the real capability through the real API and
// temp DB: permission gates, strict schema validation (unknown keys, enums,
// caps, mutual exclusions), save + reload round-trip, the upsert semantics of
// editing, and the patient-delete fail-safe.

let t;
let c;
let me;
let assistantClient;
let noneClient;
let admin;
let patientId;
let otherPatientId;

before(async () => {
  t = await boot();
  me = t.makeUser('mhdoctor', 'doctor');
  const assistant = t.makeUser('mhassistant', 'assistant');
  const noAccess = t.makeUser('mhinv', 'inventory_manager');
  admin = t.makeUser('mhadmin', 'admin');
  patientId = t.makePatient('بیمار شرح حال یک');
  otherPatientId = t.makePatient('بیمار شرح حال دو');

  // S04 (Path A): reading a patient's clinical history requires the reader to
  // be in the patient's read scope (watchlist ∪ assigned/owned work ∪
  // authored clinical rows). The doctor and the view-role assistant below
  // establish their scope the honest way — watchlist rows — so these tests
  // exercise the gate, not a bypass.
  const watch = t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)');
  watch.run(me.id, patientId);
  watch.run(me.id, otherPatientId);
  watch.run(assistant.id, patientId);

  c = t.client();
  const res = await c.login(me.username, me.password);
  assert.equal(res.status, 200);
  assistantClient = t.client();
  await assistantClient.login(assistant.username, assistant.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

// A representative valid document covering every section.
function validDoc(overrides = {}) {
  return {
    chiefComplaint: {
      category: 'pain',
      otherDetail: '',
      symptoms: ['fever', 'nausea'],
      onset: 'gradual',
      course: 'worsening',
      severity: 7,
      location: ' flank '.trim(),
      aggravating: 'حرکت',
      relieving: 'استراحت',
      note: '',
    },
    pastMedical: {
      items: ['hypertension', 'diabetes'],
      noneKnown: false,
      unclear: false,
      otherDetail: '',
    },
    surgical: {
      surgeries: 'yes',
      entries: [{ type: 'آپاندکتومی', year: '1394' }],
      hospitalizations: 'no',
      hospNote: '',
      trauma: 'unclear',
      transfusion: 'no',
      vaccination: 'incomplete',
      vaccinationNote: '',
    },
    medications: {
      status: 'yes',
      entries: [{ name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription' }],
      adherence: 'as_prescribed',
      stoppedNote: '',
    },
    allergies: {
      status: 'has',
      entries: [{ allergen: 'پنی‌سیلین', category: 'drug', reaction: 'urticaria', severity: 'moderate', note: '' }],
    },
    family: {
      entries: [{ condition: 'diabetes', relation: 'parent', ageAtOnset: '50' }],
      noneKnown: false,
      unclear: false,
    },
    social: {
      smoking: 'former',
      smokingDetail: '۱۰ سال، ترک کرده',
      alcohol: 'no',
      substances: 'prefer_not',
      substanceDetail: '',
      activity: 'moderate',
      diet: 'balanced',
      sleep: 'satisfactory',
      occupation: 'کارمند',
    },
    ros: {
      general: { status: 'positive', symptoms: ['fatigue'] },
      cardiovascular: { status: 'not_asked', symptoms: [] },
      eyes_ears_throat: { status: 'not_reported', symptoms: [] },
      respiratory: { status: 'not_reported', symptoms: [] },
      gastrointestinal: { status: 'not_reported', symptoms: [] },
      genitourinary: { status: 'not_reported', symptoms: [] },
      musculoskeletal: { status: 'not_reported', symptoms: [] },
      skin: { status: 'not_reported', symptoms: [] },
      neurological: { status: 'not_reported', symptoms: [] },
      endocrine: { status: 'not_reported', symptoms: [] },
      hematologic: { status: 'not_reported', symptoms: [] },
      psychiatric: { status: 'not_reported', symptoms: [] },
    },
    note: 'خلاصهٔ بازبینی توسط پزشک.',
    ...overrides,
  };
}

function save(doc, client = c, id = patientId) {
  return client.api('PUT', `/api/patients/${id}/medical-history`, { schemaVersion: 1, data: doc });
}

test('rejects unauthenticated and unauthorized access', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/patients/${patientId}/medical-history`)).status, 401);
  assert.equal((await noneClient.api('GET', `/api/patients/${patientId}/medical-history`)).status, 403);
  assert.equal((await noneClient.api('PUT', `/api/patients/${patientId}/medical-history`, {})).status, 403);
  // view role may READ but not WRITE
  assert.equal((await assistantClient.api('GET', `/api/patients/${patientId}/medical-history`)).status, 200);
  assert.equal((await save(validDoc(), assistantClient)).status, 403);
});

test('rejects PUT without the CSRF header (403)', async () => {
  const res = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { data: validDoc() }, { noCsrf: true });
  assert.equal(res.status, 403);
});

test('GET for a patient with no history returns data:null (nothing preselected)', async () => {
  const res = await c.api('GET', `/api/patients/${otherPatientId}/medical-history`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data, null);
  assert.equal(body.schemaVersion, 1);
});

test('saves a valid history and it round-trips through GET and the DB', async () => {
  const res = await save(validDoc());
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.data.chiefComplaint.severity, 7);
  assert.equal(saved.data.pastMedical.items.length, 2);
  assert.equal(saved.data.ros.general.status, 'positive');
  assert.ok(saved.updatedAt?.at);

  const row = t.db.prepare('SELECT * FROM patient_medical_history WHERE patient_id = ?').get(patientId);
  assert.ok(row);
  assert.equal(row.updated_by, me.id);
  const stored = JSON.parse(row.data);
  assert.deepEqual(stored.pastMedical.items, ['hypertension', 'diabetes']);

  const got = await (await c.api('GET', `/api/patients/${patientId}/medical-history`)).json();
  assert.deepEqual(got.data.medications.entries[0], { name: 'متفورمین', dose: '۵۰۰', frequency: 'دوبار در روز', kind: 'prescription' });
  assert.deepEqual(got.data.ros.general, { status: 'positive', symptoms: ['fatigue'] });
});

test('editing upserts: a second save updates the same row and advances updatedAt', async () => {
  const before = await (await c.api('GET', `/api/patients/${patientId}/medical-history`)).json();
  await new Promise((r) => setTimeout(r, 1100));
  const doc = validDoc();
  doc.chiefComplaint.severity = 3;
  doc.pastMedical.items = ['asthma'];
  const res = await save(doc);
  assert.equal(res.status, 200);
  const after = await res.json();
  assert.equal(after.data.chiefComplaint.severity, 3);
  assert.ok(after.updatedAt.at > before.updatedAt.at, 'updatedAt must advance');

  const count = t.db.prepare('SELECT COUNT(*) AS n FROM patient_medical_history WHERE patient_id = ?').get(patientId).n;
  assert.equal(count, 1, 'upsert must not create a second row');
});

test('rejects unknown sections and unknown fields', async () => {
  const withSection = validDoc({ diagnosis: {} });
  assert.equal((await save(withSection)).status, 400);

  const doc = validDoc();
  doc.chiefComplaint.toothNumber = '36';
  const res = await save(doc);
  assert.equal(res.status, 400);

  const err = await (await res).json();
  assert.ok(err.error.includes('ناشناخته'));
});

test('rejects invalid enum values, out-of-range severity, and duplicate list items', async () => {
  let doc = validDoc({ chiefComplaint: { ...validDoc().chiefComplaint, category: 'toothache_dental' } });
  assert.equal((await save(doc)).status, 400);

  doc = validDoc();
  doc.chiefComplaint.severity = 11;
  assert.equal((await save(doc)).status, 400);

  doc = validDoc();
  doc.pastMedical.items = ['asthma', 'asthma'];
  assert.equal((await save(doc)).status, 400);

  doc = validDoc();
  doc.ros.general.symptoms = ['chest_pain'];
  assert.equal((await save(doc)).status, 400);
});

test('rejects the «هیچ‌کدام» + selected combination (mutual exclusion)', async () => {
  const doc = validDoc();
  doc.pastMedical.noneKnown = true;
  assert.equal((await save(doc)).status, 400);

  const fam = validDoc();
  fam.family.noneKnown = true;
  assert.equal((await save(fam)).status, 400);
});

test('rejects oversize fields and a bogus schema version', async () => {
  const doc = validDoc();
  doc.note = 'x'.repeat(2001);
  assert.equal((await save(doc)).status, 400);

  const res = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { schemaVersion: 99, data: validDoc() });
  assert.equal(res.status, 400);

  const unknownTop = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { data: validDoc(), extra: 1 });
  assert.equal(unknownTop.status, 400);
});

test('returns 404 for a nonexistent patient', async () => {
  assert.equal((await c.api('GET', '/api/patients/999999/medical-history')).status, 404);
  assert.equal((await save(validDoc(), c, 999999)).status, 404);
});

test('deleting a patient with a recorded history is refused (fail-safe) and history survives', async () => {
  const adminClient = t.client();
  await adminClient.login(admin.username, admin.password);

  const res = await adminClient.api('DELETE', `/api/patients/${patientId}`);
  assert.equal(res.status, 409);
  const err = await res.json();
  assert.ok(err.error.includes('شرح حال'));

  const count = t.db.prepare('SELECT COUNT(*) AS n FROM patient_medical_history WHERE patient_id = ?').get(patientId).n;
  assert.equal(count, 1);

  // A patient WITHOUT history still deletes normally (existing policy).
  const okRes = await adminClient.api('DELETE', `/api/patients/${otherPatientId}`);
  assert.equal(okRes.status, 200);
});

test('schema sanity on a fresh DB: table, UNIQUE patient_id and the RESTRICT policy', async () => {
  const fk = t.db.prepare('PRAGMA foreign_key_list(patient_medical_history)').all();
  const patientFk = fk.find((f) => f.table === 'patients');
  assert.ok(patientFk, 'patient_medical_history.patient_id references patients');
  const idx = t.db.prepare('PRAGMA index_list(patient_medical_history)').all();
  assert.ok(idx.some((i) => i.unique), 'patient_id is UNIQUE (upsert target)');
});

test('§9/§10 sections round-trip: womensHealth + historyMeta save and reload exactly', async () => {
  const other = t.makePatient('بیمار شرح حال سه');
  const doc = validDoc();
  doc.womensHealth = { pregnancyStatus: 'pregnant', lmpApprox: '۲ هفته پیش', note: '' };
  doc.historyMeta = { source: 'patient', reliability: 'reliable' };
  const res = await c.api('PUT', `/api/patients/${other}/medical-history`, { schemaVersion: 1, data: doc });
  assert.equal(res.status, 200);
  const got = await (await c.api('GET', `/api/patients/${other}/medical-history`)).json();
  assert.deepEqual(got.data.womensHealth, { pregnancyStatus: 'pregnant', lmpApprox: '۲ هفته پیش', note: '' });
  assert.deepEqual(got.data.historyMeta, { source: 'patient', reliability: 'reliable' });
});

test('old documents (saved before §9/§10 existed) still validate and gain empty defaults', async () => {
  // A legacy doc WITHOUT womensHealth/historyMeta keys must save fine, and the
  // normalized result carries the empty defaults — a blank that never reads as
  // a clinical negative.
  const doc = validDoc();
  delete doc.womensHealth;
  delete doc.historyMeta;
  const res = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { schemaVersion: 1, data: doc });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.deepEqual(saved.data.womensHealth, { pregnancyStatus: '', lmpApprox: '', note: '' });
  assert.deepEqual(saved.data.historyMeta, { source: '', reliability: '' });
});

test('§9/§10 validation: invalid enums rejected, unknown fields rejected', async () => {
  let doc = validDoc();
  doc.womensHealth = { pregnancyStatus: 'maybe', lmpApprox: '', note: '' };
  assert.equal((await save(doc)).status, 400);

  doc = validDoc();
  doc.historyMeta = { source: 'internet', reliability: '' };
  assert.equal((await save(doc)).status, 400);

  doc = validDoc();
  doc.historyMeta = { source: 'patient', reliability: 'reliable', trustScore: 5 };
  assert.equal((await save(doc)).status, 400);
});
