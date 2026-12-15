import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, randomPassword } from './helpers.js';

// S10: characterization coverage for the remaining aggregate + messaging
// surfaces from the S06 inventory (§3) that S09 left untested:
//   - /api/dashboard/summary — requireAuth only; financial tiles gated by
//     finance:view, inventory alerts by inventory:view, but the COUNTS
//     (patientsTotal, pendingTreatments, …) go to every logged-in user.
//   - /api/reports/* — requireModule('reports','view') each; revenue-by-month
//     and doctor-performance additionally demand finance:view; top-services
//     nulls its money column instead of 403ing.
//   - /api/activity-log — admin persona sees everyone's trail, everyone else
//     only their own; action strings embed patient/staff names (PHI carrier).
//   - /api/messages — admin-only send/conversation/sent; any authenticated
//     user reads their own inbox; bodies are a free-text channel that can
//     carry patient information from admin to a staff member.
// All pins describe current behavior; none blesses it as a policy.

let t;
const PNAME = 'بیمار-س10-ب';
const PAT_PHONE = '09120004007';
const ITEM_NAME = 'کالای-کم-س10';
const MSG_BODY = 'یادآوری س10: پرونده «بیمار-س10-ب» فردا پیگیری شود';
let staffNoAccountId;
let staffRcpId;
let rcpUsername;
let rcpTempPassword;

const REPORT_ENDPOINTS = [
  'revenue-by-month',
  'treatment-status',
  'top-services',
  'patient-growth',
  'appointment-status',
  'doctor-performance',
];

before(async () => {
  t = await boot();

  const mk = async (username, role) => {
    const u = t.makeUser(username, role, randomPassword());
    const c = t.client();
    await c.login(u.username, u.password);
    return c;
  };
  const cAdmin = await mk('admin_g_s10', 'admin');
  const cRec = await mk('rec_g_s10', 'reception');
  const cDoc = await mk('doc_g_s10', 'doctor');
  const cAcc = await mk('acc_g_s10', 'accountant');
  const cInv = await mk('inv_g_s10', 'inventory_manager'); // patients:none
  const cAsst = await mk('asst_g_s10', 'assistant'); // finance:none, inventory:edit, reports:none
  const cHig = await mk('hig_g_s10', 'hygienist'); // reports:view, finance:none

  // Custom role with ONLY the implicit dashboard:full default — the emptiest
  // possible persona for the summary-count pin.
  const roleCreated = await cAdmin.api('POST', '/api/roles', { label: 'س10 فقط میز کار' });
  const dashOnlyKey = (await roleCreated.json()).role.key;
  const dashUser = t.makeUser('u_dash_s10', dashOnlyKey, randomPassword());
  const cDash = t.client();
  await cDash.login(dashUser.username, dashUser.password);
  t.clients = { cAdmin, cRec, cDoc, cAcc, cInv, cAsst, cHig, cDash };

  // Patient via the real write path → activity row naming the patient.
  const patRes = await cRec.api('POST', '/api/patients', { name: PNAME, phone: PAT_PHONE });
  assert.equal(patRes.status, 201, 'patient fixture created');
  const patientId = (await patRes.json()).id;
  await cRec.api('POST', '/api/appointments', { patientId, date: '2026-10-18', time: '09:00', treatment: 'ویزیت س10-ب' });
  await cRec.api('POST', '/api/transactions', { amount: 320, type: 'in', patientId, description: 'پرداخت س10-ب' });
  // top-services/doctor-performance read treatment_plans, not appointments —
  // one plan backs their money rows (direct insert, S09 precedent).
  t.db
    .prepare(`INSERT INTO treatment_plans (patient_id, tooth, treatment, cost, status, planned_date) VALUES (?, '11', 'جلسه س10-ب', 400, 'proposed', '2026-10-18')`)
    .run(patientId);

  // Low-stock item (qty below lowAt) via inventory_manager → own activity row
  // + a dashboard inventory alert.
  const itemRes = await cInv.api('POST', '/api/inventory', { name: ITEM_NAME, qty: 1, price: 2, lowAt: 5 });
  assert.equal(itemRes.status, 201, 'low-stock fixture created');

  // Two staff rows: one WITHOUT a login (messages 400 path) and one WITH an
  // account created through the real /login endpoint (message recipient).
  const s1 = await cAdmin.api('POST', '/api/staff', { name: 'پرسنل-بدون-حساب-س10', role: 'دستیار' });
  staffNoAccountId = (await s1.json()).id;
  const s2 = await cAdmin.api('POST', '/api/staff', { name: 'پرسنل-پیام-س10', role: 'دستیار' });
  staffRcpId = (await s2.json()).id;
  const loginRes = await cAdmin.api('POST', `/api/staff/${staffRcpId}/login`, { systemRole: 'assistant' });
  assert.equal(loginRes.status, 201, 'recipient account created');
  const loginBody = await loginRes.json();
  rcpUsername = loginBody.username;
  rcpTempPassword = loginBody.tempPassword;
});

