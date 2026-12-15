import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// S04 (Path C) — clinical grant governance.
//
//   * only the admin persona may change the two clinical capabilities
//     (users:full alone is not enough — no self-elevation to break-glass);
//   * every grant change is audited with before -> after and the optional
//     reason; a revoke no longer reads like a grant;
//   * moving a user between roles (the indirect capability transfer) is
//     audited too;
//   * revocation is live on the OPEN session (no permission caching);
//   * custom roles stay deny-by-default on all four decision endpoints;
//   * the admin role's 10 regular modules stay immutable — per owner
//     decision 2026-11-06 (evaluation period, «امنیت فعلاً اولویت نیست»)
//     admin may now open ONLY its own clinical/clinical_override/assistant
//     access, reason-gated and ledgered like every other clinical change.

let t;
let admin, doctor, asst, mgr;
let cAdm, cDoc, cMgr;
let p1, req1, res1;

before(async () => {
  t = await boot();
  admin = t.makeUser('gg_adm', 'admin');
  doctor = t.makeUser('gg_doc', 'doctor');
  asst = t.makeUser('gg_asst', 'assistant');
  p1 = t.makePatient('بیمار حاکمیت گرنت');
  cAdm = t.client();
  cDoc = t.client();
  assert.equal((await cAdm.login(admin.username, admin.password)).status, 200);
  assert.equal((await cDoc.login(doctor.username, doctor.password)).status, 200);
  req1 = await (await cDoc.api('POST', '/api/lab-followup/requests', { patientId: p1, title: 'درخواست حاکمیت', orderedDate: '2026-10-10' })).json();
  res1 = await (await cDoc.api('POST', `/api/lab-followup/requests/${req1.id}/results`, { valueText: 'نتیجهٔ حاکمیت', isAbnormal: true })).json();
});

after(async () => {
  await t.stop();
});

const lastActivities = (n) => t.db.prepare('SELECT action FROM activity_log ORDER BY id DESC LIMIT ?').all(n).map((r) => r.action);

test('a users:full holder that is not admin CANNOT touch the clinical modules', async () => {
  // Custom role with users:full — yesterday's self-elevation path.
  const roleRes = await cAdm.api('POST', '/api/roles', { label: 'سرپرست آزمون' });
  assert.equal(roleRes.status, 201);
  const roleKey = (await roleRes.json()).role.key;
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: roleKey, module: 'users', access: 'full' })).status, 200);
  mgr = t.makeUser('gg_mgr', roleKey);
  cMgr = t.client();
  assert.equal((await cMgr.login(mgr.username, mgr.password)).status, 200);

  assert.equal((await cMgr.api('GET', '/api/permissions')).status, 200, 'users:view still reads the matrix');
  // Ordinary modules keep working for the same user:
  assert.equal((await cMgr.api('PUT', '/api/permissions', { role: roleKey, module: 'reports', access: 'view' })).status, 200, 'ordinary module change allowed');
  // …but the clinical capabilities are admin-only:
  const denied = await cMgr.api('PUT', '/api/permissions', { role: roleKey, module: 'clinical_override', access: 'edit' });
  assert.equal(denied.status, 403, 'no self-elevation to break-glass');
  assert.equal((await cMgr.api('PUT', '/api/permissions', { role: roleKey, module: 'clinical', access: 'edit' })).status, 403);
  assert.equal(
    t.db.prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE role = ? AND module IN ('clinical','clinical_override') AND access != 'none'").get(roleKey).n,
    0,
    'no clinical row was written by the denied attempts'
  );
  // And the break-glass endpoint still refuses them:
  assert.equal((await cMgr.api('POST', `/api/lab-followup/results/${res1.id}/override-close`, { reason: 'خودترفیعی' })).status, 403);
});

test('admin grant/revoke of clinical_override is audited with before → after and the reason', async () => {
  const grant = await cAdm.api('PUT', '/api/permissions', { role: 'assistant', module: 'clinical_override', access: 'edit', reason: 'پوشش شیفت شب با تأیید مالک' });
  assert.equal(grant.status, 200);
  const [grantAct] = lastActivities(1);
  assert.ok(grantAct.includes('clinical_override') && grantAct.includes('«—»') && grantAct.includes('«edit»'), 'before → after recorded');
  assert.ok(grantAct.includes('پوشش شیفت شب'), 'the reason is recorded');

  const revoke = await cAdm.api('PUT', '/api/permissions', { role: 'assistant', module: 'clinical_override', access: 'none', reason: 'پایان شیفت' });
  assert.equal(revoke.status, 200);
  const [revokeAct] = lastActivities(1);
  assert.ok(revokeAct.includes('«edit»') && revokeAct.includes('«none»'), 'a revoke is distinguishable from a grant');
  assert.ok(revokeAct.includes('پایان شیفت'));
});

test('changing a user\u2019s role (indirect capability transfer) is audited', async () => {
  const before = lastActivities(1)[0];
  // S05: doctor is a sensitive role — the transfer needs the admin persona AND
  // a reason (structured ledger 031); cAdm is the admin persona.
  const res = await cAdm.api('PUT', `/api/users/${asst.id}`, { role: 'doctor', reason: 'آزمون انتقال نقش' });
  assert.equal(res.status, 200);
  const [act] = lastActivities(1);
  assert.notEqual(act, before);
  assert.ok(act.includes('نقش کاربر') && act.includes('دستیار') && act.includes('پزشک'), `role transfer audited with before → after: ${act}`);
  await cAdm.api('PUT', `/api/users/${asst.id}`, { role: 'assistant' });
});

