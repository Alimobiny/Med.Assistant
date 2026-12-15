import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { boot } from './helpers.js';
import { applyV2Restore } from '../src/routes/backupRestoreApply.js';
import { ROLE_LABELS_MARKER } from '../src/modules/clinic-profile/roleLabels.js';

// The ENTIRE restore (Phase 2) runs in a Worker thread (src/routes/
// backupRestoreWorker.mjs): the staging half (DCENC1 decrypt, format
// detection, v1 readFileSync/gunzipSync/JSON.parse, v2 tar walk + gunzip +
// upload staging, snapshot summarize — stageRestoreSnapshot in
// backupPipeline.js) AND the final half (live table copy + upload swap —
// backupRestoreApply.js, on the worker's own private connection to the live
// file). Nothing restore-shaped blocks the main event loop anymore; every
// restore response says so via copyOffMainThread: true. (The Phase-1 form of
// that note — mainThreadCopyWarning + the DC_RESTORE_MAIN_THREAD
// acknowledgment env — died with the freeze it described.) This file pins the
// operational contract through the HTTP surface, plus one direct unit test of
// the apply module:
//
//   R01 preview + restore round-trip through the worker path, with the exact
//       legacy response shapes (preview summary carries createdAt, restore
//       summary does not) plus the Phase-2 copyOffMainThread marker; a second
//       restore of a fresh export proves idempotency (restoring twice must
//       not double the clinic).
//   R02 the point of the change: while a restore runs in the worker, the app
//       keeps serving other requests on the main thread.
//   R03 failure INSIDE the worker answers the same classes as before with no
//       partial state: a tampered envelope keeps its fixed Persian 400 message
//       across the thread boundary; a killed/timed-out worker yields the
//       route's generic 500 (restore) / sanitized 400 (preview), and the
//       worthless staged upload is dropped. (Mid-apply termination safety —
//       the WAL write lock dying with the thread — is pinned separately in
//       wal-terminate-lock.test.js.)
//   R04 the legacy v1 path through the same worker: parse + file staging +
//       row copy + swap all off-thread, semantics unchanged.
//   R05 applyV2Restore unit contract, called directly: append-only merge,
//       clinical-grant preservation, idempotent double-apply.
//
// Boot pattern copied from backup-worker.test.js; the successful restores
// wipe the REAL dev upload roots (the code under test hardcodes them), so
// before() snapshots those roots and after() puts them back — same pattern as
// backup-v1-traversal.test.js.

const GOOD_KEY = crypto.randomBytes(32).toString('hex');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
// Same resolution as src/utils/dataDir.js: the test runner sandbox
// (scripts/run-tests.mjs) redirects the writable data root per run.
const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(backendDir, 'data');
const avatarsDir = path.join(dataDir, 'uploads', 'avatars');
const patientFilesDir = path.join(dataDir, 'uploads', 'patient-files');

let t;
let c; // admin client
let adminId;
let preserved; // OS-temp snapshot of whatever the upload roots held before us
const settle = () => new Promise((r) => setTimeout(r, 120));

before(async () => {
  preserved = fs.mkdtempSync(path.join(os.tmpdir(), 'rworker-preserve-'));
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(preserved, `${i}-${name}`));
    }
  }

  t = await boot({ backupEncryptionKey: GOOD_KEY });
  const admin = t.makeUser(`rwadmin_${crypto.randomBytes(3).toString('hex')}`, 'admin');
  adminId = admin.id;
  c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);
});

after(async () => {
  await t.stop();
  // Put the upload roots back exactly as they were, even on mid-run failure.
  for (const [i, dir] of [avatarsDir, patientFilesDir].entries()) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(preserved)) {
      if (name.startsWith(`${i}-`)) fs.copyFileSync(path.join(preserved, name), path.join(dir, name.slice(2)));
    }
  }
  fs.rmSync(preserved, { recursive: true, force: true });
});

