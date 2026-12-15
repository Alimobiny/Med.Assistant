import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot } from './helpers.js';

// S13 — «هویت بیمارِ ویزیت» (OD-S11-02) + write scope on PUT (OD-S11-01).
// Until S13 the encounters module split gates by direction: reads were
// patient-scope bounded while the write paths followed the module gate only
// (patients:edit), and validateBody accepted a patientId on update which
// updateEncounter wrote — pinned as fact in clinical-module-writes-s11.test.js
// (reception retarget). This file pins the hardened behavior:
//   * PUT with a DIFFERENT patientId → 400, static Persian message, DB
//     byte-identical, the row keeps its patient, and the target patient's
//     name never appears in the denial;
//   * PUT with the SAME patientId as the current row → a normal edit;
//   * PUT now also requires the patient relationship (inPatientScope) → 403
//     for a patients:edit holder with no relation, DB byte-identical; the
//     author passes through scope source 4 (encounters.created_by);
//   * POST /api/encounters keeps the X2 exception: a stranger with
//     patients:edit may still CREATE the encounter (the create itself
//     establishes the relationship) and then edit their own row;
//   * regressions: 404 unknown id, view-only 403, anonymous 401 (anon-CSRF
//     pattern) and ordinary field validation are unchanged.

const SCOPE_DENIED = 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.';
const NAME_A = 'بیمار-س۱۳-ویزیت-الف';
const NAME_B = 'بیمار-س۱۳-ویزیت-ب-محرمانه';

let t;
let pA, pB;
let author, stranger, viewer;
let cAuthor, cStranger, cViewer;
let encA;

// Anonymous-but-CSRF-passing client options: a matching dc_csrf cookie+header
// pair lets the request through the csrf layer (double-submit) so the test
// reaches the auth layer of the write path itself (401).
const ANON_CSRF = { extraCookie: 'dc_csrf=s13-anon', headers: { 'X-CSRF-Token': 's13-anon' } };

// Whole-database fingerprint (every user table's rows, hashed) — a denied
// write must leave nothing behind anywhere, not just its target row.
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

before(async () => {
  t = await boot();
  pA = t.makePatient(NAME_A);
  pB = t.makePatient(NAME_B);

  author = t.makeUser('s13_encauth', 'doctor'); // authors the fixture encounter → source 4 scope on pA
  stranger = t.makeUser('s13_encstrg', 'doctor'); // patients:edit, zero patient relations anywhere
  viewer = t.makeUser('s13_encview', 'assistant'); // patients:view only

  cAuthor = t.client(); cStranger = t.client(); cViewer = t.client();
  for (const [c, u] of [[cAuthor, author], [cStranger, stranger], [cViewer, viewer]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }

  // The author's encounter on pA through the real API (created_by = author).
  const res = await cAuthor.api('POST', '/api/encounters', {
    patientId: pA,
    date: '2026-10-10',
    time: '09:00',
    chiefComplaint: 'S13-CC',
    clinicalNote: 'S13-SECRET-NOTE',
    assessment: 'S13-ASSESS',
    plan: 'S13-PLAN',
    followUp: '',
    status: 'draft',
  });
  assert.equal(res.status, 201);
  encA = await res.json();
  assert.equal(t.db.prepare('SELECT created_by FROM encounters WHERE id = ?').get(encA.id).created_by, author.id);
});

after(async () => {
  await t.stop();
});

test('retarget refused: PUT with a different patientId → 400, DB byte-identical, patient unchanged, no name leak', async () => {
  const before = tableFingerprints();
  const res = await cAuthor.api('PUT', `/api/encounters/${encA.id}`, { patientId: pB });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.error.includes('تغییر بیمارِ ویزیت مجاز نیست'), 'the fixed Persian refusal message');
  const text = JSON.stringify(body);
  assert.equal(text.includes(NAME_B), false, 'the attempted target patient is never named');
  assert.equal(text.includes(NAME_A), false, 'no patient name in the denial at all');
  assert.equal(text.includes('S13-'), false, 'no clinical payload echo');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'a refused retarget writes nothing anywhere');

  const row = t.db.prepare('SELECT patient_id, clinical_note, created_by FROM encounters WHERE id = ?').get(encA.id);
  assert.equal(row.patient_id, pA, 'the row keeps its patient');
  assert.equal(row.clinical_note, 'S13-SECRET-NOTE', 'the note is untouched');
  assert.equal(row.created_by, author.id, 'authorship is untouched');

  const read = await (await cAuthor.api('GET', `/api/encounters/${encA.id}`)).json();
  assert.equal(read.patientId, pA, 'GET /:id confirms the patient did not move');
  assert.equal(read.patientName, NAME_A);
});

