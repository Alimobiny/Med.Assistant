import { Router } from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import db, { tx } from '../../db/index.js';
import { requireModule } from '../../middleware/auth.js';
import { jalaliToIso, isValidJalaliDate, isoToJalaliDisplay } from '../../utils/jalaali.js';
import { validatePhone, validateNationalId } from '../../utils/validate.js';
import { logActivity } from '../../utils/activity.js';
import { can } from '../../permissions.js';
// M17 — the patient-delete guard counts EVERY clinical chapter in one place
// (see ./deleteGuard.js); the route only formats its answer.
import { clinicalChapterCounts, deletionImpact, chapterLine } from './deleteGuard.js';
import { inPatientScope } from '../../utils/patientScope.js';
import { patientSummary, patientSummaries } from './serialize.js';
import { patientFilesDir, filesFor } from './helpers.js';

const router = Router();

// Financial aggregates leave the server only for roles that may view finance
// (same rule as the dashboard). Non-financial patient data is untouched, so
// clinical roles (hygienist/assistant) keep their full workflow.
const FINANCE_FIELDS = ['totalPlan', 'totalDiscount', 'totalInsuranceCovered', 'paid', 'insurancePaid', 'balance', 'insuranceOutstanding'];
// S05 (Path A): clinical sub-objects of the DETAIL payload (the only input
// here that carries them). Demographics stay module-gated — the front-desk
// split the file header describes — while these follow the caller's patient
// read scope: out of scope they are emptied, never populated.
const CLINICAL_DETAIL_KEYS = ['conditions', 'allergies', 'medications', 'history', 'files', 'doctors'];
function stripFinance(summary, req) {
  if ('conditions' in summary && !inPatientScope(req.user.id, summary.id)) {
    for (const key of CLINICAL_DETAIL_KEYS) summary[key] = [];
  }
  if (can(req.user.role, 'finance', 'view')) return summary;
  for (const f of FINANCE_FIELDS) summary[f] = null;
  return summary;
}

function fullPatient(row) {
  const base = patientSummary(row);
  base.conditions = db.prepare('SELECT id, value FROM patient_conditions WHERE patient_id = ? ORDER BY id').all(row.id);
  base.allergies = db.prepare('SELECT id, value FROM patient_allergies WHERE patient_id = ? ORDER BY id').all(row.id);
  base.medications = db.prepare('SELECT id, value FROM patient_medications WHERE patient_id = ? ORDER BY id').all(row.id);
  base.history = db
    .prepare('SELECT id, title, event_date FROM patient_history WHERE patient_id = ? ORDER BY created_at DESC')
    .all(row.id)
    // Display format everywhere else is Jalali; raw ISO here leaked a Gregorian
    // date into the treatment-history list.
    .map((h) => ({ id: h.id, title: h.title, eventDate: h.event_date ? isoToJalaliDisplay(h.event_date) : '—' }));
  base.files = filesFor(row.id);
  // Doctors who have treated or examined this patient (derived from treatments +
  // appointments), most-active first.
  base.doctors = db
    .prepare(
      `SELECT s.id, s.name, s.role,
              (SELECT COUNT(*) FROM treatment_plans tp WHERE tp.patient_id = @pid AND tp.doctor_id = s.id AND tp.status != 'cancelled') AS treatments,
              (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = @pid AND a.doctor_id = s.id) AS appointments
       FROM staff s
       WHERE s.is_doctor = 1 AND (
         EXISTS (SELECT 1 FROM treatment_plans tp WHERE tp.patient_id = @pid AND tp.doctor_id = s.id AND tp.status != 'cancelled') OR
         EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = @pid AND a.doctor_id = s.id))
       ORDER BY treatments DESC, appointments DESC, s.name`
    )
    .all({ pid: row.id });
  return base;
}

router.get('/', requireModule('patients', 'view'), (req, res) => {
  const { q } = req.query;
  let rows;
  if (q && String(q).trim()) {
    const like = `%${String(q).trim()}%`;
    rows = db
      .prepare('SELECT * FROM patients WHERE name LIKE ? OR code LIKE ? OR phone LIKE ? OR national_id LIKE ? ORDER BY name')
      .all(like, like, like, like);
  } else {
    rows = db.prepare('SELECT * FROM patients ORDER BY name').all();
  }
  res.json(patientSummaries(rows).map((s) => stripFinance(s, req)));
});