after(async () => {
  await t.stop();
});

// --- /api/dashboard/summary ----------------------------------------------------

test('dashboard summary: anonymous → 401', async () => {
  assert.equal((await t.client().api('GET', '/api/dashboard/summary')).status, 401);
});

test('dashboard summary: finance-less role gets null money tiles but full inventory alerts', async () => {
  const body = await (await t.clients.cAsst.api('GET', '/api/dashboard/summary')).json();
  assert.equal(body.revenueToday, null);
  assert.equal(body.revenueMonth, null);
  assert.equal(body.outstandingBalance, null);
  assert.equal(body.insuranceOutstanding, null);
  assert.equal(body.materialCostMonth, null);
  assert.ok(Array.isArray(body.inventoryAlerts) && body.inventoryAlerts.some((a) => a.name === ITEM_NAME),
    'inventory:view earns the item-level alert detail');
  assert.ok(body.lowStockCount >= 1);
  assert.equal(typeof body.patientsTotal, 'number');
});

test('dashboard summary: a dashboard-only persona still receives the patient/treatment counts', async () => {
  // Characterization: the route's only gate is requireAuth — counts like
  // patientsTotal flow to a role with no clinical/finance/inventory module.
  const body = await (await t.clients.cDash.api('GET', '/api/dashboard/summary')).json();
  assert.equal(body.revenueToday, null, 'no finance grant → null money');
  assert.deepEqual(body.inventoryAlerts, [], 'no inventory grant → empty alerts');
  assert.equal(typeof body.patientsTotal, 'number', 'patientsTotal still returned');
  assert.ok(body.patientsTotal >= 1);
  assert.equal(typeof body.pendingTreatments, 'number');
  assert.equal(typeof body.appointmentsToday, 'number');
  assert.equal(typeof body.lowStockCount, 'number');
});

test('dashboard summary: patients:none role still receives patientsTotal (count-only disclosure)', async () => {
  const body = await (await t.clients.cInv.api('GET', '/api/dashboard/summary')).json();
  assert.equal(typeof body.patientsTotal, 'number');
  assert.ok(body.patientsTotal >= 1);
});

test('dashboard summary: finance:view role receives non-null money figures', async () => {
  const body = await (await t.clients.cDoc.api('GET', '/api/dashboard/summary')).json();
  assert.equal(typeof body.revenueToday, 'number');
  assert.equal(typeof body.revenueMonth, 'number');
  assert.ok(body.revenueMonth >= 320, 'fixture payment counted');
});

// --- /api/reports/* -------------------------------------------------------------

test('reports endpoints: anonymous → 401 on all six', async () => {
  const c = t.client();
  for (const ep of REPORT_ENDPOINTS) {
    assert.equal((await c.api('GET', `/api/reports/${ep}`)).status, 401, ep);
  }
});

test('reports endpoints: reports:none role → 403 on all six', async () => {
  for (const ep of REPORT_ENDPOINTS) {
    assert.equal((await t.clients.cAsst.api('GET', `/api/reports/${ep}`)).status, 403, ep);
  }
});

test('reports endpoints: reports:view without finance — 403 on the two money routes, top-services nulled, aggregates 200', async () => {
  const money403 = await t.clients.cHig.api('GET', '/api/reports/revenue-by-month');
  assert.equal(money403.status, 403);
  assert.match((await money403.json()).error, /اطلاعات مالی/);
  assert.equal((await t.clients.cHig.api('GET', '/api/reports/doctor-performance')).status, 403);

  const top = await (await t.clients.cHig.api('GET', '/api/reports/top-services')).json();
  assert.ok(Array.isArray(top));
  for (const row of top) assert.equal(row.total, null, 'money column nulled without finance:view');

  for (const ep of ['treatment-status', 'patient-growth', 'appointment-status']) {
    assert.equal((await t.clients.cHig.api('GET', `/api/reports/${ep}`)).status, 200, ep);
  }
});

