import { Router } from 'express';
import crypto from 'node:crypto';
import { signJwt, verifyJwt } from '../../utils/jwt.js';
import { JWT_SECRET } from '../../utils/secret.js';
import { normalizeDigits } from '../../utils/validate.js';
import { todayIso } from '../../utils/jalaali.js';
import {
  patientRef,
  findActiveAccessCode, touchLastLogin,
  upcomingAppointments, reviewedResultsForPatient, activePrescriptionsForPatient, lastVisitsForPatient,
  messagesForPatient, markStaffMessagesReadByPatient, insertMessage,
  openRequestCount, insertAppointmentRequest, requestsForPatient, requestById,
  vitalsForPatient, insertVital,
  serializePortalAppointment, serializePortalResult, serializePortalPrescription, serializePortalVisit,
  serializeMessage, serializeRequest, serializeVital,
} from './queries.js';

// «پرتال بیمار» — the PATIENT-facing surface (mounted at /api/portal). The
// patient authenticates with a one-time-issuance 8-digit code (sha256-stored,
// migration 047) and then a short-lived cookie of its own:
//   * dc_pat — an HS256 JWT signed with the SAME secret/mechanism as the staff
//     dc_at, but payload { sub: String(patientId), typ: 'pat' } and a 12h TTL.
//     The typ:'pat' claim is verified STRICTLY here, so a staff access token
//     can never authenticate on the portal (and dc_pat never authenticates on
//     staff routes — requireAuth reads dc_at only). Cross-access is rejected
//     and pinned by tests.
//   * dc_pat_csrf — the portal's own double-submit CSRF cookie (readable,
//     SameSite=strict), echoed in X-CSRF-Token by the portal client. The
//     global csrf middleware checks this pair for /api/portal/* instead of the
//     staff dc_csrf pair.
//
// Persian messages follow the app's tone; errors are generic where specificity
// would leak (login never reveals WHICH of phone/code failed).

const router = Router();

const PATIENT_TTL_SEC = 12 * 60 * 60; // 12h
const SECURE = process.env.COOKIE_SECURE === '1';
// dc_pat is scoped to /api/portal — the cookie never rides along on staff
// endpoints. dc_pat_csrf MUST sit at path '/' (same as the staff dc_csrf): it
// is readable-by-design so the SPA at /portal can echo it in X-CSRF-Token; a
// cookie scoped to /api/portal would be invisible to document.cookie on the
// portal pages and every patient POST would 403.
const PORTAL_COOKIE = { httpOnly: true, sameSite: 'strict', secure: SECURE, path: '/api/portal', maxAge: PATIENT_TTL_SEC * 1000 };
const PORTAL_CSRF_COOKIE = { httpOnly: false, sameSite: 'strict', secure: SECURE, path: '/', maxAge: PATIENT_TTL_SEC * 1000 };

const UNAUTHENTICATED = 'ورود بیمار انجام نشده است.';
// The one login failure text — every miss (bad phone shape, unknown phone,
// wrong/expired/revoked code) answers exactly this, so nothing is enumerable.
const BAD_LOGIN = 'شماره موبایل یا کد دسترسی درست نیست.';
const PHONE_RE = /^09\d{9}$/;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function setPatientCookies(res, patient) {
  const token = signJwt({ sub: String(patient.id), typ: 'pat' }, JWT_SECRET, PATIENT_TTL_SEC);
  const csrf = crypto.randomBytes(24).toString('base64url');
  res.cookie('dc_pat', token, PORTAL_COOKIE);
  // Readable on purpose: the portal client echoes it in X-CSRF-Token
  // (double-submit), same contract as the staff dc_csrf pair.
  res.cookie('dc_pat_csrf', csrf, PORTAL_CSRF_COOKIE);
}

function clearPatientCookies(res) {
  res.clearCookie('dc_pat', { path: '/api/portal' });
  res.clearCookie('dc_pat_csrf', { path: '/' });
}

// The portal's auth gate. Reads ONLY dc_pat; verifies signature + expiry +
// the strict typ:'pat' claim; the patient row must still exist. Never accepts
// a staff token: dc_at is a different cookie and staff payloads carry no typ
// 'pat' claim.
export function requirePatient(req, res, next) {
  const token = req.cookies?.dc_pat;
  if (!token) return res.status(401).json({ error: UNAUTHENTICATED });
  let payload;
  try {
    payload = verifyJwt(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: UNAUTHENTICATED });
  }
  if (!payload || payload.typ !== 'pat') return res.status(401).json({ error: UNAUTHENTICATED });
  const id = Number(payload.sub);
  if (!Number.isInteger(id) || id <= 0) return res.status(401).json({ error: UNAUTHENTICATED });
  const patient = patientRef(id);
  if (!patient) return res.status(401).json({ error: UNAUTHENTICATED });
  req.patient = patient;
  next();
}

