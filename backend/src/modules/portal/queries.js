import path from 'node:path';
import db, { tx } from '../../db/index.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import { dataDir } from '../../utils/dataDir.js';
import { STATUS_LABELS } from '../prescriptions/queries.js';
import { courseEnded } from '../prescriptions/course.js';

// Data-access layer for the patient portal («پرتال بیمار», migration 047).
// Every SQL statement lives here with bound parameters — routes validate and
// orchestrate only (RULES.md #3, the established module contract).
//
// M11 doctrine pinned by tests:
//   * the patient sees ONLY reviewed lab/imaging results (reviewed_at IS NOT
//     NULL) — an unreviewed result never reaches the portal;
//   * patient-recorded vitals are DISPLAY-ONLY on the doctor side — nothing
//     here ever writes encounters.vitals; moving a measurement into the
//     official encounter record stays the doctor's own decision and action.

// --- patients ----------------------------------------------------------------

export function patientRef(id) {
  return db.prepare('SELECT id, name, code, phone FROM patients WHERE id = ?').get(id);
}

// --- access codes --------------------------------------------------------------

// Login lookup: phone + sha256(code), not revoked, not expired. The caller
// answers every miss with the SAME generic 401 — no enumeration oracle.
export function findActiveAccessCode(phone, codeHash) {
  return db
    .prepare(
      `SELECT pac.*, p.name AS patient_name, p.code AS patient_code
       FROM patient_access_codes pac JOIN patients p ON p.id = pac.patient_id
       WHERE pac.phone = @phone AND pac.code_hash = @hash
         AND pac.revoked_at IS NULL AND pac.expires_at > datetime('now')
       ORDER BY pac.id DESC LIMIT 1`
    )
    .get({ phone, hash: codeHash });
}

export function touchLastLogin(codeId) {
  db.prepare("UPDATE patient_access_codes SET last_login_at = datetime('now') WHERE id = ?").run(codeId);
}

// expires_at is computed by SQLite itself (UTC, comparable with datetime('now')
// at login time). The PLAINTEXT code never reaches this layer — only its hash.
export function insertAccessCode({ patientId, codeHash, phone, issuedBy, expiresInDays }) {
  const info = db
    .prepare(
      `INSERT INTO patient_access_codes (patient_id, code_hash, phone, issued_by, expires_at)
       VALUES (@patientId, @codeHash, @phone, @issuedBy, datetime('now', @expiresInDays))`
    )
    .run({ patientId, codeHash, phone, issuedBy, expiresInDays: `+${expiresInDays} days` });
  return db.prepare('SELECT * FROM patient_access_codes WHERE id = ?').get(Number(info.lastInsertRowid));
}

// Revoke every still-active code of the patient — old codes stop working on the
// very next login attempt (the lookup above checks revoked_at).
export function revokeActiveCodes(patientId) {
  return db
    .prepare("UPDATE patient_access_codes SET revoked_at = datetime('now') WHERE patient_id = ? AND revoked_at IS NULL")
    .run(patientId).changes;
}

// --- overview ------------------------------------------------------------------

// Upcoming scheduled appointments (today onwards), clinic wall-clock dates.
export function upcomingAppointments(patientId, todayIso) {
  return db
    .prepare(
      `SELECT id, appt_date, appt_time, treatment, doctor, status
       FROM appointments
       WHERE patient_id = ? AND appt_date >= ? AND status = 'scheduled'
       ORDER BY appt_date, appt_time LIMIT 5`
    )
    .all(patientId, todayIso);
}

// THE M11 PIN: reviewed results only. The WHERE clause is the doctrine — an
// unreviewed lab result is invisible to the portal no matter what.
export function reviewedResultsForPatient(patientId) {
  return db
    .prepare(
      `SELECT l.id, r.title AS request_title, r.category AS request_category, l.value_text, l.value_num,
              l.unit, l.ref_low, l.ref_high, l.is_abnormal, l.reviewed_at
       FROM lab_results l JOIN service_requests r ON r.id = l.request_id
       WHERE r.patient_id = ? AND l.reviewed_at IS NOT NULL
       ORDER BY l.reviewed_at DESC, l.id DESC LIMIT 10`
    )
    .all(patientId);
}