router.get('/:id', requireModule('patients', 'view'), (req, res) => {
  const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  res.json(stripFinance(fullPatient(row), req));
});

function resolveInsurerId(insuranceName) {
  if (!insuranceName || insuranceName === 'آزاد / بدون بیمه') return null;
  const ins = db.prepare('SELECT id FROM insurers WHERE name = ?').get(insuranceName);
  return ins ? ins.id : null;
}

// Per-patient annual ceiling override: a number, or null to use the insurer default.
function parseCeiling(v) {
  if (v === undefined || v === null || v === '') return null;
  return Math.max(0, Number(v) || 0);
}

// Validate phone/nationalId when present and normalize the accepted values onto
// the body. Returns an error string, or null if valid.
function validateContact(b) {
  if (b.phone !== undefined) {
    const p = validatePhone(b.phone);
    if (!p.ok) return p.error;
    b.phone = p.value;
  }
  if (b.nationalId !== undefined) {
    const n = validateNationalId(b.nationalId);
    if (!n.ok) return n.error;
    b.nationalId = n.value;
  }
  return null;
}

// A non-empty Jalali date jalaliToIso cannot parse used to be stored as NULL
// silently — the doctor believed the date had been saved while the record
// quietly lost it. Reject the request naming the field («تاریخ تولد معتبر
// نیست.») instead. An EMPTY value stays allowed (the fields are optional, and
// jalaliToIso deliberately maps empty input to null for its other callers).
// Returns an error string or null.
function jalaliDateError(value, label) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  // isValidJalaliDate: jalaliToIso alone happily converts «1370/6/32» to a
  // ROLLED-OVER date; the round-trip check rejects days that don't exist.
  return jalaliToIso(value) && isValidJalaliDate(value) ? null : `${label} معتبر نیست.`;
}

// The shared check for the two Jalali date fields both create and update accept.
function validateJalaliDates(b) {
  return jalaliDateError(b.birthDate, 'تاریخ تولد') || jalaliDateError(b.insuranceExpiry, 'تاریخ انقضای بیمه');
}

router.post('/', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام بیمار الزامی است.' });
  const contactError = validateContact(b);
  if (contactError) return res.status(400).json({ error: contactError });
  const dateError = validateJalaliDates(b);
  if (dateError) return res.status(400).json({ error: dateError });

  const birthIso = b.birthDate ? jalaliToIso(b.birthDate) : null;
  const expiryIso = b.insuranceExpiry ? jalaliToIso(b.insuranceExpiry) : null;
  const insurerId = resolveInsurerId(b.insurance);

  // patients.code is UNIQUE (migration 034's index). M17: the code is derived
  // from the row's own id — patients.id is AUTOINCREMENT, so an id (and with
  // it a code) is never handed out twice. The old 1000 + MAX(id) + 1 reused a
  // deleted patient's code for the next person: two patients, one chart
  // number. The row is inserted with a throwaway code and numbered inside the
  // same transaction; the unique index turns any residual collision into a
  // caught error instead of a duplicated chart code.
  const info = tx(() => {
    const inserted = db
      .prepare(
        `INSERT INTO patients (code, name, national_id, birth_date, sex, phone, address, job, insurer_id, insurance_number, insurance_expiry, insurance_ceiling, referrer, note, location)
         VALUES (@code, @name, @nationalId, @birthDate, @sex, @phone, @address, @job, @insurerId, @insuranceNumber, @insuranceExpiry, @insuranceCeiling, @referrer, @note, @location)`
      )
      .run({
        // Exists for one statement: unique by construction, never shown.
        code: `TMP-${crypto.randomUUID()}`,
        name: b.name.trim(),
        nationalId: b.nationalId || null,
        birthDate: birthIso,
        sex: b.sex === 'مرد' ? 'مرد' : 'زن',
        phone: b.phone || null,
        address: b.address || null,
        job: b.job || null,
        insurerId,
        insuranceNumber: b.insuranceNumber || null,
        insuranceExpiry: expiryIso,
        insuranceCeiling: insurerId ? parseCeiling(b.insuranceCeiling) : null,
        referrer: b.referrer || null,
        note: b.note || null,
        location: b.location !== undefined && b.location !== null ? String(b.location).slice(0, 100) : '',
      });
    const id = Number(inserted.lastInsertRowid);
    db.prepare('UPDATE patients SET code = ? WHERE id = ?').run(String(1000 + id), id);
    return inserted;
  });

  logActivity(req, `پرونده «${b.name.trim()}» را ایجاد کرد`, 'person_add');
  const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(stripFinance(fullPatient(row), req));
});

