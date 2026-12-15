import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { finished } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { boot } from './helpers.js';
import { writeBuffer, writeEnd, readTar } from '../src/utils/tar.js';
import { decryptToFile } from '../src/utils/backupCrypto.js';

// M15: patient-uploads (the M13 patient-submitted files root,
// uploads/patient-uploads) joins the encrypted backup by OWNER APPROVAL —
// migration 048 deliberately excluded it and stands unchanged as the
// historical record; the reversal lives in routes/backupPipeline.js FILE_ROOTS
// and in this file. Two pins, rule-8 style:
//
//   1. Round-trip: a real export carries the root's bytes and a full
//      export → chunked upload → preview → restore cycle brings the exact
//      bytes AND the patient_uploads row back, while the OTHER roots'
//      seeded fixtures (avatars / patient-files) survive the same swap.
//   2. Point-in-time truth for pre-M15 archives: swapUploads
//      (src/routes/backupRestoreApply.js) wipes every live file in EVERY
//      registered root FIRST and then renames the staged ones in — a root the
//      archive staged NOTHING for ends up EMPTY (it is not skipped). So
//      restoring an archive shaped like every pre-M15 backup (no
//      uploads/patient-uploads entries) WIPES existing patient-uploads files.
//      That is pinned here as the honest point-in-time contract, not a bug:
//      an old archive restores the clinic to that moment, exactly like it
//      does for patient-files. The DB half keeps 048's documented matrix —
//      the snapshot predates the patient_uploads table, so the table is not a
//      copy target and the live ROWS survive untouched (files gone → the
//      content route 404s and the patient can re-send; 048's own words).
//
// The pre-M15 archive is built honestly from THIS run's real export: decrypt
// the DCENC1 envelope with the run's own key, drop the patient-uploads tar
// members, and DROP TABLE patient_uploads from the snapshot db — a byte-shape
// a pre-048 writer really produced. It is uploaded UNENCRYPTED (a plain v2
// tar), the explicitly documented legacy path for archives that predate
// encryption (routes/backup.js, restore format auto-detection).
//
// UPLOAD-ROOTS NOTE (same as e2e-critical.test.js / restore-worker.test.js,
// now for THREE roots): a successful restore wipes the REAL upload roots —
// avatars + patient-files + patient-uploads (hardcoded as FILE_ROOTS in
// backupRestoreApply.js) — and swaps in the ones staged from the archive.
// before() therefore snapshots all three roots and after() puts them back
// exactly, even on mid-run failure. Without this, a test restore would eat
// whatever earlier test files left in the shared sandbox data dir.

const BACKUP_KEY = crypto.randomBytes(32).toString('hex');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
// Same resolution as src/utils/dataDir.js: the sandboxed runner
// (scripts/run-tests.mjs) redirects the writable data root per run.
const dataDir = process.env.DENTCLINIC_DATA_DIR
  ? path.resolve(process.env.DENTCLINIC_DATA_DIR)
  : path.join(backendDir, 'data');
const ROOTS = {
  avatars: path.join(dataDir, 'uploads', 'avatars'),
  'patient-files': path.join(dataDir, 'uploads', 'patient-files'),
  'patient-uploads': path.join(dataDir, 'uploads', 'patient-uploads'),
};

// Real 1×1 PNG magic bytes (89 50 4E 47) — distinct payloads per root so a
// crossed swap cannot pass by accident.
const UPLOAD_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
const AVATAR_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFeQGAXlNVsAAAAABJRU5ErkJggg==',
  'base64'
);
const FILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhQGAWj29vQAAAABJRU5ErkJggg==',
  'base64'
);

