import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot } from './helpers.js';
import {
  shouldRunAutoBackup, planRotation, pruneAutoBackups, autoBackupsDir,
  isAutoBackupName, autoBackupFileName, autoBackupConfig, runAutoBackupOnce, listAutoBackups,
} from '../src/modules/autobackup/scheduler.js';

// The scheduled auto-backup module (modules/autobackup/scheduler.js):
//   A1 pure decision — hour match, once-per-day guard, disabled short-circuit;
//   A2 pure rotation — keep newest N of OUR names, never touch foreign files;
//   A3 one real run against the booted app DB (key set) → DCENC1 file lands
//      in data/auto-backups + rotation prunes; second run same day → not-due;
//   A4 the status endpoint is admin-only.
const GOOD_KEY = crypto.randomBytes(32).toString('hex');

let t;
let admin;
let doctor;
let c;
let cd;

before(async () => {
  t = await boot({ backupEncryptionKey: GOOD_KEY });
  admin = t.makeUser('ab_adm', 'admin');
  doctor = t.makeUser('ab_doc', 'doctor');
  c = t.client(); cd = t.client();
  assert.equal((await c.login(admin.username, admin.password)).status, 200);
  assert.equal((await cd.login(doctor.username, doctor.password)).status, 200);
});

after(async () => {
  await t.stop();
  // The auto-backups folder lives in the sandboxed data dir the runner wipes,
  // but an in-process handle can outlive t.stop on Windows — best effort.
  try { fs.rmSync(autoBackupsDir(), { recursive: true, force: true }); } catch { /* sweep covers it */ }
});

test('A1: shouldRunAutoBackup — hour, once-per-day, disabled', () => {
  const now = new Date(2026, 10, 6, 3, 7, 0); // 2026-11-06 03:07 local
  assert.equal(shouldRunAutoBackup({ now, hour: 3, disabled: false, names: [] }), true, 'due at the configured hour');
  assert.equal(shouldRunAutoBackup({ now, hour: 4, disabled: false, names: [] }), false, 'not this hour');
  assert.equal(shouldRunAutoBackup({ now, hour: 3, disabled: true, names: [] }), false, 'disabled never runs');
  const todays = autoBackupFileName(now);
  assert.equal(shouldRunAutoBackup({ now, hour: 3, disabled: false, names: [todays] }), false, 'already backed up today');
  assert.equal(shouldRunAutoBackup({ now, hour: 3, disabled: false, names: ['dentclinic-2026-11-05-0300.dcbak'] }), true, "yesterday's file doesn't count");
  assert.equal(shouldRunAutoBackup({ now, hour: 3, disabled: false, names: ['operator-notes.txt'] }), true, 'foreign files are ignored by the guard');
});