async function exportBytes() {
  const res = await c.api('GET', '/api/backup/export');
  return { res, body: Buffer.from(await res.arrayBuffer()) };
}

async function upload(buffer) {
  const uploadId = crypto.randomBytes(16).toString('hex');
  const up = await c.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer);
  assert.equal(up.status, 200, `staging failed: ${await up.text()}`);
  return uploadId;
}

// Whole-database fingerprint (append-only ledgers included) for proving a
// FAILED restore changed nothing anywhere. (The count used to read `.c` off a
// query aliased AS n — every table fingerprinted as "undefined", so R03 only
// really pinned the table LIST; fixed while flipping this file for Phase 2.)
function fingerprint() {
  const names = t.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .sort();
  return names.map((n) => `${n}:${t.db.prepare(`SELECT COUNT(*) AS n FROM "${n}"`).get().n}`).join('|');
}

// Sorted listing of both upload roots — a restore that dies during STAGING
// must leave them exactly as it found them (the swap never ran).
const rootsSnapshot = () =>
  [avatarsDir, patientFilesDir]
    .map((dir) => {
      try {
        return fs.readdirSync(dir).sort().join(',');
      } catch {
        return '<missing>';
      }
    })
    .join('||');

test('R01: preview + restore round-trip through the worker, exact response shapes + the Phase-2 marker', async () => {
  const p1 = t.makePatient('بیمار بازگردانی ورکر ۱');
  const p2 = t.makePatient('بیمار بازگردانی ورکر ۲');
  const patientsCount = t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  assert.ok(patientsCount >= 2);

  const { res, body } = await exportBytes();
  assert.equal(res.status, 200, `export: ${res.status}`);
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'encrypted envelope');

  const uploadId = await upload(body);

  // Preview: decrypted, extracted and counted entirely inside the worker.
  const preview = await c.api('POST', '/api/backup/preview', { uploadId });
  const pv = await preview.json().catch(async () => ({ raw: await preview.text().catch(() => '') }));
  assert.equal(preview.status, 200, `preview: ${JSON.stringify(pv)}`);
  assert.equal(pv.summary.patients, patientsCount, 'preview counts the archived patients');
  assert.ok(typeof pv.summary.createdAt === 'string' && pv.summary.createdAt.length > 0, 'preview summary still carries createdAt');

  // Restore: the ENTIRE pipeline (staging + table copy + upload swap) in the
  // worker — response shape unchanged (summary WITHOUT createdAt, policy
  // telemetry intact) except the Phase-2 marker replaces the Phase-1 warning.
  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  const rb = await restore.json();
  assert.equal(restore.status, 200, `restore: ${JSON.stringify(rb).slice(0, 300)}`);
  assert.equal(rb.ok, true);
  assert.equal(rb.summary.patients, patientsCount, 'restore counts match');
  assert.ok(!('createdAt' in rb.summary), 'restore summary keeps its legacy shape (no createdAt)');
  assert.ok(rb.policy && 'clinicalGrantRowsPreserved' in rb.policy && 'auditMergeConflicts' in rb.policy, 'policy telemetry intact');

  // Phase-2 marker: the copy is off the main thread, positively stated; the
  // Phase-1 warning/acknowledgment pair is gone with the freeze it described.
  assert.equal(rb.copyOffMainThread, true, 'restore says the copy ran off the main thread');
  assert.ok(!('mainThreadCopyWarning' in rb), 'the Phase-1 warning is gone');
  assert.ok(!('mainThreadCopyAcknowledged' in rb), 'the Phase-1 acknowledgment flag is gone');

  // Idempotency (the value the old acknowledged-restore block carried): a
  // second restore of a fresh export must not double anything.
  {
    const second = await exportBytes();
    const id2 = await upload(second.body);
    const r2 = await c.api('POST', '/api/backup/restore', { uploadId: id2 });
    const rb2 = await r2.json();
    assert.equal(r2.status, 200, `second restore: ${JSON.stringify(rb2).slice(0, 200)}`);
    assert.equal(rb2.copyOffMainThread, true, 'the Phase-2 marker is on every restore');
  }

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(p1).n, 1, 'patient 1 survived the worker-path restore');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(p2).n, 1, 'patient 2 survived the worker-path restore');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n, patientsCount, 'no duplication');
});

