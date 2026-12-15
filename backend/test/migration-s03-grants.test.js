import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot } from './helpers.js';
import {
  BUILT_IN_ROLES,
  CUSTOM_ROLE_KEY,
  accessOf,
  buildLegacyDb,
  canOf,
  clinicalMigrationFile,
  auditMigrationFile,
  diffGrants,
  realDbPath,
  runBootChild,
  seal,
  snapshotGrants,
  s03Files,
  tmpRoot,
  writeBootChild,
} from './s03-migration-helpers.js';

// S03 migration scenarios on COPIES (Agent D, wave 2c): S1 fresh install,
// S2 upgrade from a legacy (001..028) database with stored grants, S3 the
// doctor-absent heterogeneous variant, S6 the before/after grant diff.
// S4/S5/S7 live in their sibling files; this file never opens the repo's
// real backend/data database (asserted by the S0 guard below).
//
// Seeding-shape contract being asserted (coordinator + empirical probe):
//   * doctor/clinical = 'edit' on BOTH paths (029's CASE on upgrade, the
//     updated DEFAULT_MATRIX on fresh installs);
//   * UPGRADED installs: 029 writes an EXPLICIT 'none' clinical row for
//     every stored role except doctor — asserted exactly, it is what the
//     migration's SQL deterministically produces;
//   * FRESH installs: boot seeding walks DEFAULT_MATRIX entries only, so
//     non-doctor built-ins have NO clinical row (absent = deny). Assertions
//     use EFFECTIVE denial (absent-or-'none') so they hold for either shape;
//   * `clinical_override`: never granted by migration or seed — assert no
//     row above 'none' exists for any role, on both paths.

let t; // helpers.boot() instance — the S1 fresh install
let can; // src permissions.js can(), bound to the S1 database
let DEFAULT_MATRIX; // src permissions.js matrix (constant; used to pin the S3 seed-resurrection shape)
let upg; // S2/S6 shared child-run evidence
let s3; // S3 shared child-run evidence
let root; // this file's private temp root for the copy-based scenarios

// M17: the ONE deliberate change the upgrade makes outside role_permissions
// is 052's conditional relabel of the two dental-era role labels (the same
// two pairs assertClinicProfileFloor in src/db/index.js re-applies).
const DENTAL_ERA_RELABELS = Object.freeze({ 'بهداشتکار': 'پرستار', 'دستیار دندانپزشک': 'دستیار مطب' });

before(async () => {
  // --- S1: fresh install, in-process, exactly like every other test file ---
  t = await boot();
  ({ can, DEFAULT_MATRIX } = await import('../src/permissions.js'));

  // --- S2/S6: legacy database -> boot copy (child) -> evidence ---
  root = tmpRoot('s03-grants-');
  const legacyPath = path.join(root, 'legacy.db');
  seal(buildLegacyDb(legacyPath));
  const before_ = snapshotGrants(legacyPath);
  const bootedPath = path.join(root, 'booted.db');
  fs.copyFileSync(legacyPath, bootedPath);
  const child = runBootChild(writeBootChild(root), bootedPath);
  assert.equal(child.status, 0, `S2 child boot failed: ${child.stderr}`);
  upg = { before: before_, after: snapshotGrants(bootedPath), bootedPath };
});

after(async () => {
  await t.stop();
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch { /* best effort — OS tmp sweep covers the rest */ }
});

// --- S0: harness guard --------------------------------------------------------
test('S0 guard: suite is sandboxed and the real backend/data DB is never in play', () => {
  assert.ok(process.env.DENTCLINIC_DATA_DIR, 'DENTCLINIC_DATA_DIR must be set by scripts/run-tests.mjs');
  // Every database this file touches lives under the OS temp root; none is
  // the repo's production file (whose existence is only recorded, never read).
  const tmpBase = fs.realpathSync(os.tmpdir());
  const databasesInPlay = [path.join(t.tmp, 'test.db'), upg.bootedPath];
  for (const db of databasesInPlay) {
    assert.ok(fs.realpathSync(path.dirname(db)).startsWith(tmpBase), `${db} must live under the OS temp root`);
    assert.notEqual(path.resolve(db), path.resolve(realDbPath), 'the production DB path must never be in play');
  }
  assert.ok(s03Files().length >= 2, 'S03 migrations 029+030 are present in the repo');
});

