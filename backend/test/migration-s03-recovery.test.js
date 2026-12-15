import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { finished } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { boot } from './helpers.js';
import {
  BUILT_IN_ROLES,
  CUSTOM_ROLE_KEY,
  accessOf,
  applyMigrationSqlAgain,
  auditMigrationFile,
  buildLegacyDb,
  canOf,
  clinicalMigrationFile,
  restoreGrantsBackup,
  runBootChild,
  seal,
  sha256File,
  snapshotGrants,
  tmpRoot,
  writeBootChild,
} from './s03-migration-helpers.js';

// S7 — grants backup / recovery drill, on COPIES (Agent D, wave 2c; S04 Path B
// updated the verdict).
//
// The mandated sequence, all inside sandbox temp dirs:
//   1. take a grants backup (snapshot SQL — roles, role_permissions, users
//      WITHOUT password_hash — plus a sha256 of the pre-migration DB file)
//      from the pre-029 legacy copy;
//   2. apply 029+030 (child boot) and confirm the gate is active;
//   3. restore the grants backup onto the migrated copy with RAW SQL
//      (restoreGrantsBackup — a plain DELETE+INSERT of every grants row).
//      This documents the PRE-S04 production behavior and what any restore
//      path that treats role_permissions as point-in-time data would do:
//      every clinical row dies, doctor included, and the ledger still claims
//      029+030. S04 (Path B) removed exactly this from the production
//      restore (clinical rows are instance-owned, backup.js), so steps 3-4
//      are now the drill for "what if that protection were lost";
//   4. re-apply 029 on the copy → gate restored with zero collateral damage
//      (the legacy SOP step, which must stay idempotent);
//   5. prove the S04 contract through PRODUCTION CODE: craft a real v2
//      .dcbak archive around the pre-029 database and run it through
//      /api/backup/upload → /preview → /restore on a freshly migrated
//      instance — the app's own restore path PRESERVES the clinical grant
//      policy and reports it in the response, while the clinic data around
//      it restores point-in-time.

let root;
let preDbPath; // the pre-029 legacy image (never migrated, never booted)
let copyPath; // preDbPath's copy that gets migrated and then "restored"
let backup; // grants backup snapshot (no secrets)
let backupSha; // sha256 of the pre-migration DB file
let t; // helpers.boot() instance for the production-code restore test

before(async () => {
  root = tmpRoot('s03-recover-');

  // (1) legacy image + grants backup
  preDbPath = path.join(root, 'pre.db');
  seal(buildLegacyDb(preDbPath));
  backup = snapshotGrants(preDbPath);
  backupSha = sha256File(preDbPath);

  // (2) migrate a copy
  copyPath = path.join(root, 'copy.db');
  fs.copyFileSync(preDbPath, copyPath);
  const child = runBootChild(writeBootChild(root), copyPath);
  assert.equal(child.status, 0, `S7 child boot failed: ${child.stderr}`);

  // (5) fresh instance for the production-path restore test (one boot per process)
  t = await boot();
});

after(async () => {
  await t.stop();
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch { /* best effort — OS tmp sweep covers the rest */ }
});

test("S7 prelude: after 029+030 the copy gate is active and the backup is a faithful pre-image", () => {
  const post = snapshotGrants(copyPath);
  assert.equal(accessOf(post, 'doctor', 'clinical'), 'edit');
  for (const role of [...BUILT_IN_ROLES.filter((r) => r !== 'doctor'), CUSTOM_ROLE_KEY]) {
    assert.equal(accessOf(post, role, 'clinical'), 'none');
  }
  assert.equal(sha256File(preDbPath), backupSha, 'the legacy image was never touched by the drill');
  assert.ok(backup.grants.every((g) => g.module !== 'clinical'), 'backup contains no clinical rows (pre-029 image)');
  assert.ok(backup.users.every((u) => !('password_hash' in u)), 'backup carries no secrets');
});

test('S7 downgrade: restoring the grants backup resurrects the OLD unrestricted state', () => {
  const handle = new DatabaseSync(copyPath);
  try {
    restoreGrantsBackup(handle, backup); // what /api/backup/restore does to role_permissions
    const after = snapshotGrants(handle);

    assert.deepEqual(after.grants, backup.grants, 'stored grants are byte-identical to the pre-migration state');
    assert.equal(accessOf(after, 'doctor', 'clinical'), undefined, 'doctor lost its clinical row too — the gate is GONE');
    assert.equal(canOf(after, 'doctor', 'clinical', 'edit'), false);
    assert.equal(accessOf(after, CUSTOM_ROLE_KEY, 'patients'), 'edit', 'the custom role is back to patients:edit');
    assert.equal(accessOf(after, 'reception', 'patients'), 'full', 'runtime drift is back');
    for (const role of [...BUILT_IN_ROLES, CUSTOM_ROLE_KEY]) {
      assert.equal(canOf(after, role, 'clinical', 'edit'), false, 'nobody holds clinical — fail-closed, but for the wrong reason (no gate at all)');
    }

    // The data-only restore cannot touch the migration ledger (backup.js:35
    // EXCLUDED_TABLES) — the danger in one assertion pair:
    const ledger = handle.prepare('SELECT name FROM _migrations').all().map((r) => r.name);
    assert.ok(ledger.includes(clinicalMigrationFile()), 'ledger STILL claims 029 is applied');
    assert.ok(ledger.includes(auditMigrationFile()), 'ledger STILL claims 030 is applied');
  } finally {
    handle.close();
  }
});

