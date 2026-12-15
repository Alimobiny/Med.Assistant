// Patient summary serializer — the data-access + shaping layer behind the
// patients route's summary payloads.
//
// ARCHITECTURE RULE: route modules (routes/*.js) never import from other route
// modules. Cross-route consumers import data-access/shaping from a dedicated
// serializer file like this one — the routes-layer equivalent of a module's
// queries.js. The concrete case that created this file: the Excel export
// (reportExport.js) must compute patient balances EXACTLY like the patients
// list does, so it consumes the same builder here instead of reaching into
// routes/patients.js (the project's only former route→route import).
// patients.js itself imports its shaping from here too — one definition,
// three consumers (list endpoint, detail endpoint, Excel export).
import db from '../../db/index.js';
import { ageFromBirthIso, jalaliToIso, isoToJalaliDisplay, todayIso, currentJalaliYear, jalaliYearOfIso } from '../../utils/jalaali.js';

function initialsOf(name) {
  const parts = String(name).trim().split(/\s+/);
  return (parts[0]?.[0] || '') + (parts[1] ? '‌' + parts[1][0] : '');
}

// Insurance already committed for this patient in the current Persian year.
// Exported because patients.js also needs it (the treatment-plan insurance
// computation caps coverage by the remaining ceiling); one definition, both
// callers — a copy could drift and over-cover.
export function usedCeilingThisYear(patientId) {
  const cy = currentJalaliYear();
  const rows = db
    .prepare(`SELECT insurance_covered AS c, planned_date AS d FROM treatment_plans WHERE patient_id = ? AND status != 'cancelled'`)
    .all(patientId);
  return rows.filter((r) => r.d && jalaliYearOfIso(r.d) === cy).reduce((s, r) => s + r.c, 0);
}

// Shape a patient row + its pre-computed financial aggregates into the summary
// payload. Aggregates are passed in (not queried here) so the list endpoint can
// batch-load them for every patient at once instead of firing ~6 queries per row.
// Per-treatment responsibility is floored at zero (an over-covered plan owes
// nothing; it must not silently cancel real debt on the patient's other
// treatments). MAX(0, ...) here keeps the header balance consistent with the
// per-line patientOwed the treatment list shows.
const OWED_SUM = `COALESCE(SUM(MAX(0, cost - discount - insurance_covered)), 0)`;

function buildSummary(row, agg) {
  const insurer = row.insurer_id ? agg.insurer : null;
  const patientResponsibility = agg.owed;
  const todayStr = todayIso();
  const usedCeiling = insurer ? agg.usedCeiling : 0;
  // Per-patient ceiling override falls back to the insurer's default.
  const insurerDefaultCeiling = insurer?.annual_ceiling || 0;
  const ceilingCustom = row.insurance_ceiling !== null && row.insurance_ceiling !== undefined;
  const effectiveCeiling = ceilingCustom ? row.insurance_ceiling : insurerDefaultCeiling;

  return {
    id: row.id,
    code: row.code,
    name: row.name,
    initials: initialsOf(row.name),
    nationalId: row.national_id || '—',
    birthDate: row.birth_date ? isoToJalaliDisplay(row.birth_date) : '—',
    age: row.birth_date ? ageFromBirthIso(row.birth_date) : null,
    sex: row.sex,
    phone: row.phone || '—',
    address: row.address || '—',
    job: row.job || '—',
    insurance: insurer?.name || 'آزاد / بدون بیمه',
    insurerId: row.insurer_id,
    insurerType: insurer?.type || null,
    insuranceNumber: row.insurance_number || '—',
    insuranceExpiry: row.insurance_expiry ? isoToJalaliDisplay(row.insurance_expiry) : '—',
    insuranceExpired: row.insurance_expiry ? row.insurance_expiry < todayStr : false,
    annualCeiling: effectiveCeiling,
    ceilingUsed: usedCeiling,
    ceilingRemaining: effectiveCeiling > 0 ? Math.max(0, effectiveCeiling - usedCeiling) : null,
    ceilingCustom,
    insurerDefaultCeiling,
    coveragePercent: insurer?.coverage_percent ?? null,
    referrer: row.referrer || '—',
    note: row.note || '',
    location: row.location || '',
    totalPlan: agg.gross,
    totalDiscount: agg.discount,
    totalInsuranceCovered: agg.insuranceCovered,
    paid: agg.patientPaid - agg.refunded,
    insurancePaid: agg.insurancePaid,
    balance: patientResponsibility - (agg.patientPaid - agg.refunded),
    insuranceOutstanding: Math.max(0, agg.insuranceCovered - agg.insurancePaid),
  };
}

