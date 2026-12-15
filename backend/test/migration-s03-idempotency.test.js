import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BUILT_IN_ROLES,
  CUSTOM_ROLE_KEY,
  accessOf,
  applyMigrationSqlAgain,
  auditMigrationFile,
  buildLegacyDb,
  canOf,
  clinicalMigrationFile,
  diffGrants,
  runBootChild,
  seal,
  snapshotGrants,
  tmpRoot,
  writeBootChild,
} from './s03-migration-helpers.js';

// S4 — idempotency of the S03 migrations, on a COPY (Agent D, wave 2c).
//
// Two independent layers are proven:
//   1. Ledger skip: a SECOND boot against the already-migrated copy is a
//      strict no-op (grants byte-identical, ledger unchanged, the 029/030
//      applied_at timestamps not even re-touched — the runner's
//      `if (applied.has(file)) continue` at backend/src/db/index.js:41).
//   2. SQL self-idempotency ("forced re-execution"): even if the file were
//      executed AGAIN despite the ledger — simulated by running its SQL
//      verbatim through the runner's own BEGIN/COMMIT pattern WITHOUT a new
//      ledger row — nothing changes: 029's ON CONFLICT DO NOTHING leaves
//      every row alone (so runtime grants made after 029 can never be
//      clobbered by a re-run) and 030's CREATE TABLE/INDEX IF NOT EXISTS is
//      inert. doctor stays exactly 'edit'.

let root;
let dbPath;
let boot1; // snapshot + applied_at after the first (migrating) boot
let boot2; // snapshot + applied_at after the second boot

function appliedStamps(p) {
  const handle = new DatabaseSync(p);
  try {
    const rows = handle.prepare('SELECT name, applied_at FROM _migrations WHERE name IN (?, ?)').all(clinicalMigrationFile(), auditMigrationFile());
    return Object.fromEntries(rows.map((r) => [r.name, r.applied_at]));
  } finally {
    handle.close();
  }
}

before(() => {
  root = tmpRoot('s03-idem-');
  dbPath = path.join(root, 'booted.db');
  seal(buildLegacyDb(dbPath));
  const script = writeBootChild(root);

  const first = runBootChild(script, dbPath);
  assert.equal(first.status, 0, `first boot failed: ${first.stderr}`);
  boot1 = { snap: snapshotGrants(dbPath), stamps: appliedStamps(dbPath) };

  const second = runBootChild(script, dbPath);
  assert.equal(second.status, 0, `second boot failed: ${second.stderr}`);
  boot2 = { snap: snapshotGrants(dbPath), stamps: appliedStamps(dbPath) };
});

after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch { /* best effort — OS tmp sweep covers the rest */ }
});

test('S4: a second boot is a strict no-op — grants, ledger and applied_at identical', () => {
  assert.deepEqual(boot2.snap, boot1.snap, 'no grant/role/user/ledger change on re-boot');
  assert.deepEqual(boot2.stamps, boot1.stamps, 'applied_at of 029/030 must not move (no re-insert)');
  assert.ok(boot1.snap.ledger.includes(clinicalMigrationFile()));
  assert.ok(boot1.snap.ledger.includes(auditMigrationFile()));
});

test('S4: forced re-execution of the 029 SQL is inert — doctor stays exactly edit, no duplicates', () => {
  const before = snapshotGrants(dbPath);
  const handle = new DatabaseSync(dbPath);
  try {
    applyMigrationSqlAgain(handle, clinicalMigrationFile());
    applyMigrationSqlAgain(handle, clinicalMigrationFile()); // twice, to be sure
    const after = snapshotGrants(handle);
    assert.deepEqual(diffGrants(before, after), { added: [], changed: [], removed: [] });

    const perRole = handle.prepare("SELECT role, COUNT(*) AS n FROM role_permissions WHERE module = 'clinical' GROUP BY role").all();
    assert.deepEqual(perRole.map((r) => r.role).sort(), [...BUILT_IN_ROLES, CUSTOM_ROLE_KEY].sort(), 'one clinical row per stored role');
    for (const r of perRole) assert.equal(r.n, 1, `${r.role} must have exactly one clinical row`);
    assert.equal(accessOf(after, 'doctor', 'clinical'), 'edit');
  } finally {
    handle.close();
  }
});

test('S4: forced re-execution of the 029 SQL never clobbers a runtime grant (ON CONFLICT DO NOTHING)', () => {
  const handle = new DatabaseSync(dbPath);
  try {
    // An admin grants reception clinical AFTER the migration (a deliberate
    // owner action); a hypothetical re-run of 029 must not take it away.
    handle.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('reception', 'clinical', 'edit') ON CONFLICT(role, module) DO UPDATE SET access = 'edit'").run();
    applyMigrationSqlAgain(handle, clinicalMigrationFile());
    assert.equal(accessOf(snapshotGrants(handle), 'reception', 'clinical'), 'edit', 'runtime grant survives re-execution');
    handle.prepare("DELETE FROM role_permissions WHERE role = 'reception' AND module = 'clinical'").run(); // restore fail-closed state
    const restored = snapshotGrants(handle);
    assert.equal(accessOf(restored, 'reception', 'clinical'), undefined, 'row removed again — absent');
    assert.equal(canOf(restored, 'reception', 'clinical', 'edit'), false, 'and effectively denied');
  } finally {
    handle.close();
  }
});

test('S4: forced re-execution of the 030 SQL keeps the audit table present and its CHECKs enforced', () => {
  const handle = new DatabaseSync(dbPath);
  try {
    applyMigrationSqlAgain(handle, auditMigrationFile());
    const objects = handle.prepare("SELECT name FROM sqlite_master WHERE name IN ('clinical_audit_events','idx_clinical_audit_events_type','idx_clinical_audit_events_ref')").all().map((r) => r.name);
    assert.deepEqual(new Set(objects).size, 3, 'table + both indexes, no duplicates');
    assert.throws(() =>
      handle.prepare("INSERT INTO clinical_audit_events (event_type, ref_table, ref_id, reason) VALUES ('bogus_event', 'service_requests', 1, 'x')").run()
    , /CHECK/i, 'CHECK constraints still enforced after re-run');
  } finally {
    handle.close();
  }
});