const UPLOAD_NAME = 'عکس ارسالی بیمار برای دارونامه';
const UPLOAD_FILE = `u42_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
const AVATAR_FILE = `avatar-m15-${crypto.randomBytes(3).toString('hex')}.png`;
const PATIENT_FILE = `file-m15-${crypto.randomBytes(3).toString('hex')}.png`;

// Read a JSON body exactly once (the s14 pitfall — same as e2e-critical).
async function jsonOf(res) {
  try {
    return await res.json();
  } catch {
    return { raw: await res.text().catch(() => '') };
  }
}

let t;
let adm, cAdm;
let preserved; // OS-temp snapshot of the three upload roots before any restore ran
let pid; // the patient owning the patient_uploads row
let archive; // the real DCENC1 export bytes (story state between tests)

before(async () => {
  // Upload-roots preserve (see header): snapshot all three roots before boot
  // so the restores' swaps can never eat anything that was there before us.
  preserved = fs.mkdtempSync(path.join(os.tmpdir(), 'bpu-preserve-'));
  for (const [i, dir] of Object.values(ROOTS).entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      fs.copyFileSync(path.join(dir, name), path.join(preserved, `${i}-${name}`));
    }
  }

  t = await boot({ backupEncryptionKey: BACKUP_KEY });
  const admin = t.makeUser(`bpuadm_${crypto.randomBytes(3).toString('hex')}`, 'admin');
  cAdm = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  adm = admin;

  // Seed: one patient + one patient_uploads row whose real bytes sit in the
  // sandbox patient-uploads root (the same shape routes/modules/portal
  // writes), plus a fixture file in EACH of the other two roots so their
  // survival through the swap is assertable.
  pid = t.makePatient('بیمار بارگذاری M15');
  t.db
    .prepare('INSERT INTO patient_uploads (patient_id, name, note, file_path, mime, size) VALUES (?, ?, ?, ?, ?, ?)')
    .run(pid, UPLOAD_NAME, 'یادداشت آزمایش', UPLOAD_FILE, 'image/png', UPLOAD_PNG.length);
  fs.writeFileSync(path.join(ROOTS['patient-uploads'], UPLOAD_FILE), UPLOAD_PNG);
  fs.writeFileSync(path.join(ROOTS.avatars, AVATAR_FILE), AVATAR_PNG);
  fs.writeFileSync(path.join(ROOTS['patient-files'], PATIENT_FILE), FILE_PNG);
});

after(async () => {
  await t.stop();
  // Put the three upload roots back exactly as they were, even on mid-run
  // failure (the successful restores replaced their contents with the
  // archives' — including the deliberate wipe of patient-uploads).
  for (const [i, dir] of Object.values(ROOTS).entries()) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(preserved)) {
      if (name.startsWith(`${i}-`)) fs.copyFileSync(path.join(preserved, name), path.join(dir, name.slice(2)));
    }
  }
  fs.rmSync(preserved, { recursive: true, force: true });
});

// --- ۱) رفت و برگشت کامل: خروجی ← آپلود دوده‌ای ← بازگردانی ---------------------
test('round-trip: patient-uploads bytes and row survive a full export → restore, alongside the other roots', async () => {
  const exported = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exported.status, 200, `export: ${exported.status}`);
  archive = Buffer.from(await exported.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n', 'fail-closed export is the encrypted envelope');

  // Chunked staging in TWO chunks (the append/resume path runs too).
  const uploadId = crypto.randomBytes(16).toString('hex');
  const mid = Math.max(1, Math.floor(archive.length / 2));
  const up1 = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive.subarray(0, mid));
  assert.equal(up1.status, 200, `first chunk: ${JSON.stringify(await jsonOf(up1))}`);
  const up2 = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=${mid}`, archive.subarray(mid));
  assert.equal(up2.status, 200);
  assert.equal((await jsonOf(up2)).received, archive.length, 'the whole archive was staged');

  // Preview: all three roots' fixture files are inside the archive.
  const preview = await cAdm.api('POST', '/api/backup/preview', { uploadId });
  const pv = await jsonOf(preview);
  assert.equal(preview.status, 200, `preview: ${JSON.stringify(pv)}`);
  assert.ok(pv.summary.files >= 3, 'avatars + patient-files + patient-uploads members are all counted');

  const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
  const rb = await jsonOf(restore);
  assert.equal(restore.status, 200, `restore: ${JSON.stringify(rb).slice(0, 300)}`);
  assert.equal(rb.ok, true);

  // The patient-uploads file came back byte-identical and its row round-tripped.
  const uploadAbs = path.join(ROOTS['patient-uploads'], UPLOAD_FILE);
  assert.ok(fs.existsSync(uploadAbs), 'the patient-submitted file reappeared after the swap');
  assert.ok(fs.readFileSync(uploadAbs).equals(UPLOAD_PNG), 'byte-identical after the restore swap');
  const row = t.db.prepare('SELECT * FROM patient_uploads WHERE patient_id = ?').get(pid);
  assert.ok(row, 'the patient_uploads row round-tripped');
  assert.equal(row.file_path, UPLOAD_FILE);
  assert.equal(row.name, UPLOAD_NAME);
  assert.equal(row.size, UPLOAD_PNG.length);

  // The OTHER roots' seeded fixtures survived the same swap, byte-identical.
  assert.ok(fs.readFileSync(path.join(ROOTS.avatars, AVATAR_FILE)).equals(AVATAR_PNG), 'avatars fixture survived');
  assert.ok(fs.readFileSync(path.join(ROOTS['patient-files'], PATIENT_FILE)).equals(FILE_PNG), 'patient-files fixture survived');
});

