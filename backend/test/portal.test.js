import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { boot } from './helpers.js';
// Pure date util (jalaali-js only, no db) — safe to import statically.
import { isoToJalaliDisplay } from '../src/utils/jalaali.js';

// «پرتال بیمار» (M11 WS1, migration 047, modules/portal) — the end-to-end
// patient-portal suite. What this file pins:
//   * access codes: 8-digit plaintext returns EXACTLY ONCE, the DB keeps only
//     its sha256, NO endpoint reads a code back, revocation is immediate;
//   * login: every failure answers the SAME generic 401 (no enumeration),
//     cookies dc_pat + dc_pat_csrf land scoped to /api/portal, last_login_at
//     is recorded, expired/revoked codes never work, brute force → 429;
//   * THE M11 PIN: the patient's overview shows ONLY reviewed lab results —
//     an unreviewed result never appears;
//   * messages both directions with read-marks; appointment requests (cap of
//     3 open, accept creates a REAL appointment through the same
//     double-booking rule, decline with a reason, auto-notification messages);
//   * patient vitals: bounds are typo guards, Persian digits normalized,
//     bpDia ≥ bpSys refused, at least one number required — and the rows are
//     display-only for staff, never an encounter write;
//   * CROSS-AUTH: a staff session never authenticates on /api/portal and a
//     patient cookie never authenticates on /api/portal-staff (401 both
//     ways, anonymous too); the portal's own CSRF pair is enforced;
//   * rule 8 (RULES.md #8, the sms.test.js pattern): a post-047 archive
//     restores the four portal tables point-in-time, a pre-047 legacy archive
//     leaves live rows untouched, and migration 047 re-runs idempotently.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BAD_LOGIN = 'شماره موبایل یا کد دسترسی درست نیست.';
const RATE_LIMITED = 'تلاش‌های ناموفق زیاد بود؛ چند دقیقه بعد دوباره تلاش کنید.';
const OPEN_REQUESTS_FULL = 'شما ۳ درخواست باز دارید؛ ابتدا باید آنها تعیین تکلیف شوند.';
const CLASH = 'این ساعت برای این پزشک قبلاً رزرو شده است.';
const ALREADY_HANDLED = 'این درخواست قبلاً تعیین تکلیف شده است.';
const CSRF_403 = 'اعتبارسنجی درخواست ناموفق بود؛ لطفاً صفحه را تازه‌سازی کنید.';

const PORTAL_TABLES = ['patient_access_codes', 'patient_messages', 'appointment_requests', 'patient_vitals'];

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function isoInDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let t;
let WRITE_SCOPE_DENIED;
let admin, docIn, docOut, asst;
let cAdm, cDocIn, cDocOut, cAsst;
let pMain, pRate, pNoPhone;
let staffDocId;
let pc; // the patient-side client (echoes dc_pat_csrf)

// The patient portal keeps its own CSRF pair: mirror what the SPA's client
// does for the staff pair, but echo the dc_pat_csrf cookie.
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

const issueCode = async (client, patientId, body = {}) =>
  (await client.api('POST', `/api/patients/${patientId}/portal-code`, body)).json();

const loginPatient = (client, phone, code) => client.api('POST', '/api/portal/login', { phone, code }, { noCsrf: true });

before(async () => {
  t = await boot({ backupEncryptionKey: crypto.randomBytes(32).toString('hex') });
  // Dynamic src import strictly AFTER boot() (the sms.test.js pattern): a
  // static import of patientScope.js would open db/index.js before boot()
  // points DB_PATH at this file's throwaway database — the file would then
  // share the runner's sandbox dentclinic.db with every other
  // static-importing file, and the rule-8 restore below would meet tables
  // this file never created (e.g. the assistant's FTS shadow tables).
  ({ WRITE_SCOPE_DENIED } = await import('../src/utils/patientScope.js'));

  admin = t.makeUser('portal_adm', 'admin');
  docIn = t.makeUser('portal_docin', 'doctor'); // watchlist on the fixtures → in scope
  docOut = t.makeUser('portal_docout', 'doctor'); // zero relations → out of scope everywhere
  asst = t.makeUser('portal_asst', 'assistant'); // patients:view only

  pMain = t.makePatient('بیمار پرتال');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09121234567', pMain);
  pRate = t.makePatient('بیمار محدودیت ورود');
  t.db.prepare('UPDATE patients SET phone = ? WHERE id = ?').run('09129990000', pRate);
  pNoPhone = t.makePatient('بیمار بدون شماره');

  // The S04 read-scope relation for the in-scope doctor (the workstation
  // watchlist, source 1 of utils/patientScope.js).
  for (const pid of [pMain, pRate]) {
    t.db.prepare('INSERT INTO patient_watchlist (user_id, patient_id) VALUES (?, ?)').run(docIn.id, pid);
  }

  // A treating staff doctor the accept flow resolves (routes/appointments.js
  // resolveDoctor mirrors staff.is_doctor).
  staffDocId = Number(
    t.db.prepare("INSERT INTO staff (name, role, is_doctor) VALUES ('دکتر پرتال', 'دندان‌پزشک', 1)").run().lastInsertRowid
  );

  cAdm = t.client();
  cDocIn = t.client();
  cDocOut = t.client();
  cAsst = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  assert.equal((await cDocIn.login(docIn.username, docIn.password)).status, 200);
  assert.equal((await cDocOut.login(docOut.username, docOut.password)).status, 200);
  assert.equal((await cAsst.login(asst.username, asst.password)).status, 200);

  pc = patientClient();
});

