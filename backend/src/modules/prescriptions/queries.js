import db from '../../db/index.js';
import { isoToJalaliDisplay, todayIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import { courseEnded, courseLastDayIso } from './course.js';
// The OTHER two recorders of allergies / medications / diagnoses. Rule 1
// (RULES.md): only their data-access (queries) layer and the pure schema
// module are imported — never a router.
import { historyRowFor } from '../medical-history/queries.js';
import { PM_ITEM_LABELS } from '../medical-history/schema.js';
import { listProblems } from '../problems/queries.js';

// Data-access layer for the prescriptions module (نسخه‌ها). Every SQL
// statement lives here with bound parameters — routes validate and orchestrate
// only (the established module contract of this repo, rule 3 of RULES.md).

// The Persian status labels — the ONLY status semantics the module adds. The
// allowed transitions are the clinician's judgement (PATCH /:id/status accepts
// completed/cancelled); nothing here derives or constrains a state machine.
export const STATUS_LABELS = {
  active: 'فعال',
  completed: 'تکمیل‌شده',
  cancelled: 'لغوشده',
};

// started_at is a clinic-local plain date ('YYYY-MM-DD', from todayIso at
// write time) — displayed Jalali as-is, never shifted; created_at/updated_at
// are UTC datetime('now') stamps rendered through the shared utcStamp util.
export function serializePrescription(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.patient_name ?? undefined,
    encounterId: row.encounter_id || null,
    drugName: row.drug_name,
    dose: row.dose || '',
    frequency: row.frequency || '',
    durationDays: row.duration_days ?? null,
    note: row.note || '',
    status: row.status,
    statusDisplay: STATUS_LABELS[row.status] || row.status,
    prescribedBy: row.prescribed_by || null,
    prescribedByName: prescriberNameById(row.prescribed_by),
    startedAt: row.started_at,
    startedAtDisplay: isoToJalaliDisplay(row.started_at),
    // M17: derived, never stored — the recorded course has run out by today.
    // The row keeps status='active' until a clinician closes it; this flag is
    // what lets the UI say «مدت مصرف تمام شده» and the engine leave the drug
    // out of the active set. Chronic rows (no duration) are never «ended».
    courseEnded: courseEnded(row, todayIso()),
    courseLastDay: courseLastDayIso(row),
    createdAt: utcStamp(row.created_at),
    updatedAt: utcStamp(row.updated_at),
  };
}

function prescriberNameById(id) {
  if (!id) return null;
  const r = db.prepare('SELECT name FROM users WHERE id = ?').get(id);
  return r ? r.name : null;
}

// Row WITH the patient's name (for the create/list responses).
export function prescriptionById(id) {
  return db
    .prepare('SELECT p.*, pt.name AS patient_name FROM prescriptions p JOIN patients pt ON pt.id = p.patient_id WHERE p.id = ?')
    .get(id);
}

// Raw row — the PATCH endpoint's scope anchor (the owning patient_id).
export function prescriptionRow(id) {
  return db.prepare('SELECT * FROM prescriptions WHERE id = ?').get(id);
}

export function patientRef(id) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(id);
}

// Newest first — the clinician's latest prescription is the top of the list.
export function listPrescriptions(patientId) {
  return db
    .prepare('SELECT p.*, pt.name AS patient_name FROM prescriptions p JOIN patients pt ON pt.id = p.patient_id WHERE p.patient_id = ? ORDER BY p.created_at DESC, p.id DESC')
    .all(patientId);
}

export function activePrescriptions(patientId) {
  return db
    .prepare("SELECT p.*, pt.name AS patient_name FROM prescriptions p JOIN patients pt ON pt.id = p.patient_id WHERE p.patient_id = ? AND p.status = 'active' ORDER BY p.created_at DESC, p.id DESC")
    .all(patientId);
}

// The patient's free-text clinical lists (001_init tables) — the values feed
// the interaction engine and the UI banner.
export function patientMedicationValues(patientId) {
  return db.prepare('SELECT value FROM patient_medications WHERE patient_id = ? ORDER BY id').all(patientId).map((r) => r.value);
}

export function patientAllergyValues(patientId) {
  return db.prepare('SELECT value FROM patient_allergies WHERE patient_id = ? ORDER BY id').all(patientId).map((r) => r.value);
}

export function patientConditionValues(patientId) {
  return db.prepare('SELECT value FROM patient_conditions WHERE patient_id = ? ORDER BY id').all(patientId).map((r) => r.value);
}