test('A2: planRotation/pruneAutoBackups — newest kept, foreign untouched', () => {
  const names = [
    'dentclinic-2026-11-01-0300.dcbak',
    'dentclinic-2026-11-05-0300.dcbak',
    'dentclinic-2026-11-02-0300.dcbak',
    'operator-notes.txt',
    'dentclinic-2026-11-06-0300.dcbak',
  ];
  const plan = planRotation(names, 2);
  assert.deepEqual(plan.kept, ['dentclinic-2026-11-05-0300.dcbak', 'dentclinic-2026-11-06-0300.dcbak'], 'keeps the newest 2 (sorted names are chronological)');
  assert.deepEqual(plan.deleted, ['dentclinic-2026-11-01-0300.dcbak', 'dentclinic-2026-11-02-0300.dcbak'], 'deletes the excess oldest');
  assert.ok(!plan.deleted.includes('operator-notes.txt'), 'foreign files never deleted');

  // Folder-level prune mirrors the plan (parent folder may not exist yet).
  fs.mkdirSync(autoBackupsDir(), { recursive: true });
  const dir = fs.mkdtempSync(path.join(autoBackupsDir(), 'rot-'));
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
  pruneAutoBackups(dir, 2);
  const left = fs.readdirSync(dir).sort();
  assert.deepEqual(left, ['dentclinic-2026-11-05-0300.dcbak', 'dentclinic-2026-11-06-0300.dcbak', 'operator-notes.txt']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('A2b: config resolution + name helpers', () => {
  delete process.env.DC_AUTO_BACKUP_DISABLED;
  delete process.env.DC_AUTO_BACKUP_HOUR;
  delete process.env.DC_AUTO_BACKUP_KEEP;
  const cfg = autoBackupConfig();
  assert.deepEqual(cfg, { disabled: false, hour: 3, keep: 7 }, 'defaults');
  process.env.DC_AUTO_BACKUP_DISABLED = '1';
  process.env.DC_AUTO_BACKUP_HOUR = '5';
  process.env.DC_AUTO_BACKUP_KEEP = '3';
  assert.deepEqual(autoBackupConfig(), { disabled: true, hour: 5, keep: 3 }, 'env overrides (invalid falls back — pin one)');
  process.env.DC_AUTO_BACKUP_HOUR = 'junk';
  assert.equal(autoBackupConfig().hour, 3, 'invalid hour falls back to 3');
  delete process.env.DC_AUTO_BACKUP_DISABLED; delete process.env.DC_AUTO_BACKUP_HOUR; delete process.env.DC_AUTO_BACKUP_KEEP;

  const at = new Date(2026, 10, 6, 3, 0, 0);
  const name = autoBackupFileName(at);
  assert.ok(isAutoBackupName(name), 'our naming pattern self-matches');
  assert.ok(!isAutoBackupName('random.dcbak'), 'foreign name rejected');
});

test('A3: one real run — DCENC1 lands in auto-backups, once-per-day, rotation', async () => {
  // Clean slate for today under the sandbox data dir. Pin the scheduled hour
  // to NOW's hour so the once-per-day decision is due regardless of wall clock.
  fs.rmSync(autoBackupsDir(), { recursive: true, force: true });
  process.env.DC_AUTO_BACKUP_KEEP = '2';
  const prevHour = process.env.DC_AUTO_BACKUP_HOUR;
  process.env.DC_AUTO_BACKUP_HOUR = String(new Date().getHours());
  try {
  const r1 = await runAutoBackupOnce({ now: new Date() });
  assert.equal(r1.ok, true, `first run succeeds (${JSON.stringify(r1)})`);
  const files = listAutoBackups();
  assert.equal(files.length, 1, 'one archive');
  assert.ok(files[0].name.endsWith('.dcbak'));
  const head = Buffer.alloc(7);
  const fd = fs.openSync(path.join(autoBackupsDir(), files[0].name), 'r');
  fs.readSync(fd, head, 0, 7, 0);
  fs.closeSync(fd);
  assert.equal(head.toString('ascii'), 'DCENC1\n', 'encrypted envelope (fail-closed doctrine)');
  assert.ok(files[0].bytes > 1000, 'a real archive, not a stub');

  // Same day again → not-due (no second file).
  const r2 = await runAutoBackupOnce({ now: new Date() });
  assert.deepEqual(r2, { ok: false, reason: 'not-due' }, 'once per day');
  assert.equal(listAutoBackups().length, 1);

  // Rotation across “days”: plant older archives and force another run by
  // clearing today's guard with a fabricated future date — simpler: verify
  // prune honors KEEP with planted files (the same code path the run uses).
  const dir = autoBackupsDir();
  for (const d of ['2026-10-30-0300', '2026-10-31-0300']) {
    fs.writeFileSync(path.join(dir, `dentclinic-${d}.dcbak`), 'old');
  }
  pruneAutoBackups(dir, 2);
  const names = fs.readdirSync(dir).filter(isAutoBackupName).sort();
  assert.equal(names.length, 2, 'KEEP honored');
  assert.ok(!names.some((n) => n.includes('10-30')), 'oldest pruned');
  } finally {
    if (prevHour === undefined) delete process.env.DC_AUTO_BACKUP_HOUR;
    else process.env.DC_AUTO_BACKUP_HOUR = prevHour;
    delete process.env.DC_AUTO_BACKUP_KEEP;
  }
});

test('A3b: disabled env → no writes at all', async () => {
  fs.rmSync(autoBackupsDir(), { recursive: true, force: true });
  process.env.DC_AUTO_BACKUP_DISABLED = '1';
  const r = await runAutoBackupOnce({ now: new Date() });
  assert.deepEqual(r, { ok: false, reason: 'disabled' });
  assert.equal(listAutoBackups().length, 0, 'nothing written');
  delete process.env.DC_AUTO_BACKUP_DISABLED;
});

test('A4: GET /api/backup/auto is admin-only and reports the folder', async () => {
  const denied = await cd.api('GET', '/api/backup/auto');
  assert.equal(denied.status, 403, 'doctor denied');
  const res = await c.api('GET', '/api/backup/auto');
  const body = await res.json().catch(() => null);
  assert.equal(res.status, 200, `admin ok (${JSON.stringify(body)})`);
  assert.ok(typeof body.enabled === 'boolean');
  assert.ok(Array.isArray(body.files));
  assert.ok(body.hour >= 0 && body.keep >= 1);
});
