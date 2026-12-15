import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { boot } from './helpers.js';
import { assertClinicalGrantPolicy, assertAssistantGrantPolicy } from '../src/db/index.js';

// S04 (Path B) — restore safety: the clinical grant policy and the audit
// ledger belong to the RUNNING instance, not to the backup file.
//
// Proven here through the production path (upload → preview → restore):
//   * a pre-029-style archive (no clinical rows, plus a since-revoked
//     break-glass grant and legacy non-clinical drift) can neither strip the
//     physician's capability nor resurrect the revoked grant;
//   * clinic data around the policy still restores point-in-time;
//   * the audit ledger merges append-only (no truncation of post-backup
//     events, no duplication of archived ones);
//   * the same holds for a legacy v1 (gzipped-JSON) archive;
//   * the boot-time floor (assertClinicalGrantPolicy) re-adds only MISSING
//     policy rows and never clobbers a runtime grant.

let t;
let admin, doctor, asst;
let c;
let p1, req1, res1;

before(async () => {
  // S14 (Backup-C): exports are encrypted fail-closed now — boot with a key
  // so the export→restore round-trips below exercise the production path.
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  admin = t.makeUser('brp_adm', 'admin');
  doctor = t.makeUser('brp_doc', 'doctor');
  asst = t.makeUser('brp_asst', 'assistant');
  p1 = t.makePatient('بیمار سیاست بازگردانی');
  c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);
  const cd = t.client();
  assert.equal((await cd.login(doctor.username, doctor.password)).status, 200);
  req1 = await (await cd.api('POST', '/api/lab-followup/requests', { patientId: p1, title: 'درخواست سیاست', orderedDate: '2026-10-10' })).json();
  res1 = await (await cd.api('POST', `/api/lab-followup/requests/${req1.id}/results`, { valueText: 'نتیجهٔ سیاست', isAbnormal: true })).json();
});

after(async () => {
  await t.stop();
});

const clinicalRows = () =>
  t.db.prepare("SELECT role, module, access FROM role_permissions WHERE module IN ('clinical','clinical_override') ORDER BY role, module").all();

async function uploadRestore(buffer) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer, {
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  assert.equal(up.status, 200, 'archive staged');
  assert.equal((await c.api('POST', '/api/backup/preview', { uploadId })).status, 200, 'preview validates');
  const res = await c.api('POST', '/api/backup/restore', { uploadId });
  return { res, body: await res.json() };
}