// --- S1: fresh install --------------------------------------------------------
test('S1 fresh: doctor holds clinical at exactly edit (row + can())', () => {
  assert.equal(accessOf(snapshotGrants(t.db), 'doctor', 'clinical'), 'edit');
  assert.equal(can('doctor', 'clinical', 'edit'), true);
  assert.equal(can('doctor', 'clinical', 'full'), false, 'edit is the ceiling — full is not granted');
});

test('S1 fresh: every other built-in, admin included, is EFFECTIVELY denied clinical', () => {
  const snap = snapshotGrants(t.db);
  const others = BUILT_IN_ROLES.filter((r) => r !== 'doctor');
  assert.equal(others.length, 7);
  for (const role of others) {
    const access = accessOf(snap, role, 'clinical');
    assert.ok(access === undefined || access === 'none', `${role}: clinical row must be absent or 'none' (got ${access})`);
    assert.equal(canOf(snap, role, 'clinical', 'view'), false, `${role} must not view clinical`);
    assert.equal(canOf(snap, role, 'clinical', 'edit'), false, `${role} must not edit clinical`);
  }
  assert.equal(can('admin', 'clinical', 'edit'), false, 'admin gets NO clinical by the owner decision');
});

test('S1 fresh: clinical_override is effectively denied for every role — nothing above none exists', () => {
  const rows = t.db.prepare("SELECT role, access FROM role_permissions WHERE module = 'clinical_override'").all();
  for (const r of rows) assert.equal(r.access, 'none', `only 'none' rows acceptable, got ${r.role}:${r.access}`);
  const snap = snapshotGrants(t.db);
  for (const role of BUILT_IN_ROLES) {
    assert.equal(canOf(snap, role, 'clinical_override', 'view'), false, `${role} denied clinical_override`);
  }
});

test('S1 fresh: 030 clinical_audit_events exists with CHECKs and indexes enforced', () => {
  const objects = t.db.prepare("SELECT name, type FROM sqlite_master WHERE name IN ('clinical_audit_events','idx_clinical_audit_events_type','idx_clinical_audit_events_ref')").all();
  assert.deepEqual(new Set(objects.map((o) => o.name)), new Set(['clinical_audit_events', 'idx_clinical_audit_events_type', 'idx_clinical_audit_events_ref']));

  assert.throws(() =>
    t.db.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, reason) VALUES ('bogus_event', 'service_requests', 1, 'x')").run()
  , /CHECK/i, 'unknown event_type must violate the CHECK');
  assert.throws(() =>
    t.db.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, reason) VALUES ('request_close_clean', 'unknown_table', 1, 'x')").run()
  , /CHECK/i, 'unknown ref_table must violate the CHECK');
  assert.throws(() =>
    t.db.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, reason) VALUES ('request_close_clean', 'service_requests', 1, NULL)").run()
  , /NOT NULL/i, 'reason is NOT NULL at the schema level');

  t.db.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, reason) VALUES ('request_close_clean', 'service_requests', 1, 'آزمون')").run();
  const row = t.db.prepare('SELECT event_type, reason FROM clinical_audit_events WHERE ref_id = 1').get();
  assert.equal(row.event_type, 'request_close_clean');
  t.db.prepare('DELETE FROM clinical_audit_events WHERE ref_id = 1').run();

  const ledger = snapshotGrants(t.db).ledger;
  assert.ok(ledger.includes(clinicalMigrationFile()), '029 in ledger');
  assert.ok(ledger.includes(auditMigrationFile()), '030 in ledger');
});

