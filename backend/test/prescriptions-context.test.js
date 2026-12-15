import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { PM_ITEMS, PM_ITEM_LABELS } from '../src/modules/medical-history/schema.js';

// M17 (2026-12 review) — «یک منبع حقیقت برای نسخه». The review's P0: the
// prescription engine read ONLY the legacy free-text tables
// (patient_allergies / patient_medications / patient_conditions), while the
// newer structured history form (شرح حال پزشکی, migration 024) and the
// problem list (037) kept their own copies. An allergy entered in the
// structured form raised NO warning at prescribing time. clinicalContext()
// now merges all three recorders, and a finished course drops out of the
// «active» set instead of staying there forever.
//
// Scope: the doctor authors one encounter per patient (S04 scope source 4),
// the same way prescriptions.test.js does it.

let t;
let c;
let doctor;

const AMOX = 'آموکسی‌سیلین';
const IBU = 'ایبوپروفن';
const WARFARIN = 'وارفارین';

async function inScopePatient(name) {
  const id = t.makePatient(name);
  const enc = await c.api('POST', '/api/encounters', { patientId: id, chiefComplaint: 'ویزیت مرور نسخه', status: 'completed' });
  assert.equal(enc.status, 201);
  return id;
}

// Save (a partial) structured history document — validateHistory fills every
// untouched section with its defaults, so only the section under test is sent.
async function putHistory(patientId, data) {
  const res = await c.api('PUT', `/api/patients/${patientId}/medical-history`, { data });
  assert.equal(res.status, 200, `history save: ${res.status}`);
}

async function check(patientId, drugName) {
  const res = await c.api('POST', '/api/prescriptions/check', { patientId, drugName });
  assert.equal(res.status, 200, `check: ${res.status}`);
  return res.json();
}

async function listRx(patientId) {
  const res = await c.api('GET', `/api/prescriptions?patientId=${patientId}`);
  assert.equal(res.status, 200);
  return res.json();
}

async function saveRx(patientId, drugName, extra = {}) {
  const res = await c.api('POST', '/api/prescriptions', { patientId, drugName, ...extra });
  assert.equal(res.status, 201, `save ${drugName}: ${res.status}`);
  return res.json();
}

const kinds = (warnings) => warnings.map((w) => `${w.kind}:${w.severity}`).sort();

before(async () => {
  t = await boot();
  doctor = t.makeUser('ctxdoc', 'doctor');
  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
});

after(async () => {
  await t.stop();
});

test('PM_ITEM_LABELS covers every structured past-medical item — a new key without a label would be invisible to the engine', () => {
  assert.deepEqual(Object.keys(PM_ITEM_LABELS).sort(), [...PM_ITEMS].sort());
  for (const label of Object.values(PM_ITEM_LABELS)) {
    assert.ok(label.trim().length > 0);
    assert.match(label, /[\u0600-\u06FF]/, 'Persian label');
  }
});

test('P0: an allergy recorded ONLY in the structured history now warns — the legacy table stays empty', async () => {
  const patientId = await inScopePatient('حساسیت فقط در شرح حال');
  await putHistory(patientId, {
    allergies: { status: 'has', entries: [{ allergen: AMOX, category: 'drug', reaction: 'urticaria', severity: 'moderate', note: '' }] },
  });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_allergies WHERE patient_id = ?').get(patientId).n, 0, 'nothing in the legacy table');

  const out = await check(patientId, AMOX);
  assert.deepEqual(kinds(out.warnings), ['drug-allergy:major']);
  assert.ok(out.warnings[0].title.includes('حساسیت ثبت‌شده به همین دارو'));

  // The list banner carries the merged string, so the doctor sees what the
  // engine saw.
  const { allergies } = await listRx(patientId);
  assert.deepEqual(allergies, [AMOX]);
});

test('a structured DRUG allergy reaches its class siblings too (penicillin → ampicillin)', async () => {
  const patientId = await inScopePatient('حساسیت کلاسی');
  await putHistory(patientId, {
    allergies: { status: 'has', entries: [{ allergen: AMOX, category: 'drug', reaction: 'urticaria', severity: 'mild', note: '' }] },
  });
  const out = await check(patientId, 'آمپی‌سیلین');
  assert.deepEqual(kinds(out.warnings), ['drug-allergy:major']);
  assert.ok(out.warnings[0].title.includes('کلاس پنی‌سیلینی'));
});

test('food and latex entries in the structured history are NOT drug allergies', async () => {
  const patientId = await inScopePatient('حساسیت غذایی');
  await putHistory(patientId, {
    allergies: {
      status: 'has',
      entries: [
        { allergen: AMOX, category: 'food', reaction: 'gi_symptoms', severity: 'mild', note: '' },
        { allergen: 'لاتکس', category: 'latex_other', reaction: 'urticaria', severity: 'mild', note: '' },
      ],
    },
  });
  assert.deepEqual((await check(patientId, AMOX)).warnings, []);
  assert.deepEqual((await listRx(patientId)).allergies, []);
});

test('a medication recorded ONLY in the structured history joins the active set (warfarin × ibuprofen)', async () => {
  const patientId = await inScopePatient('دارو فقط در شرح حال');
  await putHistory(patientId, {
    medications: { status: 'yes', entries: [{ name: WARFARIN, dose: '۵ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' }] },
  });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patient_medications WHERE patient_id = ?').get(patientId).n, 0);

  const out = await check(patientId, IBU);
  assert.deepEqual(kinds(out.warnings), ['drug-drug:major']);
  assert.equal(out.context.activeCount, 1);
});

