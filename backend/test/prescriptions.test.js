import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// نسخه‌ها (migration 039) — the end-to-end flow: the doctor opens the check
// screen (drug vs the patient's active prescriptions + free-text meds +
// allergies/conditions) → saves (warnings echoed on the save response,
// informational only) → the list re-surfaces standing warnings over the
// current active set → PATCH closes/cancels. Scope gates every operation
// (creation and /check included — the doctor's scope comes from encounter
// authorship, the S13 lesson: create the encounter FIRST), the module gate
// holds for view-only users, and unknown fields are rejected everywhere.

// Drug names / allergy string the engine's interactions data knows — see
// modules/prescriptions/interactions.json (engine-owned).
const SULFA_ALLERGY = 'حساسیت به سولفونامیدها';
const SULFA_DRUG = 'کوتریموکسازول';
const WARFARIN = 'وارفارین';
const IBUPROFEN = 'ایبوپروفن';
const ASPIRIN_MED = 'آسپرین';

const WRITE_DENIED = 'شما اجازهٔ ثبت یا ویرایش اطلاعات بالینی این بیمار را ندارید.';
const READ_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';

let t;
let c; // in-scope doctor (encounter author — S04 scope source 4)
let strangerClient; // doctor with the same module grant but ZERO patient relation
let viewerClient; // assistant (patients:view) delegated a task → read scope only
let noneClient; // inventory_manager — patients:none
let doctor;
let patientId;
let warfarinId;

before(async () => {
  t = await boot();
  doctor = t.makeUser('rxdoc', 'doctor');
  const stranger = t.makeUser('rxstranger', 'doctor');
  const assistant = t.makeUser('rxasst', 'assistant');
  const noAccess = t.makeUser('rxinv', 'inventory_manager');
  patientId = t.makePatient('بیمار نسخه‌ها');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  strangerClient = t.client();
  await strangerClient.login(stranger.username, stranger.password);
  viewerClient = t.client();
  await viewerClient.login(assistant.username, assistant.password);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);

  // S13 lesson: the encounter comes FIRST — authoring it is what puts the
  // doctor inside the patient's scope (encounters.created_by, source 4).
  const enc = await c.api('POST', '/api/encounters', { patientId, chiefComplaint: 'ویزیت نسخه', status: 'completed' });
  assert.equal(enc.status, 201);
  // The assistant is delegated a task on the patient → read scope (source 2).
  await c.api('POST', '/api/lab-followup/tasks', { patientId, title: 'کار واگذاری برای دامنهٔ خواندن', dueDate: '2026-11-10', assignedTo: assistant.id });

  // The patient's allergies/conditions/free-text meds via the API
  // sub-resources (doctor in scope) — the same data /check must merge.
  assert.equal((await c.api('POST', `/api/patients/${patientId}/allergies`, { value: SULFA_ALLERGY })).status, 201);
  assert.equal((await c.api('POST', `/api/patients/${patientId}/conditions`, { value: 'فشار خون بالا' })).status, 201);
});

after(async () => {
  await t.stop();
});

test('rejects unauthenticated, module-less, CSRF-less and patient-less calls', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', `/api/prescriptions?patientId=${patientId}`)).status, 401);
  assert.equal((await noneClient.api('GET', `/api/prescriptions?patientId=${patientId}`)).status, 403);
  assert.equal((await c.api('POST', '/api/prescriptions/check', { patientId, drugName: 'x' }, { noCsrf: true })).status, 403);
  assert.equal((await c.api('GET', '/api/prescriptions')).status, 400, 'patientId is required');
});

test('check flags a sulfa candidate against the recorded allergy (major, drug-allergy)', async () => {
  const res = await c.api('POST', '/api/prescriptions/check', { patientId, drugName: SULFA_DRUG });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.warnings));
  const hit = body.warnings.find((w) => w.kind === 'drug-allergy' && w.severity === 'major');
  assert.ok(hit, 'a major drug-allergy warning is present');
  assert.ok(typeof body.known === 'boolean');
  assert.equal(body.context.allergyCount >= 1, true);
  assert.equal(body.context.activeCount, 0, 'nothing active yet — the allergy is the only signal');
});

