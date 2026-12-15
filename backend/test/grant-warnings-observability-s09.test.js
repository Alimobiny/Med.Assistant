import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// S09 (Wave A): the admin-only observability surface for the S05 boot grant
// warnings. The detection source of truth stays db/index.js
// (clinicalGrantWarningsOn / bootIntegrityStatus) — these tests pin that the
// new endpoint (a) exposes the SAME count as /api/health, (b) is invisible to
// every non-admin persona and to anonymous callers, (c) labels a hand-inserted
// elevated grant as unledgered while a grant made through the sanctioned
// permission_set path (with its grant_audit_events row) reads as ledgered, and
// (d) never carries more than role/module/access labels — no patient data.
// Nothing here may change boot behavior: warn-only is pinned separately by
// boot-integrity-s05 and owner-decisions-s07.

let t;
let admin, doctor, accountant;
let cAdmin, cDoctor, cAcc;

before(async () => {
  t = await boot();
  admin = t.makeUser('admin_gw_s09', 'admin', randomPassword());
  doctor = t.makeUser('doc_gw_s09', 'doctor', randomPassword()); // clinical:edit, NOT admin
  accountant = t.makeUser('acc_gw_s09', 'accountant', randomPassword()); // users:none
  cAdmin = t.client();
  await cAdmin.login(admin.username, admin.password);
  cDoctor = t.client();
  await cDoctor.login(doctor.username, doctor.password);
  cAcc = t.client();
  await cAcc.login(accountant.username, accountant.password);
});

after(async () => {
  await t.stop();
});

test('grant-warnings: anonymous and non-admin personas get no diagnostics (401/403)', async () => {
  assert.equal((await t.client().api('GET', '/api/permissions/grant-warnings')).status, 401, 'anonymous → 401');
  assert.equal((await cDoctor.api('GET', '/api/permissions/grant-warnings')).status, 403, 'doctor (clinical:edit holder) → 403');
  assert.equal((await cAcc.api('GET', '/api/permissions/grant-warnings')).status, 403, 'accountant → 403');
});

test('grant-warnings: clean boot — admin sees a valid zero, agreeing with /api/health', async () => {
  const res = await cAdmin.api('GET', '/api/permissions/grant-warnings');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.grantWarnings, 0);
  assert.deepEqual(body.warnings, []);

  // The health counter (the pre-existing surface) and the new detail surface
  // must never disagree — they share one source of truth.
  const health = await (await t.client().api('GET', '/api/health')).json();
  assert.equal(health.grantWarnings, body.grantWarnings, 'health count === detail count');

  // /api/health keeps its exact public contract (no new fields, none removed).
  assert.deepEqual(Object.keys(health).sort(), ['db', 'grantWarnings', 'migrations', 'ok']);
});

test('grant-warnings: a hand-inserted elevated grant is reported once, labeled unledgered, no extra fields', async () => {
  const ins = t.db
    .prepare("INSERT INTO role_permissions (role, module, access) VALUES ('reception', 'clinical_override', 'edit')")
    .run();
  try {
    const res = await cAdmin.api('GET', '/api/permissions/grant-warnings');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.grantWarnings, 1);
    assert.equal(body.warnings.length, 1);
    const w = body.warnings[0];
    // Labels only — the payload hygiene pin: anything beyond these four keys
    // (e.g. patient rows, user ids, tokens) would be a leak into the UI.
    assert.deepEqual(Object.keys(w).sort(), ['access', 'ledgered', 'module', 'role']);
    assert.equal(w.role, 'reception');
    assert.equal(w.module, 'clinical_override');
    assert.equal(w.access, 'edit');
    assert.equal(w.ledgered, false, 'no grant_audit_events row exists for a hand-inserted grant');

    const health = await (await t.client().api('GET', '/api/health')).json();
    assert.equal(health.grantWarnings, 1, 'health agrees while the grant exists');
    assert.equal(health.ok, true, 'boot stays warn-only (OD-S06-04) — the server keeps serving');
  } finally {
    t.db.prepare('DELETE FROM role_permissions WHERE rowid = ?').run(Number(ins.lastInsertRowid));
  }

  const after = await (await cAdmin.api('GET', '/api/permissions/grant-warnings')).json();
  assert.equal(after.grantWarnings, 0, 'cleanup restores the baseline');
});

test('grant-warnings: a grant made through the sanctioned path reads as ledgered, and revoking clears it', async () => {
  // The audited governance path (PUT /api/permissions, admin persona, clinical
  // reason mandatory) writes the grant_audit_events row inside the same tx.
  const grant = await cAdmin.api('PUT', '/api/permissions', {
    role: 'reception',
    module: 'clinical_override',
    access: 'edit',
    reason: 'S09 pin: runtime grant through the sanctioned path',
  });
  assert.equal(grant.status, 200);

  const mid = await (await cAdmin.api('GET', '/api/permissions/grant-warnings')).json();
  assert.equal(mid.grantWarnings, 1, 'a deliberate runtime grant still warns — observability, not suppression');
  assert.equal(mid.warnings[0].role, 'reception');
  assert.equal(mid.warnings[0].ledgered, true, 'its latest permission_set ledger row matches the live access');

  const revoke = await cAdmin.api('PUT', '/api/permissions', {
    role: 'reception',
    module: 'clinical_override',
    access: 'none',
    reason: 'S09 pin: revoke',
  });
  assert.equal(revoke.status, 200);
  const end = await (await cAdmin.api('GET', '/api/permissions/grant-warnings')).json();
  assert.equal(end.grantWarnings, 0);
});

test('grant-warnings: a ledgered grant edited by hand flips back to unledgered', async () => {
  await cAdmin.api('PUT', '/api/permissions', {
    role: 'reception',
    module: 'clinical_override',
    access: 'edit',
    reason: 'S09 pin: ledgered first',
  });
  try {
    // Hand-escalation AFTER a legitimate grant: the ledger's latest event says
    // 'edit' while the live row says 'full' — the (d1) mismatch case.
    t.db.prepare("UPDATE role_permissions SET access = 'full' WHERE role = 'reception' AND module = 'clinical_override'").run();
    const body = await (await cAdmin.api('GET', '/api/permissions/grant-warnings')).json();
    assert.equal(body.grantWarnings, 1);
    assert.equal(body.warnings[0].access, 'full');
    assert.equal(body.warnings[0].ledgered, false, 'live access diverging from the latest ledger event is unledgered');
  } finally {
    t.db.prepare("DELETE FROM role_permissions WHERE role = 'reception' AND module = 'clinical_override'").run();
  }
  const end = await (await cAdmin.api('GET', '/api/permissions/grant-warnings')).json();
  assert.equal(end.grantWarnings, 0);
});