test('other retarget shapes are refused the same way — string ids and nonexistent targets get the identity 400, not an oracle', async () => {
  for (const bad of [String(pB), pB + 1, 999999]) {
    const before = tableFingerprints();
    const res = await cAuthor.api('PUT', `/api/encounters/${encA.id}`, { patientId: bad });
    assert.equal(res.status, 400, `patientId=${bad}`);
    const body = await res.json();
    assert.ok(body.error.includes('تغییر بیمارِ ویزیت مجاز نیست'), `patientId=${bad} gets the identity message, not a 404 existence signal`);
    assert.deepEqual(changedTables(before, tableFingerprints()), []);
  }
  assert.equal(t.db.prepare('SELECT patient_id FROM encounters WHERE id = ?').get(encA.id).patient_id, pA);
});

test('PUT naming the CURRENT patientId is a harmless normal edit', async () => {
  const res = await cAuthor.api('PUT', `/api/encounters/${encA.id}`, {
    patientId: pA,
    clinicalNote: 'S13-EDITED-SAME-PATIENT',
    followUp: 'کنترل یک هفته بعد',
  });
  assert.equal(res.status, 200, 'the guard itself must not reject the equal value');
  const body = await res.json();
  assert.equal(body.patientId, pA);
  assert.equal(body.patientName, NAME_A);
  assert.equal(body.clinicalNote, 'S13-EDITED-SAME-PATIENT');
  assert.equal(t.db.prepare('SELECT patient_id, clinical_note FROM encounters WHERE id = ?').get(encA.id).patient_id, pA);
});

test('out-of-scope doctor (patients:edit, no relation) PUTs the note → 403, DB byte-identical, read scope unchanged', async () => {
  const before = tableFingerprints();
  const res = await cStranger.api('PUT', `/api/encounters/${encA.id}`, { clinicalNote: 'S13-OUT-REWRITE' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, SCOPE_DENIED, 'same denial text as every scoped clinical surface');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'the refused edit leaves nothing behind');
  assert.equal(t.db.prepare('SELECT clinical_note FROM encounters WHERE id = ?').get(encA.id).clinical_note, 'S13-EDITED-SAME-PATIENT');

  // Reads keep their S04 boundary for the stranger.
  assert.equal((await cStranger.api('GET', `/api/encounters/${encA.id}`)).status, 403);

  // Scope answers BEFORE the identity guard: the out-of-scope editor gets one
  // uniform denial whether or not the payload tries a retarget — no way to
  // probe patient ids through the two guards' difference.
  const beforeOracle = tableFingerprints();
  assert.equal((await cStranger.api('PUT', `/api/encounters/${encA.id}`, { patientId: pB })).status, 403);
  assert.deepEqual(changedTables(beforeOracle, tableFingerprints()), []);
});