test('saves a prescription: row lands active, prescribed_by recorded, warnings echoed', async () => {
  const res = await c.api('POST', '/api/prescriptions', {
    patientId,
    drugName: WARFARIN,
    dose: '۵ میلی‌گرم',
    frequency: 'روز یک بار',
    durationDays: 30,
    note: 'پایش INR',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, 'active');
  assert.equal(body.drugName, WARFARIN);
  assert.equal(body.durationDays, 30);
  assert.ok(Array.isArray(body.warnings), 'the save response carries the warnings the doctor saw');
  warfarinId = body.id;

  const row = t.db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(warfarinId);
  assert.equal(row.prescribed_by, doctor.id);
  assert.equal(row.status, 'active');
  // Clinic-LOCAL today — the UTC ISO slice flaked in the 00:00–03:30 window
  // (machine is UTC+3:30; the server stamps with the local calendar date).
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date());
  assert.ok([localToday, new Date().toISOString().slice(0, 10)].includes(row.started_at), `started_at is today (got ${row.started_at})`);
  // encounter_id stays NULL in v1 — the write path does not accept it yet.
  assert.equal(row.encounter_id, null);
});

test('check merges the active set AND the free-text meds: ibuprofen vs warfarin is major', async () => {
  // A free-text current med rides along as an active entry too.
  assert.equal((await c.api('POST', `/api/patients/${patientId}/medications`, { value: ASPIRIN_MED })).status, 201);

  const res = await c.api('POST', '/api/prescriptions/check', { patientId, drugName: IBUPROFEN });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.context.activeCount, 2, 'one active prescription row + one free-text med');
  const hit = body.warnings.find((w) => w.kind === 'drug-drug' && w.severity === 'major');
  assert.ok(hit, 'a major drug-drug warning against warfarin is present');
});

test('list re-surfaces standing warnings over the active set + the banner strings', async () => {
  // A second saved drug makes the standing pair (warfarin × ibuprofen)
  // deterministic: the sweep checks each active against the rest.
  const save = await c.api('POST', '/api/prescriptions', { patientId, drugName: IBUPROFEN, durationDays: 5 });
  assert.equal(save.status, 201);

  const res = await c.api('GET', `/api/prescriptions?patientId=${patientId}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.prescriptions.length, 2, 'newest first, both rows');
  assert.equal(body.prescriptions[0].drugName, IBUPROFEN, 'the later save is on top');
  assert.ok(Array.isArray(body.activeWarnings));
  assert.ok(
    body.activeWarnings.some((w) => w.kind === 'drug-drug' && w.severity === 'major'),
    'opening the screen re-surfaces the standing major pair'
  );
  assert.deepEqual(body.allergies, [SULFA_ALLERGY]);
  assert.deepEqual(body.conditions, ['فشار خون بالا']);
});

test('PATCH cancels; the list follows and the standing pair dissolves', async () => {
  const res = await c.api('PATCH', `/api/prescriptions/${warfarinId}/status`, { status: 'cancelled' });
  assert.equal(res.status, 200);
  const patched = await res.json();
  assert.equal(patched.status, 'cancelled');
  assert.equal(patched.statusDisplay, 'لغوشده');

  const list = await (await c.api('GET', `/api/prescriptions?patientId=${patientId}`)).json();
  const row = list.prescriptions.find((p) => p.id === warfarinId);
  assert.equal(row.status, 'cancelled', 'history stays — cancelled, never erased');
  assert.equal(list.prescriptions.some((p) => p.drugName === IBUPROFEN && p.status === 'active'), true);

  // The cancelled drug left the active set: the warfarin-based standing
  // warning must be gone (ibuprofen × aspirin may legitimately remain).
  const stillStanding = list.activeWarnings.filter((w) => w.kind === 'drug-drug' && w.severity === 'major');
  for (const w of stillStanding) {
    assert.ok(
      !(String(w.title).includes(WARFARIN) || String(w.detail).includes(WARFARIN)),
      'no standing warning still names the cancelled drug'
    );
  }
});

test('an unrelated doctor is denied on check, save AND list — writing nothing', async () => {
  const before = t.db.prepare('SELECT COUNT(*) AS n FROM prescriptions').get().n;
  const check = await strangerClient.api('POST', '/api/prescriptions/check', { patientId, drugName: 'داروی بی‌ربط' });
  assert.equal(check.status, 403);
  assert.equal((await check.json()).error, WRITE_DENIED);
  const save = await strangerClient.api('POST', '/api/prescriptions', { patientId, drugName: 'داروی بی‌ربط' });
  assert.equal(save.status, 403);
  assert.equal((await save.json()).error, WRITE_DENIED);
  const list = await strangerClient.api('GET', `/api/prescriptions?patientId=${patientId}`);
  assert.equal(list.status, 403);
  assert.equal((await list.json()).error, READ_DENIED);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM prescriptions').get().n, before, 'the denials wrote nothing');

  // A deep link by id denies the same way — no existence oracle (a missing id
  // and an out-of-scope id are indistinguishable).
  const patch = await strangerClient.api('PATCH', `/api/prescriptions/${warfarinId}/status`, { status: 'cancelled' });
  assert.equal(patch.status, 403);
  assert.equal((await strangerClient.api('PATCH', '/api/prescriptions/999999/status', { status: 'cancelled' })).status, 403);
});

test('a view-level user in scope reads the list but cannot check or save (module gate)', async () => {
  const res = await viewerClient.api('GET', `/api/prescriptions?patientId=${patientId}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).prescriptions.length, 2);
  assert.equal((await viewerClient.api('POST', '/api/prescriptions/check', { patientId, drugName: 'x' })).status, 403);
  const save = await viewerClient.api('POST', '/api/prescriptions', { patientId, drugName: 'x' });
  assert.equal(save.status, 403);
  assert.equal((await save.json()).error, 'دسترسی لازم برای این بخش را ندارید.');
});