after(async () => {
  await t.stop();
});

// --- 1. access-code issuing ------------------------------------------------------

test('code issuing: plaintext once, hash-only in db, no read-back, permission + write-scope guards', async () => {
  const res = await cDocIn.api('POST', `/api/patients/${pMain}/portal-code`);
  assert.equal(res.status, 201, 'in-scope doctor issues');
  const body = await res.json();
  assert.match(body.code, /^\d{8}$/, '8-digit code');
  assert.equal(body.codeDisplay, `${body.code.slice(0, 4)} ${body.code.slice(4)}`);
  assert.equal(body.phone, '09121234567', 'phone resolved from the patient row');
  assert.ok(body.expiresAt, 'expiry stamp present');
  assert.ok(body.expiresAtDisplay && body.expiresAtDisplay.date, 'Jalali display present');
  assert.ok(!('codeHash' in body) && !('code_hash' in body) && !('hash' in body), 'no hash leaks');

  const row = t.db.prepare('SELECT * FROM patient_access_codes ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.patient_id, pMain);
  assert.equal(row.code_hash, sha256(body.code), 'stored hash = sha256(code)');
  assert.notEqual(row.code_hash, body.code);
  assert.ok(!JSON.stringify(row).includes(body.code), 'the plaintext is nowhere in the row');
  assert.equal(row.issued_by, docIn.id);
  assert.equal(row.revoked_at, null);

  // No GET endpoint exists — the plaintext can never be read back.
  assert.equal((await cDocIn.api('GET', `/api/patients/${pMain}/portal-code`)).status, 404);

  assert.equal((await cAsst.api('POST', `/api/patients/${pMain}/portal-code`)).status, 403, 'patients:view cannot issue');
  const out = await cDocOut.api('POST', `/api/patients/${pMain}/portal-code`);
  assert.equal(out.status, 403, 'out-of-scope doctor denied');
  assert.equal((await out.json()).error, WRITE_SCOPE_DENIED);

  for (const bad of [0, 366, 'abc']) {
    assert.equal((await cDocIn.api('POST', `/api/patients/${pMain}/portal-code`, { expiresInDays: bad })).status, 400, `expiresInDays=${bad}`);
  }
  assert.equal((await cDocIn.api('POST', `/api/patients/${pNoPhone}/portal-code`)).status, 400, 'no phone anywhere');
  assert.equal((await cDocIn.api('POST', `/api/patients/${pMain}/portal-code`, { phone: '12345' })).status, 400, 'invalid override');
  assert.equal((await cDocIn.api('POST', '/api/patients/999999/portal-code')).status, 404, 'patient must exist');

  // An explicit phone wins over the stored one (the code row keeps the moment's number).
  const override = await issueCode(cDocIn, pMain, { phone: '۰۹۳۵ ۱۱۱ ۲۲۳۳' });
  assert.equal(override.phone, '09351112233', 'explicit phone normalized and used');
  assert.equal(
    t.db.prepare('SELECT phone FROM patient_access_codes ORDER BY id DESC LIMIT 1').get().phone,
    '09351112233'
  );

  assert.ok(t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE '%کد دسترسی%'").get().n >= 1, 'issuance is audited');

  // The rate-limit fixture code (issued now, used by the last login test).
  globalThis.rateCode = (await issueCode(cDocIn, pRate)).code;
});

// --- 2. login --------------------------------------------------------------------

test('login: generic 401s, success sets scoped cookies, last_login_at, logout clears', async () => {
  const code = (await issueCode(cDocIn, pMain)).code;

  const wrongCode = await loginPatient(pc, '09121234567', '00000000');
  assert.equal(wrongCode.status, 401);
  assert.equal((await wrongCode.json()).error, BAD_LOGIN);
  const wrongPhone = await loginPatient(pc, '09120001122', code);
  assert.equal(wrongPhone.status, 401);
  assert.equal((await wrongPhone.json()).error, BAD_LOGIN, 'wrong phone answers the SAME text (no enumeration)');
  assert.equal((await loginPatient(t.client(), '12345', code)).status, 401, 'malformed phone → same 401');

  const ok = await loginPatient(pc, '09121234567', code);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.patient.id, pMain);
  assert.ok(body.patient.name && body.patient.code);

  const cookieNames = ok.headers.getSetCookie().map((c) => c.split('=')[0]);
  assert.ok(cookieNames.includes('dc_pat'), 'dc_pat set');
  assert.ok(cookieNames.includes('dc_pat_csrf'), 'dc_pat_csrf set');
  const patCookie = ok.headers.getSetCookie().find((c) => c.startsWith('dc_pat='));
  assert.ok(/HttpOnly/i.test(patCookie), 'httpOnly');
  assert.ok(/Path=\/api\/portal/.test(patCookie), 'scoped to the portal path');

  const codeRow = t.db.prepare('SELECT * FROM patient_access_codes WHERE code_hash = ?').get(sha256(code));
  assert.ok(codeRow.last_login_at, 'last_login_at recorded');

  const me = await pc.api('GET', '/api/portal/me');
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.deepEqual(Object.keys(meBody).sort(), ['code', 'id', 'name']);
  assert.equal(meBody.id, pMain);

  assert.equal((await pc.api('POST', '/api/portal/logout', {})).status, 200);
  assert.equal((await pc.api('GET', '/api/portal/me')).status, 401, 'cookies cleared by logout');
});

// --- 3. revoked / expired --------------------------------------------------------

test('revoked and expired codes never log in; a fresh code restores access', async () => {
  const codeB = (await issueCode(cDocIn, pMain)).code;
  assert.equal((await loginPatient(pc, '09121234567', codeB)).status, 200);

  const del = await cDocIn.api('DELETE', `/api/patients/${pMain}/portal-code`);
  assert.equal(del.status, 200);
  assert.ok((await del.json()).revoked >= 1, 'revoked count returned');
  assert.equal((await loginPatient(pc, '09121234567', codeB)).status, 401, 'revoked → 401');

  // A past-expiry row inserted directly: the login window check must reject it.
  t.db
    .prepare(
      "INSERT INTO patient_access_codes (patient_id, code_hash, phone, expires_at) VALUES (?, ?, ?, datetime('now', '-1 day'))"
    )
    .run(pMain, sha256('11111111'), '09121234567');
  assert.equal((await loginPatient(pc, '09121234567', '11111111')).status, 401, 'expired → 401');

  // Fresh issuance after revocation works again (and re-establishes the session).
  const codeC = (await issueCode(cDocIn, pMain)).code;
  const ok = await loginPatient(pc, '09121234567', codeC);
  assert.equal(ok.status, 200);
});

// --- 4. overview: THE M11 PIN + serializer subsets --------------------------------

test('overview: only reviewed results appear; appointments/prescriptions/visits are minimal subsets', async () => {
  // Appointments: one future scheduled (shown), one past scheduled (date filter), one future cancelled (status filter).
  const ins = t.db.prepare(
    "INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor, doctor_id, status) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  ins.run(pMain, isoInDays(7), '10:30', 'جلسه بعدی', 'دکتر پرتال', staffDocId, 'scheduled');
  ins.run(pMain, isoInDays(-5), '09:00', 'جلسه گذشته', 'دکتر پرتال', staffDocId, 'scheduled');
  ins.run(pMain, isoInDays(9), '16:00', 'لغوشده', 'دکتر پرتال', staffDocId, 'cancelled');

  // Prescriptions: one active (shown), one cancelled (hidden).
  const insRx = t.db.prepare("INSERT INTO prescriptions (patient_id, drug_name, status, started_at) VALUES (?, ?, ?, ?)");
  insRx.run(pMain, 'آموکسیسیلین', 'active', isoInDays(-2));
  const rxCancelled = Number(insRx.run(pMain, 'ایبوپروفن', 'cancelled', isoInDays(-1)).lastInsertRowid);

  // A visit.
  t.db
    .prepare('INSERT INTO encounters (patient_id, encounter_date, chief_complaint, status, doctor_id) VALUES (?, ?, ?, ?, ?)')
    .run(pMain, isoInDays(-3), 'درد دندان', 'completed', staffDocId);

  // Lab results: two requests, one result each; only ONE gets reviewed.
  const mkRequest = async (title) =>
    (
      await (
        await cDocIn.api('POST', '/api/lab-followup/requests', { patientId: pMain, title, orderedDate: isoInDays(-1) })
      ).json()
    ).id;
  const req1 = await mkRequest('آزمون پرتال — بازبینی‌شده');
  const req2 = await mkRequest('آزمون پرتال — بازبینی‌نشده');
  const res1 = (
    await (await cDocIn.api('POST', `/api/lab-followup/requests/${req1}/results`, { valueText: 'مقدار عادی', valueNum: 5, unit: 'mg/dL', refLow: 3, refHigh: 7 })).json()
  ).id;
  const res2 = (
    await (await cDocIn.api('POST', `/api/lab-followup/requests/${req2}/results`, { valueText: 'مقدار بررسی‌نشده' })).json()
  ).id;
  assert.equal(
    (await cDocIn.api('POST', `/api/lab-followup/results/${res1}/review`, { action: 'no_action', note: 'عادی است' })).status,
    200
  );

  const ov = await (await pc.api('GET', '/api/portal/me/overview')).json();

  // THE M11 PIN — reviewed only.
  assert.equal(ov.results.length, 1, 'exactly the reviewed result');
  assert.equal(ov.results[0].id, res1);
  assert.ok(ov.results[0].reviewedAt, 'reviewedAt rendered');
  assert.ok(!ov.results.some((r) => r.id === res2), 'the unreviewed result NEVER appears');
  assert.deepEqual(
    Object.keys(ov.results[0]).sort(),
    ['category', 'id', 'isAbnormal', 'refHigh', 'refLow', 'requestTitle', 'reviewedAt', 'unit', 'valueNum', 'valueText']
  );

  const appt = ov.appointments.find((a) => a.time === '10:30');
  assert.ok(appt, 'the future scheduled appointment is there');
  assert.ok(!ov.appointments.some((a) => a.time === '09:00'), 'past excluded');
  assert.ok(!ov.appointments.some((a) => a.time === '16:00'), 'cancelled excluded');
  assert.deepEqual(Object.keys(appt).sort(), ['date', 'dateDisplay', 'doctor', 'id', 'status', 'time', 'treatment']);
  assert.equal(appt.dateDisplay, isoToJalaliDisplay(isoInDays(7)));

  assert.equal(ov.prescriptions.length, 1);
  assert.ok(!ov.prescriptions.some((r) => r.id === rxCancelled), 'cancelled prescription hidden');
  assert.deepEqual(
    Object.keys(ov.prescriptions[0]).sort(),
    ['dose', 'drugName', 'durationDays', 'frequency', 'id', 'startedAtDisplay', 'status', 'statusDisplay']
  );
  assert.equal(ov.prescriptions[0].statusDisplay, 'فعال');

  assert.equal(ov.visits.length, 1);
  assert.deepEqual(Object.keys(ov.visits[0]).sort(), ['chiefComplaint', 'date', 'dateDisplay', 'doctorName', 'id', 'status']);
  assert.equal(ov.visits[0].doctorName, 'دکتر پرتال');
});

// --- 5. messages ------------------------------------------------------------------

test('messages: patient→staff→patient, read-marks both ways, body cap 2000', async () => {
  const sent = await pc.api('POST', '/api/portal/me/messages', { body: 'سلام، زمان نوبت بعدی من چه زمانی است؟' });
  assert.equal(sent.status, 201);
  const sentBody = await sent.json();
  assert.equal(sentBody.sender, 'patient');
  assert.equal(sentBody.readByStaff, false);

  const list1 = await (await cDocIn.api('GET', '/api/portal-staff/messages')).json();
  const conv = list1.find((c) => c.patientId === pMain);
  assert.ok(conv, 'conversation appears for the in-scope doctor');
  assert.ok(conv.unreadCount >= 1, 'unread counted');
  assert.ok(conv.lastMessageBody.startsWith('سلام، زمان نوبت'), 'preview present');
  assert.ok(!list1.some((c) => c.patientId === pNoPhone), 'no conversation without messages');
  const outList = await (await cDocOut.api('GET', '/api/portal-staff/messages')).json();
  assert.ok(!outList.some((c) => c.patientId === pMain), 'out-of-scope doctor sees no conversation');

  const thread = await (await cDocIn.api('GET', `/api/portal-staff/messages/${pMain}`)).json();
  assert.ok(thread.some((m) => m.id === sentBody.id));
  const rowAfterRead = t.db.prepare('SELECT read_by_staff_at FROM patient_messages WHERE id = ?').get(sentBody.id);
  assert.ok(rowAfterRead.read_by_staff_at, 'staff opening the thread marked it read');
  const list2 = await (await cDocIn.api('GET', '/api/portal-staff/messages')).json();
  assert.equal(list2.find((c) => c.patientId === pMain).unreadCount, 0, 'unread back to zero');

  const reply = await cDocIn.api('POST', `/api/portal-staff/messages/${pMain}`, { body: 'شنبه ساعت ۱۰ صبح.' });
  assert.equal(reply.status, 201);
  assert.equal((await reply.json()).sender, 'staff');

  const inbox = await (await pc.api('GET', '/api/portal/me/messages')).json();
  const replyRow = inbox.find((m) => m.sender === 'staff' && m.body === 'شنبه ساعت ۱۰ صبح.');
  assert.ok(replyRow, 'the patient sees the reply');
  assert.equal(replyRow.readByPatient, true, 'this very fetch marked it read');

  assert.equal((await pc.api('POST', '/api/portal/me/messages', { body: 'x'.repeat(2001) })).status, 400, 'cap 2000');
  assert.equal((await pc.api('POST', '/api/portal/me/messages', { body: '   ' })).status, 400, 'empty body');
  assert.equal((await cAsst.api('POST', `/api/portal-staff/messages/${pMain}`, { body: 'x' })).status, 403, 'patients:view cannot reply');
});

// --- 6. appointment requests ---------------------------------------------------------

test('appointment requests: cap of 3 open, accept creates the real appointment, clash 409, decline', async () => {
  const mk = (note) => pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: isoInDays(6), preferredTime: 'صبح', note });
  const r1 = await (await mk('درخواست اول')).json();
  const r2 = await (await mk('درخواست دوم')).json();
  const r3 = await (await mk('درخواست سوم')).json();
  for (const r of [r1, r2, r3]) assert.equal(r.status, 'pending');

  const r4 = await pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: isoInDays(6), preferredTime: 'عصر' });
  assert.equal(r4.status, 409);
  assert.equal((await r4.json()).error, OPEN_REQUESTS_FULL);

  // Validation of the request body itself.
  assert.equal((await pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: isoInDays(-1), preferredTime: 'x' })).status, 400, 'past date');
  assert.equal((await pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: isoInDays(400), preferredTime: 'x' })).status, 400, 'beyond a year');
  assert.equal((await pc.api('POST', '/api/portal/me/appointment-requests', { preferredTime: 'x' })).status, 400, 'date required');
  assert.equal((await pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: isoInDays(6) })).status, 400, 'time required');
  assert.equal((await pc.api('POST', '/api/portal/me/appointment-requests', { preferredDate: '2026-02-31', preferredTime: 'x' })).status, 400, 'impossible date');

  // accept → a REAL appointment row, linked request, auto-message.
  const accept = await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r1.id}`, {
    action: 'accept',
    date: isoInDays(5),
    time: '11:00',
    doctorId: staffDocId,
  });
  assert.equal(accept.status, 200, 'accept ok');
  const accepted = (await accept.json()).request;
  assert.equal(accepted.status, 'accepted');
  assert.ok(accepted.appointment && accepted.appointment.id, 'appointment info attached');

  const apptRow = t.db.prepare('SELECT * FROM appointments WHERE id = ?').get(accepted.appointment.id);
  assert.ok(apptRow, 'a real appointments row exists');
  assert.equal(apptRow.patient_id, pMain);
  assert.equal(apptRow.appt_date, isoInDays(5));
  assert.equal(apptRow.appt_time, '11:00');
  assert.equal(apptRow.status, 'scheduled');
  assert.equal(apptRow.doctor, 'دکتر پرتال');
  const reqRow = t.db.prepare('SELECT * FROM appointment_requests WHERE id = ?').get(r1.id);
  assert.equal(reqRow.status, 'accepted');
  assert.equal(reqRow.appointment_id, apptRow.id);
  assert.equal(reqRow.handled_by, docIn.id);
  assert.ok(reqRow.handled_at);

  const msgs = await (await pc.api('GET', '/api/portal/me/messages')).json();
  const notice = msgs.find((m) => m.sender === 'staff' && m.body.startsWith('نوبت شما ثبت شد:'));
  assert.ok(notice, 'auto message sent');
  assert.ok(notice.body.includes('11:00') && notice.body.includes(isoToJalaliDisplay(isoInDays(5))), 'message names the slot');

  // The SAME double-booking rule as the desk: r2 at the same slot → 409, stays pending.
  const clash = await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r2.id}`, {
    action: 'accept',
    date: isoInDays(5),
    time: '11:00',
    doctorId: staffDocId,
  });
  assert.equal(clash.status, 409);
  assert.equal((await clash.json()).error, CLASH);
  assert.equal(t.db.prepare('SELECT status, appointment_id FROM appointment_requests WHERE id = ?').get(r2.id).status, 'pending');

  // Accept-side input guards.
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'accept', date: isoInDays(5), time: '25:00' })).status, 400, 'bad time');
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'accept', time: '12:00' })).status, 400, 'date required');
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'bogus' })).status, 400, 'bad action');

  // decline: reason required (≥2 chars, ≤300), then status + auto message.
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'decline' })).status, 400, 'reason required');
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'decline', reason: 'خ' })).status, 400, 'reason ≥ 2 chars');
  const decline = await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'decline', reason: 'زمان پیشنهادی در دسترس نیست' });
  assert.equal(decline.status, 200);
  assert.equal((await decline.json()).request.status, 'declined');
  const msgs2 = await (await pc.api('GET', '/api/portal/me/messages')).json();
  const declined = msgs2.find((m) => m.body.startsWith('درخواست نوبت شما تأیید نشد.'));
  assert.ok(declined && declined.body.includes('زمان پیشنهادی در دسترس نیست'), 'decline reason delivered');

  // Already handled → 409, for both actions (r3 declined above, r1 accepted).
  assert.equal((await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r3.id}`, { action: 'accept', date: isoInDays(5), time: '13:00' })).status, 409);
  const againDecline = await cDocIn.api('PATCH', `/api/portal-staff/appointment-requests/${r1.id}`, { action: 'decline', reason: 'دوباره' });
  assert.equal(againDecline.status, 409);
  assert.equal((await againDecline.json()).error, ALREADY_HANDLED);

  // Scope: the out-of-scope doctor can neither list nor handle.
  const outList = await (await cDocOut.api('GET', '/api/portal-staff/appointment-requests?status=pending')).json();
  assert.ok(!outList.some((r) => r.patientId === pMain), 'queue is scope-bounded');
  const outHandle = await cDocOut.api('PATCH', `/api/portal-staff/appointment-requests/${r2.id}`, { action: 'decline', reason: 'بی‌ربط' });
  assert.equal(outHandle.status, 403);
  assert.equal((await outHandle.json()).error, WRITE_SCOPE_DENIED);

  // Only PENDING requests count toward the cap — a new one is accepted now.
  assert.equal((await mk('درخواست چهارم پس از تعیین تکلیف')).status, 201);

  // The patient's own list shows statuses + the linked appointment.
  const mine = await (await pc.api('GET', '/api/portal/me/appointment-requests')).json();
  const mineR1 = mine.find((r) => r.id === r1.id);
  assert.equal(mineR1.status, 'accepted');
  assert.equal(mineR1.appointment.id, apptRow.id);
  assert.equal(mineR1.appointment.dateDisplay, isoToJalaliDisplay(isoInDays(5)));
  assert.equal(mine.find((r) => r.id === r3.id).status, 'declined');

  // Staff queue list.
  const queue = await (await cDocIn.api('GET', '/api/portal-staff/appointment-requests?status=pending')).json();
  assert.ok(queue.some((r) => r.patientId === pMain && r.patientCode && r.patientName));
  assert.equal((await cDocIn.api('GET', '/api/portal-staff/appointment-requests?status=bogus')).status, 400);
  assert.ok(t.db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action LIKE '%نوبت%'").get().n >= 1, 'acceptance audited');
});

// --- 7. vitals -----------------------------------------------------------------------

test('vitals: bounds are typo guards, Persian digits normalized, at least one number, staff display-only', async () => {
  const measured = isoInDays(-1);
  const ok = await pc.api('POST', '/api/portal/me/vitals', {
    measuredAt: measured,
    bpSys: 120,
    bpDia: 80,
    hr: 75,
    weight: 70.5,
    glucose: 95,
    note: 'صبح',
  });
  assert.equal(ok.status, 201);
  const row = await ok.json();
  assert.equal(row.measuredAt, measured);
  assert.equal(row.measuredAtDisplay, isoToJalaliDisplay(measured));
  assert.equal(row.bpSys, 120);
  assert.equal(row.weight, 70.5);
  assert.deepEqual(
    Object.keys(row).sort(),
    ['bpDia', 'bpSys', 'glucose', 'hr', 'id', 'measuredAt', 'measuredAtDisplay', 'note', 'weight']
  );

  // Patients type on phones — Persian digits are normalized to real numbers.
  const fa = await pc.api('POST', '/api/portal/me/vitals', { measuredAt: measured, bpSys: '۱۲۰', bpDia: '۸۰' });
  assert.equal(fa.status, 201);
  const faRow = await fa.json();
  assert.strictEqual(faRow.bpSys, 120);
  assert.strictEqual(faRow.bpDia, 80);

  for (const [field, bad] of [['bpSys', 301], ['bpDia', 201], ['hr', 251], ['weight', 301], ['glucose', 1001]]) {
    const r = await pc.api('POST', '/api/portal/me/vitals', { measuredAt: measured, [field]: bad });
    assert.equal(r.status, 400, `${field}=${bad} out of range`);
    assert.match((await r.json()).error, /[\u0600-\u06FF]/, 'Persian error');
  }
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { measuredAt: measured, bpSys: 100, bpDia: 100 })).status, 400, 'bpDia ≥ bpSys');
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { measuredAt: measured, note: 'فقط یادداشت' })).status, 400, 'a number is required');
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { measuredAt: measured, bpSys: 'کیلوگرم' })).status, 400, 'non-numeric string');
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { measuredAt: isoInDays(3), bpSys: 100 })).status, 400, 'measured too far ahead');
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { measuredAt: '2026-02-31', bpSys: 100 })).status, 400, 'impossible date');
  assert.equal((await pc.api('POST', '/api/portal/me/vitals', { bpSys: 100 })).status, 400, 'measuredAt required');

  const list = await (await pc.api('GET', '/api/portal/me/vitals')).json();
  assert.ok(list.length >= 2);
  assert.ok(list[0].measuredAt >= list[list.length - 1].measuredAt, 'newest first');

  // Staff view: in-scope sees the rows (display-only surface), out-of-scope 403.
  const staffList = await (await cDocIn.api('GET', `/api/portal-staff/vitals?patientId=${pMain}`)).json();
  assert.ok(staffList.length >= 2);
  assert.equal(staffList[0].patientName, 'بیمار پرتال');
  assert.equal((await cDocOut.api('GET', `/api/portal-staff/vitals?patientId=${pMain}`)).status, 403);
  // And nothing was auto-written into the official encounter record.
  assert.equal(
    t.db.prepare('SELECT COUNT(*) AS n FROM encounters WHERE vitals IS NOT NULL AND vitals != ?').get('').n,
    0,
    'patient vitals never land in encounters.vitals'
  );
});

// --- 8. cross-auth + CSRF pins ---------------------------------------------------------

test('cross-auth pins: staff cookie ≠ patient cookie, and the portal CSRF pair is enforced', async () => {
  // A fully logged-in STAFF session is nothing on the portal surface.
  assert.equal((await cDocIn.api('GET', '/api/portal/me')).status, 401, 'staff dc_at rejected on /api/portal');
  // ...and the patient cookie is nothing on the staff surface.
  assert.equal((await pc.api('GET', '/api/portal-staff/messages')).status, 401, 'patient dc_pat rejected on /api/portal-staff');
  // Anonymous on both.
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/portal/me')).status, 401);
  assert.equal((await anon.api('GET', '/api/portal-staff/messages')).status, 401);

  // CSRF: without the echo header → 403; with a WRONG echo → 403.
  const noEcho = await pc.api('POST', '/api/portal/me/messages', { body: 'بدون توکن' }, { noCsrf: true });
  assert.equal(noEcho.status, 403);
  assert.equal((await noEcho.json()).error, CSRF_403);
  const badEcho = await pc.api(
    'POST',
    '/api/portal/me/messages',
    { body: 'توکن غلط' },
    { headers: { 'X-CSRF-Token': 'not-the-cookie' } }
  );
  assert.equal(badEcho.status, 403);
  // The STAFF pair cannot satisfy the portal check: a request carrying a
  // perfectly matched dc_csrf cookie+header (and no dc_pat_csrf at all) is
  // still refused — the portal check reads a different cookie.
  const staffPair = await fetch(`${t.base}/api/portal/me/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'dc_csrf=staff-value', 'X-CSRF-Token': 'staff-value' },
    body: JSON.stringify({ body: 'جفت پرسنل' }),
  });
  assert.equal(staffPair.status, 403, 'dc_csrf does not open the portal check');
});

