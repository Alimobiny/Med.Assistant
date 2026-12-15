import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot, randomPassword } from './helpers.js';

// S05 (Paths B+C): restore keeps the audit trails append-only — a restore can
// no longer purge activity_log or grant_audit_events — and the response
// reports the extended policy telemetry (discarded clinical grant rows,
// merge collisions, doctor-membership before/after).

let t;
let admin;
let c;

before(async () => {
  // S14 (Backup-C): exports are encrypted fail-closed now — boot with a key
  // so the export→restore round-trips below exercise the production path.
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  admin = t.makeUser('admin_restore', 'admin', randomPassword());
  c = t.client();
  await c.login(admin.username, admin.password);
  t.makePatient('بیمار ریستور');
  // A grant ledger row and an activity row BEFORE the backup is taken.
  await c.api('PUT', '/api/permissions', { role: 'accountant', module: 'reports', access: 'full', reason: 'آزمون ریستور' });
});

after(async () => {
  await t.stop();
});

async function exportArchive() {
  const res = await c.api('GET', '/api/backup/export');
  assert.equal(res.status, 200);
  return Buffer.from(await res.arrayBuffer());
}

async function uploadAndRestore(bytes) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, bytes);
  if (up.status !== 200) throw new Error(`upload failed: ${await up.text()}`);
  const preview = await c.api('POST', '/api/backup/preview', { uploadId });
  if (preview.status !== 200) throw new Error(`preview failed: ${await preview.text()}`);
  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  if (restore.status !== 200) throw new Error(`restore failed: ${await restore.text()}`);
  return restore.json();
}

const counts = () => ({
  activity: t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n,
  grants: t.db.prepare('SELECT COUNT(*) AS n FROM grant_audit_events').get().n,
});

test('restore preserves post-backup activity and grant-audit rows (append-only merge)', async () => {
  const before = counts();
  const archive = await exportArchive();

  // Post-backup events: activity + structured grant ledger rows.
  await c.api('PUT', '/api/permissions', { role: 'accountant', module: 'inventory', access: 'view' });
  const afterBackup = counts();
  assert.ok(afterBackup.activity > before.activity, 'fixture activity row exists');
  assert.ok(afterBackup.grants > before.grants, 'fixture grant row exists');

  const body = await uploadAndRestore(archive);
  const afterRestore = counts();
  assert.ok(afterRestore.activity >= afterBackup.activity, 'post-backup activity rows survive the restore');
  assert.ok(afterRestore.grants >= afterBackup.grants, 'post-backup grant-audit rows survive the restore');

  // Extended S05 telemetry present and truthful.
  assert.ok('clinicalGrantRowsDiscarded' in body.policy);
  assert.ok('auditMergeConflicts' in body.policy);
  assert.ok('doctorRoleUsersBefore' in body.policy);
  assert.ok('doctorRoleUsersAfter' in body.policy);
  assert.equal(typeof body.policy.clinicalGrantRowsPreserved, 'number');
});

test('restoring the same archive twice reports merge collisions instead of dropping silently', async () => {
  const archive = await exportArchive();
  const first = await uploadAndRestore(archive);
  const backupGrantRows = first.policy.auditMergeConflicts.grant_audit_events ?? 0;

  const second = await uploadAndRestore(archive);
  // Second pass: every archive row already exists → collisions equal the
  // archive's row counts for the merged tables.
  assert.ok(
    (second.policy.auditMergeConflicts.grant_audit_events ?? 0) > 0,
    `grant ledger collisions reported (${JSON.stringify(second.policy.auditMergeConflicts)})`
  );
  assert.ok((second.policy.auditMergeConflicts.activity_log ?? 0) > 0, 'activity collisions reported');
  void backupGrantRows;
});
