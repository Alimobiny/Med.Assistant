import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
import { ROLE_LABELS_MARKER } from '../src/modules/clinic-profile/roleLabels.js';

// M17 «پروفایل مطب» — the clinic's specialty (migration 052 + module): one
// clinic-wide visibility switch over the dental-era surfaces. Pinned here:
//   * the default is GENERAL and the two dental-era role labels are relabelled
//     — a label the owner changed is never touched (migration AND boot floor);
//   * GET is for every signed-in role, PUT is the admin persona alone;
//   * an unknown stored value reads as general (never widens what is shown);
//   * rule 8: a post-052 archive restores the setting point-in-time, and a
//     verbatim re-run of 052 changes nothing (it must NOT reset the choice).
// (The dental chart's input guards live in test/tooth-chart-validation.test.js.)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION = '052_clinic_profile.sql';
const migrationSql = () => fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', MIGRATION), 'utf8');

let t;
let admin, doctor, reception;
let cAdm, cDoc, cRec;
let assertClinicProfileFloor; // from src/db/index.js — imported after boot() (the established way)

const get = (c) => c.api('GET', '/api/clinic-profile');
const put = (c, specialty) => c.api('PUT', '/api/clinic-profile', { specialty });
const stored = () => t.db.prepare("SELECT value FROM clinic_settings WHERE name = 'specialty'").get()?.value;
const roleLabel = (key) => t.db.prepare('SELECT label FROM roles WHERE key = ?').get(key)?.label;
const profileLogRows = () => t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE 'پروفایل مطب%'").get().n;

before(async () => {
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  admin = t.makeUser('cp_adm', 'admin');
  doctor = t.makeUser('cp_doc', 'doctor');
  reception = t.makeUser('cp_rec', 'reception');
  cAdm = t.client();
  cDoc = t.client();
  cRec = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  assert.equal((await cDoc.login(doctor.username, doctor.password)).status, 200);
  assert.equal((await cRec.login(reception.username, reception.password)).status, 200);
  ({ assertClinicProfileFloor } = await import('../src/db/index.js'));
});

after(async () => {
  await t.stop();
});

test('the migration file follows the §4 checklist: class on the first line, idempotent, no transaction statements', () => {
  const sql = migrationSql();
  assert.match(sql, /^-- 052: ADDITIVE/, 'class declared on the first line');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS clinic_settings/);
  assert.match(sql, /INSERT OR IGNORE INTO clinic_settings/, 'the seed never overwrites a choice');
  assert.doesNotMatch(sql, /\b(BEGIN|COMMIT|ROLLBACK|PRAGMA)\b/i, 'the runner owns the transaction');
});

test('a fresh install is a GENERAL clinic, and the dental-era role labels were relabelled (keys untouched)', async () => {
  assert.equal(stored(), 'general', '052 seeds the row');
  const res = await get(cDoc);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.specialty, 'general');
  assert.equal(body.label, 'مطب عمومی');
  assert.deepEqual(body.specialties.map((s) => s.value), ['general', 'dental']);

  assert.equal(roleLabel('hygienist'), 'پرستار');
  assert.equal(roleLabel('assistant'), 'دستیار مطب');
  // The keys are stable identifiers — users.role and role_permissions hang off them.
  assert.ok(t.db.prepare("SELECT 1 FROM roles WHERE key = 'hygienist'").get());
  assert.ok(t.db.prepare("SELECT 1 FROM roles WHERE key = 'assistant'").get());
});

test('GET needs a session; every signed-in role may read, nobody else may write', async () => {
  assert.equal((await get(t.client())).status, 401, 'signed out');
  assert.equal((await get(cRec)).status, 200, 'reception reads it — it is the clinic\'s shape, not clinical data');

  const denied = await put(cDoc, 'dental');
  assert.equal(denied.status, 403, 'the doctor persona is not the admin persona');
  assert.equal((await put(cRec, 'dental')).status, 403);
  assert.equal(stored(), 'general', 'a denied write changed nothing');
  assert.equal(profileLogRows(), 0, 'and logged nothing');
});

test('the admin flips the profile; the change is persisted, logged, and reversible', async () => {
  const toDental = await put(cAdm, 'dental');
  assert.equal(toDental.status, 200);
  assert.equal((await toDental.json()).specialty, 'dental');
  assert.equal(stored(), 'dental');
  assert.equal((await (await get(cDoc)).json()).label, 'مطب دندان‌پزشکی', 'another session sees it at once');
  assert.equal(profileLogRows(), 1);
  const row = t.db.prepare("SELECT user_id, icon FROM activity_log WHERE action LIKE 'پروفایل مطب%'").get();
  assert.equal(row.user_id, admin.id, 'attributed to the admin who changed it');
  assert.equal(row.icon, 'settings');

  // Saving the current value again is not an event.
  assert.equal((await put(cAdm, 'dental')).status, 200);
  assert.equal(profileLogRows(), 1, 'no duplicate log row');

  assert.equal((await put(cAdm, 'general')).status, 200);
  assert.equal(stored(), 'general', 'flipped back the same way');
  assert.equal(profileLogRows(), 2);
});

