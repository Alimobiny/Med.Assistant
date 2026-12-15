import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// 036 «علائم حیاتی ساختاریافته» — OPTIONAL structured vitals on a visit:
// bpSys/bpDia (mmHg), hr, rr, temp (°C), spo2 (%), pain (0–10 NRS) and a
// ≤200-char note, stored as validated JSON text ('' = none, never NULL).
// These tests pin: the create/edit roundtrip through the real API, every
// plausibility bound as a Persian 400 (typo guards — the doctrine pins that
// software never interprets the numbers), strict unknown-field rejection
// inside the object, explicit-null clearing, the serializer contract (detail
// always carries `vitals` parsed-or-null; the list only when non-empty), the
// ''-default for legacy/vitals-less rows, and that no permission path moved:
// the module gate and the S13 patient scope answer exactly as before.

let t;
let c;
let viewClient;
let patientId;
let encId;

before(async () => {
  t = await boot();
  const doctor = t.makeUser('encvit_doc', 'doctor');
  const viewer = t.makeUser('encvit_view', 'assistant'); // patients:view only
  patientId = t.makePatient('بیمار علائم حیاتی');

  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  viewClient = t.client();
  assert.equal((await viewClient.login(viewer.username, viewer.password)).status, 200);
});

after(async () => {
  await t.stop();
});

function validBody(overrides = {}) {
  return {
    patientId,
    date: '2026-10-15',
    chiefComplaint: 'کنترل فشار خون',
    clinicalNote: 'شرح حال ساختگی',
    status: 'draft',
    ...overrides,
  };
}

test('create stores vitals; detail returns them parsed — numbers stay numbers', async () => {
  const vitals = { bpSys: 118, bpDia: 76, hr: 72, rr: 16, temp: 37.2, spo2: 98, pain: 3, note: 'در حال استراحت' };
  const res = await c.api('POST', '/api/encounters', validBody({ vitals }));
  assert.equal(res.status, 201);
  const body = await res.json();
  encId = body.id;
  assert.deepEqual(body.vitals, vitals);

  // Storage is route-built JSON text — never null, never a bare number.
  const raw = t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals;
  assert.equal(typeof raw, 'string');
  assert.deepEqual(JSON.parse(raw), vitals);

  const detail = await (await c.api('GET', `/api/encounters/${encId}`)).json();
  assert.deepEqual(detail.vitals, vitals);
});

test('edit roundtrip: PUT replaces vitals; an absent key keeps the stored ones', async () => {
  const replaced = { bpSys: 140, bpDia: 90, hr: 88 };
  const put = await c.api('PUT', `/api/encounters/${encId}`, { vitals: replaced });
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).vitals, replaced);
  assert.deepEqual(JSON.parse(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals), replaced);

  // Omitting `vitals` on a later edit is «leave unchanged», like every other
  // optional field — the note below must not wipe the measurements.
  const touch = await c.api('PUT', `/api/encounters/${encId}`, { followUp: 'کنترل یک هفته بعد' });
  assert.equal(touch.status, 200);
  assert.deepEqual((await touch.json()).vitals, replaced);
});

test('each numeric field rejects out-of-range values with a Persian 400 — and accepts its edges', async () => {
  const bad = [
    { bpSys: 39 }, { bpSys: 301 },
    { bpDia: 19 }, { bpDia: 201 },
    { hr: 19 }, { hr: 251 },
    { rr: 3 }, { rr: 61 },
    { temp: 29.9 }, { temp: 45.1 },
    { spo2: 49 }, { spo2: 101 },
    { pain: -1 }, { pain: 11 },
  ];
  for (const vitals of bad) {
    const res = await c.api('PUT', `/api/encounters/${encId}`, { vitals });
    assert.equal(res.status, 400, JSON.stringify(vitals));
    assert.ok((await res.json()).error.length > 0);
  }
  // The bounds themselves are valid measurements (integer-valued floats too).
  const edges = await c.api('PUT', `/api/encounters/${encId}`, {
    vitals: { bpSys: 300, bpDia: 20, hr: 250.0, rr: 4, temp: 45, spo2: 100, pain: 0 },
  });
  assert.equal(edges.status, 200);
  const stored = JSON.parse(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals);
  assert.deepEqual(stored, { bpSys: 300, bpDia: 20, hr: 250, rr: 4, temp: 45, spo2: 100, pain: 0 });
});

test('bpDia must be strictly below bpSys when both are given', async () => {
  for (const [bpSys, bpDia] of [[120, 120], [110, 130]]) {
    const res = await c.api('PUT', `/api/encounters/${encId}`, { vitals: { bpSys, bpDia } });
    assert.equal(res.status, 400, `bpSys=${bpSys}/bpDia=${bpDia}`);
    assert.ok((await res.json()).error.includes('دیاستولیک'));
  }
  // Only one side given → the pair rule has nothing to say.
  assert.equal((await c.api('PUT', `/api/encounters/${encId}`, { vitals: { bpDia: 85 } })).status, 200);
});