test('reports endpoints: accountant gets the money routes — shapes pinned', async () => {
  const rev = await (await t.clients.cAcc.api('GET', '/api/reports/revenue-by-month')).json();
  assert.ok(Array.isArray(rev));
  assert.ok(rev.some((r) => r.income >= 320), 'fixture income visible');

  const perf = await (await t.clients.cAcc.api('GET', '/api/reports/doctor-performance')).json();
  assert.ok(Array.isArray(perf.doctors));
  assert.ok(perf.unassigned && typeof perf.unassigned.treatments === 'number');

  const top = await (await t.clients.cAcc.api('GET', '/api/reports/top-services')).json();
  assert.ok(top.some((r) => typeof r.total === 'number' && r.total > 0), 'money column present with finance:view');
});

test('reports endpoints: payloads are aggregate — no patient identifiers leak; malformed range input is ignored, not a 400', async () => {
  const raw = {};
  for (const ep of REPORT_ENDPOINTS) {
    const res = await t.clients.cAcc.api('GET', `/api/reports/${ep}?from=not-a-date&to=%%`);
    assert.equal(res.status, 200, `${ep} tolerates garbage range input`);
    raw[ep] = await res.text();
  }
  for (const [ep, text] of Object.entries(raw)) {
    assert.ok(!text.includes(PNAME), `${ep} carries no patient name`);
    assert.ok(!text.includes(PAT_PHONE), `${ep} carries no patient phone`);
  }
});

// --- /api/activity-log -----------------------------------------------------------

test('activity-log: anonymous → 401', async () => {
  assert.equal((await t.client().api('GET', '/api/activity-log')).status, 401);
});

test('activity-log: admin sees other users\' actions with patient names embedded; limit is honored', async () => {
  const rows = await (await t.clients.cAdmin.api('GET', '/api/activity-log?limit=200')).json();
  assert.ok(Array.isArray(rows) && rows.length >= 2, 'trail spans multiple users');
  assert.ok(rows.some((r) => r.action.includes(PNAME)), 'action text embeds the patient name');
  assert.ok(rows.some((r) => r.user === 'rec_g_s10'), "reception's rows visible to admin");
  assert.ok(rows.some((r) => r.user === 'inv_g_s10'), "inventory_manager's rows visible to admin");

  const one = await (await t.clients.cAdmin.api('GET', '/api/activity-log?limit=1')).json();
  assert.equal(one.length, 1, 'limit=1 returns a single row');

  const garbage = await t.clients.cAdmin.api('GET', '/api/activity-log?limit=abc');
  assert.equal(garbage.status, 200, 'non-numeric limit falls back to the default, no error');
});

test('activity-log: non-admin sees ONLY their own trail — no other user, no patient names', async () => {
  const rows = await (await t.clients.cInv.api('GET', '/api/activity-log?limit=200')).json();
  assert.ok(rows.length >= 1, 'inventory_manager has their own inventory-add action');
  for (const r of rows) {
    assert.equal(r.user, 'inv_g_s10', 'every row belongs to the caller');
    assert.ok(!r.action.includes(PNAME), 'no patient name from other users');
  }
});

// --- /api/messages ----------------------------------------------------------------

test('messages: anonymous — GETs answer 401, a bare POST is stopped earlier by CSRF (403)', async () => {
  // Characterization: csrfProtection runs before every route, so an anonymous
  // state-changing POST without a dc_csrf cookie+header pair gets 403 from the
  // CSRF layer, never reaching requireAuth's 401. Reads reach requireAuth.
  const c = t.client();
  const post = await c.api('POST', '/api/messages', { staffId: staffRcpId, body: 'x' });
  assert.equal(post.status, 403);
  assert.match((await post.json()).error, /اعتبارسنجی درخواست/);
  assert.equal((await c.api('GET', '/api/messages/inbox')).status, 401);
  assert.equal((await c.api('GET', '/api/messages/sent')).status, 401);
  assert.equal((await c.api('GET', `/api/messages/staff/${staffRcpId}`)).status, 401);
  assert.equal((await c.api('GET', '/api/messages/unread-count')).status, 401);
});

