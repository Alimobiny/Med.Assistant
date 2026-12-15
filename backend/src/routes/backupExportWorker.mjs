import { parentPort, workerData } from 'node:worker_threads';
import { buildBackupArchive } from './backupPipeline.js';

// Worker thread for GET /api/backup/export (see routes/backup.js).
//
// The export pipeline — VACUUM INTO, gzip, tar, AES-256-GCM (scrypt!) — used
// to run on the main thread, where every synchronous step froze the ENTIRE
// app for every user for the duration of an export. Inside this thread all
// of that blocking is harmless: the main event loop stays free and only this
// request waits.
//
// Contract:
//   workerData { dbPath, vacPath, gzPath, tarPath, encPath } — the temp paths
//   are minted by the route (its tempPath()), which also owns their cleanup.
//   message    { ok: true, path, bytes, stamp, fileCount }
//            | { ok: false, kind } — kind is a SHORT stage name
//              ('vacuum'|'gzip'|'tar'|'encrypt'|'unknown'), NEVER the raw
//              err.message: detail stays in this thread's console.error for
//              the operator, and only a class crosses the boundary (S14).
//
// The backup key is never passed in: the worker reads BACKUP_ENCRYPTION_KEY
// from its (inherited) environment inside encryptToFile, so key material
// never rides a postMessage.

try {
  const result = await buildBackupArchive(workerData);
  parentPort.postMessage({ ok: true, ...result });
} catch (e) {
  console.error('backup export worker failed:', e);
  parentPort.postMessage({ ok: false, kind: e?.stage || 'unknown' });
}
