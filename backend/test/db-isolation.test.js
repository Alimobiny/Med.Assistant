import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Database-isolation regression (acceptance review 2026-10-17).
//
// Incident class being guarded: during the notifications mission a test file
// statically imported src/modules/notifier/scheduler.js, which transitively
// imports src/db/index.js at module-load — BEFORE helpers.boot() sets
// DB_PATH. db/index.js then created and migrated the repo's REAL
// backend/data/dentclinic.db on the dev machine.
//
// Two guards, both asserted here:
//
//   1. The suite must run under the sandboxed runner: `npm test` goes through
//      scripts/run-tests.mjs, which sets DENTCLINIC_DATA_DIR to a throwaway
//      temp dir for the WHOLE run. Any early import — a future stray static
//      import, anything — can then only ever create a database inside that
//      sandbox, never inside backend/data. A bare `node --test` (no wrapper)
//      fails this assertion loudly.
//
//   2. The mechanism itself: a child process reproduces the original incident
//      (top-level import of the scheduler, no DB_PATH, only the sandbox env)
//      and proves the database lands in the sandbox and that the repo's real
//      backend/data/dentclinic.db is NOT created.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.join(__dirname, '..');
const realDbPath = path.join(backendDir, 'data', 'dentclinic.db');

// Static child script (no interpolation): reproduces the early import and
// reports where the default database landed. All inputs arrive via env.
const CHILD_SCRIPT = `
const target = process.env.DC_ISOLATION_CHILD_TARGET;
Promise.all([import(target), import('node:fs'), import('node:path')])
  .then(([, fs, path]) => {
    const dir = process.env.DENTCLINIC_DATA_DIR;
    process.stdout.write(JSON.stringify({ sandboxDb: fs.existsSync(path.join(dir, 'dentclinic.db')) }));
  })
  .catch((err) => {
    process.stderr.write(String(err));
    process.exit(1);
  });
`;

test('the suite runs sandboxed: DENTCLINIC_DATA_DIR is set by the test runner', () => {
  assert.ok(
    process.env.DENTCLINIC_DATA_DIR,
    'DENTCLINIC_DATA_DIR is not set — run tests via `npm test` (scripts/run-tests.mjs). ' +
      'A bare `node --test` would let an early src import write the real backend/data/dentclinic.db.'
  );
  assert.notEqual(path.resolve(process.env.DENTCLINIC_DATA_DIR), path.join(backendDir, 'data'));
});

test('an early DB-module import (the original incident) lands in the sandbox, never backend/data', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-isolation-'));
  try {
    const childPath = path.join(sandbox, 'child.mjs');
    fs.writeFileSync(childPath, CHILD_SCRIPT);
    const schedulerUrl = pathToFileURL(
      path.join(backendDir, 'src', 'modules', 'notifier', 'scheduler.js')
    ).href;
    const res = spawnSync(process.execPath, [childPath], {
      cwd: backendDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        DB_PATH: '',
        DENTCLINIC_DATA_DIR: sandbox,
        DC_ISOLATION_CHILD_TARGET: schedulerUrl,
      },
    });
    assert.equal(res.status, 0, `child failed: ${res.stderr}`);
    const out = JSON.parse(res.stdout);
    assert.ok(out.sandboxDb, 'early import must create its database inside the sandbox');
    assert.equal(
      fs.existsSync(realDbPath),
      false,
      'the repo real backend/data/dentclinic.db must never be created by tests'
    );
  } finally {
    try {
      fs.rmSync(sandbox, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});
