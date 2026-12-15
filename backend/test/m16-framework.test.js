import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';

// M16 «تکمیل چارچوب» — the three framework modules (migrations 049/050/051):
//   * invoices (E10.4): finance-gated numbered documents — sequential INV-
//     <jalali-year>-<seq>, server-computed totals, draft→issued→cancelled
//     one-way, and the portal sees ONLY issued ones;
//   * referrals (E10.2): clinical outbound tracking — patients module +
//     patientScope, sent→returned requires the returned note, one-way;
//   * patient education (D6): SNAPSHOT sharing (title/body/sources copied at
//     share time), personal-items-of-others refused, flowcharts refused,
//     portal read-only with 404-for-other-patients semantics;
//   * rule 8 (one round-trip covering all three new tables + idempotent
//     re-runs of 049/050/051).
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let t;
let admin, docIn, docOut;
let cAdm, cDocIn, cDocOut;
let pMain, pOther;
let pc, pc2; // patient sessions (dc_pat + its csrf pair)

function patientClient() {
  const c = t.client();
  const inner = c.api;
  c.api = async (method, url, body, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && c.jar.has('dc_pat_csrf') && !opts.noCsrf && !headers['X-CSRF-Token']) {
      headers['X-CSRF-Token'] = c.jar.get('dc_pat_csrf');
    }
    return inner(method, url, body, { ...opts, headers });
  };
  return c;
}

const issueCode = async (patientId) =>
  (await (await cDocIn.api('POST', `/api/patients/${patientId}/portal-code`)).json()).code;

async function patientLogin(phone, code) {
  const c = patientClient();
  const res = await c.api('POST', '/api/portal/login', { phone, code }, { noCsrf: true });
  assert.equal(res.status, 200);
  return c;
}

before(async () => {
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  admin = t.makeUser('m16_adm', 'admin'); // finance:full — the invoice writer
  docIn = t.makeUser('m16_docin', 'doctor'); // watchlist on fixtures → in scope
  docOut = t.makeUser('m16_docout', 'doctor'); // zero relations → out of scope

  pMain = t.makePatient('بیمار چارچوب یک');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09123330001', pMain);
  pOther = t.makePatient('بیمار چارچوب دو');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09123330002', pOther);
  for (const pid of [pMain, pOther]) {
    t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(docIn.id, pid);
  }

  cAdm = t.client();
  cDocIn = t.client();
  cDocOut = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  assert.equal((await cDocIn.login(docIn.username, docIn.password)).status, 200);
  assert.equal((await cDocOut.login(docOut.username, docOut.password)).status, 200);

  pc = await patientLogin('09123330001', await issueCode(pMain));
  pc2 = await patientLogin('09123330002', await issueCode(pOther));
});

after(async () => {
  await t.stop();
});

// --- invoices -------------------------------------------------------------------------

test('invoices: numbered issue with server-computed totals; sequential numbering per Jalali year', async () => {
  const lines = [
    { description: 'ویزیت و معاینه', qty: 1, unitPrice: 500000 },
    { description: 'آزمایش کامل خون', qty: 2, unitPrice: 350000 },
  ];
  const res = await cAdm.api('POST', '/api/invoices', { patientId: pMain, lines, note: 'دور درمان' });
  const inv = await res.json().catch(() => ({}));
  assert.equal(res.status, 201, JSON.stringify(inv));
  assert.match(inv.invoiceNo, /^INV-\d{4}-\d{4}$/);
  assert.equal(inv.total, 500000 + 2 * 350000, 'total computed from lines, not trusted');
  assert.equal(inv.lines.length, 2);
  assert.equal(inv.lines[1].lineTotal, 700000);
  assert.equal(inv.status, 'draft');
  assert.ok(inv.issueDateDisplay, 'Jalali display present');

  const second = await (
    await cAdm.api('POST', '/api/invoices', { patientId: pOther, lines: [{ description: 'مشاوره', qty: 1, unitPrice: 100000 }] })
  ).json();
  const [y1, s1] = inv.invoiceNo.split('-').slice(1);
  const [y2, s2] = second.invoiceNo.split('-').slice(1);
  assert.equal(y1, y2, 'same Jalali year');
  assert.equal(Number(s2), Number(s1) + 1, 'sequential');

  const list = await (await cAdm.api('GET', `/api/invoices?patientId=${pMain}`)).json();
  assert.equal(list.invoices.length, 1);
  assert.equal(list.invoices[0].invoiceNo, inv.invoiceNo);
});