test('v2 restore: a pre-029 archive preserves the clinical policy and cannot resurrect break-glass', async () => {
  // Two audit events exist BEFORE the archive is taken (they ride along in it).
  t.db.prepare('INSERT INTO clinical_audit_events (event_type, actor_id, ref_table, ref_id, patient_id, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run('request_close_clean', admin.id, 'service_requests', req1.id, p1, 'رخداد آرشیو ۱');
  t.db.prepare('INSERT INTO clinical_audit_events (event_type, actor_id, ref_table, ref_id, patient_id, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run('request_close_clean', admin.id, 'service_requests', req1.id, p1, 'رخداد آرشیو ۲');

  // Archive-time (pre-029-style) grant state: doctor has NO clinical row, the
  // assistant holds a break-glass grant that was revoked later in real life,
  // and a non-clinical drift the restore SHOULD bring back (point-in-time).
  t.db.prepare("DELETE FROM role_permissions WHERE module IN ('clinical','clinical_override')").run();
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('assistant','clinical_override','edit')").run();
  t.db.prepare("UPDATE role_permissions SET access='full' WHERE role='assistant' AND module='patients'").run();

  const exp = await c.api('GET', '/api/backup/export');
  assert.equal(exp.status, 200, 'export');
  const archive = Buffer.from(await exp.arrayBuffer());

  // Live state back to the known-good policy + one post-archive audit event.
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('doctor','clinical','edit') ON CONFLICT(role,module) DO UPDATE SET access='edit'").run();
  t.db.prepare("DELETE FROM role_permissions WHERE module='clinical_override'").run();
  t.db.prepare("UPDATE role_permissions SET access='view' WHERE role='assistant' AND module='patients'").run();
  t.db.prepare('INSERT INTO clinical_audit_events (event_type, actor_id, ref_table, ref_id, patient_id, reason) VALUES (?, ?, ?, ?, ?, ?)')
    .run('request_close_clean', admin.id, 'service_requests', req1.id, p1, 'رخداد پس از آرشیو');
  const liveBefore = clinicalRows();
  const auditBefore = t.db.prepare('SELECT COUNT(*) AS n FROM clinical_audit_events').get().n;
  assert.equal(auditBefore, 3);

  const { res, body } = await uploadRestore(archive);
  assert.equal(res.status, 200, `restore must succeed: ${JSON.stringify(body).slice(0, 200)}`);

  // The policy is instance-owned: unchanged by the old file.
  assert.deepEqual(clinicalRows(), liveBefore, 'clinical grant rows preserved byte-for-byte');
  assert.ok(liveBefore.some((r) => r.role === 'doctor' && r.module === 'clinical' && r.access === 'edit'), 'doctor keeps the decision capability');
  assert.ok(!liveBefore.some((r) => r.module === 'clinical_override'), 'the revoked break-glass grant was NOT resurrected');
  // Clinic data restored point-in-time: the archive's non-clinical drift came back.
  assert.equal(t.db.prepare("SELECT access FROM role_permissions WHERE role='assistant' AND module='patients'").get().access, 'full', 'non-clinical grants follow the archive');
  // The ledger never re-runs migrations — and does not need to.
  const ledger = t.db.prepare('SELECT name FROM _migrations').all().map((r) => r.name);
  assert.ok(ledger.includes('029_clinical_authorization.sql') && ledger.includes('030_clinical_audit_events.sql'));
  // The audit ledger is append-only: archived events kept, post-archive event kept.
  const auditRows = t.db.prepare('SELECT reason FROM clinical_audit_events ORDER BY id').all().map((r) => r.reason);
  assert.equal(auditRows.length, 3, 'no truncation, no duplication');
  assert.ok(auditRows.includes('رخداد پس از آرشیو'), 'post-backup audit events survive the restore');
  // The response states the preserved policy explicitly — nothing silent.
  assert.ok(body.policy && body.policy.clinicalGrantRowsPreserved === liveBefore.length, 'policy telemetry present');
  const act = t.db.prepare('SELECT action FROM activity_log ORDER BY id DESC LIMIT 1').get().action;
  assert.ok(act.includes('سیاست مجوز بالینی'), 'the restore is audited as policy-preserving');
});

test('v1 (legacy) restore: identical protection', async () => {
  const tables = {};
  for (const name of t.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '_migrations'").all().map((r) => r.name)) {
    tables[name] = t.db.prepare(`SELECT * FROM "${name}"`).all();
  }
  // The legacy file claims a resurrectable break-glass grant and a stripped
  // physician capability — both must be ignored on the clinical modules.
  tables.role_permissions = [
    ...tables.role_permissions.filter((r) => r.module !== 'clinical' && r.module !== 'clinical_override'),
    { role: 'assistant', module: 'clinical_override', access: 'edit' },
    { role: 'doctor', module: 'clinical', access: 'none' },
  ];
  const v1 = zlib.gzipSync(Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 1, tables, files: {} })));

  const liveBefore = clinicalRows();
  const { res, body } = await uploadRestore(v1);
  assert.equal(res.status, 200, `v1 restore must succeed: ${JSON.stringify(body).slice(0, 200)}`);
  assert.deepEqual(clinicalRows(), liveBefore, 'v1 restore also preserves the clinical policy rows');
  assert.ok(!clinicalRows().some((r) => r.module === 'clinical_override' && r.access !== 'none'), 'no break-glass resurrection from v1');
});

test('boot floor: assertClinicalGrantPolicy adds only missing rows, never clobbers a runtime grant', () => {
  t.db.prepare("DELETE FROM role_permissions WHERE module IN ('clinical','clinical_override')").run();
  // A runtime grant the owner made — it must survive the boot floor.
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('assistant','clinical','edit')").run();

  assertClinicalGrantPolicy();

  const rows = clinicalRows();
  assert.ok(rows.some((r) => r.role === 'doctor' && r.module === 'clinical' && r.access === 'edit'), 'doctor re-seeded');
  assert.ok(rows.some((r) => r.role === 'assistant' && r.module === 'clinical' && r.access === 'edit'), 'the runtime grant is untouched');
  assert.ok(rows.some((r) => r.role === 'reception' && r.module === 'clinical' && r.access === 'none'), 'every stored role gets an explicit row');
  assert.ok(!rows.some((r) => r.module === 'clinical_override' && r.access !== 'none'), 'break-glass is never granted by the floor');
  assertClinicalGrantPolicy(); // idempotent
  assert.deepEqual(clinicalRows(), rows);
});

