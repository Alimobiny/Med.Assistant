import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// Data integrity: patients.code is generated as 1000 + the row's own id and
// used to have NO unique index — uniqueness held only by single-writer
// accident, and a restore/merge (or any racing create) could duplicate codes
// silently. Migration 034 repairs existing duplicates first (lowest id keeps
// the code, later ones get '-2','-3',… in id order), then creates a UNIQUE
// index; the API computes the code inside the insert transaction so the index
// can never fire mid-flight.
// M17 (2026-12-15): the code used to be 1000 + MAX(id) + 1, which reuses a
// deleted patient's code for the next person when the deleted row was the
// newest — two patients, one chart number. patients.id is AUTOINCREMENT, so
// deriving the code from the inserted row's own id makes it unrepeatable.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_034 = path.join(__dirname, '..', 'src', 'db', 'migrations', '034_patients_code_unique.sql');

let t;
let c;

before(async () => {
  t = await boot();
  const doc = t.makeUser('pc_doc', 'doctor'); // doctor carries patients:edit
  c = t.client();
  assert.equal((await c.login(doc.username, doc.password)).status, 200);
});

after(async () => {
  await t.stop();
});

test('migration 034: patients.code carries a UNIQUE index', () => {
  const idx = t.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_patients_code'").get();
  assert.ok(idx, 'idx_patients_code exists');
  assert.match(idx.sql, /CREATE UNIQUE INDEX/i);
  const onTable = t.db.prepare("PRAGMA index_list('patients')").all().find((r) => r.name === 'idx_patients_code');
  assert.equal(onTable?.unique, 1, 'SQLite reports the index as unique');
});

test('a direct INSERT reusing an existing code is now impossible', () => {
  t.db.prepare("INSERT INTO patients (code, name) VALUES ('PC-DUP', 'کد تکراری الف')").run();
  assert.throws(
    () => t.db.prepare("INSERT INTO patients (code, name) VALUES ('PC-DUP', 'کد تکراری ب')").run(),
    /UNIQUE constraint failed: patients\.code/,
    'the storage layer, not convention, rejects the duplicate'
  );
});

test('the 034 repair pass dedupes pre-existing duplicates by id order (lowest id keeps the code)', () => {
  // Plant the failure state a bad restore/merge would leave behind: the index
  // gone, three rows sharing one code. Then re-run the migration file itself —
  // it is idempotent by design, which is also how a hand-recovery would work.
  t.db.exec('DROP INDEX idx_patients_code');
  const first = t.db.prepare("INSERT INTO patients (code, name) VALUES ('2001', 'کد الف')").run();
  const second = t.db.prepare("INSERT INTO patients (code, name) VALUES ('2001', 'کد ب')").run();
  const third = t.db.prepare("INSERT INTO patients (code, name) VALUES ('2001', 'کد پ')").run();

  t.db.exec(fs.readFileSync(MIGRATION_034, 'utf8'));

  const codeOf = (rowid) => t.db.prepare('SELECT code FROM patients WHERE id = ?').get(Number(rowid)).code;
  assert.equal(codeOf(first.lastInsertRowid), '2001', 'the original (lowest id) row keeps the code');
  assert.equal(codeOf(second.lastInsertRowid), '2001-2');
  assert.equal(codeOf(third.lastInsertRowid), '2001-3');
  assert.ok(
    t.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_patients_code'").get(),
    'the unique index is back after the repair'
  );
});

test('API generation: the code is the row\'s own number (1000 + id); sequential creates stay distinct', async () => {
  const r1 = await c.api('POST', '/api/patients', { name: 'بیمار کد یک' });
  const r2 = await c.api('POST', '/api/patients', { name: 'بیمار کد دو' });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  const p1 = await r1.json();
  const p2 = await r2.json();
  assert.equal(p1.code, String(1000 + p1.id));
  assert.equal(p2.code, String(1000 + p2.id));
  assert.notEqual(p1.code, p2.code);
  // The throwaway code the insert starts with never survives the transaction.
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM patients WHERE code LIKE 'TMP-%'").get().n, 0);
});

test('a deleted patient\'s chart code is never handed to the next person', async () => {
  const admin = t.makeUser('pc_adm', 'admin'); // deleting needs patients:full
  const ca = t.client();
  assert.equal((await ca.login(admin.username, admin.password)).status, 200);

  const created = await (await c.api('POST', '/api/patients', { name: 'بیمار موقت' })).json();
  assert.equal((await ca.api('DELETE', `/api/patients/${created.id}`)).status, 200);

  const next = await (await c.api('POST', '/api/patients', { name: 'بیمار بعدی' })).json();
  assert.equal(next.code, String(1000 + next.id));
  assert.notEqual(next.code, created.code, 'the old 1000 + MAX(id) + 1 scheme reused exactly this code');
});
