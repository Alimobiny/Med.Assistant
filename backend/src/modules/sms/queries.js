import db from '../../db/index.js';
import { utcStamp } from '../../utils/stamps.js';
import { validatePhone } from '../../utils/validate.js';
import { sendSms, smsProviderName } from './provider.js';

// Data-access layer + the internal queueing seam of the DORMANT SMS module
// (migration 046). Every SQL statement lives here with bound parameters
// (RULES.md #3); routes.js only reads, through listOutbox/counts.
//
// queueSms is THE FUTURE SEAM: the single function a feature (appointment
// reminders, recall notices, …) will call to message a patient. NOTHING in the
// app calls it today — by owner directive the plumbing ships dormant, and
// wiring any feature to it is a separate, owner-approved change. With the only
// supported provider ('none', see provider.js) every call records one
// 'skipped' row and sends nothing.

export const BODY_MAX = 500;
export const OUTBOX_DEFAULT_LIMIT = 50;
export const OUTBOX_MAX_LIMIT = 100;
// A template is a short LOGICAL key ('appointment.reminder'), never free text.
const TEMPLATE_MAX = 64;
const TEMPLATE_RE = /^[A-Za-z0-9_.-]*$/;

// Operational (400-class) error: the app's global handler passes err.message
// through unchanged for status < 500, so a future route can surface these
// Persian texts as-is.
function seamError(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

// Admin-only surface: the full phone and body are shown on purpose (the owner
// directive — no masking on a surface only the admin super-role reaches).
// Stamps follow the repo contract: UTC in the row, utcStamp for display.
export function serializeOutboxRow(row) {
  return {
    id: row.id,
    patientId: row.patient_id ?? null,
    phone: row.phone,
    template: row.template || '',
    body: row.body,
    status: row.status,
    provider: row.provider,
    error: row.error || '',
    createdAt: utcStamp(row.created_at),
    sentAt: row.sent_at ? utcStamp(row.sent_at) : null,
  };
}

// Queue one SMS. Validates everything BEFORE the provider is involved:
//   * body — required, trimmed, at most BODY_MAX characters;
//   * template — optional logical key (letters/digits/._-, at most 64);
//   * patientId — optional; when given it must name an existing patient;
//   * phone — the explicit argument wins; otherwise the patient's recorded
//     phone. Either way it is normalized/validated to '09XXXXXXXXX'. Neither
//     a phone nor a patient → error. No row is written for a rejected call.
// Then, write-ahead: the row lands 'queued' first (an attempt is on record
// before any send — a crash mid-send would leave an honest trace once a real
// provider exists), the provider is asked, and the row settles from its
// answer: skipped → 'skipped'; ok → 'sent' (+ sent_at); otherwise 'failed'.
// Resolves to the serialized row.
export async function queueSms({ patientId, phone, template, body } = {}) {
  const text = body === undefined || body === null ? '' : String(body).trim();
  if (!text) throw seamError('متن پیامک را بنویسید.');
  if (text.length > BODY_MAX) throw seamError(`متن پیامک نمی‌تواند بیشتر از ${BODY_MAX} نویسه باشد.`);

  const key = template === undefined || template === null ? '' : String(template).trim();
  if (key.length > TEMPLATE_MAX || !TEMPLATE_RE.test(key)) throw seamError('کلید قالب پیامک نامعتبر است.');

  let patient = null;
  if (patientId !== undefined && patientId !== null && patientId !== '') {
    const n = Number(patientId);
    if (!Number.isInteger(n) || n <= 0) throw seamError('شناسهٔ بیمار نامعتبر است.');
    patient = db.prepare('SELECT id, phone FROM patients WHERE id = ?').get(n);
    if (!patient) throw seamError('بیمار یافت نشد.');
  }

  const explicit = phone === undefined || phone === null ? '' : String(phone).trim();
  let resolved;
  if (explicit) {
    const v = validatePhone(explicit);
    if (!v.ok) throw seamError(v.error);
    resolved = v.value;
  } else if (patient) {
    if (!patient.phone || !String(patient.phone).trim()) throw seamError('برای این بیمار شمارهٔ موبایل ثبت نشده است.');
    const v = validatePhone(patient.phone);
    if (!v.ok) throw seamError('شمارهٔ ثبت‌شدهٔ این بیمار شمارهٔ موبایل معتبری نیست.');
    resolved = v.value;
  } else {
    throw seamError('شمارهٔ موبایل گیرنده یا بیمار را مشخص کنید.');
  }

  const info = db
    .prepare("INSERT INTO sms_outbox (patient_id, phone, template, body, status, provider) VALUES (?, ?, ?, ?, 'queued', ?)")
    .run(patient ? patient.id : null, resolved, key, text, smsProviderName());
  const id = Number(info.lastInsertRowid);

  let result;
  try {
    result = await sendSms({ phone: resolved, body: text });
  } catch {
    // The contract says sendSms never throws; if a future provider does, the
    // row still settles — as 'failed' with a fixed kind, never the raw text.
    result = { ok: false, error: 'provider_threw' };
  }
  const status = result?.skipped ? 'skipped' : result?.ok ? 'sent' : 'failed';
  const provider = String(result?.provider || smsProviderName()).slice(0, 40);
  const error = result?.error ? String(result.error).slice(0, 200) : status === 'failed' ? 'unknown' : '';
  db.prepare(
    `UPDATE sms_outbox
     SET status = ?, provider = ?, error = ?, sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE NULL END
     WHERE id = ?`
  ).run(status, provider, error, status, id);

  return serializeOutboxRow(db.prepare('SELECT * FROM sms_outbox WHERE id = ?').get(id));
}

// Newest rows first (created_at, then id for same-second ties). The limit is
// clamped to 1..OUTBOX_MAX_LIMIT; anything unusable falls back to the default.
export function listOutbox(limit = OUTBOX_DEFAULT_LIMIT) {
  const n = Number(limit);
  const capped = Number.isInteger(n) && n > 0 ? Math.min(n, OUTBOX_MAX_LIMIT) : OUTBOX_DEFAULT_LIMIT;
  return db
    .prepare('SELECT * FROM sms_outbox ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(capped)
    .map(serializeOutboxRow);
}

// Per-status totals — every status key is always present (zero when absent).
export function counts() {
  const out = { queued: 0, sent: 0, failed: 0, skipped: 0 };
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM sms_outbox GROUP BY status').all()) {
    if (Object.hasOwn(out, r.status)) out[r.status] = r.n;
  }
  return out;
}