test('an invalid specialty is a 400 and never reaches the table', async () => {
  for (const bad of ['ortho', '', null, undefined, 'DENTAL', 1]) {
    const res = await cAdm.api('PUT', '/api/clinic-profile', { specialty: bad });
    assert.equal(res.status, 400, `specialty=${JSON.stringify(bad)}`);
  }
  assert.equal(stored(), 'general');
  assert.equal(profileLogRows(), 2);
});

test('an unknown stored value reads as GENERAL — whatever the row says, it never widens what is shown', async () => {
  t.db.prepare("UPDATE clinic_settings SET value = 'ortho' WHERE name = 'specialty'").run();
  assert.equal((await (await get(cDoc)).json()).specialty, 'general');
  // A missing row reads the same way.
  t.db.prepare("DELETE FROM clinic_settings WHERE name = 'specialty'").run();
  assert.equal((await (await get(cDoc)).json()).specialty, 'general');
  // And the next real save restores the row.
  assert.equal((await (await put(cAdm, 'dental')).json()).specialty, 'dental');
});

test('rule 8: a post-052 archive restores the specialty point-in-time; a verbatim re-run of 052 changes nothing', async () => {
  // The archive moment: a DENTAL clinic.
  assert.equal((await put(cAdm, 'dental')).status, 200);
  assert.equal(stored(), 'dental');
  const exported = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exported.status, 200);
  const archive = Buffer.from(await exported.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n');

  const uploadId = crypto.randomBytes(16).toString('hex');
  const mid = Math.floor(archive.length / 2);
  assert.equal((await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive.subarray(0, mid))).status, 200);
  assert.equal((await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=${mid}`, archive.subarray(mid))).status, 200);

  // A change AFTER the archive — the restore must roll it back to the archive moment.
  assert.equal((await put(cAdm, 'general')).status, 200);
  assert.equal(stored(), 'general');
  const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
  assert.equal(restore.status, 200, JSON.stringify(await restore.json().catch(() => ({}))));
  assert.equal(stored(), 'dental', 'the setting travelled with the archive');

  // Idempotent re-run: 052 verbatim again must not create, reseed or relabel.
  const tablesBefore = t.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'clinic_settings'").get().n;
  t.db.exec(migrationSql());
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'clinic_settings'").get().n, tablesBefore);
  assert.equal(stored(), 'dental', 'the re-run did NOT reset the clinic\'s choice to the seed');
  assert.equal(roleLabel('hygienist'), 'پرستار');
  assert.equal(roleLabel('assistant'), 'دستیار مطب');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE name = ?').get(MIGRATION).n, 1, 'exactly one ledger row');
});

test('the repair is conditional AND one-shot: a label the owner chose is theirs — in the migration, and at every boot', () => {
  const setLabel = (key, label) => t.db.prepare('UPDATE roles SET label = ? WHERE key = ?').run(label, key);
  const marker = () => t.db.prepare('SELECT COUNT(*) AS n FROM clinic_settings WHERE name = ?').get(ROLE_LABELS_MARKER).n;
  // What a pre-052-archive restore leaves behind (restore-worker R05b): the
  // dental labels are back and the "relabel done" marker is gone. And one role
  // carries a label the owner made their own.
  t.db.prepare('DELETE FROM clinic_settings WHERE name = ?').run(ROLE_LABELS_MARKER);
  setLabel('assistant', 'دستیار دندانپزشک');
  setLabel('hygienist', 'کمک‌ارزش‌یاب');

  assertClinicProfileFloor();
  assert.equal(roleLabel('hygienist'), 'کمک‌ارزش‌یاب', 'the owner\'s label is untouched');
  assert.equal(roleLabel('assistant'), 'دستیار مطب', 'the untouched dental default is relabelled');
  assert.equal(marker(), 1, 'the pass is recorded');

  // A second pass finds nothing to do and changes nothing.
  assertClinicProfileFloor();
  assert.equal(roleLabel('hygienist'), 'کمک‌ارزش‌یاب');

  // The owner deliberately brings the old dental label back — a dental clinic
  // that turned the profile around. It must survive every later boot; the
  // floor used to rewrite it on each start.
  setLabel('assistant', 'دستیار دندانپزشک');
  assertClinicProfileFloor();
  assertClinicProfileFloor();
  assert.equal(roleLabel('assistant'), 'دستیار دندانپزشک', 'a label the owner chose is never reverted by a later boot');

  // The same condition holds for a verbatim migration re-run.
  setLabel('hygienist', 'بهداشتکار');
  t.db.exec(migrationSql());
  assert.equal(roleLabel('hygienist'), 'پرستار', 'the migration relabels only the untouched default');
  setLabel('hygienist', 'کمک‌ارزش‌یاب');
  t.db.exec(migrationSql());
  assert.equal(roleLabel('hygienist'), 'کمک‌ارزش‌یاب');
});