// Trimmed, non-empty, case-insensitively de-duplicated — the same allergy
// recorded in both places («پنی‌سیلین» twice) is one chart string.
function uniqueStrings(values) {
  const out = [];
  const seen = new Set();
  for (const raw of values) {
    const v = String(raw ?? '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

// The chart string the engine's pregnancy rules match (interactions.json
// conditionRules). Fed ONLY when the clinician recorded «باردار» in the
// structured history — an «unclear» or «باردار نیست» status never becomes a
// chart string (the app never infers a pregnancy).
export const PREGNANCY_CHART = 'بارداری';

// Problem-list statuses that still describe the patient today (037): a
// resolved/inactive problem is history, not a present condition.
export const PROBLEM_STATUSES_FOR_ENGINE = Object.freeze(['active', 'controlled']);

function parseHistoryDocument(raw) {
  try {
    const doc = JSON.parse(raw);
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  } catch {
    return null; // a corrupt document must never break prescribing — fall back to the legacy lists
  }
}

// The structured history (شرح حال پزشکی, migration 024) as the engine sees
// it. Before M17 this richer, newer form was invisible at prescribing time:
// the engine read ONLY the legacy free-text tables, so an allergy entered in
// the structured form raised no warning. This reader closes that gap.
export function structuredHistoryContext(patientId) {
  const out = { meds: [], allergies: [], conditions: [], pregnant: false };
  const row = historyRowFor(patientId);
  const doc = row ? parseHistoryDocument(row.data) : null;
  if (!doc) return out;

  for (const m of Array.isArray(doc.medications?.entries) ? doc.medications.entries : []) {
    if (typeof m?.name === 'string' && m.name.trim()) out.meds.push(m.name.trim());
  }

  // Only DRUG allergies: a food or latex entry is not a drug allergy, and a
  // «شیر / لبنیات» entry must never be fed to a drug-name matcher.
  for (const a of Array.isArray(doc.allergies?.entries) ? doc.allergies.entries : []) {
    if (a?.category !== 'drug') continue;
    if (typeof a.allergen === 'string' && a.allergen.trim()) out.allergies.push(a.allergen.trim());
  }

  // Past-medical items are machine keys; the bilingual label is what the rule
  // patterns match («ckd» alone would match nothing).
  for (const item of Array.isArray(doc.pastMedical?.items) ? doc.pastMedical.items : []) {
    if (PM_ITEM_LABELS[item]) out.conditions.push(PM_ITEM_LABELS[item]);
  }
  const otherDetail = String(doc.pastMedical?.otherDetail ?? '').trim();
  if (otherDetail) out.conditions.push(otherDetail);

  if (doc.womensHealth?.pregnancyStatus === 'pregnant') {
    out.pregnant = true;
    out.conditions.push(PREGNANCY_CHART);
  }
  return out;
}

// Active / controlled problems in the clinician's own words (فهرست مسائل,
// 037) — «فشار خون بالا» typed as a problem is as valid a condition as one
// from either history form.
export function activeProblemTitles(patientId) {
  const titles = [];
  for (const status of PROBLEM_STATUSES_FOR_ENGINE) {
    for (const p of listProblems({ patientId, status })) titles.push(p.title);
  }
  return titles;
}

// THE single assembly point of the patient's clinical picture for
// prescribing. Every warning computation goes through here — /check, the
// save echo and the list screen's standing warnings all see the same picture:
//
//   active      = active prescriptions whose recorded course has not run out
//               + the free-text current meds
//               + the structured history's medication entries
//   allergies   = legacy allergy rows + the structured history's DRUG allergies
//   conditions  = legacy condition rows + structured past-medical items
//               + active problem titles (+ «بارداری» when recorded pregnant)
//
// Finished courses are kept apart in `finishedRows` (the UI still lists
// them; the engine must not treat them as current medication).
export function clinicalContext(patientId, { today = todayIso() } = {}) {
  const rows = activePrescriptions(patientId);
  const ongoing = rows.filter((r) => !courseEnded(r, today));
  const finished = rows.filter((r) => courseEnded(r, today));

  const active = ongoing.map((r) => ({
    drugName: r.drug_name,
    ...(r.dose ? { dose: r.dose } : {}),
    ...(r.frequency ? { frequency: r.frequency } : {}),
  }));
  const structured = structuredHistoryContext(patientId);
  for (const value of [...patientMedicationValues(patientId), ...structured.meds]) {
    active.push({ drugName: value });
  }
  return {
    activeRows: ongoing,
    finishedRows: finished,
    active,
    allergies: uniqueStrings([...patientAllergyValues(patientId), ...structured.allergies]),
    conditions: uniqueStrings([
      ...patientConditionValues(patientId),
      ...structured.conditions,
      ...activeProblemTitles(patientId),
    ]),
    pregnant: structured.pregnant,
  };
}

// started_at is the clinic-local today (route passes todayIso()); the UTC
// audit stamps are SQLite's datetime('now') defaults.
export function insertPrescription(v, prescribedBy) {
  const info = db
    .prepare(
      `INSERT INTO prescriptions (patient_id, encounter_id, drug_name, dose, frequency, duration_days, note, status, prescribed_by, started_at)
       VALUES (@patientId, @encounterId, @drugName, @dose, @frequency, @durationDays, @note, @status, @prescribedBy, @startedAt)`
    )
    .run({
      patientId: v.patientId,
      encounterId: v.encounterId ?? null,
      drugName: v.drugName,
      dose: v.dose || '',
      frequency: v.frequency || '',
      durationDays: v.durationDays ?? null,
      note: v.note || '',
      status: 'active',
      prescribedBy,
      startedAt: v.startedAt,
    });
  return Number(info.lastInsertRowid);
}

// Used by the patient-delete route's fail-safe guard (routes/patients/
// deleteGuard.js): a prescription is a clinical chapter that must never be
// destroyed silently with the patient.
export function prescriptionCountFor(patientId) {
  return db.prepare('SELECT COUNT(*) AS n FROM prescriptions WHERE patient_id = ?').get(patientId).n;
}

// Only the status may move after creation (the PATCH /:id/status surface);
// updated_at follows every write.
export function updatePrescriptionStatus(id, status) {
  db.prepare("UPDATE prescriptions SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id);
}
