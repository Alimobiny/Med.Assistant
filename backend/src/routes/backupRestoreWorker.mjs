import { parentPort, workerData } from 'node:worker_threads';
import { stageRestoreSnapshot, archiveClientMessage } from './backupPipeline.js';
import {
  applyV2Restore,
  applyV1Restore,
  swapUploads,
  captureLiveGeneration,
  advanceJournal,
  commitGeneration,
  failGeneration,
} from './backupRestoreApply.js';

// Worker thread for POST /api/backup/preview and POST /api/backup/restore
// (see routes/backup.js).
//
// The ENTIRE restore now runs here (Phase 2). The staging half — DCENC1
// decrypt (scrypt!), format detection, the v1 readFileSync/gunzipSync/
// JSON.parse, the v2 tar walk + gunzip, the upload-file staging, the snapshot
// summarize — used to freeze the main thread whole (Phase 0). The final half —
// the live-database table copy and the upload swap — froze it again for the
// duration of the re-insert (Phase 1). Both halves now run inside this
// thread, where blocking is harmless: the main event loop stays free and only
// this request waits.
//
// The Phase-1 blocker was the belief that the copy must go through the app's
// singleton connection (a DatabaseSync handle cannot cross threads). It does
// not: backupRestoreApply.js opens the copy's OWN private connection to the
// live file — the same cross-connection pattern the export worker's VACUUM
// INTO read established. WAL mode keeps the singleton serving readers while
// the copy's single write transaction commits.
//
// Contract:
//   workerData { archive, plain, staging, wantFiles, requirePatients,
//                dbGz, dbOut, liveDbPath } — the temp paths are minted by the
//   route (its tempPath()), which also owns their cleanup; `staging` is null
//   for preview; `liveDbPath` is null for preview and set for restore, which
//   is what makes the apply half run.
//   message    { ok: true, format: 'v1'|'v2', createdAt, summary,
//                snapshotPath?, merge? }  (restore adds `merge`, the route's
//                policy telemetry counts)
//            | { ok: false, kind, message? } — kind is a SHORT stage name
//              ('decrypt'|'v1'|'v1-stage'|'v2'|'unknown'|'apply'); `message`
//              is set ONLY when it is one of the fixed 400-grade Persian
//              archive errors (archiveClientMessage), NEVER the raw
//              err.message: detail stays in this thread's console.error for
//              the operator, and only a client-input class crosses the
//              boundary (S14).
//
// The parsed v1 `backup` object never crosses the postMessage anymore — its
// rows are copied into the live database right here (applyV1Restore). The
// backup key, likewise, is never passed in: the worker reads
// BACKUP_ENCRYPTION_KEY from its (inherited) environment inside decryptToFile.

try {
  const result = await stageRestoreSnapshot(workerData);
  if (workerData.liveDbPath) {
    // T-1 crash-safe restore protocol:
    //   1. Capture the current live generation (DB + uploads) into the journal.
    //   2. Apply the table copy to the live DB (commits inside SQLite).
    //   3. Atomically swap upload directories (rename-based, never delete-first).
    //   4. Commit the journal — only now is the restore considered durable.
    // A crash at any point before step 4 leaves the journal in a recoverable
    // state; startup recovery rolls back to the captured generation.
    try {
      captureLiveGeneration();
      advanceJournal('preserving', { snapshotPath: result.snapshotPath });

      if (result.format === 'v2') {
        result.merge = applyV2Restore({ dbPath: workerData.liveDbPath, snapshotPath: result.snapshotPath });
      } else {
        applyV1Restore({ dbPath: workerData.liveDbPath, backup: result.backup });
        delete result.backup;
      }
      advanceJournal('applied', { snapshotPath: result.snapshotPath });

      swapUploads(workerData.staging);
      commitGeneration();
    } catch (e) {
      failGeneration();
      e.stage = 'apply';
      throw e;
    }
  }
  parentPort.postMessage({ ok: true, ...result });
} catch (e) {
  console.error('backup restore worker failed:', e);
  parentPort.postMessage({ ok: false, kind: e?.stage || 'unknown', message: archiveClientMessage(e?.message) });
}