test('R02: other requests keep being served while a restore is staging in the worker', async () => {
  t.makePatient('بیمار حین بازگردانی');
  const { body } = await exportBytes();
  const uploadId = await upload(body);

  let restoreDone = false;
  let healthDuring = 0;
  const inflight = c.api('POST', '/api/backup/restore', { uploadId }).then((res) => {
    restoreDone = true;
    assert.equal(res.status, 200, 'the concurrent restore itself still succeeds');
  });
  // Sequential health probes against the SAME server while the worker runs the
  // WHOLE restore (scrypt decrypt, extract, table copy, upload swap): in the
  // pre-worker era the inline scryptSync/gunzip phases froze the loop and
  // these stalled; in the Phase-1 era the final copy still froze it briefly;
  // now nothing restore-shaped runs on the main thread at all.
  while (!restoreDone) {
    const res = await fetch(`${t.base}/api/health`);
    assert.equal(res.status, 200, 'health stays fully green mid-staging');
    if (!restoreDone) healthDuring++;
  }
  await inflight;
  assert.ok(healthDuring >= 1, `the app answered ${healthDuring} health probes during the restore staging`);
});

test('R03: failures inside the worker staging — same error classes, no partial state', async () => {
  // (a) A tampered envelope fails GCM verification INSIDE the worker; the
  //     fixed Persian BAD_KEY message must cross the thread boundary verbatim
  //     and keep its 400 class, with nothing changed anywhere.
  const good = await exportBytes();
  const tampered = Buffer.from(good.body);
  tampered[tampered.length - 5] ^= 0xff; // flip a byte inside the GCM tag
  let id = await upload(tampered);
  await settle(); // let the export's own audit row land before fingerprinting
  const fp = fingerprint();
  const roots = rootsSnapshot();

  let res = await c.api('POST', '/api/backup/restore', { uploadId: id });
  let rb = await res.json();
  assert.equal(res.status, 400, `tampered envelope must stay a client-side 400: ${JSON.stringify(rb)}`);
  assert.match(rb.error, /کلید رمزنگاری بکاپ نامعتبر است/, 'the exact Persian BAD_KEY error survived the worker hop');
  assert.equal(fingerprint(), fp, 'live DB untouched');
  assert.equal(rootsSnapshot(), roots, 'live upload roots untouched');

  // (b) A killed staging worker (deterministic via the restore-specific
  //     timeout env, 1 ms cannot even boot the thread) is a server fault:
  //     the route's ordinary generic 500, live state untouched.
  process.env.DC_RESTORE_WORKER_TIMEOUT_MS = '1';
  try {
    const again = await exportBytes();
    await settle();
    const fp2 = fingerprint();
    id = await upload(again.body);
    res = await c.api('POST', '/api/backup/restore', { uploadId: id });
    rb = await res.json();
    assert.equal(res.status, 500, `worker timeout must surface as the internal-failure 500: ${JSON.stringify(rb)}`);
    assert.equal(rb.error, 'بازگردانی ناموفق بود؛ داده‌ها بدون تغییر ماندند.', 'the route generic Persian error, unchanged');
    assert.equal(fingerprint(), fp2, 'live DB untouched by the timed-out restore');
    assert.equal(rootsSnapshot(), roots, 'live upload roots untouched by the timed-out restore');

    // (c) Preview with the worker killed: still this route's historical 400,
    //     but with a sanitized generic Persian message (never internal
    //     worker detail), and the worthless staged upload is dropped.
    const third = await exportBytes();
    const id3 = await upload(third.body);
    const pv = await c.api('POST', '/api/backup/preview', { uploadId: id3 });
    const pvb = await pv.json();
    assert.equal(pv.status, 400, `preview timeout stays a 400: ${JSON.stringify(pvb)}`);
    assert.equal(pvb.error, 'فایل پشتیبان قابل خواندن نیست.', 'sanitized generic message — no worker internals toward the client');
    const redo = await c.api('POST', '/api/backup/preview', { uploadId: id3 });
    assert.equal(redo.status, 400, 'the staged upload was dropped by the failed preview');
    assert.match((await redo.json()).error, /یافت نشد/);
  } finally {
    delete process.env.DC_RESTORE_WORKER_TIMEOUT_MS;
  }
});

