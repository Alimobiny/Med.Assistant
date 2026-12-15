import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from './helpers.js';

// The export pipeline (VACUUM INTO → gzip → tar → DCENC1 encrypt) runs in a
// Worker thread (src/routes/backupExportWorker.mjs + backupPipeline.js), not
// on the main event loop. This file pins the operational contract of that
// split through the HTTP surface only:
//
//   W01 the response contract is unchanged — status/headers/bytes are exactly
//       what the inline pipeline produced (DCENC1 envelope, attachment
//       filename, no-store), and the export's audit row still lands.
//   W02 the worker-built archive really restores: export → chunked upload →
//       preview → restore through the EXISTING endpoints, e2e-s16 style.
//   W03 the worker failure path answers the route's ordinary generic 500 —
//       simulated deterministically with DC_BACKUP_WORKER_TIMEOUT_MS=1, which
//       terminates the worker before it can possibly finish (worker boot plus
//       scrypt alone take orders of magnitude longer than 1 ms).
//   W04 the point of the whole change: while an export is in flight, the app
//       keeps serving OTHER requests on the main thread.
//
// Boot pattern copied from backup-sec005.test.js: env overrides via boot()
// before any src import, one process per file via the runner sandbox.

const GOOD_KEY = crypto.randomBytes(32).toString('hex');

let t;
let c; // admin client
let adminId;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcworker-'));
const settle = () => new Promise((r) => setTimeout(r, 120));

before(async () => {
  t = await boot({ backupEncryptionKey: GOOD_KEY });
  const admin = t.makeUser(`wkadmin_${crypto.randomBytes(3).toString('hex')}`, 'admin');
  adminId = admin.id;
  c = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);
});

after(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  await t.stop();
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

test('W01: export response contract is unchanged and the audit row still lands', async () => {
  const before = t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE user_id = ? AND icon = 'cloud_download'").get(adminId).n;

  const { res, body } = await exportBytes();
  assert.equal(res.status, 200, `export: ${res.status}`);
  assert.ok(body.length > 1024, 'a real archive body, not a stub');
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'fail-closed encrypted envelope');
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="dentclinic-backup-\d{4}-\d{2}-\d{2}\.dcbak"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  // The route's activity-log side effect survives the worker split (it runs in
  // the handler's continuation after the response is flushed).
  await settle();
  const after = t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE user_id = ? AND icon = 'cloud_download'").get(adminId).n;
  assert.equal(after, before + 1, 'exactly one cloud_download audit row for the export');
});

test('W02: a worker-built archive round-trips through the existing preview/restore endpoints', async () => {
  const p1 = t.makePatient('بیمار ورکر ۱');
  const p2 = t.makePatient('بیمار ورکر ۲');
  const patientsCount = t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n;
  assert.ok(patientsCount >= 2);

  const { res, body } = await exportBytes();
  assert.equal(res.status, 200);
  assert.equal(body.subarray(0, 7).toString('ascii'), 'DCENC1\n');

  const uploadId = await upload(body);

  const preview = await c.api('POST', '/api/backup/preview', { uploadId });
  const pv = await preview.json().catch(async () => ({ raw: await preview.text().catch(() => '') }));
  assert.equal(preview.status, 200, `preview: ${JSON.stringify(pv)}`);
  const summary = pv.summary;
  assert.equal(summary.patients, patientsCount, 'preview counts the archived patients');
  assert.ok(typeof summary.createdAt === 'string' && summary.createdAt.length > 0, 'manifest createdAt reported');

  const restore = await c.api('POST', '/api/backup/restore', { uploadId });
  const rb = await restore.json();
  assert.equal(restore.status, 200, `restore: ${JSON.stringify(rb).slice(0, 200)}`);
  assert.equal(rb.ok, true);

  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(p1).n, 1, 'patient 1 survived the restore');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients WHERE id = ?').get(p2).n, 1, 'patient 2 survived the restore');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM patients').get().n, patientsCount, 'no duplication from the restore');
});

test('W03: a terminated/failing worker yields the route generic 500, never a partial archive', async () => {
  process.env.DC_BACKUP_WORKER_TIMEOUT_MS = '1'; // the worker cannot finish in 1 ms — deterministic kill
  const { res, body } = await exportBytes();
  delete process.env.DC_BACKUP_WORKER_TIMEOUT_MS;

  assert.equal(res.status, 500, `worker timeout must surface as the internal-failure 500: ${body.toString('utf8').slice(0, 200)}`);
  const parsed = JSON.parse(body.toString('utf8'));
  assert.equal(parsed.error, 'تهیهٔ نسخهٔ پشتیبان ناموفق بود.', 'the route generic Persian error, unchanged');
  assert.ok(body.length < 1024, 'an error body, not archive bytes');
  assert.equal(body.indexOf(Buffer.from('DCENC1\n')), -1, 'no envelope bytes leaked');
  assert.equal(body.indexOf(Buffer.from('ustar')), -1, 'no plaintext tar structure leaked');
});

test('W04: other requests keep being served while an export is in flight', async () => {
  let exportDone = false;
  let healthDuring = 0;
  const inflight = exportBytes().then(({ res }) => {
    exportDone = true;
    assert.equal(res.status, 200, 'the concurrent export itself still succeeds');
  });
  // Sequential health probes against the SAME server while the worker builds
  // the archive: pre-split, the inline VACUUM/scrypt phases froze the loop and
  // these stalled; now every probe must round-trip on the main thread.
  while (!exportDone) {
    const res = await fetch(`${t.base}/api/health`);
    assert.equal(res.status, 200, 'health stays fully green mid-export');
    if (!exportDone) healthDuring++;
  }
  await inflight;
  assert.ok(healthDuring >= 1, `the app answered ${healthDuring} health probes during the export`);
});