// --- brute-force throttle for portal login (in-memory, routes/auth.js pattern) ---
// Same two dimensions as the staff login: per normalized phone (8 tries) and
// per client IP (40 tries), 10-minute window, swept on each attempt so
// unauthenticated requests can't grow the maps without bound.
const MAX_ATTEMPTS = 8;
const MAX_IP_ATTEMPTS = 40;
const WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map();
const ipAttempts = new Map();

function sweep(map) {
  const now = Date.now();
  for (const [k, e] of map) if (e.resetAt < now) map.delete(k);
}

function isRateLimited(key, ip) {
  sweep(attempts);
  sweep(ipAttempts);
  const e = attempts.get(key);
  if (e && e.count >= MAX_ATTEMPTS) return true;
  const ie = ipAttempts.get(ip);
  return !!ie && ie.count >= MAX_IP_ATTEMPTS;
}

function bump(map, key, now) {
  const e = map.get(key);
  if (!e || e.resetAt < now) map.set(key, { count: 1, resetAt: now + WINDOW_MS });
  else e.count += 1;
}

function bumpAttempt(key, ip) {
  const now = Date.now();
  bump(attempts, key, now);
  bump(ipAttempts, ip, now);
}

// --- login / logout ---------------------------------------------------------------

router.post('/login', (req, res) => {
  const b = req.body || {};
  const phone = normalizeDigits(b.phone);
  const code = normalizeDigits(b.code);
  const ip = req.ip || 'unknown';

  // A wrong-shaped phone is the same 401 as an unknown one — no oracle. It is
  // not attributed to any throttle key (there is no real phone to lock).
  if (!phone || !PHONE_RE.test(phone) || !code) return res.status(401).json({ error: BAD_LOGIN });
  if (isRateLimited(phone, ip)) {
    return res.status(429).json({ error: 'تلاش‌های ناموفق زیاد بود؛ چند دقیقه بعد دوباره تلاش کنید.' });
  }

  const row = findActiveAccessCode(phone, sha256Hex(code));
  if (!row) {
    bumpAttempt(phone, ip);
    return res.status(401).json({ error: BAD_LOGIN });
  }

  attempts.delete(phone);
  touchLastLogin(row.id);
  const patient = patientRef(row.patient_id);
  setPatientCookies(res, patient);
  res.json({ ok: true, patient: { id: patient.id, name: patient.name, code: patient.code } });
});

// CSRF-exempt (csrf.js) like the staff logout's spirit — the auth cookie
// itself is the capability being dropped.
router.post('/logout', requirePatient, (req, res) => {
  clearPatientCookies(res);
  res.json({ ok: true });
});

// --- me ----------------------------------------------------------------------------

router.get('/me', requirePatient, (req, res) => {
  res.json({ id: req.patient.id, name: req.patient.name, code: req.patient.code });
});

router.get('/me/overview', requirePatient, (req, res) => {
  const p = req.patient.id;
  res.json({
    appointments: upcomingAppointments(p, todayIso()).map(serializePortalAppointment),
    // M11 doctrine: reviewed results only — reviewedResultsForPatient's WHERE
    // clause IS the pin (an unreviewed row can never appear here).
    results: reviewedResultsForPatient(p).map(serializePortalResult),
    prescriptions: activePrescriptionsForPatient(p).map(serializePortalPrescription),
    visits: lastVisitsForPatient(p).map(serializePortalVisit),
  });
});

// --- messages ------------------------------------------------------------------------

const MESSAGE_MAX = 2000;

router.get('/me/messages', requirePatient, (req, res) => {
  // Opening the thread marks staff replies as seen by the patient (side effect
  // before the select, so the returned rows already carry the fresh flags).
  markStaffMessagesReadByPatient(req.patient.id);
  res.json(messagesForPatient(req.patient.id).map(serializeMessage));
});

router.post('/me/messages', requirePatient, (req, res) => {
  const body = String(req.body?.body ?? '').trim();
  if (!body) return res.status(400).json({ error: 'متن پیام را بنویسید.' });
  if (body.length > MESSAGE_MAX) return res.status(400).json({ error: 'متن پیام طولانی است.' });
  const row = insertMessage({ patientId: req.patient.id, sender: 'patient', staffUserId: null, body });
  res.status(201).json(serializeMessage(row));
});

// --- appointment requests ---------------------------------------------------------------

const TIME_MAX = 30;
const NOTE_MAX = 300;
const OPEN_REQUEST_MAX = 3;
// Real calendar date or 400 — the repo's shared rule (lab-followup pattern).
function parseIsoDate(value, label) {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { ok: false, error: `${label} باید به قالب YYYY-MM-DD باشد.` };
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: `${label} معتبر نیست.` };
  }
  return { ok: true, value: s };
}

function isoPlusDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

router.get('/me/appointment-requests', requirePatient, (req, res) => {
  res.json(requestsForPatient(req.patient.id).map(serializeRequest));
});