// --- S2 + S6: upgrade from legacy stored grants --------------------------------
test('S2 upgrade: doctor gets exactly clinical=edit; every OTHER stored role an explicit none', () => {
  const { after } = upg;
  assert.equal(accessOf(after, 'doctor', 'clinical'), 'edit');
  for (const role of [...BUILT_IN_ROLES.filter((r) => r !== 'doctor'), CUSTOM_ROLE_KEY]) {
    assert.equal(accessOf(after, role, 'clinical'), 'none', `${role} must carry an explicit 'none' clinical row after 029`);
    assert.equal(canOf(after, role, 'clinical', 'edit'), false);
  }
  assert.equal(canOf(after, 'admin', 'clinical', 'view'), false, 'admin explicitly restricted on the upgrade path');
});

test('S2 upgrade: custom role fail-closed, unrelated grants (incl. runtime drift) preserved', () => {
  const { after } = upg;
  assert.equal(accessOf(after, CUSTOM_ROLE_KEY, 'clinical'), 'none', 'custom role fail-closed');
  assert.equal(accessOf(after, CUSTOM_ROLE_KEY, 'patients'), 'edit', 'custom role keeps its runtime patients:edit');
  assert.equal(accessOf(after, CUSTOM_ROLE_KEY, 'dashboard'), 'full');
  assert.equal(accessOf(after, 'reception', 'patients'), 'full', 'pre-S03 runtime drift above defaults survives the migration');
  assert.equal(accessOf(after, 'accountant', 'finance'), 'full', 'unrelated built-in grant untouched');
  assert.equal(accessOf(after, 'inventory_manager', 'inventory'), 'full');
});

test('S2 upgrade: clinical_override never granted — no row exists for any role', () => {
  const rows = upg.after.grants.filter((g) => g.module === 'clinical_override');
  assert.deepEqual(rows, [], '029 writes no clinical_override rows and boot seed adds none on the upgrade path');
});

test('S6 diff: the upgrade adds ONLY the mandated clinical + assistant rows — zero collateral changes', () => {
  const { added, changed, removed } = diffGrants(upg.before, upg.after);
  // M1 pin flip (2026-11-01, 032_assistant.sql): the legacy upgrade now also
  // plants the `assistant` module with the SAME doctor=edit / everyone-else
  // 'none' shape 029 established for `clinical` — the S03 pattern applied to
  // the assistant capability. Everything else about the pin is unchanged: no
  // other module touched, no grant changed or removed, users/roles identical.
  const expected = [...BUILT_IN_ROLES, CUSTOM_ROLE_KEY]
    .flatMap((role) => [
      { role, module: 'clinical', access: role === 'doctor' ? 'edit' : 'none' },
      { role, module: 'assistant', access: role === 'doctor' ? 'edit' : 'none' },
    ])
    .sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : a.module < b.module ? -1 : a.module > b.module ? 1 : 0));
  assert.deepEqual(added, expected, 'exactly one clinical row AND one assistant row per stored role: doctor=edit, everyone else=none');
  assert.deepEqual(changed, [], 'no existing grant may change');
  assert.deepEqual(removed, [], 'no existing grant may disappear');

  assert.deepEqual(upg.after.users, upg.before.users, 'users untouched');

  // M17 pin flip (2026-12-15, 052_clinic_profile.sql): the upgrade also
  // relabels the two dental-era roles (display text only — the keys, their
  // sort order and their protection are identical, so users.role and every
  // grant keep pointing at the same registry rows). The pin stays strict in
  // what it forbids: ANY other difference in the registry still fails here.
  const registryBefore = upg.before.roles;
  const registryAfter = upg.after.roles;
  assert.deepEqual(registryAfter.map((r) => r.key), registryBefore.map((r) => r.key), 'same roles, same order');
  for (const was of registryBefore) {
    const now = registryAfter.find((r) => r.key === was.key);
    // Field by field: the snapshot rows are node:sqlite rows (null prototype),
    // which a strict deepEqual refuses to match against a plain object.
    assert.deepEqual(Object.keys(now).sort(), Object.keys(was).sort(), `${was.key}: same fields`);
    for (const field of Object.keys(was)) {
      if (field === 'label') continue;
      assert.equal(now[field], was[field], `${was.key}.${field}`);
    }
    assert.equal(now.label, DENTAL_ERA_RELABELS[was.label] ?? was.label, `${was.key}: only the dental-era default label is relabelled`);
  }

  const ledgerDelta = upg.after.ledger.filter((n) => !upg.before.ledger.includes(n));
  assert.deepEqual(ledgerDelta, s03Files(), 'ledger grows by exactly the S03 migrations');
});