test('revocation is live on the open session: 201 → revoke → 403 → re-grant → 201', async () => {
  const doc2 = t.makeUser('gg_doc2', 'doctor');
  const c2 = t.client();
  assert.equal((await c2.login(doc2.username, doc2.password)).status, 200);
  const req2 = await (await c2.api('POST', '/api/lab-followup/requests', { patientId: p1, title: 'درخواست نشست زنده', orderedDate: '2026-10-10' })).json();

  assert.equal((await c2.api('POST', `/api/lab-followup/requests/${req2.id}/results`, { valueText: 'پیش از لغو' })).status, 201, 'control positive');
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'doctor', module: 'clinical', access: 'none', reason: 'آزمون لغو' })).status, 200);
  assert.equal((await c2.api('POST', `/api/lab-followup/requests/${req2.id}/results`, { valueText: 'پس از لغو' })).status, 403, 'same session, capability gone');
  assert.equal((await c2.api('GET', '/api/auth/me')).status, 200, 'the session itself is alive');
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'doctor', module: 'clinical', access: 'edit', reason: 'بازگرداندن' })).status, 200);
  assert.equal((await c2.api('POST', `/api/lab-followup/requests/${req2.id}/results`, { valueText: 'پس از اعطا' })).status, 201, 'same session, capability back');
});

test('a custom role stays deny-by-default on every decision endpoint', async () => {
  const roleRes = await cAdm.api('POST', '/api/roles', { label: 'نقش انکار آزمون' });
  const roleKey = (await roleRes.json()).role.key;
  // Give it patients:edit — the pre-S03 gate — and prove it still decides nothing.
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: roleKey, module: 'patients', access: 'edit' })).status, 200);
  const u = t.makeUser('gg_deny', roleKey);
  const cu = t.client();
  assert.equal((await cu.login(u.username, u.password)).status, 200);
  assert.equal((await cu.api('POST', `/api/lab-followup/requests/${req1.id}/results`, { valueText: 'تصمیم غیرمجاز' })).status, 403);
  assert.equal((await cu.api('POST', `/api/lab-followup/results/${res1.id}/review`, { action: 'no_action', note: 'دلیل' })).status, 403);
  const task = await (await cDoc.api('POST', '/api/lab-followup/tasks', { patientId: p1, title: 'کار بازبینی', dueDate: '2026-10-20', reviewRequired: true })).json();
  assert.equal((await cu.api('POST', `/api/lab-followup/tasks/${task.id}/review`, { note: 'تصمیم' })).status, 403);
  assert.equal((await cu.api('POST', `/api/lab-followup/results/${res1.id}/override-close`, { reason: 'ریزالو' })).status, 403);
});

test('admin self-open of clinical/assistant is governed; the regular modules stay fixed', async () => {
  // FLIPPED (owner decision 2026-11-06, evaluation period «امنیت فعلاً اولویت
  // نیست»): this test used to pin the blanket rejection — role 'admin' → 400
  // for ANY module. Policy now: admin may edit ONLY clinical /
  // clinical_override / assistant on its own row, through the same governed
  // flow (admin persona + reason ≥3 chars + grant_audit_events ledger row);
  // the 10 regular modules keep the original 400, and the admin ROLE itself
  // (rename/delete) stays protected.
  const adminLedger = (module) =>
    t.db.prepare("SELECT * FROM grant_audit_events WHERE event_type = 'permission_set' AND subject_role = 'admin' AND module = ? ORDER BY id").all(module);

  // Without a reason → 400, nothing written or ledgered:
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'clinical', access: 'edit' })).status, 400);
  // A REGULAR module keeps the old blanket rejection, old message:
  const fixed = await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'finance', access: 'view' });
  assert.equal(fixed.status, 400);
  assert.equal((await fixed.json()).error, 'دسترسی نقش «مدیر مطب» قابل تغییر نیست.');
  assert.equal(adminLedger('clinical').length, 0, 'no ledger row for the refused attempts');

  // Grant with a reason → 200 + a permission_set ledger row:
  const grant = await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'clinical', access: 'edit', reason: 'ارزیابی محصول — دسترسی بالینی مدیر' });
  assert.equal(grant.status, 200);
  const [grantRow] = adminLedger('clinical');
  assert.ok(grantRow, 'the admin self-grant is ledgered');
  assert.equal(grantRow.actor_id, admin.id);
  // admin owns no seeded clinical row (DEFAULT_MATRIX), so before is the
  // absent-module NULL — same shape the s05 ledger test pins.
  assert.ok(grantRow.before_access === null || grantRow.before_access === 'none');
  assert.equal(grantRow.after_access, 'edit');
  assert.equal(grantRow.reason, 'ارزیابی محصول — دسترسی بالینی مدیر');

  // assistant rides the same reason rule for admin:
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'assistant', access: 'edit' })).status, 400, 'assistant without a reason → 400');
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'assistant', access: 'edit', reason: 'ارزیابی دستیار هوشمند' })).status, 200);
  assert.equal(adminLedger('assistant').length, 1, 'assistant self-grant is ledgered too');
  assert.equal((await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'assistant', access: 'none', reason: 'پایان ارزیابی' })).status, 200);

  // Revoke back to none — also governed and ledgered (reversible by design):
  const revoke = await cAdm.api('PUT', '/api/permissions', { role: 'admin', module: 'clinical', access: 'none', reason: 'پایان ارزیابی' });
  assert.equal(revoke.status, 200);
  const clinicalRows = adminLedger('clinical');
  assert.equal(clinicalRows.length, 2, 'the revoke is a second ledger row');
  assert.equal(clinicalRows[1].before_access, 'edit');
  assert.equal(clinicalRows[1].after_access, 'none');

  // The admin ROLE itself (rename/delete) is still protected:
  assert.equal((await cAdm.api('PUT', '/api/roles/admin', { label: 'x' })).status, 400);
  assert.equal((await cAdm.api('DELETE', '/api/roles/admin')).status, 400);
});
