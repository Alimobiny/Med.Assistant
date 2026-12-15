import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Platform pin the Phase-2 restore safety argument rests on (see
// routes/backupRestoreApply.js): the final table copy runs in a Worker that
// writes the LIVE database through its own private connection. If the route's
// timeout terminates that worker mid-transaction, the app must stay writable —
// the WAL write lock has to die with the thread, and the half-written
// transaction has to roll back. Verified empirically on this stack (Node 22+,
// Windows) before the design was committed to; this test re-proves it on every
// run so a future Node/SQLite change that leaks the lock fails loudly here
// instead of bricking real restores in production.

test('terminating a worker mid-WAL-transaction releases the write lock and rolls back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-terminate-'));
  const file = path.join(dir, 'probe.db');
  try {
    // The app's side of the world: one long-lived WAL connection.
    const app = new DatabaseSync(file);
    app.exec('PRAGMA journal_mode = WAL');
    app.exec('PRAGMA busy_timeout = 8000');
    app.exec('CREATE TABLE t (x)');
    app.exec('INSERT INTO t VALUES (1)');

    // The worker's side: private connection, write lock taken, one uncommitted
    // row, then parked forever — exactly the shape of an apply killed by the
    // route timeout mid-copy.
    const workerSrc = `
      const { workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const b = new DatabaseSync(workerData.file);
      b.exec('PRAGMA busy_timeout = 8000');
      b.exec('BEGIN IMMEDIATE');
      b.exec('INSERT INTO t VALUES (99)');
      // Park the thread INSIDE the transaction, exactly like an apply the
      // route timeout kills mid-copy. (A worker that exits gracefully without
      // closing its connection leaks the file HANDLE — a different, also-real
      // Windows behavior — but the timeout path is a hard terminate.)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    `;
    const w = new Worker(workerSrc, { eval: true, workerData: { file } });
    await new Promise((r) => setTimeout(r, 300)); // let it take the write lock

    await w.terminate();

    const t0 = Date.now();
    app.exec('INSERT INTO t VALUES (2)'); // throws SQLITE_BUSY if the lock leaked
    const waitedMs = Date.now() - t0;
    assert.ok(waitedMs < 8000, `write went through without burning the whole busy_timeout (${waitedMs}ms)`);

    const rows = app.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x); // null-prototype rows → scalars
    assert.deepEqual(rows, [1, 2], 'the terminated transaction rolled back (no 99) and both writes stand');
    app.close();
  } finally {
    rmBestEffort(dir);
  }
});

// Windows: a freshly-created database file is sometimes held for a moment by
// the indexer/antivirus, making an immediate rmSync EPERM. Best effort with a
// short retry; whatever still survives sits in os.tmpdir() and the OS sweep
// takes it — a leftover temp dir must never fail a green assertion run.
function rmBestEffort(target) {
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch { /* held — retry */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}
