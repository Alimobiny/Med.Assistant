import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
// Pure inventory/validator (fs/path only, no db) — safe to import statically.
import { validateEnv } from '../src/config.js';

// «پیامک (بیمار)» — the DORMANT SMS seam (migration 046, modules/sms). Owner
// directive: plumbing only — no provider connected, no messaging feature.
// What this file pins:
//   * THE DORMANCY PIN: queueSms records exactly one row with status
//     'skipped' and provider 'none', and nothing touches the network while it
//     runs (fetch spy + TCP connect spy) — even with SMS_PROVIDER set to a
//     real provider's name (unsupported → behaves as none, boot warning);
//   * the seam's validation (body ≤500 → 400-class Persian errors, phone from
//     the argument or the patient row, neither → error; no row on rejection);
//   * the admin-only, read-only HTTP surface (200 shape / doctor 403 / anon
//     401 / no write method exists at all);
//   * structurally: no networking module in modules/sms, and no feature code
//     anywhere in src/ calls queueSms yet;
//   * migration 046: idempotent re-run, schema as designed, MIGRATION_POLICY
//     §4 header present, and both halves of its restore note (RULES.md #8).
//
// Boot pattern: queries.js/provider.js/routes.js are imported DYNAMICALLY
// after boot() — a static import would open db/index.js before boot() points
// DB_PATH at this file's throwaway database.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(__dirname, '..', 'src');
const smsDir = path.join(srcDir, 'modules', 'sms');

const ADMIN_ONLY = 'فقط مدیر مطب به وضعیت و صف پیامک دسترسی دارد.';

let t;
let adminClient;
let doctorClient;
let queueSms;
let listOutbox;
let counts;
let sendSms;
let smsProviderName;
let SUPPORTED_PROVIDERS;
let smsRouter;

before(async () => {
  // A stray operator env must not leak into the dormancy assertions.
  delete process.env.SMS_PROVIDER;
  // Encrypted exports are fail-closed — the key makes the rule-8 round-trip
  // below run through the production export/restore path.
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  ({ queueSms, listOutbox, counts } = await import('../src/modules/sms/queries.js'));
  ({ sendSms, smsProviderName, SUPPORTED_PROVIDERS } = await import('../src/modules/sms/provider.js'));
  ({ default: smsRouter } = await import('../src/modules/sms/routes.js'));

  const admin = t.makeUser('smsadmin', 'admin');
  const doctor = t.makeUser('smsdoc', 'doctor');
  adminClient = t.client();
  assert.equal((await adminClient.login(admin.username, admin.password)).status, 200);
  doctorClient = t.client();
  assert.equal((await doctorClient.login(doctor.username, doctor.password)).status, 200);
});

after(async () => {
  delete process.env.SMS_PROVIDER;
  await t.stop();
});

const outboxRows = () => t.db.prepare('SELECT * FROM sms_outbox ORDER BY id').all();
const outboxCount = () => t.db.prepare('SELECT COUNT(*) AS n FROM sms_outbox').get().n;

// Run fn while counting every outbound attempt the process could make: the
// global fetch AND every TCP socket connect (http/https/undici/tls all end in
// net.Socket.prototype.connect). Both are restored whatever happens.
async function withNetworkSpy(fn) {
  const seen = { fetch: 0, connect: 0 };
  const origFetch = globalThis.fetch;
  const origConnect = net.Socket.prototype.connect;
  globalThis.fetch = (...args) => {
    seen.fetch += 1;
    return origFetch(...args);
  };
  net.Socket.prototype.connect = function spiedConnect(...args) {
    seen.connect += 1;
    return origConnect.apply(this, args);
  };
  try {
    const value = await fn();
    return { value, seen };
  } finally {
    globalThis.fetch = origFetch;
    net.Socket.prototype.connect = origConnect;
  }
}