test('strict bodies: unknown fields, empty/long drug names, bad durations, bad statuses', async () => {
  assert.equal((await c.api('POST', '/api/prescriptions/check', { patientId, drugName: 'x', severity: 'شدید' })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'x', prescriber: 'کسی' })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: '   ' })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'طولانی'.repeat(40) })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'x', durationDays: 0 })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'x', durationDays: 366 })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'x', durationDays: 1.5 })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId, drugName: 'x', note: 'ی'.repeat(501) })).status, 400);
  assert.equal((await c.api('POST', '/api/prescriptions', { patientId: 999999, drugName: 'x' })).status, 404);

  // PATCH accepts ONLY status — a reason-style extra key is rejected outright.
  assert.equal((await c.api('PATCH', `/api/prescriptions/${warfarinId}/status`, { status: 'completed', reason: 'ختم درمان' })).status, 400);
  assert.equal((await c.api('PATCH', `/api/prescriptions/${warfarinId}/status`, { status: 'active' })).status, 400);
});

test('GET /drugs: the engine dataset for autocomplete — doctor 200s, patients:none 403s', async () => {
  // Static reference data behind the module gate only — no patient scope to
  // check, exactly like every other read this module offers.
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/prescriptions/drugs')).status, 401);
  assert.equal((await noneClient.api('GET', '/api/prescriptions/drugs')).status, 403, 'inventory_manager has patients:none');

  const res = await c.api('GET', '/api/prescriptions/drugs');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.drugs) && body.drugs.length >= 250, 'the full dataset list (M6 catalog: 252 generic-only entries)');
  // M6 flip: commonDose joined the payload (standard adult dosing for the
  // form's dose prefill), and BRAND names are gone by owner directive — the
  // catalog carries Persian/Latin generics only. M7: classEffects rides
  // along (per-class common/serious adverse effects, FDA-label derived).
  // M8 flip: indication (the short Persian «کاربرد» phrase) rides along too.
  // M15: interactionCount rides along (per-drug tally of the rules the
  // دارونامه detail walks) so the list can badge drugs without N detail
  // fetches. The cross-check against the detail lives in
  // drugs-reference.test.js.
  assert.deepEqual(
    Object.keys(body.drugs[0]).sort(),
    ['class', 'classEffects', 'classLabel', 'commonDose', 'indication', 'interactionCount', 'key', 'names']
  );

  const sildenafil = body.drugs.find((d) => d.key === 'sildenafil');
  assert.ok(sildenafil, 'sildenafil is listed');
  assert.ok(sildenafil.names.includes('سیلدنافیل') && !sildenafil.names.includes('ویاگرا'), 'generic Persian name present, no brand names');
  assert.ok(typeof sildenafil.commonDose === 'string' && sildenafil.commonDose.length > 0, 'standard dose present');
  assert.equal(sildenafil.class, 'pde5-inhibitor');
  assert.ok(sildenafil.classLabel.length > 0, 'the Persian class label is present');

  // The X-tier backing drugs are exposed too (nitrates, azoles, colchicine).
  const nitro = body.drugs.find((d) => d.key === 'nitroglycerin');
  assert.ok(nitro && nitro.class === 'nitrate');
  assert.ok(body.drugs.some((d) => d.key === 'isosorbide' && d.class === 'nitrate'));
  assert.ok(body.drugs.some((d) => d.key === 'colchicine' && d.class === 'antigout'));
});