test('invoices: validation + gating + one-way lifecycle + portal sees only issued', async () => {
  const noLines = await cAdm.api('POST', '/api/invoices', { patientId: pMain, lines: [] });
  assert.equal(noLines.status, 400);
  const badQty = await cAdm.api('POST', '/api/invoices', { patientId: pMain, lines: [{ description: 'x', qty: 0, unitPrice: 1 }] });
  assert.equal(badQty.status, 400);
  // doctor is finance:view → cannot write; anonymous cannot read.
  const docWrite = await cDocIn.api('POST', '/api/invoices', { patientId: pMain, lines: [{ description: 'x', qty: 1, unitPrice: 1 }] });
  assert.equal(docWrite.status, 403);
  const anon = await t.client().api('GET', `/api/invoices?patientId=${pMain}`);
  assert.equal(anon.status, 401);
  // doctor CAN read (finance:view).
  const docRead = await cDocIn.api('GET', `/api/invoices?patientId=${pMain}`);
  assert.equal(docRead.status, 200);

  const draft = await (
    await cAdm.api('POST', '/api/invoices', { patientId: pMain, lines: [{ description: 'درمان', qty: 1, unitPrice: 200000 }] })
  ).json();

  const before = await (await pc.api('GET', '/api/portal/me/invoices')).json();
  assert.ok(!before.invoices.some((i) => i.id === draft.id), 'a draft is invisible to the patient');

  const issued = await (
    await cAdm.api('PATCH', `/api/invoices/${draft.id}/status`, { status: 'issued' })
  ).json();
  assert.equal(issued.status, 'issued');
  const after = await (await pc.api('GET', '/api/portal/me/invoices')).json();
  assert.ok(after.invoices.some((i) => i.id === draft.id && i.total === 200000), 'issued invoice reaches the portal');
  assert.equal(after.invoices[0].patientName, undefined, 'no staff internals cross the portal line');

  const reissue = await cAdm.api('PATCH', `/api/invoices/${draft.id}/status`, { status: 'issued' });
  assert.equal(reissue.status, 409, 'only a draft can be issued — one-way');
  const cancelled = await (
    await cAdm.api('PATCH', `/api/invoices/${draft.id}/status`, { status: 'cancelled' })
  ).json();
  assert.equal(cancelled.status, 'cancelled');
  const gone = await (await pc.api('GET', '/api/portal/me/invoices')).json();
  assert.ok(!gone.invoices.some((i) => i.id === draft.id), 'cancelled invoice leaves the portal');
});

// --- referrals ------------------------------------------------------------------------

test('referrals: create → track → return with note; scope and one-way pins', async () => {
  const create = await cDocIn.api('POST', '/api/referrals', {
    patientId: pMain, kind: 'imaging', destination: 'مرکز تصویربرداری مهر', note: 'سونوگرافی شکم',
  });
  const ref = await create.json().catch(() => ({}));
  assert.equal(create.status, 201, JSON.stringify(ref));
  assert.equal(ref.kindLabel, 'تصویربرداری');
  assert.equal(ref.statusLabel, 'ارسال‌شده');
  assert.ok(ref.sentDateDisplay);

  const outOfScope = await cDocOut.api('POST', '/api/referrals', { patientId: pMain, kind: 'lab', destination: 'آزمایشگاه' });
  assert.equal(outOfScope.status, 403);
  const outOfScopeRead = await cDocOut.api('GET', `/api/referrals?patientId=${pMain}`);
  assert.equal(outOfScopeRead.status, 403);

  const noReturn = await cDocIn.api('PATCH', `/api/referrals/${ref.id}/status`, { status: 'returned' });
  assert.equal(noReturn.status, 400, 'returning without the result note is refused');
  const returned = await (
    await cDocIn.api('PATCH', `/api/referrals/${ref.id}/status`, { status: 'returned', returnedNote: 'گزارش سالم، بدون سنگ' })
  ).json();
  assert.equal(returned.statusLabel, 'بازگشته');
  assert.equal(returned.returnedNote, 'گزارش سالم، بدون سنگ');

  const again = await cDocIn.api('PATCH', `/api/referrals/${ref.id}/status`, { status: 'returned', returnedNote: 'دوباره' });
  assert.equal(again.status, 409, 'one-way — a settled referral stays settled');
  const missing = await cDocIn.api('PATCH', '/api/referrals/999999/status', { status: 'cancelled' });
  assert.equal(missing.status, 404);

  const list = await (await cDocIn.api('GET', `/api/referrals?patientId=${pMain}`)).json();
  assert.equal(list.referrals.length, 1);
});

// --- patient education ------------------------------------------------------------------