test('messages: non-admin can only touch their own inbox', async () => {
  assert.equal((await t.clients.cRec.api('POST', '/api/messages', { staffId: staffRcpId, body: 'x' })).status, 403);
  assert.equal((await t.clients.cRec.api('GET', '/api/messages/sent')).status, 403);
  assert.equal((await t.clients.cRec.api('GET', `/api/messages/staff/${staffRcpId}`)).status, 403);
  assert.deepEqual(await (await t.clients.cRec.api('GET', '/api/messages/inbox')).json(), [], 'own inbox is readable but empty');
  assert.equal((await t.clients.cRec.api('GET', '/api/messages/unread-count')).status, 200);
});

test('messages: admin send validations — empty/oversized body, unknown staff, staff without account', async () => {
  const c = t.clients.cAdmin;
  const empty = await c.api('POST', '/api/messages', { staffId: staffRcpId, body: '   ' });
  assert.equal(empty.status, 400);
  assert.match((await empty.json()).error, /متن پیام/);

  const long = await c.api('POST', '/api/messages', { staffId: staffRcpId, body: 'x'.repeat(2001) });
  assert.equal(long.status, 400);

  const unknown = await c.api('POST', '/api/messages', { staffId: 999999, body: 'x' });
  assert.equal(unknown.status, 404);
  const unknownErr = await unknown.json();
  assert.ok(!JSON.stringify(unknownErr).includes(PNAME), 'error response discloses no patient data');

  const noAccount = await c.api('POST', '/api/messages', { staffId: staffNoAccountId, body: 'x' });
  assert.equal(noAccount.status, 400);
  assert.match((await noAccount.json()).error, /حساب کاربری/);
});

test('messages: admin sends to a staff account → 201 with the full shaped row', async () => {
  const res = await t.clients.cAdmin.api('POST', '/api/messages', { staffId: staffRcpId, body: MSG_BODY });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.body, MSG_BODY);
  assert.equal(body.fromUserId !== null, true);
  assert.equal(body.toName, 'پرسنل-پیام-س10');
  assert.equal(body.isRead, false);
  assert.ok(body.created && body.created.at, 'created timestamp shaped');
});

test('messages: recipient sees the message and only their own inbox; unread lifecycle works', async () => {
  // The recipient clears the forced password change through the real flow.
  const cRcp = t.client();
  await cRcp.login(rcpUsername, rcpTempPassword);
  const changed = await cRcp.api('POST', '/api/auth/change-password', {
    currentPassword: rcpTempPassword,
    newPassword: randomPassword(),
  });
  assert.equal(changed.status, 200, 'recipient completed the forced reset');

  const inbox = await (await cRcp.api('GET', '/api/messages/inbox')).json();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].body, MSG_BODY);
  assert.equal(inbox[0].fromName, 'admin_g_s10');

  const unread = await (await cRcp.api('GET', '/api/messages/unread-count')).json();
  assert.equal(unread.count, 1);
  assert.ok(unread.recent >= 1, 'recent window keeps the bell visible');

  assert.equal((await cRcp.api('POST', '/api/messages/read-all')).status, 200);
  const after = await (await cRcp.api('GET', '/api/messages/unread-count')).json();
  assert.equal(after.count, 0);

  // Isolation: a different authenticated user must not see the message.
  const other = await (await t.clients.cRec.api('GET', '/api/messages/inbox')).json();
  assert.ok(!other.some((m) => m.body === MSG_BODY), 'message stays inside the recipient inbox');
});

test('messages: admin conversation + sent views list the message', async () => {
  const convo = await (await t.clients.cAdmin.api('GET', `/api/messages/staff/${staffRcpId}`)).json();
  assert.ok(convo.some((m) => m.body === MSG_BODY));
  assert.equal(convo[0].toName, 'پرسنل-پیام-س10');

  const sent = await (await t.clients.cAdmin.api('GET', '/api/messages/sent')).json();
  assert.ok(sent.some((m) => m.body === MSG_BODY));
  assert.equal((await t.clients.cRec.api('GET', '/api/messages/sent')).status, 403, 'sent stays admin-only');
});