// Active prescriptions only — the patient never sees completed/cancelled rows,
// nor any warning/allergy/internal engine field. A recorded course that has
// already run out (see prescriptions/course.js) is left out too: a 7-day
// antibiotic finished months ago must not read as «فعال» on the portal.
export function activePrescriptionsForPatient(patientId, today = todayIso()) {
  return db
    .prepare(
      `SELECT id, drug_name, dose, frequency, duration_days, status, started_at
       FROM prescriptions
       WHERE patient_id = ? AND status = 'active'
       ORDER BY started_at DESC, id DESC LIMIT 10`
    )
    .all(patientId)
    .filter((r) => !courseEnded(r, today));
}

// Last visits — a minimal brief row: no note/assessment/plan text ever leaves
// through the portal (same privacy line the encounters list draws).
export function lastVisitsForPatient(patientId) {
  return db
    .prepare(
      `SELECT e.id, e.encounter_date, e.chief_complaint, e.status, s.name AS doctor_name
       FROM encounters e LEFT JOIN staff s ON s.id = e.doctor_id
       WHERE e.patient_id = ?
       ORDER BY e.encounter_date DESC, e.id DESC LIMIT 3`
    )
    .all(patientId);
}

// --- messages ------------------------------------------------------------------

export function messagesForPatient(patientId) {
  return db
    .prepare('SELECT * FROM patient_messages WHERE patient_id = ? ORDER BY created_at ASC, id ASC LIMIT 200')
    .all(patientId);
}

// The patient opened the thread → staff messages are now seen.
export function markStaffMessagesReadByPatient(patientId) {
  db.prepare(
    "UPDATE patient_messages SET read_by_patient_at = datetime('now') WHERE patient_id = ? AND sender = 'staff' AND read_by_patient_at IS NULL"
  ).run(patientId);
}

// The staff member opened the thread → patient messages are now seen.
export function markPatientMessagesReadByStaff(patientId) {
  db.prepare(
    "UPDATE patient_messages SET read_by_staff_at = datetime('now') WHERE patient_id = ? AND sender = 'patient' AND read_by_staff_at IS NULL"
  ).run(patientId);
}

export function insertMessage({ patientId, sender, staffUserId, body }) {
  const info = db
    .prepare('INSERT INTO patient_messages (patient_id, sender, staff_user_id, body) VALUES (?, ?, ?, ?)')
    .run(patientId, sender, staffUserId ?? null, body);
  return db.prepare('SELECT * FROM patient_messages WHERE id = ?').get(Number(info.lastInsertRowid));
}

// Conversation list for the staff inbox: one row per patient with any message.
// `scope` is the caller's in-scope patient ids (utils/patientScope.js) — an
// empty array means no patient in scope and must yield NO rows.
export function conversationList(scope) {
  const inList = scope.length > 0 ? scope.map(() => '?').join(',') : '-1';
  return db
    .prepare(
      `SELECT m.patient_id, p.name AS patient_name,
              (SELECT body FROM patient_messages pm2 WHERE pm2.patient_id = m.patient_id ORDER BY pm2.created_at DESC, pm2.id DESC LIMIT 1) AS last_body,
              MAX(m.created_at) AS last_at,
              SUM(CASE WHEN m.sender = 'patient' AND m.read_by_staff_at IS NULL THEN 1 ELSE 0 END) AS unread_count
       FROM patient_messages m JOIN patients p ON p.id = m.patient_id
       WHERE m.patient_id IN (${inList})
       GROUP BY m.patient_id
       ORDER BY last_at DESC LIMIT 100`
    )
    .all(...(scope.length > 0 ? scope : []));
}

// --- appointment requests --------------------------------------------------------

export function openRequestCount(patientId) {
  return db.prepare("SELECT COUNT(*) AS n FROM appointment_requests WHERE patient_id = ? AND status = 'pending'").get(patientId).n;
}

export function insertAppointmentRequest({ patientId, preferredDate, preferredTime, note }) {
  const info = db
    .prepare('INSERT INTO appointment_requests (patient_id, preferred_date, preferred_time, note) VALUES (?, ?, ?, ?)')
    .run(patientId, preferredDate, preferredTime, note);
  return Number(info.lastInsertRowid);
}

