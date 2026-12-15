import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { writeBuffer, writeEnd } from '../src/utils/tar.js';

// Empirical exploit test for the backup-restore path: a malicious .dcbak must
// not be able to write outside the extraction staging area via ../ member
// names (classic tar-slip). Everything stays inside this file's own temp root.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dctrav-'));

// Must be set before src modules are imported (db/index.js opens the DB at
// import time); importing routes/backup.js here does NOT boot the HTTP app.
// The extraction under test never touches the app database — importing the
// module merely opens the singleton as a side effect. ':memory:' keeps that
// singleton off disk entirely, so nothing in this process ever holds a lock
// inside `root` and the finally below can remove the whole root outright.
// (The singleton COULD be closed — node:sqlite close() succeeds even with
// module-level prepared statements outstanding — but a shared handle that
// later tests in this file might still need is a footgun not worth taking.)
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
delete process.env.BACKUP_ENCRYPTION_KEY;

const { extractV2 } = await import('../src/routes/backup.js');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out.push(p);
    if (e.isDirectory()) walk(p, out);
  }
  return out;
}

test('a crafted tar with traversal member names cannot escape the staging dir', async () => {
  // Everything this test creates lives in its own OS-temp root — except the
  // gunzipped database extractV2 hands back: that one lands in the app's
  // shared data/tmp (backup.js hardcodes the dir) and is documented as the
  // CALLER's to delete. finally removes exactly that returned file plus this
  // test's own root, so a failed assertion still leaves no artifact behind.
  let extractedDb = null;
  try {
    // A minimal but valid backup DB (extraction gunzips + the caller opens it).
    const miniDb = path.join(root, 'mini.db');
    const handle = new DatabaseSync(miniDb);
    handle.exec('CREATE TABLE patients (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL)');
    handle.prepare("INSERT INTO patients (code, name) VALUES ('X1', 'بیمار آرشیو')").run();
    handle.close();
    const dbGz = zlib.gzipSync(fs.readFileSync(miniDb));

    const tarPath = path.join(root, 'crafted.dcbak');
    const stream = fs.createWriteStream(tarPath);
    await writeBuffer(stream, 'manifest.json', Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 2, createdAt: new Date().toISOString(), files: { count: 1 } })));
    await writeBuffer(stream, 'dentclinic.db.gz', dbGz);
    await writeBuffer(stream, 'uploads/patient-files/good.txt', Buffer.from('legit member'));
    // The exploit attempts — every shape of traversal/craft a malicious archive
    // could try against the uploads member path.
    await writeBuffer(stream, 'uploads/patient-files/../../evil-a.txt', Buffer.from('pwned'));
    await writeBuffer(stream, 'uploads/../../evil-b.txt', Buffer.from('pwned'));
    await writeBuffer(stream, '../evil-d.txt', Buffer.from('pwned'));
    await writeBuffer(stream, 'uploads/patient-files/sub/evil-e.txt', Buffer.from('pwned'));
    await writeBuffer(stream, 'uploads/patient-files/..\\evil-f.txt', Buffer.from('pwned'));
    await writeBuffer(stream, 'uploads/unknown-root/evil-g.txt', Buffer.from('pwned'));
    await writeEnd(stream);
    // writeEnd only writes the terminator blocks; wait for the stream to flush
    // and close before reading the file back.
    await new Promise((resolve, reject) => stream.end((err) => (err ? reject(err) : resolve())));

    const staging = path.join(root, 'staging');
    const { fileCount, dbPath } = await extractV2(tarPath, { wantFiles: true, filesDest: staging });
    extractedDb = dbPath;

    // The one legitimate member landed inside staging. The backslash entry may
    // also be extracted (fileCount 2) — path.basename() on win32 strips the
    // backslash segments, on POSIX it survives as a literal odd name — either
    // way it lands as a CONTAINED direct child, which the checks below pin.
    assert.ok(fileCount === 1 || fileCount === 2, `unexpected extracted count: ${fileCount}`);
    assert.equal(fs.readFileSync(path.join(staging, 'patient-files', 'good.txt'), 'utf8'), 'legit member');

    // And nothing named like the exploit attempts exists ANYWHERE under this
    // test's temp root — inside or outside staging. The backslash entry (f) may
    // survive as a contained, oddly-named file on Unix; it must still be a DIRECT
    // child of staging/patient-files, never a directory or an escape.
    const everywhere = walk(root);
    for (const evil of ['evil-a.txt', 'evil-b.txt', 'evil-d.txt', 'evil-e.txt', 'evil-g.txt']) {
      assert.ok(!everywhere.some((p) => path.basename(p) === evil), `${evil} must not be written anywhere`);
    }
    const entries = fs.readdirSync(path.join(staging, 'patient-files'), { withFileTypes: true });
    assert.ok(entries.every((e) => e.isFile()), 'no directory is ever created from an archive name');
    assert.ok(entries.every((e) => /^((good)|(evil-f)).*\.txt$/.test(e.name)), `unexpected extracted names: ${entries.map((e) => e.name).join(', ')}`);
  } finally {
    // The shared-dir file this run created (extractV2 handed us its path —
    // never touch anything else in data/tmp). Then the test's own root, whole:
    // with the ':memory:' DB above, nothing in it is ever locked, so this
    // succeeds even while the process is alive.
    if (extractedDb) fs.rmSync(extractedDb, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