router.post('/me/appointment-requests', requirePatient, (req, res) => {
  const b = req.body || {};
  if (!String(b.preferredDate ?? '').trim()) return res.status(400).json({ error: 'تاریخ پیشنهادی الزامی است.' });
  const date = parseIsoDate(b.preferredDate, 'تاریخ پیشنهادی');
  if (!date.ok) return res.status(400).json({ error: date.error });
  const today = todayIso();
  if (date.value < today) return res.status(400).json({ error: 'تاریخ پیشنهادی نمی‌تواند در گذشته باشد.' });
  if (date.value > isoPlusDays(today, 365)) {
    return res.status(400).json({ error: 'تاریخ پیشنهادی نمی‌تواند بیش از یک سال جلوتر باشد.' });
  }
  const time = String(b.preferredTime ?? '').trim();
  if (!time) return res.status(400).json({ error: 'ساعت پیشنهادی را بنویسید.' });
  if (time.length > TIME_MAX) return res.status(400).json({ error: 'ساعت پیشنهادی بیش از حد طولانی است.' });
  const note = String(b.note ?? '').trim();
  if (note.length > NOTE_MAX) return res.status(400).json({ error: 'توضیح بیش از حد طولانی است.' });

  if (openRequestCount(req.patient.id) >= OPEN_REQUEST_MAX) {
    return res.status(409).json({ error: 'شما ۳ درخواست باز دارید؛ ابتدا باید آنها تعیین تکلیف شوند.' });
  }

  const id = insertAppointmentRequest({ patientId: req.patient.id, preferredDate: date.value, preferredTime: time, note });
  res.status(201).json(serializeRequest(requestById(id)));
});

// --- vitals -----------------------------------------------------------------------------

// Bounds are TYPO GUARDS for what a home device can print — not clinical
// ranges (the 036 encounters doctrine). Nothing here is ever flagged,
// colored or alerted on; and these rows are display-only for the doctor —
// they are NEVER auto-copied into encounters.vitals.
const PATIENT_VITALS_NUMERIC = {
  bpSys: { label: 'فشار خون سیستولیک', min: 40, max: 300 },
  bpDia: { label: 'فشار خون دیاستولیک', min: 20, max: 200 },
  hr: { label: 'نبض', min: 20, max: 250 },
  weight: { label: 'وزن', min: 1, max: 300 },
  glucose: { label: 'قند خون', min: 20, max: 1000 },
};
const VITALS_NOTE_MAX = 300;

// parseVitalsBody discipline (036): numbers stay numbers — but patients type
// on phones, so Persian-digit STRINGS are normalized first (normalizeDigits →
// Number → Number.isFinite). Any other shape (boolean, object, NaN,Infinity,
// garbage text) is a 400.
function parseVitalNumber(raw, cfg) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string') n = Number(normalizeDigits(raw));
  else return { ok: false, error: `${cfg.label} باید عدد باشد.` };
  if (!Number.isFinite(n)) return { ok: false, error: `${cfg.label} باید عدد باشد.` };
  if (n < cfg.min || n > cfg.max) return { ok: false, error: `${cfg.label} باید عددی بین ${cfg.min} تا ${cfg.max} باشد.` };
  return { ok: true, value: n };
}

router.get('/me/vitals', requirePatient, (req, res) => {
  res.json(vitalsForPatient(req.patient.id).map((row) => serializeVital(row)));
});

router.post('/me/vitals', requirePatient, (req, res) => {
  const b = req.body || {};
  if (!String(b.measuredAt ?? '').trim()) return res.status(400).json({ error: 'تاریخ اندازه‌گیری الزامی است.' });
  const measured = parseIsoDate(b.measuredAt, 'تاریخ اندازه‌گیری');
  if (!measured.ok) return res.status(400).json({ error: measured.error });
  // Patients may log today's evening reading a little after midnight — one day
  // of future slack, no more.
  if (measured.value > isoPlusDays(todayIso(), 1)) {
    return res.status(400).json({ error: 'تاریخ اندازه‌گیری نمی‌تواند بعد از فردا باشد.' });
  }
  const note = String(b.note ?? '').trim();
  if (note.length > VITALS_NOTE_MAX) return res.status(400).json({ error: `یادداشت نمی‌تواند بیشتر از ${VITALS_NOTE_MAX} نویسه باشد.` });

  const values = {};
  for (const [key, cfg] of Object.entries(PATIENT_VITALS_NUMERIC)) {
    const r = parseVitalNumber(b[key], cfg);
    if (!r.ok) return res.status(400).json({ error: r.error });
    values[key] = r.value;
  }
  if (Object.values(values).every((v) => v === null)) {
    return res.status(400).json({ error: 'حداقل یک مقدار عددی را وارد کنید.' });
  }
  // Physically impossible cuff pair — a recording mistake, not a finding.
  if (values.bpSys !== null && values.bpDia !== null && values.bpDia >= values.bpSys) {
    return res.status(400).json({ error: 'فشار خون دیاستولیک باید کمتر از فشار خون سیستولیک باشد.' });
  }

  const row = insertVital({ patientId: req.patient.id, measuredAt: measured.value, ...values, note });
  res.status(201).json(serializeVital(row));
});

export default router;