// LAST in this file on purpose: a v1 restore with a patients-only archive
// replaces the users table too, so nothing after it may rely on the admin
// account still existing in the database.
test('R04: the legacy v1 path stages in the worker and keeps its semantics', async () => {
  const code = `RW-V1-${crypto.randomBytes(3).toString('hex')}`;
  // A v1 backup is one gzipped JSON blob: { format, version, tables, files }.
  const v1 = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        format: 'dentclinic-backup',
        version: 1,
        tables: { patients: [{ id: 424242, code, name: 'بیمار قدیمی ورکر' }] },
        files: { 'avatars/rw-v1-legit.txt': Buffer.from('legacy file', 'utf8').toString('base64') },
      })
    )
  );

  const uploadId = await upload(v1);

  const preview = await c.api('POST', '/api/backup/preview', { uploadId });
  const pv = await preview.json();
  assert.equal(preview.status, 200, `v1 preview through the worker: ${JSON.stringify(pv)}`);
  assert.equal(pv.summary.patients, 1, 'v1 preview counts archived patients');
  assert.equal(pv.summary.files, 1, 'v1 preview counts the archived file');
  assert.equal(pv.summary.createdAt, null, 'v1 preview reports the (absent) createdAt as null');

  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  const rb = await restore.json();
  assert.equal(restore.status, 200, `v1 restore: ${JSON.stringify(rb).slice(0, 300)}`);
  assert.equal(rb.ok, true);
  assert.equal(rb.summary.patients, 1, 'v1 restore summary counts');
  assert.equal(rb.summary.files, 1, 'v1 restore summary files count');
  assert.ok(!('createdAt' in rb.summary), 'v1 restore summary keeps its legacy shape (no createdAt)');
  assert.equal(rb.copyOffMainThread, true, 'v1 restores carry the Phase-2 marker too — row copy and swap also ran in the worker');

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE code = ?').get(code).n, 1, 'the v1 row really restored (worker parse → worker copy)');
  assert.equal(fs.readFileSync(path.join(avatarsDir, 'rw-v1-legit.txt'), 'utf8'), 'legacy file', 'the v1 file really landed (worker staging → worker swap)');
  assert.ok(t.db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n >= 1, 'append-only activity_log was purged by nobody');
});

