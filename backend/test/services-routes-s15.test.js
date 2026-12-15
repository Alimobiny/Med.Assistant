import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot } from './helpers.js';

// S15 characterization suite for /api/services — the one route group the
// phase-0 audit found with zero coverage. Five routes (list, create, update,
// toggle-active, delete) behind module gates view/edit/full. Every status
// code and validation rule below was read out of src/routes/services.js —
// this file pins what the code REALLY does, not what it should do.

let t;
let asst, doc, om, adm; // assistant=none, doctor=view, office_manager=edit, admin=full (DEFAULT_MATRIX)
let cAsst, cDoc, cOm, cAdm;
let svcActive, svcInactive, svcForDelete;

// Anonymous-but-CSRF-passing client options (same trick as s11): a matching
// dc_csrf cookie+header pair clears the csrf double-submit layer so the
// request reaches requireModule's auth check — 401, not csrf's 403.
const ANON_CSRF = { extraCookie: 'dc_csrf=s15-anon', headers: { 'X-CSRF-Token': 's15-anon' } };

// Whole-database fingerprint (same helper shape as clinical-writes-s11): a
// denied or rejected write must leave NOTHING behind in any table.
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

// Every route in the group, aimed at real fixture rows so a gate failure is
// the ONLY thing that can stop each write.
function writeTargets() {
  return [
    ['POST', '/api/services', { name: 'S15-SWEEP', price: 1000 }],
    ['PUT', `/api/services/${svcActive}`, { name: 'S15-SWEEP', price: 2000 }],
    ['PATCH', `/api/services/${svcActive}/active`, { active: false }],
    ['DELETE', `/api/services/${svcActive}`, undefined],
  ];
}

before(async () => {
  t = await boot();

  // Seeded straight into the DB so fixtures never write activity_log rows
  // behind the fingerprint comparisons' backs.
  const ins = t.db.prepare(`INSERT INTO services (name, category, price, active) VALUES (?, ?, ?, ?)`);
  svcActive = Number(ins.run('S15-فعال', 'ترمیمی', 100000, 1).lastInsertRowid);
  svcInactive = Number(ins.run('S15-غیرفعال', 'زیبایی', 200000, 0).lastInsertRowid);
  svcForDelete = Number(ins.run('S15-برای-حذف', 'ترمیمی', 50000, 1).lastInsertRowid);

  asst = t.makeUser('s15_asst', 'assistant'); // services: none
  doc = t.makeUser('s15_doc', 'doctor'); // services: view
  om = t.makeUser('s15_om', 'office_manager'); // services: edit
  adm = t.makeUser('s15_adm', 'admin'); // services: full

  cAsst = t.client(); cDoc = t.client(); cOm = t.client(); cAdm = t.client();
  for (const [c, u] of [[cAsst, asst], [cDoc, doc], [cOm, om], [cAdm, adm]]) {
    assert.equal((await c.login(u.username, u.password)).status, 200);
  }
});

after(async () => {
  await t.stop();
});

test('anonymous (csrf echo passes, auth fails): every route answers 401, DB byte-identical', async () => {
  const anon = t.client();
  const before = tableFingerprints();

  const list = await anon.api('GET', '/api/services', undefined, ANON_CSRF);
  assert.equal(list.status, 401, 'GET list');
  for (const [method, url, body] of writeTargets()) {
    const res = await anon.api(method, url, body, ANON_CSRF);
    assert.equal(res.status, 401, `${method} ${url}`);
  }

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});

test('assistant (services: none): every route answers 403, DB byte-identical', async () => {
  const before = tableFingerprints();

  const list = await cAsst.api('GET', '/api/services');
  assert.equal(list.status, 403, 'none level cannot even list');
  for (const [method, url, body] of writeTargets()) {
    const res = await cAsst.api(method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
  }

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});

test('doctor (services: view): list works — activeOnly filters — but every write is 403 with DB untouched', async () => {
  const list = await cDoc.api('GET', '/api/services');
  assert.equal(list.status, 200);
  const rows = await list.json();
  assert.ok(Array.isArray(rows));
  assert.ok(rows.some((r) => r.id === svcActive && r.active === true), 'active seed row is listed');
  assert.ok(rows.some((r) => r.id === svcInactive && r.active === false), 'inactive seed row is listed without activeOnly');

  const only = await cDoc.api('GET', '/api/services?activeOnly=1');
  assert.equal(only.status, 200);
  const activeRows = await only.json();
  assert.ok(activeRows.every((r) => r.active === true), 'activeOnly returns active rows only');
  assert.ok(!activeRows.some((r) => r.id === svcInactive), 'inactive seed row is filtered out');

  const before = tableFingerprints();
  for (const [method, url, body] of writeTargets()) {
    const res = await cDoc.api(method, url, body);
    assert.equal(res.status, 403, `view level must not reach ${method} ${url}`);
  }
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});

test('office_manager (services: edit): create, update and toggle persist rows AND activity_log entries', async () => {
  const beforeLog = t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n;

  // POST: 201, serialized shape (category default «عمومی» since M17, active defaults on).
  const created = await cOm.api('POST', '/api/services', { name: 'S15-عصب‌کشی', price: 350000 });
  assert.equal(created.status, 201);
  const svc = await created.json();
  assert.equal(svc.name, 'S15-عصب‌کشی');
  assert.equal(svc.category, 'عمومی', 'category falls back to the general default');
  assert.equal(svc.price, 350000);
  assert.equal(svc.active, true);
  const row = t.db.prepare('SELECT * FROM services WHERE id = ?').get(svc.id);
  assert.ok(row, 'create persisted');
  assert.equal(row.name, 'S15-عصب‌کشی');
  let log = t.db.prepare('SELECT user_id, icon FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1').get(om.id, '%S15-عصب‌کشی%افزود%');
  assert.ok(log, 'create left an activity_log row naming the actor');
  assert.equal(log.icon, 'request_quote');

  // PUT: fields update. Price validation now matches POST (2026-11-14 fix):
  // an explicit 0/negative/NaN is a 400 — PUT used to silently keep the old
  // price on those (Number(0) || row.price, pinned as-is in S15).
  const badPut = await cOm.api('PUT', `/api/services/${svc.id}`, { name: 'S15-عصب‌کشی۲', price: 0, category: 'زیبایی' });
  assert.equal(badPut.status, 400, 'explicit price 0 is rejected — no silent fallback');
  assert.ok((await badPut.json()).error);
  const updated = await cOm.api('PUT', `/api/services/${svc.id}`, { name: 'S15-عصب‌کشی۲', price: 360000, category: 'زیبایی' });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).price, 360000);
  const row2 = t.db.prepare('SELECT * FROM services WHERE id = ?').get(svc.id);
  assert.equal(row2.name, 'S15-عصب‌کشی۲');
  assert.equal(row2.category, 'زیبایی');
  assert.equal(row2.price, 360000);
  log = t.db.prepare('SELECT user_id FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1').get(om.id, '%به‌روزرسانی%');
  assert.ok(log, 'update left an activity_log row');

  // PATCH /:id/active: toggles the flag off.
  const toggled = await cOm.api('PATCH', `/api/services/${svc.id}/active`, { active: false });
  assert.equal(toggled.status, 200);
  assert.equal((await toggled.json()).active, false);
  assert.equal(t.db.prepare('SELECT active FROM services WHERE id = ?').get(svc.id).active, 0);
  log = t.db.prepare('SELECT user_id FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1').get(om.id, '%غیرفعال%');
  assert.ok(log, 'toggle left an activity_log row');

  const afterLog = t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n;
  assert.equal(afterLog - beforeLog, 3, 'exactly three activity rows for three writes');
});