test('education: snapshot share reaches the portal; privacy rules hold', async () => {
  // A clinic-scope text item (scope rides in the create body).
  const item = await (
    await cDocIn.api('POST', '/api/knowledge/items', {
      title: 'کنترل فشار خون در خانه',
      type: 'note',
      scope: 'clinic',
      category: 'آموزش بیمار',
      body: 'فشار خون را صبح ناشتا و شب قبل خواب اندازه بگیرید و یادداشت کنید.',
    })
  ).json();

  const share = await cDocIn.api('POST', '/api/education/share', { patientId: pMain, itemId: item.id });
  assert.equal(share.status, 201, JSON.stringify(await share.json()));

  // SNAPSHOT: mutating the live item afterwards must not change the share.
  t.db
    .prepare("UPDATE knowledge_item_versions SET body = 'یادداشت داخلی جدید — هرگز نباید دیده شود' WHERE item_id = ?")
    .run(item.id);
  const portal = await (await pc.api('GET', '/api/portal/me/education')).json();
  const mine = portal.education.find((e) => e.title === 'کنترل فشار خون در خانه');
  assert.ok(mine, 'the share reached the patient');
  assert.match(mine.content, /صبح ناشتا/, 'the snapshot body — not the later edit');
  assert.ok(!mine.content.includes('هرگز نباید دیده شود'));
  const other = await (await pc2.api('GET', '/api/portal/me/education')).json();
  assert.equal(other.education.length, 0, 'another patient sees nothing (404 semantics, empty list)');

  // Rule 2: another user's PERSONAL item is refused even for the same reader.
  const personalItem = await (
    await cDocOut.api('POST', '/api/knowledge/items', { title: 'پیش‌نویس شخصی', type: 'note', body: 'x' })
  ).json();
  const steal = await cDocIn.api('POST', '/api/education/share', { patientId: pMain, itemId: personalItem.id });
  assert.equal(steal.status, 403);

  // Rule 3: flowcharts are refused honestly (v1).
  const flow = await (
    await cDocIn.api('POST', '/api/knowledge/items', { title: 'فلوچارت درمان', type: 'flowchart', body: '' })
  ).json();
  const noFlow = await cDocIn.api('POST', '/api/education/share', { patientId: pMain, itemId: flow.id });
  assert.equal(noFlow.status, 400);

  const staffList = await (await cDocIn.api('GET', `/api/education/patient/${pMain}`)).json();
  assert.ok(staffList.shares.some((s) => s.title === 'کنترل فشار خون در خانه'));
});

// --- rule 8: one round-trip covering 049/050/051 + idempotent re-runs ---------------------

test('rule 8: post-051 archive restores all three M16 tables point-in-time; migrations re-run idempotently', async () => {
  // Seed one row in each new table (some exist from the tests above; make sure).
  const invCount = () => t.db.prepare('SELECT COUNT(*) n FROM invoices').get().n;
  const refCount = () => t.db.prepare('SELECT COUNT(*) n FROM referrals').get().n;
  const eduCount = () => t.db.prepare('SELECT COUNT(*) n FROM patient_education_shares').get().n;
  assert.ok(invCount() >= 1 && refCount() >= 1 && eduCount() >= 1, 'fixtures present');

  const exported = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exported.status, 200);
  const archive = Buffer.from(await exported.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n');

  const uploadId = crypto.randomBytes(16).toString('hex');
  const mid = Math.floor(archive.length / 2);
  assert.equal((await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, archive.subarray(0, mid))).status, 200);
  assert.equal((await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=${mid}`, archive.subarray(mid))).status, 200);

  // Add post-archive rows — a restore must roll the tables back to the export
  // moment (point-in-time), exactly like every other table.
  await cAdm.api('POST', '/api/invoices', { patientId: pOther, lines: [{ description: 'پس از بکاپ', qty: 1, unitPrice: 1 }] });
  await cDocIn.api('POST', '/api/referrals', { patientId: pOther, kind: 'lab', destination: 'پس از بکاپ' });
  const afterAdds = { inv: invCount(), ref: refCount(), edu: eduCount() };

  const restore = await cAdm.api('POST', '/api/backup/restore', { uploadId });
  assert.equal(restore.status, 200, JSON.stringify(await restore.json().catch(() => ({}))));
  assert.ok(invCount() < afterAdds.inv, 'invoices rolled back to the archive moment');
  assert.ok(refCount() < afterAdds.ref, 'referrals rolled back');
  // The archive moment's rows all came back (the pMain fixtures survived).
  const restoredList = await (await cAdm.api('GET', `/api/invoices?patientId=${pMain}`)).json();
  assert.ok(restoredList.invoices.length >= 1, 'pre-archive invoices restored');

  // Idempotent re-runs: executing 049/050/051 verbatim again changes nothing
  // and adds no ledger rows (the 044…048 no-ledger-rerun pattern).
  const migrationsDir = path.join(__dirname, '..', 'src', 'db', 'migrations');
  const beforeRerun = { inv: invCount(), ref: refCount(), edu: eduCount() };
  for (const name of ['049_invoices.sql', '050_referrals.sql', '051_patient_education.sql']) {
    t.db.exec(fs.readFileSync(path.join(migrationsDir, name), 'utf8'));
  }
  assert.deepEqual(
    { inv: invCount(), ref: refCount(), edu: eduCount() },
    beforeRerun,
    're-run is a no-op on data'
  );
  const ledger = t.db.prepare("SELECT COUNT(*) n FROM _migrations WHERE name LIKE '049%' OR name LIKE '050%' OR name LIKE '051%'").get().n;
  assert.equal(ledger, 3, 'exactly one ledger row per migration — the re-runs added none');
});