// R05 is hermetic (its own temp live+snapshot databases, no HTTP, no app
// state), so R04's "LAST HTTP test" constraint does not apply to it: it can
// safely run after the v1 restore has replaced the users table.
// R05b (M17, rule 8): the role-label relabel is ONE-SHOT — recorded in
// clinic_settings so a label the owner later chooses is never reverted by a
// boot. A restore must therefore keep the marker and the labels in step:
//   * an archive from BEFORE migration 052 has no clinic_settings, yet brings
//     `roles` back with the dental labels — the marker is dropped so the boot
//     floor relabels the untouched defaults once more;
//   * a newer archive carries both the labels and the marker — the owner's
//     choice (even the old dental one) restores with them.
test('R05b: M17 role-label marker — dropped for a pre-052 archive, restored with a newer one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-label-'));
  const livePath = path.join(dir, 'live.db');
  const oldPath = path.join(dir, 'old.db');
  const newPath = path.join(dir, 'new.db');
  const make = (file, withSettings, labels, settings = {}) => {
    const h = new DatabaseSync(file);
    h.exec('PRAGMA journal_mode = WAL');
    h.exec('CREATE TABLE roles (key TEXT PRIMARY KEY, label TEXT NOT NULL)');
    if (withSettings) h.exec('CREATE TABLE clinic_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
    for (const [k, l] of Object.entries(labels)) h.prepare('INSERT INTO roles VALUES (?, ?)').run(k, l);
    if (withSettings) for (const [n, v] of Object.entries(settings)) h.prepare('INSERT INTO clinic_settings VALUES (?, ?)').run(n, v);
    h.close();
  };
  const markerRows = (h) => h.prepare('SELECT COUNT(*) AS n FROM clinic_settings WHERE name = ?').get(ROLE_LABELS_MARKER).n;
  const labelOf = (h, key) => h.prepare('SELECT label FROM roles WHERE key = ?').get(key).label;
  try {
    // Live: the relabel ran and is recorded.
    make(livePath, true, { hygienist: 'پرستار', assistant: 'دستیار مطب' }, { specialty: 'general', [ROLE_LABELS_MARKER]: 'done' });
    make(oldPath, false, { hygienist: 'بهداشتکار', assistant: 'دستیار دندانپزشک' });

    applyV2Restore({ dbPath: livePath, snapshotPath: oldPath });
    let h = new DatabaseSync(livePath);
    try {
      assert.equal(labelOf(h, 'hygienist'), 'بهداشتکار', 'roles came back from the archive');
      assert.equal(markerRows(h), 0, 'the marker is dropped: the boot floor relabels once more');
      assert.equal(h.prepare("SELECT value FROM clinic_settings WHERE name = 'specialty'").get().value, 'general', 'the live-only table is otherwise untouched');
    } finally {
      h.close();
    }

    make(newPath, true, { hygienist: 'بهداشتکار', assistant: 'دستیار مطب' }, { specialty: 'dental', [ROLE_LABELS_MARKER]: 'done' });
    applyV2Restore({ dbPath: livePath, snapshotPath: newPath });
    h = new DatabaseSync(livePath);
    try {
      assert.equal(labelOf(h, 'hygienist'), 'بهداشتکار', 'the owner-chosen label in the archive is kept');
      assert.equal(h.prepare("SELECT value FROM clinic_settings WHERE name = 'specialty'").get().value, 'dental');
      assert.equal(markerRows(h), 1, 'and so is the marker — no relabel will follow');
    } finally {
      h.close();
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* best effort — the OS tmp sweep covers the rest */ }
  }
});