// Strip comments so prose ABOUT fetch/queueSms never counts as code.
function codeOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function srcFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...srcFiles(full));
    else if (/\.(js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('THE DORMANCY PIN: queueSms records status skipped / provider none and sends nothing', async () => {
  assert.equal(smsProviderName(), 'none');
  assert.deepEqual(await sendSms({ phone: '09120000000', body: 'x' }), { ok: false, skipped: true, provider: 'none' });

  const before = outboxCount();
  const { value: row, seen } = await withNetworkSpy(() =>
    queueSms({ phone: '0912 000 0001', template: 'appointment.reminder', body: '  یادآوری نوبت فردا ساعت ۱۰  ' })
  );
  assert.deepEqual(seen, { fetch: 0, connect: 0 }, 'not one outbound attempt while queueing');

  assert.equal(row.status, 'skipped');
  assert.equal(row.provider, 'none');
  assert.equal(row.sentAt, null);
  assert.equal(row.error, '');
  assert.equal(row.phone, '09120000001', 'phone normalized to the canonical mobile form');
  assert.equal(row.body, 'یادآوری نوبت فردا ساعت ۱۰', 'body trimmed');
  assert.equal(row.template, 'appointment.reminder');
  assert.equal(row.patientId, null);
  assert.ok(row.createdAt && row.createdAt.at && row.createdAt.date, 'UTC stamp rendered through utcStamp');

  assert.equal(outboxCount(), before + 1, 'exactly one outbox row per call');
  const db = t.db.prepare('SELECT * FROM sms_outbox WHERE id = ?').get(row.id);
  assert.equal(db.status, 'skipped', 'the row settled — never left queued');
  assert.equal(db.provider, 'none');
  assert.equal(db.sent_at, null);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM sms_outbox WHERE status != 'skipped'").get().n, 0, 'nothing was ever sent, queued or failed');
});

test('SMS_PROVIDER: only none is supported — any other value behaves as none and warns at boot', async () => {
  assert.deepEqual([...SUPPORTED_PROVIDERS], ['none']);
  assert.ok(Object.isFrozen(SUPPORTED_PROVIDERS), 'no runtime provider registration');

  process.env.SMS_PROVIDER = 'kavenegar';
  try {
    assert.equal(smsProviderName(), 'none', 'an unsupported name resolves to none');
    const { value: row, seen } = await withNetworkSpy(() => queueSms({ phone: '09120000002', body: 'آزمون نام ارائه‌دهندهٔ ناشناخته' }));
    assert.deepEqual(seen, { fetch: 0, connect: 0 });
    assert.equal(row.status, 'skipped');
    assert.equal(row.provider, 'none');
    const status = await (await adminClient.api('GET', '/api/sms/status')).json();
    assert.equal(status.provider, 'none');
    assert.equal(status.enabled, false);
  } finally {
    delete process.env.SMS_PROVIDER;
  }

  // The existing boot-warning channel (config.js validateEnv → server.js).
  const r = validateEnv({ SMS_PROVIDER: 'kavenegar' });
  assert.deepEqual(r.fatal, [], 'never fatal');
  assert.equal(r.values.SMS_PROVIDER, 'none', 'values report what actually runs');
  const w = r.warnings.filter((x) => /SMS_PROVIDER/.test(x));
  assert.equal(w.length, 1);
  assert.ok(w[0].includes('kavenegar') && w[0].includes('none'), 'the warning names the value and the only supported one');
  assert.match(w[0], /[\u0600-\u06FF]/, 'Persian, like every config message');

  for (const env of [{}, { SMS_PROVIDER: 'none' }, { SMS_PROVIDER: ' NONE ' }]) {
    const quiet = validateEnv(env);
    assert.deepEqual(quiet.warnings.filter((x) => /SMS_PROVIDER/.test(x)), [], `no warning for ${JSON.stringify(env)}`);
    assert.equal(quiet.values.SMS_PROVIDER, 'none');
  }
});

test('body validation: required, at most 500 — 400-class Persian errors and no row written', async () => {
  const before = outboxCount();
  await assert.rejects(queueSms({ phone: '09120000003', body: '   ' }), (e) => e.status === 400 && e.message === 'متن پیامک را بنویسید.');
  await assert.rejects(queueSms({ phone: '09120000003' }), (e) => e.status === 400 && e.message === 'متن پیامک را بنویسید.');
  await assert.rejects(
    queueSms({ phone: '09120000003', body: 'ی'.repeat(501) }),
    (e) => e.status === 400 && e.message === 'متن پیامک نمی‌تواند بیشتر از 500 نویسه باشد.'
  );
  await assert.rejects(queueSms({ phone: '09120000003', template: 'free text key', body: 'x' }), (e) => e.status === 400 && e.message === 'کلید قالب پیامک نامعتبر است.');
  assert.equal(outboxCount(), before, 'rejected calls write nothing');

  const edge = await queueSms({ phone: '09120000003', body: 'ی'.repeat(500) });
  assert.equal(edge.status, 'skipped', 'exactly 500 characters is accepted');
  assert.equal(edge.body.length, 500);
});

test('phone resolution: neither phone nor patient → error; patient row phone; explicit phone wins; SET NULL on patient delete', async () => {
  const before = outboxCount();
  await assert.rejects(queueSms({ body: 'بدون گیرنده' }), (e) => e.status === 400 && e.message === 'شمارهٔ موبایل گیرنده یا بیمار را مشخص کنید.');
  await assert.rejects(queueSms({ patientId: 999999, body: 'x' }), (e) => e.status === 400 && e.message === 'بیمار یافت نشد.');
  await assert.rejects(queueSms({ patientId: 'abc', body: 'x' }), (e) => e.status === 400 && e.message === 'شناسهٔ بیمار نامعتبر است.');
  await assert.rejects(queueSms({ phone: '12345', body: 'x' }), (e) => e.status === 400 && /۰۹/.test(e.message));
  const noPhone = t.makePatient('بیمار بی‌شماره');
  await assert.rejects(queueSms({ patientId: noPhone, body: 'x' }), (e) => e.status === 400 && e.message === 'برای این بیمار شمارهٔ موبایل ثبت نشده است.');
  assert.equal(outboxCount(), before, 'no row for any rejected call');

  const patientId = t.makePatient('بیمار پیامک');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09121234567', patientId);
  const fromPatient = await queueSms({ patientId, template: 'recall.checkup', body: 'یادآوری چکاپ دوره‌ای' });
  assert.equal(fromPatient.phone, '09121234567', 'phone resolved from the patients row');
  assert.equal(fromPatient.patientId, patientId);
  assert.equal(fromPatient.status, 'skipped');

  const explicit = await queueSms({ patientId: String(patientId), phone: '۰۹۳۵ ۱۱۱ ۲۲۳۳', body: 'شمارهٔ صریح' });
  assert.equal(explicit.phone, '09351112233', 'the explicit argument wins (Persian digits normalized)');
  assert.equal(explicit.patientId, patientId, 'the patient link is kept');

  // The row keeps the phone/body record; only the link drops (046 FK).
  t.db.prepare('DELETE FROM patients WHERE id = ?').run(patientId);
  const kept = t.db.prepare('SELECT patient_id, phone, status FROM sms_outbox WHERE id = ?').get(fromPatient.id);
  assert.equal(kept.patient_id, null);
  assert.equal(kept.phone, '09121234567');
  assert.equal(kept.status, 'skipped');
});

test('endpoints: admin 200 shape, doctor 403, anon 401 — and no write method exists', async () => {
  const st = await adminClient.api('GET', '/api/sms/status');
  assert.equal(st.status, 200);
  const status = await st.json();
  assert.deepEqual(Object.keys(status).sort(), ['enabled', 'failed', 'provider', 'queued', 'sent', 'skipped']);
  assert.equal(status.provider, 'none');
  assert.equal(status.enabled, false);
  assert.deepEqual({ queued: status.queued, sent: status.sent, failed: status.failed }, { queued: 0, sent: 0, failed: 0 });
  assert.equal(status.skipped, outboxCount(), 'every recorded row is a skipped one');
  assert.deepEqual(counts(), { queued: 0, sent: 0, failed: 0, skipped: status.skipped });

  const ob = await adminClient.api('GET', '/api/sms/outbox');
  assert.equal(ob.status, 200);
  const rows = await ob.json();
  assert.ok(Array.isArray(rows) && rows.length === outboxCount());
  assert.deepEqual(Object.keys(rows[0]).sort(), ['body', 'createdAt', 'error', 'id', 'patientId', 'phone', 'provider', 'sentAt', 'status', 'template']);
  assert.ok(rows.every((r, i) => i === 0 || rows[i - 1].id > r.id), 'newest first');
  assert.ok(rows.some((r) => r.phone === '09351112233'), 'the full phone is shown (admin-only surface, unmasked)');
  assert.deepEqual(rows, listOutbox(100), 'the route serves listOutbox as-is');

  const one = await (await adminClient.api('GET', '/api/sms/outbox?limit=1')).json();
  assert.equal(one.length, 1);
  assert.equal(one[0].id, rows[0].id);
  assert.equal((await adminClient.api('GET', '/api/sms/outbox?limit=abc')).status, 400);
  assert.equal((await adminClient.api('GET', '/api/sms/outbox?limit=0')).status, 400);
  assert.equal((await adminClient.api('GET', '/api/sms/outbox?limit=5000')).status, 200, 'an oversized limit is clamped, not refused');
  assert.equal(listOutbox(5000).length <= 100, true);

  for (const url of ['/api/sms/status', '/api/sms/outbox']) {
    const denied = await doctorClient.api('GET', url);
    assert.equal(denied.status, 403, `doctor on ${url}`);
    assert.equal((await denied.json()).error, ADMIN_ONLY);
    assert.equal((await t.client().api('GET', url)).status, 401, `anon on ${url}`);
  }

  // Nothing over HTTP can queue, send or erase: every write verb falls
  // through to the app's 404 — even for the admin with a valid CSRF token.
  const before = outboxCount();
  for (const [method, url] of [['POST', '/api/sms/send'], ['POST', '/api/sms/outbox'], ['PUT', '/api/sms/outbox/1'], ['DELETE', '/api/sms/outbox/1'], ['POST', '/api/sms/status']]) {
    assert.equal((await adminClient.api(method, url, { phone: '09120000000', body: 'x' })).status, 404, `${method} ${url}`);
  }
  assert.equal(outboxCount(), before);
  const routes = smsRouter.stack.filter((l) => l.route);
  assert.deepEqual(routes.map((l) => l.route.path).sort(), ['/outbox', '/status']);
  assert.deepEqual([...new Set(routes.flatMap((l) => Object.keys(l.route.methods)))], ['get'], 'GET-only router');
});

test('structure: no networking module in modules/sms; no feature code calls queueSms yet', () => {
  const NET_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?(?:http|https|http2|net|tls|dns|dns\/promises|dgram|undici|axios|node-fetch|ws)['"]/;
  const NET_CALL = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/;
  const own = srcFiles(smsDir);
  assert.deepEqual(own.map((f) => path.basename(f)).sort(), ['provider.js', 'queries.js', 'routes.js']);
  for (const file of own) {
    const code = codeOnly(fs.readFileSync(file, 'utf8'));
    assert.ok(!NET_IMPORT.test(code), `${path.basename(file)} imports no networking module`);
    assert.ok(!NET_CALL.test(code), `${path.basename(file)} makes no fetch/XHR/socket call`);
  }

  // The seam exists for the future only: outside modules/sms, src/ never
  // references queueSms, and the module's sole importer is app.js (routes).
  const importers = [];
  for (const file of srcFiles(srcDir)) {
    if (file.startsWith(smsDir + path.sep)) continue;
    const code = codeOnly(fs.readFileSync(file, 'utf8'));
    assert.ok(!/\bqueueSms\b/.test(code), `${path.relative(srcDir, file)} must not call queueSms (dormant seam)`);
    for (const m of code.matchAll(/['"]([^'"]*modules\/sms\/[^'"]*)['"]/g)) importers.push(`${path.relative(srcDir, file).replace(/\\/g, '/')} -> ${m[1]}`);
  }
  assert.deepEqual(importers, ['app.js -> ./modules/sms/routes.js']);
});

test('046: idempotent re-run, schema as designed, MIGRATION_POLICY §4 header present', async () => {
  const before = outboxRows();
  assert.ok(before.length >= 5, 'fixtures from the tests above are present');
  assert.ok(t.db.prepare("SELECT 1 FROM _migrations WHERE name = '046_sms_outbox.sql'").get(), 'ledger row present');
  const health = await (await fetch(`${t.base}/api/health`)).json();
  assert.equal(health.ok, true, 'the migration ledger is current with 046 counted');

  // «اجبار به اجرای دوباره»: the same SQL verbatim without a new ledger row
  // (the 044/045 pattern) — 046 is fully IF NOT EXISTS.
  const sql = fs.readFileSync(path.join(srcDir, 'db', 'migrations', '046_sms_outbox.sql'), 'utf8');
  t.db.exec('BEGIN');
  try {
    t.db.exec(sql);
  } finally {
    t.db.exec('COMMIT');
  }
  assert.deepEqual(outboxRows(), before, 'no row changed');
  assert.ok(t.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_sms_outbox_created'").get());

  const cols = Object.fromEntries(t.db.prepare('PRAGMA table_info(sms_outbox)').all().map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(cols), ['id', 'patient_id', 'phone', 'template', 'body', 'status', 'provider', 'error', 'created_at', 'sent_at']);
  assert.equal(cols.phone.notnull, 1);
  assert.equal(cols.body.notnull, 1);
  assert.equal(cols.template.dflt_value, "''");
  assert.equal(cols.error.dflt_value, "''");
  assert.equal(cols.status.dflt_value, "'queued'");
  assert.equal(cols.provider.dflt_value, "'none'");
  assert.equal(cols.sent_at.notnull, 0);
  const fk = t.db.prepare('PRAGMA foreign_key_list(sms_outbox)').all();
  assert.equal(fk.length, 1);
  assert.equal(fk[0].table, 'patients');
  assert.equal(fk[0].on_delete, 'SET NULL');
  assert.throws(() => t.db.prepare("INSERT INTO sms_outbox (phone, body, status) VALUES ('09120000000', 'x', 'delivered')").run(), /CHECK/);

  assert.ok(/046:\s*ADDITIVE/.test(sql), 'class declared in the first comment');
  assert.ok(sql.includes('CRITICAL_TABLES'), 'CRITICAL_TABLES position explained');
  assert.ok(sql.includes('restore'), 'old-backup restore behavior documented');
  assert.ok(sql.includes('idempotency') && /IF NOT EXISTS/.test(sql), 'idempotency stated and every CREATE guarded');
});

test('rule 8 round-trip: a post-046 archive restores the outbox point-in-time; a pre-046 archive leaves live rows untouched', async () => {
  // A restore also swaps the upload roots under dataDir — allowed only inside
  // the runner's throwaway sandbox (scripts/run-tests.mjs), never backend/data.
  assert.ok(process.env.DENTCLINIC_DATA_DIR, 'run through `npm test` (the sandboxed runner): this test restores archives');

  async function stageAndRestore(buffer) {
    const uploadId = crypto.randomBytes(16).toString('hex');
    const up = await adminClient.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer, {
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(up.status, 200, 'archive staged');
    assert.equal((await adminClient.api('POST', '/api/backup/preview', { uploadId })).status, 200, 'preview validates');
    const res = await adminClient.api('POST', '/api/backup/restore', { uploadId });
    const body = await res.json();
    assert.equal(res.status, 200, `restore: ${JSON.stringify(body).slice(0, 200)}`);
  }

  // Half 1 — an archive taken AFTER 046 carries sms_outbox (backup.js reads
  // sqlite_master) and restores it like any ordinary table.
  const archived = outboxRows();
  const exp = await adminClient.api('GET', '/api/backup/export');
  assert.equal(exp.status, 200);
  const archive = Buffer.from(await exp.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n');
  const late = await queueSms({ phone: '09120000099', body: 'ردیف پس از آرشیو' });
  assert.equal(outboxCount(), archived.length + 1);
  await stageAndRestore(archive);
  assert.deepEqual(outboxRows(), archived, 'the archived outbox came back exactly');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM sms_outbox WHERE id = ?').get(late.id).n, 0, 'point-in-time: the post-archive row is gone');

  // Half 2 — an archive from BEFORE 046 has no sms_outbox table at all
  // (simulated as a legacy v1 file without it): no row comes from it, the
  // table is not a copy target, and the live rows stay exactly as they were.
  await queueSms({ phone: '09120000088', body: 'ردیف زنده پیش از بازگردانی قدیمی' });
  const liveBefore = outboxRows();
  const tables = {};
  for (const { name } of t.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_migrations', 'sms_outbox')")
    .all()) {
    tables[name] = t.db.prepare(`SELECT * FROM "${name}"`).all();
  }
  const v1 = zlib.gzipSync(Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 1, tables, files: {} })));
  await stageAndRestore(v1);
  assert.deepEqual(outboxRows(), liveBefore, 'a pre-046 archive leaves the live outbox untouched');
});