test('S7 recovery: re-applying 029 restores the gate with zero collateral damage', () => {
  const handle = new DatabaseSync(copyPath);
  try {
    const restored = snapshotGrants(handle); // state left by the previous test: legacy grants
    applyMigrationSqlAgain(handle, clinicalMigrationFile()); // the documented SOP step
    applyMigrationSqlAgain(handle, clinicalMigrationFile()); // and it is itself idempotent

    const after = snapshotGrants(handle);
    assert.equal(accessOf(after, 'doctor', 'clinical'), 'edit', 'gate restored');
    for (const role of [...BUILT_IN_ROLES.filter((r) => r !== 'doctor'), CUSTOM_ROLE_KEY]) {
      assert.equal(accessOf(after, role, 'clinical'), 'none');
      assert.equal(canOf(after, role, 'clinical', 'edit'), false);
    }
    // Zero collateral: outside the clinical rows, everything is still exactly
    // the restored backup state.
    const nonClinical = (snap) => snap.grants.filter((g) => g.module !== 'clinical');
    assert.deepEqual(nonClinical(after), nonClinical(restored));
    assert.deepEqual(after.users, restored.users);
    assert.deepEqual(after.roles, restored.roles);
  } finally {
    handle.close();
  }
});

test('S7 production path (S04): a real v2 archive restore PRESERVES the clinical grant policy while the ledger claims 029+030', async () => {
  // The booted instance (t) is fully migrated: gate active before the restore.
  const before = snapshotGrants(t.db);
  assert.equal(accessOf(before, 'doctor', 'clinical'), 'edit');
  const beforeClinical = before.grants.filter((g) => g.module === 'clinical' || g.module === 'clinical_override');

  // Craft a legitimate v2 .dcbak whose database is the pre-029 legacy image
  // (same construction as backup-traversal.test.js / backup.js export).
  const { writeBuffer, writeEnd } = await import('../src/utils/tar.js');
  const dbGz = zlib.gzipSync(fs.readFileSync(preDbPath));
  const manifest = Buffer.from(
    JSON.stringify({
      format: 'dentclinic-backup',
      version: 2,
      createdAt: new Date().toISOString(),
      db: { entry: 'dentclinic.db.gz', bytes: dbGz.length },
      files: { count: 0 },
    }),
    'utf8'
  );
  const archivePath = path.join(root, 'pre.dcbak');
  const out = fs.createWriteStream(archivePath);
  await writeBuffer(out, 'manifest.json', manifest);
  await writeBuffer(out, 'dentclinic.db.gz', dbGz);
  await writeEnd(out);
  out.end();
  await finished(out);

  const admin = t.makeUser('s7_admin', 'admin');
  const c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);

  const uploadId = crypto.randomBytes(16).toString('hex'); // matches ^[a-f0-9]{16,64}$
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, fs.readFileSync(archivePath), {
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  assert.equal(up.status, 200, 'archive staged');
  const prev = await c.api('POST', '/api/backup/preview', { uploadId });
  assert.equal(prev.status, 200, 'preview validates the archive');
  const res = await c.api('POST', '/api/backup/restore', { uploadId });
  const body = await res.json();
  assert.equal(res.status, 200, `restore must succeed: ${JSON.stringify(body).slice(0, 200)}`);
  assert.equal(body.ok, true);
  assert.equal(body.summary.users, backup.users.length, 'the fixture users came back');

  // S04 (Path B): the clinical capability rows belong to the RUNNING instance,
  // not the archive — the old file cannot resurrect revoked grants, strip the
  // physician's capability, or truncate the audit ledger. The clinic data
  // around them still restores point-in-time.
  const after = snapshotGrants(t.db);
  const afterClinical = after.grants.filter((g) => g.module === 'clinical' || g.module === 'clinical_override');
  assert.deepEqual(afterClinical, beforeClinical, 'clinical grant rows are untouched by the restore');
  assert.equal(canOf(after, 'doctor', 'clinical', 'edit'), true, 'the gate SURVIVES the old-archive restore');
  assert.deepEqual(
    after.grants.filter((g) => g.module !== 'clinical' && g.module !== 'clinical_override'),
    backup.grants.filter((g) => g.module !== 'clinical' && g.module !== 'clinical_override'),
    'non-clinical grants restore point-in-time from the archive'
  );
  assert.equal(after.ledger.includes(clinicalMigrationFile()), true, 'ledger still claims 029');
  assert.equal(after.ledger.includes(auditMigrationFile()), true, 'ledger still claims 030');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'clinical_audit_events'").get().n, 1, '030 table survives (restore keeps schema)');
  assert.ok(body.policy && body.policy.clinicalGrantRowsPreserved === afterClinical.length, 'the restore response states the preserved policy explicitly');

  // The legacy SOP step (re-apply 029) is now a harmless no-op — it must stay
  // idempotent for operators who still run it from the old runbook.
  applyMigrationSqlAgain(t.db, clinicalMigrationFile());
  const repaired = snapshotGrants(t.db);
  assert.equal(accessOf(repaired, 'doctor', 'clinical'), 'edit', 'gate still there after the legacy SOP step');
  assert.equal(accessOf(repaired, CUSTOM_ROLE_KEY, 'patients'), 'edit', 'and the clinic data was not collateral');
});