test('strict rejection: unknown fields inside vitals, non-number values, non-object bodies, long notes', async () => {
  const before = t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals;
  const bad = [
    { bpSystolic: 120 },                                  // typo'd field name
    { bpSys: '120' },                                     // string, not a number
    { temp: '37.2' },
    { spo2: true },
    { note: 'x'.repeat(201) },                            // over the 200-char cap
  ];
  // NaN cannot cross JSON (it serializes to null); null per FIELD means
  // «not recorded», the same lenience 033's optionalFiniteNumber established.
  for (const vitals of bad) {
    const res = await c.api('PUT', `/api/encounters/${encId}`, { vitals });
    assert.equal(res.status, 400, JSON.stringify(vitals));
  }
  for (const vitals of ['120/80', 42, [{ hr: 72 }]]) {
    const res = await c.api('PUT', `/api/encounters/${encId}`, { vitals });
    assert.equal(res.status, 400, `non-object vitals ${JSON.stringify(vitals)}`);
  }
  assert.equal(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals, before, 'a refused vitals write changes nothing');
});

test('explicit null clears vitals; an all-empty object normalizes to none', async () => {
  const cleared = await c.api('PUT', `/api/encounters/${encId}`, { vitals: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).vitals, null);
  assert.equal(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals, '', 'cleared means the empty string, never NULL');

  const emptyObj = await c.api('PUT', `/api/encounters/${encId}`, { vitals: {} });
  assert.equal(emptyObj.status, 200);
  assert.equal((await emptyObj.json()).vitals, null);
  assert.equal(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals, '');
});

test('vitals-less rows read as null — both created-without and legacy pre-036 rows', async () => {
  const made = await c.api('POST', '/api/encounters', validBody({ date: '2026-10-16' }));
  assert.equal(made.status, 201);
  assert.equal((await made.json()).vitals, null);

  // A pre-migration row (raw insert, no vitals column value) — the '' default.
  const legacy = t.db
    .prepare(`INSERT INTO encounters (patient_id, encounter_date, chief_complaint) VALUES (?, '2026-10-01', 'قدیمی')`)
    .run(patientId);
  const legacyDetail = await (await c.api('GET', `/api/encounters/${Number(legacy.lastInsertRowid)}`)).json();
  assert.equal(legacyDetail.vitals, null);
});

test('list carries vitals ONLY on rows that have them; detail always has the key', async () => {
  const withVitals = await c.api('POST', '/api/encounters', validBody({ date: '2026-10-17', vitals: { hr: 80, spo2: 97 } }));
  assert.equal(withVitals.status, 201);
  const withId = (await withVitals.json()).id;

  const rows = await (await c.api('GET', `/api/encounters?patientId=${patientId}`)).json();
  const rowWith = rows.find((r) => r.id === withId);
  const rowWithout = rows.find((r) => r.id === encId); // cleared to '' earlier
  assert.deepEqual(rowWith.vitals, { hr: 80, spo2: 97 });
  assert.equal('vitals' in rowWithout, false, 'rows without vitals stay exactly as small as before');
  assert.equal('clinicalNote' in rowWith, false, 'the list keeps its minimal shape');

  const detail = await (await c.api('GET', `/api/encounters/${encId}`)).json();
  assert.equal(detail.vitals, null, 'detail always carries the key, parsed or null');
});

test('permissions unchanged: view-only 403 at the module gate; out-of-scope patients:edit 403 at the patient scope', async () => {
  // patients:view (assistant) never reaches validation — the module gate
  // refuses the write exactly as it did before vitals existed.
  const denied = await viewClient.api('POST', '/api/encounters', validBody({ vitals: { hr: 70 } }));
  assert.equal(denied.status, 403);

  // A patients:edit holder with NO relation to the patient cannot PUT vitals
  // onto the visit (S13 write scope) — one uniform denial, DB untouched.
  const stranger = t.makeUser('encvit_strg', 'doctor');
  const strangerClient = t.client();
  assert.equal((await strangerClient.login(stranger.username, stranger.password)).status, 200);
  const before = t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals;
  const scoped = await strangerClient.api('PUT', `/api/encounters/${encId}`, { vitals: { hr: 70 } });
  assert.equal(scoped.status, 403);
  assert.equal((await scoped.json()).error, 'شما به پروندهٔ بالینی این بیمار دسترسی ندارید.');
  assert.equal(t.db.prepare('SELECT vitals FROM encounters WHERE id = ?').get(encId).vitals, before);
});