// --- S3: heterogeneous clinic with no doctor role ------------------------------
async function runS3() {
  if (s3) return s3;
  const root3 = tmpRoot('s03-doctorless-');
  const legacyPath = path.join(root3, 'legacy.db');
  seal(buildLegacyDb(legacyPath, { withoutDoctor: true }));
  const before_ = snapshotGrants(legacyPath);
  const bootedPath = path.join(root3, 'booted.db');
  fs.copyFileSync(legacyPath, bootedPath);
  const child = runBootChild(writeBootChild(root3), bootedPath);
  s3 = { root: root3, childStatus: child.status, childStderr: child.stderr, before: before_, after: snapshotGrants(bootedPath), bootedPath };
  return s3;
}

test('S3 doctor-absent: boot does not crash and no assignable role gains clinical', async () => {
  const run = await runS3();
  assert.equal(run.childStatus, 0, `boot must succeed without a doctor role (stderr: ${run.childStderr})`);

  // Nobody the system can actually assign holds clinical: every role in the
  // roles registry — and every role any user holds — stays denied.
  const registryRoles = run.after.roles.map((r) => r.key);
  assert.ok(!registryRoles.includes('doctor'), 'fixture guarantee: doctor absent from the registry');
  for (const role of registryRoles) {
    const access = accessOf(run.after, role, 'clinical');
    assert.ok(access === 'none' || access === undefined, `registry role ${role} must be denied (got ${access})`);
    assert.equal(canOf(run.after, role, 'clinical', 'edit'), false);
  }
  for (const u of run.after.users) {
    assert.notEqual(u.role, 'doctor');
    assert.equal(canOf(run.after, u.role, 'clinical', 'edit'), false, `user ${u.username} (${u.role}) must not hold clinical`);
  }

  // FINDING (pre-existing behavior, now carrying a clinical row): because the
  // doctor role had ZERO permission rows, the boot seeder (seed.js:28-34)
  // re-planted its full DEFAULT_MATRIX — which since S03 includes
  // clinical='edit'. 029 itself wrote nothing for doctor (it only extends
  // roles that already have rows). The re-planted rows are INERT: 'doctor' is
  // absent from the roles registry, so roleExists() is false and no user can
  // ever be assigned it (users.js:54 validates, staff.js:154 falls back).
  // Pinned here so a future change to either fact fails loudly.
  const doctorRows = run.after.grants.filter((g) => g.role === 'doctor').map((g) => `${g.module}:${g.access}`).sort();
  const matrixRows = Object.entries(DEFAULT_MATRIX.doctor).map(([m, a]) => `${m}:${a}`).sort();
  assert.deepEqual(doctorRows, matrixRows, 'doctor rows are exactly the seeded matrix (the seed.js resurrection path, not 029)');
  assert.ok(doctorRows.includes('clinical:edit'), 'the resurrection carries clinical=edit — documented inert edge');
});

test('S3 doctor-absent: the migration still lands and unrelated grants survive', async () => {
  const run = await runS3();
  assert.ok(run.after.ledger.includes(clinicalMigrationFile()), '029 applied');
  assert.ok(run.after.ledger.includes(auditMigrationFile()), '030 applied');
  assert.equal(accessOf(run.after, 'reception', 'patients'), 'full', 'runtime drift intact');
  assert.equal(accessOf(run.after, CUSTOM_ROLE_KEY, 'patients'), 'edit');
  const { changed, removed } = diffGrants(run.before, run.after);
  assert.deepEqual(changed, []);
  assert.deepEqual(removed, []);
  const integrity = new DatabaseSync(run.bootedPath).prepare('PRAGMA integrity_check').get();
  assert.equal(integrity.integrity_check, 'ok');
});
