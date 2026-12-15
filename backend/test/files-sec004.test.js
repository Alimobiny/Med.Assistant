import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot, randomPassword, patientFilesDir } from './helpers.js';

// SEC-004: clinical files stream through a per-record permission check
// (patients:view) instead of a shared static URL under /uploads.
// S05: the content route is additionally bounded by the caller's patient read
// scope — positive-path users below get one via a watchlist row, mirroring the
// production sources (see phi-surface-s05.test.js for the scope matrix).
const giveScope = (userId, pid) =>
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(userId, pid);

let t;
let patientId;
let fileId;
let fileName;
let filePath;
const FILE_BYTES = Buffer.from('%not-really-a-png-but-fine-for-tests-0123456789');

before(async () => {
  t = await boot();
  patientId = t.makePatient('بیمار فایل');

  fileName = `p${patientId}_0_${Math.random().toString(16).slice(2, 10)}.png`;
  filePath = path.join(patientFilesDir, fileName);
  fs.writeFileSync(filePath, FILE_BYTES);

  const info = t.db
    .prepare('INSERT INTO patient_files (patient_id, name, file_type, icon, file_path, mime) VALUES (?, ?, ?, ?, ?, ?)')
    .run(patientId, 'رادیوگرافی آزمون', 'رادیوگرافی', 'radiology', fileName, 'image/png');
  fileId = Number(info.lastInsertRowid);
});

after(async () => {
  fs.rmSync(filePath, { force: true });
  await t.stop();
});

test('a role with patients:view streams the file through the content route', async () => {
  const u = t.makeUser('doctor_files', 'doctor');
  giveScope(u.id, patientId);
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/api/patients/${patientId}/files/${fileId}/content`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.match(res.headers.get('cache-control'), /private/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.ok(FILE_BYTES.equals(bytes), 'byte-identical content');
});

test('a role without patients:view is refused even with the exact URL (403)', async () => {
  const u = t.makeUser('inv_files', 'inventory_manager');
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/api/patients/${patientId}/files/${fileId}/content`);
  assert.equal(res.status, 403);
});

test('unauthenticated requests are refused (401)', async () => {
  const res = await fetch(`${t.base}/api/patients/${patientId}/files/${fileId}/content`);
  assert.equal(res.status, 401);
});

test('clinical files are no longer served from the static /uploads path', async () => {
  const u = t.makeUser('doctor_static', 'doctor');
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/uploads/patient-files/${fileName}`);
  assert.equal(res.status, 404, 'static serving of clinical files removed');
});

test('patient payload exposes the permission-checked URL, not a static one', async () => {
  const u = t.makeUser('doctor_url', 'doctor');
  giveScope(u.id, patientId);
  const c = t.client();
  await c.login(u.username, u.password);

  const res = await c.api('GET', `/api/patients/${patientId}`);
  assert.equal(res.status, 200);
  const detail = await res.json();
  assert.ok(detail.files.length >= 1, 'fixture file is listed');
  assert.match(detail.files[0].url, new RegExp(`^/api/patients/${patientId}/files/\\d+/content$`));
});

test('a file row pointing outside the clinical-files dir is refused', async () => {
  const evil = t.db
    .prepare('INSERT INTO patient_files (patient_id, name, file_type, icon, file_path, mime) VALUES (?, ?, ?, ?, ?, ?)')
    .run(patientId, 'بدون فایل', 'سایر', 'attach_file', '../../secret.txt', 'text/plain');
  const u = t.makeUser('doctor_trav', 'doctor');
  giveScope(u.id, patientId);
  const c = t.client();
  await c.login(u.username, u.password);
  const res = await c.api('GET', `/api/patients/${patientId}/files/${Number(evil.lastInsertRowid)}/content`);
  assert.equal(res.status, 404, 'path containment rejects traversal-style file_path values');
});