// Single-patient summary: query this row's aggregates directly. Used by the
// detail endpoint and the create/update responses (never in a loop).
export function patientSummary(row) {
  const plan = db
    .prepare(
      `SELECT COALESCE(SUM(cost), 0) AS gross, COALESCE(SUM(discount), 0) AS discount, COALESCE(SUM(insurance_covered), 0) AS insuranceCovered,
              ${OWED_SUM} AS owed
       FROM treatment_plans WHERE patient_id = ? AND status != 'cancelled'`
    )
    .get(row.id);
  const patientPaid = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE patient_id = ? AND type = 'in' AND method != 'بیمه'`)
    .get(row.id).total;
  const insurancePaid = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE patient_id = ? AND type = 'in' AND method = 'بیمه'`)
    .get(row.id).total;
  const refunded = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE patient_id = ? AND type = 'out'`)
    .get(row.id).total;
  const insurer = row.insurer_id ? db.prepare('SELECT name, type, annual_ceiling, coverage_percent FROM insurers WHERE id = ?').get(row.insurer_id) : null;

  return buildSummary(row, {
    gross: plan.gross,
    discount: plan.discount,
    insuranceCovered: plan.insuranceCovered,
    owed: plan.owed,
    patientPaid,
    insurancePaid,
    refunded,
    insurer,
    usedCeiling: insurer ? usedCeilingThisYear(row.id) : 0,
  });
}

// Batched list summaries: one query per source table across ALL patients (keyed
// into maps), then shaped in memory. Replaces the previous N+1 pattern where the
// list endpoint ran ~6 queries for each of N patients.
export function patientSummaries(rows) {
  if (rows.length === 0) return [];

  const planAgg = new Map();
  for (const r of db
    .prepare(
      `SELECT patient_id AS pid, COALESCE(SUM(cost), 0) AS gross, COALESCE(SUM(discount), 0) AS discount,
              COALESCE(SUM(insurance_covered), 0) AS insuranceCovered, ${OWED_SUM} AS owed
       FROM treatment_plans WHERE status != 'cancelled' GROUP BY patient_id`
    )
    .all())
    planAgg.set(r.pid, r);

  const txnAgg = new Map();
  for (const r of db
    .prepare(
      `SELECT patient_id AS pid,
              COALESCE(SUM(CASE WHEN type = 'in' AND method != 'بیمه' THEN amount END), 0) AS patientPaid,
              COALESCE(SUM(CASE WHEN type = 'in' AND method = 'بیمه' THEN amount END), 0) AS insurancePaid,
              COALESCE(SUM(CASE WHEN type = 'out' THEN amount END), 0) AS refunded
       FROM transactions GROUP BY patient_id`
    )
    .all())
    txnAgg.set(r.pid, r);

  const insurers = new Map();
  for (const r of db.prepare('SELECT id, name, type, annual_ceiling, coverage_percent FROM insurers').all()) insurers.set(r.id, r);

  // Insurance committed within the current Jalali year. The per-row helper filters
  // by jalaliYearOfIso(planned_date); here we translate that to the year's ISO
  // bounds [start, nextStart) once, which is the same set of dates but done in SQL.
  const cy = currentJalaliYear();
  const yearStart = jalaliToIso(`${cy}/01/01`);
  const yearEnd = jalaliToIso(`${cy + 1}/01/01`);
  const usedAgg = new Map();
  for (const r of db
    .prepare(
      `SELECT patient_id AS pid, COALESCE(SUM(insurance_covered), 0) AS used
       FROM treatment_plans
       WHERE status != 'cancelled' AND planned_date >= ? AND planned_date < ?
       GROUP BY patient_id`
    )
    .all(yearStart, yearEnd))
    usedAgg.set(r.pid, r.used);

  const zeroPlan = { gross: 0, discount: 0, insuranceCovered: 0, owed: 0 };
  const zeroTxn = { patientPaid: 0, insurancePaid: 0, refunded: 0 };
  return rows.map((row) => {
    const plan = planAgg.get(row.id) || zeroPlan;
    const txn = txnAgg.get(row.id) || zeroTxn;
    const insurer = row.insurer_id ? insurers.get(row.insurer_id) || null : null;
    return buildSummary(row, {
      gross: plan.gross,
      discount: plan.discount,
      insuranceCovered: plan.insuranceCovered,
      owed: plan.owed,
      patientPaid: txn.patientPaid,
      insurancePaid: txn.insurancePaid,
      refunded: txn.refunded,
      insurer,
      usedCeiling: insurer ? usedAgg.get(row.id) || 0 : 0,
    });
  });
}