const REQUEST_SELECT = `
  SELECT ar.*, p.name AS patient_name, p.code AS patient_code,
         a.id AS appt_id, a.appt_date AS appt_date, a.appt_time AS appt_time, a.doctor AS appt_doctor
  FROM appointment_requests ar
  JOIN patients p ON p.id = ar.patient_id
  LEFT JOIN appointments a ON a.id = ar.appointment_id
`;

export function requestRow(id) {
  return db.prepare('SELECT * FROM appointment_requests WHERE id = ?').get(id);
}

export function requestById(id) {
  return db.prepare(`${REQUEST_SELECT} WHERE ar.id = ?`).get(id);
}

export function requestsForPatient(patientId) {
  return db.prepare(`${REQUEST_SELECT} WHERE ar.patient_id = ? ORDER BY ar.created_at DESC, ar.id DESC LIMIT 20`).all(patientId);
}

// Staff queue, oldest first (fair processing). `scope` bounds it to the
// caller's patients; `status` is one of pending/accepted/declined (validated
// in the route).
export function listRequestsForStaff({ status, scope }) {
  const inList = scope.length > 0 ? scope.map(() => '?').join(',') : '-1';
  const params = [...(scope.length > 0 ? scope : [])];
  let statusSql = '';
  if (status) {
    statusSql = ' AND ar.status = ?';
    params.push(status);
  }
  return db
    .prepare(`${REQUEST_SELECT} WHERE ar.patient_id IN (${inList})${statusSql} ORDER BY ar.created_at ASC, ar.id ASC LIMIT 200`)
    .all(...params);
}

// Same conflict rule as routes/appointments.js: one scheduled appointment per
// (date, time, doctor-name) — the staff member picks another slot on 409.
export function findAppointmentClash(dateIso, time, doctorName) {
  return db
    .prepare(
      `SELECT id FROM appointments
       WHERE appt_date = ? AND appt_time = ? AND doctor = ? AND doctor <> '' AND status = 'scheduled'`
    )
    .get(dateIso, time, doctorName);
}