test('admin (services: full) DELETE on an existing id: ok, row gone, AUDIT-01 activity trail present', async () => {
  const before = tableFingerprints();
  const res = await cAdm.api('DELETE', `/api/services/${svcForDelete}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM services WHERE id = ?').get(svcForDelete).n, 0, 'row is gone');

  const trail = t.db
    .prepare('SELECT user_id, icon FROM activity_log WHERE user_id = ? AND action LIKE ? ORDER BY id DESC LIMIT 1')
    .get(adm.id, '%S15-برای-حذف%حذف%');
  assert.ok(trail, 'the delete left its activity_log row (S13 AUDIT-01)');
  assert.equal(trail.icon, 'request_quote');

  // Only services and activity_log may differ — nothing else was touched.
  assert.deepEqual(changedTables(before, tableFingerprints()).sort(), ['activity_log', 'services']);
});

test('missing id: DELETE answers 404 (the S13 false-success fix), PUT and PATCH too — DB byte-identical', async () => {
  const before = tableFingerprints();

  const del = await cAdm.api('DELETE', '/api/services/999999');
  assert.equal(del.status, 404, 'DELETE of a missing id must NOT answer {ok:true} anymore');
  const put = await cOm.api('PUT', '/api/services/999999', { name: 'S15-هیچ', price: 1 });
  assert.equal(put.status, 404);
  const patch = await cOm.api('PATCH', '/api/services/999999/active', { active: true });
  assert.equal(patch.status, 404);

  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'a missing id must change nothing anywhere');
});

test('invalid input on create: blank name, zero/NaN/negative/missing price all 400 — DB byte-identical', async () => {
  const cases = [
    [{ price: 1000 }, 'missing name'],
    [{ name: '   ', price: 1000 }, 'whitespace-only name'],
    [{ name: 'S15-بدون-قیمت' }, 'missing price'],
    [{ name: 'S15-قیمت-صفر', price: 0 }, 'zero price'],
    [{ name: 'S15-قیمت-متن', price: 'abc' }, 'non-numeric price'],
    [{ name: 'S15-قیمت-منفی', price: -50000 }, 'negative price'],
  ];
  const before = tableFingerprints();
  for (const [body, label] of cases) {
    const res = await cOm.api('POST', '/api/services', body);
    assert.equal(res.status, 400, label);
    assert.ok((await res.json()).error, `${label} returns an error message`);
  }
  // PUT keeps the same name validation.
  const put = await cOm.api('PUT', `/api/services/${svcActive}`, { price: 300000 });
  assert.equal(put.status, 400, 'PUT with blank name');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});

test('edit level cannot delete: office_manager DELETE is 403 and the row survives', async () => {
  const before = tableFingerprints();
  const res = await cOm.api('DELETE', `/api/services/${svcActive}`);
  assert.equal(res.status, 403, 'DELETE is gated to services:full — edit is not enough');
  assert.ok(t.db.prepare('SELECT 1 FROM services WHERE id = ?').get(svcActive), 'row survives');
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});

test('a NEGATIVE price is rejected — the S15 characterization leniency, closed', async () => {
  // `if (!Number(b.price))` only rejected falsy numbers, so -50000 was truthy
  // and stored as-is; S15 pinned that bug to make it visible. The 2026-11-14
  // fix (finite && > 0 on POST and PUT alike) turns this into the regression
  // guard: create and edit must both refuse it, and nothing may land anywhere.
  const before = tableFingerprints();
  const res = await cOm.api('POST', '/api/services', { name: 'S15-قیمت-منفی', price: -50000 });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
  const put = await cOm.api('PUT', `/api/services/${svcActive}`, { name: 'S15-نگاتیو', price: -1 });
  assert.equal(put.status, 400);
  assert.deepEqual(changedTables(before, tableFingerprints()), [], 'no table may change');
});