// --- ۲) آرشیو پیش از M15: پوشَندهٔ point-in-time -----------------------------------
test('pre-M15 archive (no uploads/patient-uploads members) WIPES live patient-uploads files; rows keep 048 semantics', async () => {
  assert.ok(archive, 'depends on the round-trip test having exported');

  // Rebuild this run's real export into the pre-M15 shape: decrypt with the
  // run's own key, keep everything EXCEPT the uploads/patient-uploads members
  // and the patient_uploads table (a snapshot a pre-048 writer really made).
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bpu-prem15-'));
  try {
    const encPath = path.join(work, 'export.dcbak');
    const plainPath = path.join(work, 'plain.tar');
    fs.writeFileSync(encPath, archive);
    await decryptToFile(encPath, plainPath);

    let manifest = null;
    let dbGz = null;
    const uploads = [];
    await readTar(plainPath, async (entry, io) => {
      if (entry.name === 'manifest.json') manifest = JSON.parse((await io.read()).toString('utf8'));
      else if (entry.name === 'dentclinic.db.gz') dbGz = await io.read();
      else if (entry.name.startsWith('uploads/')) uploads.push({ name: entry.name, buf: await io.read() });
    });
    assert.ok(manifest && dbGz, 'the real export carries manifest + db');
    const keptUploads = uploads.filter((u) => !u.name.startsWith('uploads/patient-uploads/'));
    assert.ok(keptUploads.length < uploads.length, 'the export really carried patient-uploads members (M15 inclusion)');

    // Drop the table from the snapshot db — the genuine pre-048 db shape.
    const dbFile = path.join(work, 'snap.db');
    fs.writeFileSync(dbFile, zlib.gunzipSync(dbGz));
    const snap = new DatabaseSync(dbFile);
    try {
      snap.exec('DROP TABLE IF EXISTS patient_uploads');
    } finally {
      snap.close();
    }
    const dbGz2 = zlib.gzipSync(fs.readFileSync(dbFile));

    // Write the pre-M15 plain v2 tar (unencrypted = the documented legacy
    // restore path for archives that predate encryption).
    const oldTar = path.join(work, 'pre-m15.tar');
    const tar = fs.createWriteStream(oldTar);
    const mtime = Date.now() / 1000;
    try {
      const m = { ...manifest, db: { ...manifest.db, bytes: dbGz2.length }, files: { count: keptUploads.length } };
      await writeBuffer(tar, 'manifest.json', Buffer.from(JSON.stringify(m, null, 2)), mtime);
      await writeBuffer(tar, 'dentclinic.db.gz', dbGz2, mtime);
      for (const u of keptUploads) await writeBuffer(tar, u.name, u.buf, mtime);
      await writeEnd(tar);
      tar.end();
      await finished(tar);
    } catch (e) {
      tar.destroy();
      throw e;
    }

    // Stage and restore the pre-M15 archive through the real HTTP surface.
    const uploadId = crypto.randomBytes(16).toString('hex');
    const bytes = fs.readFileSync(oldTar);
    const up = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, bytes);
    assert.equal(up.status, 200, `plain-tar staging: ${JSON.stringify(await jsonOf(up))}`);
    const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
    const rb = await jsonOf(restore);
    assert.equal(restore.status, 200, `pre-M15 restore: ${JSON.stringify(rb).slice(0, 300)}`);
    assert.equal(rb.ok, true);

    // THE PIN — point-in-time, verified against swapUploads
    // (backupRestoreApply.js): it rmSync's every live file in EVERY FILE_ROOT
    // first and renames the staged ones in afterwards; `if (!fs.existsSync(
    // staging/<root>)) continue` only skips the RENAME-IN, never the wipe. A
    // root the archive staged nothing for therefore ends up EMPTY. Restoring
    // a pre-M15 archive wipes the patient-uploads folder — consistent
    // point-in-time semantics (the whole clinic returns to that moment), the
    // same thing that would happen to patient-files. NOT a bug; pinned.
    const uploadAbs = path.join(ROOTS['patient-uploads'], UPLOAD_FILE);
    assert.ok(!fs.existsSync(uploadAbs), 'the live patient-uploads file is GONE (wiped by the point-in-time swap)');
    assert.deepEqual(fs.readdirSync(ROOTS['patient-uploads']), [], 'the root is empty — nothing was staged for it');

    // The DB half keeps migration 048's documented matrix: the snapshot
    // predates the patient_uploads table, so the table is not a copy target
    // and the live ROWS survive untouched (files gone → content 404 → the
    // patient re-sends; exactly what 048 said happens without the bytes).
    const row = t.db.prepare('SELECT * FROM patient_uploads WHERE patient_id = ?').get(pid);
    assert.ok(row, 'the row survives — 048 matrix: table absent from the snapshot ⇒ live rows untouched');

    // The roots the pre-M15 archive DID carry keep their bytes (still the
    // exact fixtures from the round-trip — restored, not merely left alone).
    assert.ok(fs.readFileSync(path.join(ROOTS.avatars, AVATAR_FILE)).equals(AVATAR_PNG), 'avatars fixture restored');
    assert.ok(fs.readFileSync(path.join(ROOTS['patient-files'], PATIENT_FILE)).equals(FILE_PNG), 'patient-files fixture restored');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