export function insertAppointment({ patientId, dateIso, time, doctorName, doctorId }) {
  const info = db
    .prepare('INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor, doctor_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(patientId, dateIso, time, 'معاینه', doctorName, doctorId);
  return Number(info.lastInsertRowid);
}

export function acceptRequest(id, handledBy, appointmentId) {
  db.prepare(
    `UPDATE appointment_requests SET status = 'accepted', handled_by = ?, handled_at = datetime('now'), appointment_id = ?
     WHERE id = ?`
  ).run(handledBy, appointmentId, id);
}

export function declineRequest(id, handledBy) {
  db.prepare(`UPDATE appointment_requests SET status = 'declined', handled_by = ?, handled_at = datetime('now') WHERE id = ?`).run(
    handledBy,
    id
  );
}

// --- vitals ---------------------------------------------------------------------

export function vitalsForPatient(patientId, limit = 50) {
  return db
    .prepare('SELECT * FROM patient_vitals WHERE patient_id = ? ORDER BY measured_at DESC, created_at DESC, id DESC LIMIT ?')
    .all(patientId, limit);
}

export function vitalsForStaff(patientId, limit = 200) {
  return db
    .prepare(
      `SELECT v.*, p.name AS patient_name
       FROM patient_vitals v JOIN patients p ON p.id = v.patient_id
       WHERE v.patient_id = ? ORDER BY v.measured_at DESC, v.created_at DESC, v.id DESC LIMIT ?`
    )
    .all(patientId, limit);
}

export function insertVital({ patientId, measuredAt, bpSys, bpDia, hr, weight, glucose, note }) {
  const info = db
    .prepare(
      `INSERT INTO patient_vitals (patient_id, measured_at, bpSys, bpDia, hr, weight, glucose, note)
       VALUES (@patientId, @measuredAt, @bpSys, @bpDia, @hr, @weight, @glucose, @note)`
    )
    .run({ patientId, measuredAt, bpSys: bpSys ?? null, bpDia: bpDia ?? null, hr: hr ?? null, weight: weight ?? null, glucose: glucose ?? null, note: note || '' });
  return db.prepare('SELECT * FROM patient_vitals WHERE id = ?').get(Number(info.lastInsertRowid));
}

// --- uploads (M13) ----------------------------------------------------------------
// The shared non-router home of this module (the role routes/patients/helpers.js
// plays for that package): the patient upload root, resolved through the SAME
// dataDir the DB uses. SEC-004 — never served statically, only through the
// permission/ownership-checked content routes. Unlike patientFilesDir it is
// created LAZILY on the first write: a fresh install has no patient upload yet,
// so the directory appears exactly when the first file does. (M15: this root
// is now a registered FILE_ROOT in routes/backupPipeline.js by owner approval
// — a restore's swapUploads DOES swap it, point-in-time exactly like
// patient-files; until M15 it was deliberately excluded and a restore never
// touched it. See test/backup-patient-uploads.test.js.)
export const patientUploadsDir = path.join(dataDir, 'uploads', 'patient-uploads');

export function uploadsForPatient(patientId, limit = 100) {
  return db
    .prepare('SELECT * FROM patient_uploads WHERE patient_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(patientId, limit);
}

// Ownership IS the WHERE: another patient's row simply does not exist for this
// caller (404, never 403 — no existence signal crosses patients).
export function uploadByIdForPatient(id, patientId) {
  return db.prepare('SELECT * FROM patient_uploads WHERE id = ? AND patient_id = ?').get(id, patientId);
}

// Staff-side single lookup — the route bounds it with inPatientScope AFTER the
// 404 guard, exactly like every other per-record clinical read.
export function uploadById(id) {
  return db.prepare('SELECT * FROM patient_uploads WHERE id = ?').get(id);
}

export function uploadsForStaff(patientId, limit = 200) {
  return db
    .prepare(
      `SELECT u.*, p.name AS patient_name
       FROM patient_uploads u JOIN patients p ON p.id = u.patient_id
       WHERE u.patient_id = ? ORDER BY u.created_at DESC, u.id DESC LIMIT ?`
    )
    .all(patientId, limit);
}

export function deleteUpload(id, patientId) {
  return db.prepare('DELETE FROM patient_uploads WHERE id = ? AND patient_id = ?').run(id, patientId).changes;
}

export function insertUpload({ patientId, name, note, filePath, mime, size }) {
  const info = db
    .prepare('INSERT INTO patient_uploads (patient_id, name, note, file_path, mime, size) VALUES (?, ?, ?, ?, ?, ?)')
    .run(patientId, name, note || '', filePath, mime, size);
  return db.prepare('SELECT * FROM patient_uploads WHERE id = ?').get(Number(info.lastInsertRowid));
}

// Row + the staff notification as ONE atomic unit (acceptRequestWithAppointment
// pattern): a file can never be announced in the staff inbox without its row
// existing. The message is sender='patient' — it lands in the staff inbox
// conversation naturally, where the doctor reads it as reference material.
export function insertUploadWithMessage({ patientId, name, note, filePath, mime, size }) {
  return tx(() => {
    const row = insertUpload({ patientId, name, note, filePath, mime, size });
    insertMessage({ patientId, sender: 'patient', staffUserId: null, body: `فایل جدید آپلود شد: ${name}` });
    return row;
  });
}

// --- appointment self-cancellation (M13) ---------------------------------------------

// The SAME column subset as upcomingAppointments — the cancel response answers
// exactly the overview appointment shape (serializePortalAppointment).
export function portalAppointmentByIdForPatient(id, patientId) {
  return db
    .prepare('SELECT id, appt_date, appt_time, treatment, doctor, status FROM appointments WHERE id = ? AND patient_id = ?')
    .get(id, patientId);
}

// Status flip + the staff notification as ONE atomic unit: a cancellation can
// never reach the staff inbox without the appointment actually being cancelled
// (nor the reverse). The UPDATE is the staff PATCH /:id/status statement
// verbatim — one status vocabulary, no portal-specific state.
export function cancelAppointmentWithMessage(appointmentId, { patientId, messageBody }) {
  return tx(() => {
    db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(appointmentId);
    insertMessage({ patientId, sender: 'patient', staffUserId: null, body: messageBody });
  });
}

// --- billing (M13) -------------------------------------------------------------------

// Plain-Persian finance rows for the patient: description/method/amount/date
// only — no doctorName, no treatmentPlanId (desk internals never cross to the
// portal; the serializePortalTransaction subset IS the pin).
export function transactionsForPatient(patientId, limit = 100) {
  return db
    .prepare(
      `SELECT id, description, method, amount, type, txn_date
       FROM transactions WHERE patient_id = ? ORDER BY txn_date DESC, id DESC LIMIT ?`
    )
    .all(patientId, limit);
}

// بدهی بیمار: جمع هزینه‌ها منهای جمع پرداخت‌ها — روی «همهٔ» تراکنش‌های بیمار،
// نه فقط ۱۰۰ ردیف اخیر (بالانس کل است؛ سقفِ ۱۰۰ فقط برای فهرست است).
// مقادیر به همان واحدِ ذخیره‌شده (ریال) — بدون هیچ تبدیلِ ارزی.
export function patientBalance(patientId) {
  return Number(
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN type = 'out' THEN amount ELSE 0 END), 0)
                - COALESCE(SUM(CASE WHEN type = 'in' THEN amount ELSE 0 END), 0) AS balance
         FROM transactions WHERE patient_id = ?`
      )
      .get(patientId).balance
  );
}

// --- serializers ------------------------------------------------------------------
// Subsets ONLY — the portal never echoes a staff/internal field back out.

export function serializePortalAppointment(row) {
  return {
    id: row.id,
    date: row.appt_date,
    dateDisplay: isoToJalaliDisplay(row.appt_date),
    time: row.appt_time,
    treatment: row.treatment,
    doctor: row.doctor,
    status: row.status,
  };
}

export function serializePortalResult(row) {
  return {
    id: row.id,
    requestTitle: row.request_title,
    category: row.request_category,
    valueText: row.value_text,
    valueNum: row.value_num ?? null,
    unit: row.unit || '',
    refLow: row.ref_low ?? null,
    refHigh: row.ref_high ?? null,
    isAbnormal: !!row.is_abnormal,
    reviewedAt: utcStamp(row.reviewed_at),
  };
}

export function serializePortalPrescription(row) {
  return {
    id: row.id,
    drugName: row.drug_name,
    dose: row.dose || '',
    frequency: row.frequency || '',
    durationDays: row.duration_days ?? null,
    status: row.status,
    statusDisplay: STATUS_LABELS[row.status] || row.status,
    startedAtDisplay: isoToJalaliDisplay(row.started_at),
  };
}

export function serializePortalVisit(row) {
  return {
    id: row.id,
    date: row.encounter_date,
    dateDisplay: isoToJalaliDisplay(row.encounter_date),
    chiefComplaint: row.chief_complaint,
    doctorName: row.doctor_name || null,
    status: row.status,
  };
}

export function serializeMessage(row) {
  return {
    id: row.id,
    sender: row.sender,
    body: row.body,
    createdAt: utcStamp(row.created_at),
    readByStaff: !!row.read_by_staff_at,
    readByPatient: !!row.read_by_patient_at,
  };
}

export function serializeConversation(row) {
  return {
    patientId: row.patient_id,
    patientName: row.patient_name,
    lastMessageBody: String(row.last_body || '').slice(0, 80),
    lastAt: utcStamp(row.last_at),
    unreadCount: row.unread_count || 0,
  };
}

export function serializeRequest(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name,
    patientCode: row.patient_code,
    preferredDate: row.preferred_date,
    preferredDateDisplay: isoToJalaliDisplay(row.preferred_date),
    preferredTime: row.preferred_time,
    note: row.note,
    status: row.status,
    createdAt: utcStamp(row.created_at),
    handledAt: row.handled_at ? utcStamp(row.handled_at) : null,
    appointment: row.appt_id
      ? {
          id: row.appt_id,
          date: row.appt_date,
          dateDisplay: isoToJalaliDisplay(row.appt_date),
          time: row.appt_time,
          doctor: row.appt_doctor,
        }
      : null,
  };
}

export function serializeVital(row, { withPatientName = false } = {}) {
  return {
    ...(withPatientName ? { patientName: row.patient_name } : {}),
    id: row.id,
    measuredAt: row.measured_at,
    measuredAtDisplay: isoToJalaliDisplay(row.measured_at),
    bpSys: row.bpSys ?? null,
    bpDia: row.bpDia ?? null,
    hr: row.hr ?? null,
    weight: row.weight ?? null,
    glucose: row.glucose ?? null,
    note: row.note || '',
  };
}

// «2.1 مگابایت» / «214 کیلوبایت» / «840 بایت» — Persian words with Latin
// digits, the app-wide product decision jalaali.js pins (toFaDigits is a
// deliberate passthrough). Simple fixed thresholds, no locale machinery.
const KB = 1024;
const MB = 1024 * 1024;
function sizeLabel(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 بایت';
  if (n >= MB) return `${(n / MB).toFixed(1)} مگابایت`;
  if (n >= KB) return `${Math.round(n / KB)} کیلوبایت`;
  return `${n} بایت`;
}

// Subset ONLY — no file_path ever leaves this module through the patient or
// staff list surfaces (the bytes stream through the content routes alone).
export function serializeUpload(row, { withPatientName = false } = {}) {
  return {
    ...(withPatientName ? { patientName: row.patient_name } : {}),
    id: row.id,
    name: row.name,
    note: row.note || '',
    mime: row.mime,
    size: row.size,
    sizeLabel: sizeLabel(row.size),
    createdAt: utcStamp(row.created_at),
  };
}

const TXN_TYPE_LABELS = { in: 'پرداخت', out: 'هزینه' };

export function serializePortalTransaction(row) {
  return {
    id: row.id,
    description: row.description,
    method: row.method,
    amount: row.amount,
    type: row.type,
    typeLabel: TXN_TYPE_LABELS[row.type] || row.type,
    date: row.txn_date,
    dateDisplay: isoToJalaliDisplay(row.txn_date),
  };
}

// --- the accept flow, as one atomic unit ---------------------------------------------
// Appointment INSERT + request UPDATE + auto patient_message: any failure rolls
// the whole sequence back, so a request can never be "accepted" without its
// appointment (or its notification message).
export function acceptRequestWithAppointment(requestId, { handledBy, patientId, dateIso, time, doctorName, doctorId, messageBody }) {
  return tx(() => {
    const appointmentId = insertAppointment({ patientId, dateIso, time, doctorName, doctorId });
    acceptRequest(requestId, handledBy, appointmentId);
    insertMessage({ patientId, sender: 'staff', staffUserId: handledBy, body: messageBody });
    return appointmentId;
  });
}

export function declineRequestWithMessage(requestId, { handledBy, patientId, messageBody }) {
  return tx(() => {
    declineRequest(requestId, handledBy);
    insertMessage({ patientId, sender: 'staff', staffUserId: handledBy, body: messageBody });
  });
}

// --- invoices (M16/E10.4): the patient-facing read -------------------------------------
// Only ISSUED invoices cross this line — a draft is the clinic's internal
// working document and a cancelled one is history, not a bill. The WHERE
// carries the patient id itself (ownership semantics, 404 for anyone else).

export function invoicesForPortalPatient(patientId) {
  const rows = db
    .prepare(
      `SELECT i.id, i.invoice_no, i.issue_date, i.due_date, i.total, i.note
       FROM invoices i
       WHERE i.patient_id = ? AND i.status = 'issued'
       ORDER BY i.id DESC LIMIT 100`
    )
    .all(patientId);
  const linesStmt = db.prepare(
    'SELECT description, qty, unit_price, line_total FROM invoice_lines WHERE invoice_id = ? ORDER BY id'
  );
  return rows.map((r) => ({
    id: r.id,
    invoiceNo: r.invoice_no,
    issueDate: r.issue_date,
    issueDateDisplay: isoToJalaliDisplay(r.issue_date),
    dueDate: r.due_date || '',
    dueDateDisplay: r.due_date ? isoToJalaliDisplay(r.due_date) : '',
    total: r.total,
    note: r.note || '',
    lines: linesStmt.all(r.id).map((l) => ({
      description: l.description,
      qty: l.qty,
      unitPrice: l.unit_price,
      lineTotal: l.line_total,
    })),
  }));
}

// For the patient-delete guard (routes/patients/deleteGuard.js). Two tiers:
// what the patient SENT that belongs to the care record (uploads, self-
// reported vitals) blocks the delete; the conversation thread and the
// appointment requests are communication, removed with the patient.
export function portalCountsFor(patientId) {
  const n = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE patient_id = ?`).get(patientId).n;
  return { uploads: n('patient_uploads'), vitals: n('patient_vitals'), messages: n('patient_messages'), requests: n('appointment_requests') };
}
