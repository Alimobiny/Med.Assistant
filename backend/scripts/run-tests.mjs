// Test-runner wrapper: the ONLY supported entry for `npm test`.
//
// Sandboxes DENTCLINIC_DATA_DIR for the whole run so that even a test file
// which statically imports a src module that touches the DB (the exact
// incident: a static `import .../scheduler.js` before boot() set DB_PATH)
// creates its database inside a throwaway temp dir — never the repo's real
// backend/data/dentclinic.db. boot() still points DB_PATH at its own per-file
// temp database; this env is the safety net for every path that bypasses it.
//
// backend/test/db-isolation.test.js fails the suite when this wrapper (and
// therefore the sandbox) is bypassed, e.g. a bare `node --test`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-test-data-'));
const args = ['--test', '--test-concurrency=1', ...process.argv.slice(2)];
const res = spawnSync(process.execPath, args, {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: { ...process.env, DENTCLINIC_DATA_DIR: sandbox },
});
try {
  // Best effort: an unclosed handle on Windows can keep a file locked; the OS
  // temp sweep covers whatever survives.
  fs.rmSync(sandbox, { recursive: true, force: true });
} catch {
  /* leave it to the OS */
}
process.exit(res.status ?? 1);