// --- 9. login rate limit ----------------------------------------------------------------

test('login throttle: 8 failures per phone, the 9th is 429', async () => {
  for (let i = 0; i < 8; i += 1) {
    const r = await loginPatient(t.client(), '09129990000', '00000000');
    assert.equal(r.status, 401, `attempt ${i + 1} still 401`);
  }
  const ninth = await loginPatient(t.client(), '09129990000', globalThis.rateCode);
  assert.equal(ninth.status, 429, 'the correct code is also throttled once limited');
  assert.equal((await ninth.json()).error, RATE_LIMITED);
});

// --- 10. rule 8: backup round-trip + migration idempotency/schema/header ------------------
// Runs LAST: the restores below rewind every table to an earlier point.

const portalRows = () =>
  Object.fromEntries(PORTAL_TABLES.map((n) => [n, t.db.prepare(`SELECT * FROM ${n} ORDER BY id`).all()]));

test('rule 8 round-trip + 047 idempotent re-run and schema pins', async () => {
  assert.ok(process.env.DENTCLINIC_DATA_DIR, 'run through `npm test` (the sandboxed runner): this test restores archives');

  async function stageAndRestore(buffer) {
    const uploadId = crypto.randomBytes(16).toString('hex');
    const up = await cAdm.api('POST', `/api/backup/upload?uploadId=${uploadId}&offset=0`, buffer, {
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    assert.equal(up.status, 200, 'archive staged');
    assert.equal((await cAdm.api('POST', '/api/backup/preview', { uploadId })).status, 200, 'preview validates');
    const res = await cAdm.api('POST', '/api/backup/restore', { uploadId });
    const body = await res.json();
    assert.equal(res.status, 200, `restore: ${JSON.stringify(body).slice(0, 200)}`);
  }

  // CHECK constraints bite on hand-edited data (schema pin before the trip).
  assert.throws(
    () => t.db.prepare("INSERT INTO appointment_requests (patient_id, preferred_date, status) VALUES (?, '2026-01-01', 'bogus')").run(pMain),
    /CHECK/
  );
  assert.throws(
    () => t.db.prepare("INSERT INTO patient_messages (patient_id, sender, body) VALUES (?, 'other', 'x')").run(pMain),
    /CHECK/
  );

  // The fixtures from the tests above must be present in all four tables.
  const before = portalRows();
  for (const n of PORTAL_TABLES) assert.ok(before[n].length >= 1, `${n} has fixture rows`);

  // Half 1 — a post-047 archive carries the four tables and restores them
  // point-in-time (backup.js reads sqlite_master).
  const exp = await cAdm.api('GET', '/api/backup/export');
  assert.equal(exp.status, 200);
  const archive = Buffer.from(await exp.arrayBuffer());
  assert.equal(archive.subarray(0, 7).toString('ascii'), 'DCENC1\n');
  const late = {
    patient_access_codes: t.db
      .prepare("INSERT INTO patient_access_codes (patient_id, code_hash, phone, expires_at) VALUES (?, ?, ?, datetime('now', '+10 day'))")
      .run(pMain, sha256('99999999'), '09121234567').lastInsertRowid,
    patient_messages: t.db.prepare("INSERT INTO patient_messages (patient_id, sender, body) VALUES (?, 'patient', 'پس از آرشیو')").run(pMain).lastInsertRowid,
    appointment_requests: t.db.prepare("INSERT INTO appointment_requests (patient_id, preferred_date, preferred_time) VALUES (?, '2027-01-01', 'عصر')").run(pMain).lastInsertRowid,
    patient_vitals: t.db.prepare("INSERT INTO patient_vitals (patient_id, measured_at, hr) VALUES (?, '2026-01-01', 60)").run(pMain).lastInsertRowid,
  };
  await stageAndRestore(archive);
  assert.deepEqual(portalRows(), before, 'the archived four tables came back exactly');
  for (const [table, id] of Object.entries(late)) {
    assert.equal(t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`).get(id).n, 0, `point-in-time: the post-archive ${table} row is gone`);
  }

  // Half 2 — an archive from BEFORE 047 has none of the four tables (a legacy
  // v1 file without them): no row comes from it, the tables are not copy
  // targets, and the live rows stay exactly as they were.
  await t.db.prepare("INSERT INTO patient_messages (patient_id, sender, body) VALUES (?, 'staff', 'ردیف زنده پیش از بازگردانی قدیمی')").run(pMain);
  const liveBefore = portalRows();
  const tables = {};
  for (const { name } of t.db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_migrations', ${PORTAL_TABLES.map(() => '?').join(', ')})`
    )
    .all(...PORTAL_TABLES)) {
    tables[name] = t.db.prepare(`SELECT * FROM "${name}"`).all();
  }
  const v1 = zlib.gzipSync(Buffer.from(JSON.stringify({ format: 'dentclinic-backup', version: 1, tables, files: {} })));
  await stageAndRestore(v1);
  assert.deepEqual(portalRows(), liveBefore, 'a pre-047 archive leaves the live portal rows untouched');

  // Idempotent re-run: the same SQL verbatim without a new ledger row — 047
  // is fully IF NOT EXISTS (the 044/045/046 pattern).
  const sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '047_patient_portal.sql'), 'utf8');
  t.db.exec('BEGIN');
  try {
    t.db.exec(sql);
  } finally {
    t.db.exec('COMMIT');
  }
  assert.deepEqual(portalRows(), liveBefore, 'no row changed by the re-run');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM _migrations WHERE name = '047_patient_portal.sql'").get().n, 1, 'no ledger dup');
  for (const idx of ['idx_pac_patient', 'idx_pm_patient', 'idx_ar_patient', 'idx_pv_patient']) {
    assert.ok(t.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(idx), `${idx} exists`);
  }

  // Schema as designed.
  const cols = Object.fromEntries(
    t.db.prepare('PRAGMA table_info(patient_access_codes)').all().map((c) => [c.name, c])
  );
  assert.deepEqual(Object.keys(cols), ['id', 'patient_id', 'code_hash', 'phone', 'issued_by', 'expires_at', 'revoked_at', 'last_login_at', 'created_at']);
  assert.equal(cols.phone.dflt_value, "''");
  assert.equal(cols.revoked_at.notnull, 0);
  const fks = (table) => t.db.prepare(`PRAGMA foreign_key_list(${table})`).all();
  const pacFks = fks('patient_access_codes');
  assert.equal(pacFks.filter((f) => f.table === 'patients' && f.on_delete === 'CASCADE').length, 1);
  assert.equal(pacFks.filter((f) => f.table === 'users' && f.on_delete === 'SET NULL').length, 1);
  const arFks = fks('appointment_requests');
  assert.equal(arFks.filter((f) => f.table === 'patients' && f.on_delete === 'CASCADE').length, 1);
  assert.equal(arFks.filter((f) => f.table === 'appointments' && f.on_delete === 'SET NULL').length, 1);
  const pmFks = fks('patient_messages');
  assert.equal(pmFks.filter((f) => f.table === 'patients' && f.on_delete === 'CASCADE').length, 1);
  assert.equal(fks('patient_vitals').filter((f) => f.table === 'patients' && f.on_delete === 'CASCADE').length, 1);
  const pvCols = Object.fromEntries(t.db.prepare('PRAGMA table_info(patient_vitals)').all().map((c) => [c.name, c]));
  for (const n of ['bpSys', 'bpDia', 'hr', 'weight', 'glucose']) assert.equal(pvCols[n].notnull, 0, `${n} nullable`);
  const arCols = Object.fromEntries(t.db.prepare('PRAGMA table_info(appointment_requests)').all().map((c) => [c.name, c]));
  assert.equal(arCols.status.dflt_value, "'pending'");
  assert.equal(arCols.preferred_time.dflt_value, "''");

  // MIGRATION_POLICY §4 header.
  assert.ok(/047:\s*ADDITIVE/.test(sql), 'class declared in the first comment');
  assert.ok(sql.includes('CRITICAL_TABLES'), 'CRITICAL_TABLES position explained');
  assert.ok(sql.includes('restore'), 'old-backup restore behavior documented');
  assert.ok(sql.includes('idempotency') && /IF NOT EXISTS/.test(sql), 'idempotency stated and every CREATE guarded');
});