test('a structured past-medical item warns through its bilingual label (CKD → NSAID)', async () => {
  const patientId = await inScopePatient('بیماری زمینه‌ای ساختاریافته');
  await putHistory(patientId, { pastMedical: { items: ['ckd'], noneKnown: false, unclear: false } });

  const out = await check(patientId, IBU);
  assert.deepEqual(kinds(out.warnings), ['drug-condition:major']);
  const { conditions } = await listRx(patientId);
  assert.ok(conditions.some((s) => s.includes('نارسایی کلیه')), `label present in the banner: ${JSON.stringify(conditions)}`);
});

test('an active problem written in the clinician\'s own words is a condition for the engine; a resolved one is history', async () => {
  const patientId = await inScopePatient('مسئله به‌عنوان بیماری زمینه‌ای');
  const created = await c.api('POST', '/api/problems', { patientId, title: 'فشار خون بالا', status: 'active' });
  assert.equal(created.status, 201);
  const problemId = (await created.json()).id;

  assert.deepEqual(kinds((await check(patientId, IBU)).warnings), ['drug-condition:moderate']);

  // Resolving the problem retires the warning with it.
  const resolved = await c.api('PUT', `/api/problems/${problemId}`, { status: 'resolved' });
  assert.equal(resolved.status, 200, `resolve: ${resolved.status}`);
  assert.deepEqual((await check(patientId, IBU)).warnings, []);
});

test('a recorded pregnancy drives the pregnancy rules; «unclear» or «not pregnant» never does', async () => {
  const pregnant = await inScopePatient('بیمار باردار');
  await putHistory(pregnant, { womensHealth: { pregnancyStatus: 'pregnant', lmpApprox: '', note: '' } });
  const out = await check(pregnant, 'انالاپریل');
  assert.equal(out.pregnant, true);
  assert.deepEqual(kinds(out.warnings), ['drug-condition:contraindicated']);

  for (const status of ['unclear', 'not_pregnant']) {
    const id = await inScopePatient(`بارداری ${status}`);
    await putHistory(id, { womensHealth: { pregnancyStatus: status, lmpApprox: '', note: '' } });
    assert.deepEqual((await check(id, 'انالاپریل')).warnings, [], status);
  }
});

test('the same allergy in BOTH forms is one chart string, not two', async () => {
  const patientId = await inScopePatient('حساسیت تکراری');
  assert.equal((await c.api('POST', `/api/patients/${patientId}/allergies`, { value: AMOX })).status, 201);
  await putHistory(patientId, {
    allergies: { status: 'has', entries: [{ allergen: AMOX, category: 'drug', reaction: 'urticaria', severity: 'mild', note: '' }] },
  });
  assert.deepEqual((await listRx(patientId)).allergies, [AMOX]);
  assert.deepEqual(kinds((await check(patientId, AMOX)).warnings), ['drug-allergy:major']);
});

test('a finished course leaves the active set; a chronic row of the same age stays', async () => {
  const patientId = await inScopePatient('پایان دورهٔ مصرف');
  const short = await saveRx(patientId, WARFARIN, { durationDays: 7 });
  const chronic = await saveRx(patientId, 'آتورواستاتین', { durationDays: 30 });
  // Both still inside their course: the pair is live.
  const before = await saveRx(patientId, IBU);
  assert.ok(before.warnings.some((w) => w.kind === 'drug-drug' && w.severity === 'major'), 'warfarin × ibuprofen fires while the course runs');

  // Roll the two rows back: the 7-day course is long finished, the 30-day
  // one still has days left.
  const today = new Date();
  const iso = (daysAgo) => {
    const d = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - daysAgo * 86400000);
    return d.toISOString().slice(0, 10);
  };
  t.db.prepare('UPDATE prescriptions SET started_at = ? WHERE id = ?').run(iso(40), short.id);
  t.db.prepare('UPDATE prescriptions SET started_at = ? WHERE id = ?').run(iso(10), chronic.id);

  const { prescriptions, activeWarnings } = await listRx(patientId);
  const shortRow = prescriptions.find((p) => p.id === short.id);
  const chronicRow = prescriptions.find((p) => p.id === chronic.id);
  assert.equal(shortRow.courseEnded, true, 'the finished course is flagged');
  assert.equal(shortRow.status, 'active', 'the stored status is untouched — closing it stays the clinician\'s call');
  assert.match(shortRow.courseLastDay, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(chronicRow.courseEnded, false, 'the 30-day course (10 days in) is still running');

  assert.deepEqual(
    activeWarnings.filter((w) => w.kind === 'drug-drug'),
    [],
    'the stale warfarin pair is gone from the standing warnings'
  );

  // A new candidate is checked against the CURRENT picture only.
  const after = await check(patientId, 'سیلدنافیل');
  assert.equal(after.context.finishedCount, 1, 'the finished row is reported as context, not silently dropped');
  assert.ok(!after.warnings.some((w) => w.kind === 'drug-drug'), 'no partner left to interact with');
});

test('the patient portal lists only courses that have not run out', async () => {
  const { activePrescriptionsForPatient } = await import('../src/modules/portal/queries.js');
  const patientId = await inScopePatient('پرتال و پایان دوره');
  const finished = await saveRx(patientId, 'آزیترومایسین', { durationDays: 3 });
  const chronic = await saveRx(patientId, 'متفورمین', {});
  const d = new Date();
  const past = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - 60 * 86400000).toISOString().slice(0, 10);
  t.db.prepare('UPDATE prescriptions SET started_at = ? WHERE id = ?').run(past, finished.id);
  t.db.prepare('UPDATE prescriptions SET started_at = ? WHERE id = ?').run(past, chronic.id);

  const shown = activePrescriptionsForPatient(patientId).map((r) => r.id);
  assert.deepEqual(shown, [chronic.id], 'the chronic row (no duration) is still shown, the finished one is not');
});
