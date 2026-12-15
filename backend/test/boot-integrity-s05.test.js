import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot } from './helpers.js';

// S05 (Path B): startup fails closed when the migration ledger claims security
// migrations the schema cannot back, elevated clinical grants are surfaced at
// boot, and /api/health reports database integrity — not just liveness.
//
// The fail-closed checks run the exported integrity functions against a
// crafted SNAPSHOT handle (same logic the boot path calls at import time);
// the real process-level refusal is proven end-to-end by Track D on an
// isolated port (scenario 8).

let t;
let scratch;

before(async () => {
  t = await boot();
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-s05-boot-'));
});

after(async () => {
  fs.rmSync(scratch, { recursive: true, force: true });
  await t.stop();
});

// Snapshot the healthy test DB to a scratch file (parameter-bound VACUUM INTO)
// and open it as an independent handle the integrity functions can judge.
function snapshotHandle(name) {
  const file = path.join(scratch, `${name}.db`);
  t.db.prepare('VACUUM INTO ?').run(file);
  return new DatabaseSync(file);
}

test('healthy boot: integrity status ok and /api/health is green with migration currency', async () => {
  const { bootIntegrityStatus } = await import('../src/db/index.js');
  const s = bootIntegrityStatus();
  assert.equal(s.ok, true);
  assert.ok(s.applied >= s.expected, `applied (${s.applied}) >= expected (${s.expected})`);
  assert.equal(s.grantWarnings, 0, 'no unexpected elevated grants on a fresh boot');

  const c = t.client();
  const res = await c.api('GET', '/api/health');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.db, 'ok');
  assert.match(body.migrations, /^\d+\/\d+$/);
});

test('clinicalGrantWarnings: doctor clinical:edit is expected; anything else is surfaced', async () => {
  const { clinicalGrantWarnings } = await import('../src/db/index.js');
  assert.deepEqual(clinicalGrantWarnings(), [], 'doctor/clinical and none rows are not warnings');

  // A deliberate runtime grant (or the residue of a swapped file) must be
  // visible at boot — that is the whole point of the warning.
  t.db.prepare("INSERT INTO role_permissions (role, module, access) VALUES ('assistant', 'clinical_override', 'edit')").run();
  const w = clinicalGrantWarnings();
  assert.equal(w.length, 1);
  assert.match(w[0], /assistant -> clinical_override:edit/);
  t.db.prepare("DELETE FROM role_permissions WHERE role = 'assistant' AND module = 'clinical_override'").run();
});

test('ledgered 030 without clinical_audit_events fails closed with the named error', async () => {
  const { verifyBootIntegrityOn } = await import('../src/db/index.js');
  const h = snapshotHandle('no-audit');
  verifyBootIntegrityOn(h); // control: the untouched snapshot is consistent
  h.exec('DROP TABLE clinical_audit_events');
  assert.throws(() => verifyBootIntegrityOn(h), (e) =>
    /ناسازگاری امنیتی دیتابیس/.test(e.message) && /clinical_audit_events/.test(e.message));
  h.close();
});

test('role_permissions without module/access columns fails closed too', async () => {
  const { verifyBootIntegrityOn } = await import('../src/db/index.js');
  const h = snapshotHandle('old-columns');
  // A pre-008-shaped matrix under a ledger that claims 029 — the columns the
  // clinical policy depends on are gone.
  h.exec('DROP TABLE role_permissions');
  h.exec('CREATE TABLE role_permissions (role TEXT, access TEXT, PRIMARY KEY (role))');
  assert.throws(() => verifyBootIntegrityOn(h), (e) =>
    /ناسازگاری امنیتی دیتابیس/.test(e.message) && /module\/access/.test(e.message));
  h.close();
});

test('elevated grant on a swapped file surfaces in the boot warnings (schema consistent)', async () => {
  const { verifyBootIntegrityOn, clinicalGrantWarningsOn } = await import('../src/db/index.js');
  const h = snapshotHandle('warn-grant');
  h.exec("INSERT INTO role_permissions (role, module, access) VALUES ('reception', 'clinical_override', 'full')");
  // A swapped file with a consistent schema still boots (documented owner
  // decision) — but the elevated grant is loudly visible.
  verifyBootIntegrityOn(h);
  const w = clinicalGrantWarningsOn(h);
  assert.ok(w.some((x) => /reception -> clinical_override:full/.test(x)));
  h.close();
});