test('the encounter author edits it successfully (source 4 self-scope) with the existing audit style', async () => {
  const before = tableFingerprints();
  const res = await cAuthor.api('PUT', `/api/encounters/${encA.id}`, { status: 'completed', clinicalNote: 'S13-AUTHOR-FINAL' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'completed');
  assert.equal(body.clinicalNote, 'S13-AUTHOR-FINAL');
  assert.deepEqual(changedTables(before, tableFingerprints()).sort(), ['activity_log', 'encounters'], 'a successful edit changes exactly the row and its audit line');

  // Audit honesty (existing logActivity shape): the line names the editor and
  // the record's REAL patient — never a retarget target, because none can succeed.
  const log = t.db.prepare('SELECT user_id, action, icon FROM activity_log ORDER BY id DESC').get();
  assert.equal(log.user_id, author.id);
  assert.equal(log.icon, 'edit');
  assert.ok(log.action.includes(`«${NAME_A}»`), 'the audit names the encounter\'s true patient');
  assert.ok(log.action.includes('ویرایش'));
  assert.equal(log.action.includes(NAME_B), false);
});

test('X2: a stranger with patients:edit may still CREATE an encounter — and then edit their own row', async () => {
  // The create stays module-gated only (the documented X2 exception): the
  // stranger has no relation to pB whatsoever, yet the intake succeeds.
  const res = await cStranger.api('POST', '/api/encounters', {
    patientId: pB,
    chiefComplaint: 'S13-STRANGER-INTAKE',
    clinicalNote: 'S13-STRANGER-NOTE',
    status: 'draft',
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.patientId, pB);
  assert.equal(t.db.prepare('SELECT created_by FROM encounters WHERE id = ?').get(body.id).created_by, stranger.id);

  // The create itself established the relationship (source 4): the author CAN PUT.
  const put = await cStranger.api('PUT', `/api/encounters/${body.id}`, { clinicalNote: 'S13-STRANGER-EDIT' });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).clinicalNote, 'S13-STRANGER-EDIT');

  // …and the boundary is per-patient: pA is still foreign to the stranger,
  // so the other author's encounter on pA stays out of reach.
  assert.equal((await cStranger.api('PUT', `/api/encounters/${encA.id}`, { clinicalNote: 'S13-CROSS' })).status, 403);
});

test('regression: 404 unknown id, view-only 403, anonymous 401 (anon-CSRF) — DB untouched', async () => {
  assert.equal((await cAuthor.api('PUT', '/api/encounters/999999', { clinicalNote: 'S13-GHOST' })).status, 404);
  const ghost = await cAuthor.api('PUT', '/api/encounters/999999', { clinicalNote: 'S13-GHOST' });
  assert.equal((JSON.stringify(await ghost.json())).includes('S13-GHOST'), false, 'no payload echo');

  let before = tableFingerprints();
  assert.equal((await cViewer.api('PUT', `/api/encounters/${encA.id}`, { clinicalNote: 'S13-VIEW' })).status, 403, 'view-only role keeps the module 403');
  assert.deepEqual(changedTables(before, tableFingerprints()), []);

  const anon = t.client();
  before = tableFingerprints();
  assert.equal((await anon.api('PUT', `/api/encounters/${encA.id}`, { clinicalNote: 'S13-ANON' }, ANON_CSRF)).status, 401, 'csrf echo passes, auth refuses');
  assert.deepEqual(changedTables(before, tableFingerprints()), []);
});

test('regression: ordinary field validation on PUT is unchanged', async () => {
  const attempts = [
    { clinicalNote: 'x'.repeat(10001) }, // over-length text
    { chiefComplaint: 'y'.repeat(501) },
    { status: 'bogus' }, // invalid status value
    { date: '2026-02-31' }, // impossible calendar date
    { time: '25:00' }, // invalid 24h time
    { diagnose: 'بیماری' }, // unknown body field
    { patientId: 0 }, // malformed patient value → the old «بیمار را انتخاب کنید.» path, not the identity guard
  ];
  for (const body of attempts) {
    const before = tableFingerprints();
    const res = await cAuthor.api('PUT', `/api/encounters/${encA.id}`, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(changedTables(before, tableFingerprints()), [], JSON.stringify(body));
  }
  // POST-side validation is unchanged too.
  assert.equal((await cAuthor.api('POST', '/api/encounters', { patientId: pA, diagnose: 'بیماری' })).status, 400);
  assert.equal((await cAuthor.api('POST', '/api/encounters', { chiefComplaint: 'x'.repeat(501), patientId: pA })).status, 400);
});
