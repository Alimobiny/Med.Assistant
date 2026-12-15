import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot, patientFilesDir } from './helpers.js';

// Data integrity: the upload route writes the radiograph bytes to disk BEFORE
// the patient_files row is inserted. When that INSERT failed, an orphan PHI
// file stayed on disk — unreferenced by any row, yet still inside the
// clinical-files dir and packed into every backup. The insert is now guarded:
// on failure the just-written file is unlinked and the request answers 500.
const FILES_ROOT = path.resolve(patientFilesDir);
const PNG = Buffer.from('89504e470d0a1a0a-pfo-fixture-bytes-0123456789');

// Hand-rolled multipart body for the real-bytes upload path (same helper
// shape as clinical-scope-s13).
function multipartBody(fields, file) {
  const boundary = `----pfo${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mime}\r\n\r\n`));
  chunks.push(file.data);
  chunks.push(Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}

let t;
let c;
let pid;

before(async () => {
  t = await boot();
  pid = t.makePatient('بیمار فایل یتیم');
  const doc = t.makeUser('pfo_doc', 'doctor'); // doctor carries patients:edit
  // Upload routes additionally require a patient relation (S13); the
  // self-service watchlist is the honest source.
  t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(doc.id, pid);
  c = t.client();
  assert.equal((await c.login(doc.username, doc.password)).status, 200);
});

after(async () => {
  // Remove THIS file's fixtures from the shared sandbox uploads dir (the
  // same teardown discipline as files-sec004).
  for (const f of fs.existsSync(FILES_ROOT) ? fs.readdirSync(FILES_ROOT) : []) {
    if (f.startsWith(`p${pid}_`)) fs.rmSync(path.join(FILES_ROOT, f), { force: true });
  }
  await t.stop();
});

const uploadsOnDisk = () => (fs.existsSync(FILES_ROOT) ? fs.readdirSync(FILES_ROOT).filter((f) => f.startsWith(`p${pid}_`)) : []);
const rowCount = (name) => t.db.prepare('SELECT COUNT(*) AS n FROM patient_files WHERE patient_id = ? AND name = ?').get(pid, name).n;

test('control: a healthy upload lands the row and the file together', async () => {
  const { body, headers } = multipartBody({ fileType: 'رادیوگرافی', name: 'PFO-OK' }, { filename: 'ok.png', mime: 'image/png', data: PNG });
  const res = await c.api('POST', `/api/patients/${pid}/files`, body, { headers });
  assert.equal(res.status, 201);
  assert.equal(rowCount('PFO-OK'), 1, 'the row exists');
  assert.equal(uploadsOnDisk().length, 1, 'the bytes are on disk');
});

test('a failed row insert leaves NO orphan PHI file on disk', async () => {
  // The insert failure is not reachable through plain HTTP validation — every
  // 4xx guard (multer, patient, scope, name) runs before the write. Simulate
  // a DB-level fault AFTER the write instead: a trigger aborting patient_files
  // inserts, dropped again right after.
  t.db.exec("CREATE TRIGGER pfo_fail_insert BEFORE INSERT ON patient_files BEGIN SELECT RAISE(ABORT, 'simulated insert failure'); END");
  try {
    const before = uploadsOnDisk();
    const { body, headers } = multipartBody({ fileType: 'رادیوگرافی', name: 'PFO-ORPHAN' }, { filename: 'orphan.png', mime: 'image/png', data: PNG });
    const res = await c.api('POST', `/api/patients/${pid}/files`, body, { headers });
    assert.equal(res.status, 500);
    assert.deepEqual(uploadsOnDisk(), before, 'the just-written PHI file was unlinked');
    assert.equal(rowCount('PFO-ORPHAN'), 0, 'and no row exists either');
  } finally {
    t.db.exec('DROP TRIGGER pfo_fail_insert');
  }
});

test('after the fault clears, uploads work again with no lingering state', async () => {
  const { body, headers } = multipartBody({ fileType: 'رادیوگرافی', name: 'PFO-AFTER' }, { filename: 'after.png', mime: 'image/png', data: PNG });
  const res = await c.api('POST', `/api/patients/${pid}/files`, body, { headers });
  assert.equal(res.status, 201);
  assert.equal(rowCount('PFO-AFTER'), 1);
  assert.equal(uploadsOnDisk().length, 2, 'control file + this one, exactly');
});
