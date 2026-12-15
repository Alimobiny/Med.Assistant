import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  accessOf,
  auditMigrationFile,
  buildLegacyDb,
  clinicalMigrationFile,
  legacyFiles,
  runBootChild,
  seal,
  snapshotGrants,
  tmpRoot,
  writeBootChild,
} from './s03-migration-helpers.js';

// S5 — mid-migration failure atomicity, on COPIES (Agent D, wave 2c).
//
// Fault injection: the child process shadows fs.readFileSync IN MEMORY ONLY
// (the same shadowing technique backup-restore-integrity.test.js:29-31 proved
// on this driver) to append `INSERT INTO __s03_fx_fail VALUES (1);` to one
// migration file's SQL — the repo file on disk is never modified. The runner
// (backend/src/db/index.js:46-54) must then ROLLBACK that whole file,
// including its _migrations row, leaving either a clean pre state or a clean
// post state — never a half-applied one.
//
//   fail@029 → the copy stays at its full PRE-029 state (029+030 absent from
//              the ledger, grants byte-identical to the legacy fixture);
//   fail@030 → per-FILE granularity: 029's earlier transaction stayed
//              committed (doctor=edit, others=none) while 030 alone rolled
//              back (no ledger row, no clinical_audit_events table).

function runFailScenario(failPrefix) {
  const root = tmpRoot('s03-atomic-');
  const legacyPath = path.join(root, 'legacy.db');
  seal(buildLegacyDb(legacyPath));
  const before = snapshotGrants(legacyPath);
  const copyPath = path.join(root, 'copy.db');
  fs.copyFileSync(legacyPath, copyPath);

  const script = writeBootChild(root, { failPrefix });
  const child = runBootChild(script, copyPath);
  return { root, before, copyPath, child };
}

function openRead(p) {
  return new DatabaseSync(p);
}

test('S5 fail@029: boot fails loudly and the copy is exactly at its pre-029 state', () => {
  const { root, before, copyPath, child } = runFailScenario('029_');
  try {
    assert.notEqual(child.status, 0, 'the boot must fail');
    assert.match(child.stderr, new RegExp(`Migration ${clinicalMigrationFile()} failed`), 'runner error names the failed file');

    const handle = openRead(copyPath);
    try {
      const ledger = handle.prepare('SELECT name FROM _migrations ORDER BY name').all().map((r) => r.name);
      assert.deepEqual(ledger, legacyFiles(), 'ledger has NO 029/030 row — the failed file rolled back with its ledger entry');
      assert.equal(handle.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'clinical_audit_events'").get().n, 0, 'no half-created 030 table either');

      const after = snapshotGrants(handle);
      assert.deepEqual(after.grants, before.grants, 'grants byte-identical to the pre-migration fixture');
      assert.deepEqual(after.users, before.users);
      assert.deepEqual(after.roles, before.roles);
      assert.equal(accessOf(after, 'doctor', 'clinical'), undefined, 'doctor got nothing — all-or-nothing');

      assert.equal(handle.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', 'no corrupt/half-applied state');
    } finally {
      handle.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('S5 fail@030: per-file atomicity — 029 stays committed, 030 alone rolls back', () => {
  const { root, copyPath, child } = runFailScenario('030_');
  try {
    assert.notEqual(child.status, 0, 'the boot must fail');
    assert.match(child.stderr, new RegExp(`Migration ${auditMigrationFile()} failed`), 'runner error names the failed file');

    const handle = openRead(copyPath);
    try {
      const ledger = handle.prepare('SELECT name FROM _migrations ORDER BY name').all().map((r) => r.name);
      assert.ok(ledger.includes(clinicalMigrationFile()), '029 committed in its own earlier transaction');
      assert.ok(!ledger.includes(auditMigrationFile()), '030 rolled back with its ledger row');

      const after = snapshotGrants(handle);
      assert.equal(accessOf(after, 'doctor', 'clinical'), 'edit', "029's effect is present");
      assert.equal(accessOf(after, 'reception', 'clinical'), 'none');

      assert.equal(handle.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'clinical_audit_events'").get().n, 0, 'the failed 030 table does not exist');
      assert.equal(handle.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      handle.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
