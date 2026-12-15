import { Router } from 'express';
import crypto from 'node:crypto';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { validatePhone } from '../../utils/validate.js';
import { utcStamp } from '../../utils/stamps.js';
import { inPatientScope, writeScopeDenied } from '../../utils/patientScope.js';
import { patientRef, insertAccessCode, revokeActiveCodes } from './queries.js';

// «کد دسترسی پرتال» — issuing and revoking a patient's portal access code.
// Mounted under the existing /api/patients prefix (see routes/patients/index.js)
// because the code opens the patient's own chart: POST/DELETE /:id/portal-code.
//
// Guards mirror the clinical writes of the patients package (records.js/
// files.js/tooth-chart.js): patients:edit AND inPatientScope — no role bypasses
// the relation, admin included — with the shared uniform denial.
//
// SECURITY CONTRACT (pinned by tests):
//   * the 8-digit code is generated with node:crypto randomInt per digit
//     (unbiased) and stored ONLY as its sha256 hex — the plaintext returns
//     EXACTLY ONCE, in the issuance response, and NEVER again;
//   * there is deliberately NO endpoint that returns an existing code;
//   * revocation is immediate — login checks revoked_at on every attempt.

const router = Router();

const CODE_DIGITS = 8;
const DEFAULT_EXPIRES_DAYS = 180;
const MIN_DAYS = 1;
const MAX_DAYS = 365;
const BAD_PHONE = 'شماره موبایل معتبر لازم است؛ شماره باید با ۰۹ شروع شود و ۱۱ رقم باشد.';

// One unbiased decimal digit per call — rejection-free by construction.
function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_DIGITS; i += 1) code += String(crypto.randomInt(0, 10));
  return code;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

router.post('/:id/portal-code', requireModule('patients', 'edit'), (req, res) => {
  const patient = patientRef(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  // Input guards first, then the scope predicate (the patientScope contract:
  // the gate runs AFTER the route's own 400/404 guards).
  // Phone of the moment (copied onto the code row, sms_outbox pattern): the
  // explicit body phone wins; otherwise the patient's stored one. Either way
  // it must validate to 09XXXXXXXXX.
  const b = req.body || {};
  let resolved = null;
  if (b.phone !== undefined && b.phone !== null && String(b.phone).trim() !== '') {
    const v = validatePhone(b.phone);
    resolved = v.ok ? v.value : null;
  } else if (patient.phone) {
    const v = validatePhone(patient.phone);
    resolved = v.ok ? v.value : null;
  }
  if (!resolved) return res.status(400).json({ error: BAD_PHONE });

  let days = DEFAULT_EXPIRES_DAYS;
  if (b.expiresInDays !== undefined && b.expiresInDays !== null && b.expiresInDays !== '') {
    const n = Number(b.expiresInDays);
    if (!Number.isInteger(n) || n < MIN_DAYS || n > MAX_DAYS) {
      return res.status(400).json({ error: 'مدت اعتبار کد باید بین ۱ تا ۳۶۵ روز باشد.' });
    }
    days = n;
  }

  // S13: issuing a code opens the patient's clinical data — same write-scope
  // gate as the package's other clinical writes, no bypass.
  if (!inPatientScope(req.user.id, patient.id)) return writeScopeDenied(res);

  const code = generateCode();
  const row = insertAccessCode({
    patientId: patient.id,
    codeHash: sha256Hex(code),
    phone: resolved,
    issuedBy: req.user.id,
    expiresInDays: days,
  });

  logActivity(req, `کد دسترسی پرتال برای «${patient.name}» صادر شد`, 'key');
  // The plaintext appears exactly here and never again — no GET, no replay.
  res.status(201).json({
    code,
    codeDisplay: `${code.slice(0, 4)} ${code.slice(4)}`,
    phone: resolved,
    expiresAt: row.expires_at,
    expiresAtDisplay: utcStamp(row.expires_at),
  });
});

router.delete('/:id/portal-code', requireModule('patients', 'edit'), (req, res) => {
  const patient = patientRef(req.params.id);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  if (!inPatientScope(req.user.id, patient.id)) return writeScopeDenied(res);

  const revoked = revokeActiveCodes(patient.id);
  logActivity(req, `کدهای دسترسی پرتال «${patient.name}» باطل شد`, 'delete');
  res.json({ revoked });
});

export default router;