test('R05: applyV2Restore unit contract — append-only merge, grant preservation, idempotency', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-v2-'));
  const livePath = path.join(dir, 'live.db');
  const snapPath = path.join(dir, 'snap.db');
  try {
    // A minimal live schema exercising every copy rule: a replaceable table,
    // the grant table, and one append-only ledger.
    const live = new DatabaseSync(livePath);
    live.exec('PRAGMA journal_mode = WAL'); // the real file's mode — the copy relies on it
    live.exec('CREATE TABLE patients (id INTEGER PRIMARY KEY, name TEXT)');
    live.exec('CREATE TABLE role_permissions (role TEXT, module TEXT, access TEXT, PRIMARY KEY (role, module))');
    live.exec('CREATE TABLE activity_log (id INTEGER PRIMARY KEY, action TEXT)');
    live.exec("INSERT INTO patients VALUES (1, 'بیمار زندهٔ پیش از بازگردانی')");
    live.exec("INSERT INTO role_permissions VALUES ('doctor', 'clinical', 'edit')"); // runtime grant — must survive untouched
    live.exec("INSERT INTO role_permissions VALUES ('frontdesk', 'patients', 'view')"); // non-clinical — replaceable
    live.exec("INSERT INTO activity_log VALUES (1, 'رخداد پیش از بکاپ')"); // append-only — must survive
    live.close();

    const snap = new DatabaseSync(snapPath);
    snap.exec('CREATE TABLE patients (id INTEGER PRIMARY KEY, name TEXT)');
    snap.exec('CREATE TABLE role_permissions (role TEXT, module TEXT, access TEXT, PRIMARY KEY (role, module))');
    snap.exec('CREATE TABLE activity_log (id INTEGER PRIMARY KEY, action TEXT)');
    snap.exec("INSERT INTO patients VALUES (7, 'بیمار داخل بکاپ')");
    snap.exec("INSERT INTO role_permissions VALUES ('doctor', 'clinical', 'none')"); // the archive's attempt to strip the doctor
    snap.exec("INSERT INTO role_permissions VALUES ('secretary', 'patients', 'view')");
    snap.exec("INSERT INTO activity_log VALUES (2, 'رخداد داخل بکاپ')"); // a NEW id — merges in
    snap.close();

    const m1 = applyV2Restore({ dbPath: livePath, snapshotPath: snapPath });
    assert.equal(m1.clinicalGrantRowsDiscarded, 1, 'the archive\'s clinical grant row is counted as discarded');
    assert.deepEqual(m1.mergeConflicts, { activity_log: 0 }, 'no id collisions on the first apply');

    // node:sqlite returns null-prototype row objects; spread them into plain
    // objects before deepEqual (strict) or the prototype itself fails the
    // comparison.
    const after1 = new DatabaseSync(livePath);
    assert.deepEqual(
      after1.prepare('SELECT id, name FROM patients').all().map((r) => ({ ...r })),
      [{ id: 7, name: 'بیمار داخل بکاپ' }],
      'replaceable tables are replaced wholesale'
    );
    assert.deepEqual(
      after1.prepare('SELECT role, module, access FROM role_permissions ORDER BY role').all().map((r) => ({ ...r })),
      [
        { role: 'doctor', module: 'clinical', access: 'edit' }, // live row won, archive's 'none' discarded
        { role: 'secretary', module: 'patients', access: 'view' }, // non-clinical archive row inserted
      ],
      'clinical grants belong to the running instance; non-clinical rows replaced'
    );
    assert.deepEqual(
      after1.prepare('SELECT id FROM activity_log ORDER BY id').all().map((r) => r.id),
      [1, 2],
      'append-only ledger: live rows kept, backup rows merged'
    );
    after1.close();

    // Double-apply: restoring the same archive twice must not double anything.
    const m2 = applyV2Restore({ dbPath: livePath, snapshotPath: snapPath });
    assert.equal(m2.clinicalGrantRowsDiscarded, 1);
    // Pre-existing formula behavior, pinned as characterization: on a
    // RE-restore the archive's already-merged ledger row counts as a
    // collision again (liveBefore 2 + mergeBefore 1 − after 2 = 1: the
    // archive's id-2 row was dropped against the live id-2 row). Reported,
    // never silent — and idempotency itself is what matters below.
    assert.equal(m2.mergeConflicts.activity_log, 1, 're-restore conflict count follows the documented formula');
    const after2 = new DatabaseSync(livePath);
    assert.equal(after2.prepare('SELECT COUNT(*) AS n FROM patients').get().n, 1, 'no patient duplication');
    assert.equal(after2.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n, 2, 'no ledger duplication');
    assert.equal(after2.prepare("SELECT access FROM role_permissions WHERE role='doctor' AND module='clinical'").get().access, 'edit', 'the grant survives the second apply too');
    after2.close();
  } finally {
    // Windows: the fresh temp databases are sometimes held for a moment by
    // the indexer/antivirus (EPERM on immediate rmSync). Best effort with a
    // retry; leftovers sit in os.tmpdir() and the OS sweep takes them — a
    // leftover temp dir must never fail green assertions.
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch { /* held — retry */ }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});