router.put('/:id', requireModule('patients', 'edit'), (req, res) => {
  const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: 'نام بیمار الزامی است.' });
  const contactError = validateContact(b);
  if (contactError) return res.status(400).json({ error: contactError });
  const dateError = validateJalaliDates(b);
  if (dateError) return res.status(400).json({ error: dateError });
  const birthIso = b.birthDate ? jalaliToIso(b.birthDate) : row.birth_date;
  const expiryIso = b.insuranceExpiry !== undefined ? (b.insuranceExpiry ? jalaliToIso(b.insuranceExpiry) : null) : row.insurance_expiry;
  const nextInsurerId = b.insurance !== undefined ? resolveInsurerId(b.insurance) : row.insurer_id;
  // No insurer → clear any override; else take the new value or keep the existing one.
  const nextCeiling = !nextInsurerId
    ? null
    : b.insuranceCeiling !== undefined
      ? parseCeiling(b.insuranceCeiling)
      : row.insurance_ceiling;

  db.prepare(
    `UPDATE patients SET name=@name, national_id=@nationalId, birth_date=@birthDate, sex=@sex, phone=@phone,
       address=@address, job=@job, insurer_id=@insurerId, insurance_number=@insuranceNumber, insurance_expiry=@insuranceExpiry,
       insurance_ceiling=@insuranceCeiling, referrer=@referrer, note=@note, location=@location, updated_at=datetime('now')
     WHERE id=@id`
  ).run({
    id: row.id,
    name: b.name.trim(),
    nationalId: b.nationalId || null,
    birthDate: birthIso,
    sex: b.sex === 'مرد' ? 'مرد' : 'زن',
    phone: b.phone || null,
    address: b.address || null,
    job: b.job || null,
    insurerId: nextInsurerId,
    insuranceNumber: b.insuranceNumber !== undefined ? b.insuranceNumber || null : row.insurance_number,
    insuranceExpiry: expiryIso,
    insuranceCeiling: nextCeiling,
    referrer: b.referrer || null,
    note: b.note || '',
    location: b.location !== undefined && b.location !== null ? String(b.location).slice(0, 100) : row.location || '',
  });

  logActivity(req, `پرونده «${b.name.trim()}» را ویرایش کرد`, 'edit');
  const updated = db.prepare('SELECT * FROM patients WHERE id = ?').get(row.id);
  res.json(stripFinance(fullPatient(updated), req));
});

// What deleting this patient would do — for the confirmation dialog, so the
// admin sees the real picture (with counts) instead of a generic sentence.
// Guarded exactly like the DELETE it precedes.
router.get('/:id/deletion-impact', requireModule('patients', 'full'), (req, res) => {
  const row = db.prepare('SELECT id FROM patients WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  res.json(deletionImpact(row.id));
});

router.delete('/:id', requireModule('patients', 'full'), (req, res) => {
  const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  // M17: every clinical chapter counts, not only the three RESTRICTed tables
  // (see ./deleteGuard.js). The refusal names what the patient has, with
  // counts, and carries the list for the UI.
  const blocked = clinicalChapterCounts(row.id);
  if (blocked.length > 0) {
    return res.status(409).json({
      error: `این پرونده قابل حذف نیست: ${chapterLine(blocked)} ثبت‌شده دارد. سابقهٔ بالینی بدون بررسی از بین نمی‌رود.`,
      chapters: blocked,
    });
  }
  // Collect upload paths BEFORE the cascade wipes patient_files, then unlink
  // after the DB commit — otherwise the X-rays/PDFs stay on disk forever, still
  // served to any authenticated user and re-packed into every backup.
  const filePaths = db
    .prepare('SELECT file_path FROM patient_files WHERE patient_id = ? AND file_path IS NOT NULL')
    .all(row.id)
    .map((f) => f.file_path);
  db.prepare('DELETE FROM patients WHERE id = ?').run(row.id);
  for (const p of filePaths) {
    // Best-effort: a missing file must not fail the (already committed) delete.
    try {
      fs.rmSync(path.join(patientFilesDir, path.basename(p)), { force: true });
    } catch {
      /* ignore */
    }
  }
  logActivity(req, `پرونده «${row.name}» را حذف کرد`, 'delete');
  res.json({ ok: true });
});

export default router;