// Assistant floor (2026-11-05) — closes the gap found by the migration-policy
// pass: a pre-032 archive predates the assistant module, so its restore drops
// EVERY live assistant grant row (the doctor floor AND the owner's ledgered
// runtime grant) with the rest of the non-clinical module rows, and until the
// floor existed nothing re-seeded them. Pinned here end to end: the gap is
// real through the production restore path, and the next boot's floor re-seeds
// 032's exact policy — fail-closed for admin (a lapsed runtime grant is
// re-made deliberately via the permission UI, never resurrected), idempotent,
// never clobbering. LAST in this file on purpose: the restore below replaces
// non-clinical role_permissions rows wholesale.
test('assistant floor: a pre-032-style restore drops assistant grants; the boot floor re-seeds them fail-closed', async () => {
  const assistantRows = () =>
    t.db.prepare("SELECT role, access FROM role_permissions WHERE module = 'assistant' ORDER BY role").all().map((r) => ({ ...r }));

  // Arrange: the doctor floor plus the owner's runtime grant, exactly the
  // live state the gap destroys.
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('doctor','assistant','edit') ON CONFLICT(role,module) DO UPDATE SET access='edit'").run();
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('admin','assistant','edit') ON CONFLICT(role,module) DO UPDATE SET access='edit'").run();
  const before = assistantRows();
  assert.ok(before.some((r) => r.role === 'doctor' && r.access === 'edit'), 'doctor floor row present before');
  assert.ok(before.some((r) => r.role === 'admin' && r.access === 'edit'), 'owner runtime grant present before');

  // A pre-032-style v1 archive: role_permissions as it existed then — NO
  // assistant rows at all (plus an ordinary non-clinical row so the restore
  // genuinely rewrites the table).
  // HAZARD NOTE: this file imports db/index.js statically (line 6, for the
  // floors), so its app runs on the RUN-WIDE SHARED sandbox dentclinic.db —
  // the documented early-import hazard (see helpers.js makePatient). The
  // earlier restores in this file were always round-trips FROM that same DB,
  // so they left its permission matrix intact; THIS archive is hand-crafted
  // with a crippled matrix, and without the snapshot/restore below it would
  // cripple the shared DB for every test file that boots after us (caught
  // live: clinical-scope-s13 inherited reception-only patients rows).
  const nonClinicalSnapshot = () =>
    t.db.prepare("SELECT role, module, access FROM role_permissions WHERE module NOT IN ('clinical','clinical_override') ORDER BY role, module").all().map((r) => ({ ...r }));
  const savedPerms = nonClinicalSnapshot();

  const v1 = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        format: 'dentclinic-backup',
        version: 1,
        tables: { role_permissions: [{ role: 'reception', module: 'patients', access: 'view' }] },
        files: {},
      })
    )
  );
  try {
    const { res } = await uploadRestore(v1);
    assert.equal(res.status, 200, 'the pre-032 archive itself restores fine');

    // THE GAP, pinned: every assistant row is gone after such a restore.
    assert.equal(assistantRows().length, 0, 'the pre-032 archive really dropped every assistant grant row');

    // The next boot's floor: 032's seed re-runs — fail-closed and idempotent.
    assertAssistantGrantPolicy();
    const after = assistantRows();
    assert.ok(after.some((r) => r.role === 'doctor' && r.access === 'edit'), 'the doctor floor is re-seeded');
    assert.ok(!after.some((r) => r.role === 'admin' && r.access === 'edit'), 'admin comes back fail-closed — the runtime grant is NOT resurrected');
    assert.ok(after.some((r) => r.role === 'admin' && r.access === 'none'), 'admin gets the explicit none row, exactly as 032 decided');
    assertAssistantGrantPolicy(); // idempotent
    assert.deepEqual(assistantRows().map((r) => r), after.map((r) => r));
  } finally {
    // Put the shared DB's non-clinical matrix back exactly as we found it, on
    // every path — including assertion failure — so later files boot normal.
    t.db.prepare("DELETE FROM role_permissions WHERE module NOT IN ('clinical','clinical_override')").run();
    const insert = t.db.prepare('INSERT INTO role_permissions (role, module, access) VALUES (?, ?, ?)');
    for (const r of savedPerms) insert.run(r.role, r.module, r.access);
    assert.deepEqual(nonClinicalSnapshot(), savedPerms, 'the shared DB permission matrix was restored exactly');
  }
});
