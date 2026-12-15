import db from '../../db/index.js';
import { encounterCountFor } from '../../modules/encounters/queries.js';
import { historyCountFor } from '../../modules/medical-history/queries.js';
import { followupCountFor } from '../../modules/lab-followup/queries.js';
import { prescriptionCountFor } from '../../modules/prescriptions/queries.js';
import { problemCountFor } from '../../modules/problems/queries.js';
import { referralCountFor } from '../../modules/referrals/queries.js';
import { admissionCountFor } from '../../modules/inpatient/queries.js';
import { liveInvoiceCountFor, cancelledInvoiceCountFor } from '../../modules/invoices/queries.js';
import { educationShareCountFor } from '../../modules/education/queries.js';
import { followupPlanCountFor } from '../../modules/followup-plans/queries.js';
import { portalCountsFor } from '../../modules/portal/queries.js';
import { watchlistCountFor } from '../../modules/workstation/queries.js';

// «گارد حذف بیمار» (M17) — ONE place that knows what a patient's deletion
// would destroy, so the DELETE route's refusal and the UI's confirmation can
// never disagree.
//
// Why it exists: only three chapters were counted (visits, structured
// history, follow-up work — the RESTRICTed tables). Every OTHER per-patient
// table cascades, so a patient with prescriptions, a problem list, referrals,
// an admission (and with it the append-only handover ledger), live invoices,
// portal uploads or simply an uploaded X-ray could be deleted with all of it
// gone in silence.
//
// Doctrine — two tiers:
//   * BLOCKED: a chapter of the medical record proper. A patient who has any
//     of it is never hard-deleted. The record is kept; correcting a mistaken
//     record happens inside the record, not by destroying the patient.
//   * REMOVED WITH THE PATIENT: scheduling and communication (appointments,
//     the watchlist row, voided invoices, the portal thread and its requests,
//     access codes). Not record — but said out loud before the delete, with
//     counts. Anything that cascades and is not named here is a bug in this
//     file; the test pins the list against the schema itself.
//   * KEPT, DETACHED: the money and stock ledgers and the append-only
//     audit/outbox ledgers — every ON DELETE SET NULL table. The books stay
//     balanced and no audit trail is lost; the rows just stop pointing at a
//     patient.
//
// Each module's count lives in that module's queries.js (Rule 1). The tables
// that still belong to this route package (the legacy lists, files, the
// dental tables) are counted here, where their SQL already lives.

// Table names below are literals written in this file, never input.
const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE patient_id = ?`);

export function clinicalChapterCounts(patientId) {
  const n = (table) => count(table).get(patientId).n;
  const portal = portalCountsFor(patientId);
  const legacyLists =
    n('patient_history') + n('patient_allergies') + n('patient_medications') + n('patient_conditions');
  // In the order the refusal names them: the clinical core first.
  const chapters = [
    ['visits', 'ویزیت بالینی', encounterCountFor(patientId)],
    ['history', 'شرح حال پزشکی', historyCountFor(patientId)],
    ['followup', 'درخواست/کار پیگیری', followupCountFor(patientId)],
    ['prescriptions', 'نسخه', prescriptionCountFor(patientId)],
    ['problems', 'مسئله در فهرست مسائل', problemCountFor(patientId)],
    ['referrals', 'ارجاع بیرونی', referralCountFor(patientId)],
    ['inpatient', 'بستری', admissionCountFor(patientId)],
    ['followup_plans', 'برنامهٔ پیگیری', followupPlanCountFor(patientId)],
    ['invoices', 'فاکتور رسمی (پیش‌نویس یا صادرشده)', liveInvoiceCountFor(patientId)],
    ['education', 'مطلب آموزشیِ اشتراک‌گذاشته‌شده', educationShareCountFor(patientId)],
    ['portal_uploads', 'فایل ارسالی بیمار از پرتال', portal.uploads],
    ['portal_vitals', 'علائم خوداظهاری بیمار', portal.vitals],
    ['legacy_lists', 'سوابق پزشکی (حساسیت، دارو، بیماری زمینه‌ای)', legacyLists],
    ['files', 'فایل پرونده (تصویر/مدرک)', n('patient_files')],
    ['dental_chart', 'نمودار دندان', n('tooth_records')],
    ['treatment_plans', 'طرح درمان', n('treatment_plans')],
    ['insurance_claims', 'مطالبهٔ بیمه', n('insurance_claims')],
  ];
  // Only what the patient actually has — an absent chapter is not mentioned.
  return chapters.filter(([, , rows]) => rows > 0).map(([key, label, rows]) => ({ key, label, count: rows }));
}

export function removalCounts(patientId) {
  const portal = portalCountsFor(patientId);
  return [
    ['appointments', 'نوبت', count('appointments').get(patientId).n],
    ['watchlist', 'ردیف فهرست توجه', watchlistCountFor(patientId)],
    ['invoices_cancelled', 'فاکتور لغوشده', cancelledInvoiceCountFor(patientId)],
    ['portal_messages', 'پیام پرتال', portal.messages],
    ['portal_requests', 'درخواست نوبت از پرتال', portal.requests],
    ['access_codes', 'کد دسترسی پرتال', count('patient_access_codes').get(patientId).n],
  ]
    .filter(([, , rows]) => rows > 0)
    .map(([key, label, rows]) => ({ key, label, count: rows }));
}

// The three append-only ledgers have no single owning module — they are
// written from several places and belong to the system, so they are counted
// here like the legacy lists above.
export function detachedCounts(patientId) {
  return [
    ['transactions', 'تراکنش مالی', count('transactions').get(patientId).n],
    ['inventory_movements', 'گردش انبار', count('inventory_movements').get(patientId).n],
    ['clinical_audit_events', 'رویداد حسابرسی بالینی', count('clinical_audit_events').get(patientId).n],
    ['assistant_log', 'سابقهٔ گفت‌وگو با دستیار', count('assistant_log').get(patientId).n],
    ['sms_outbox', 'پیام کوتاه', count('sms_outbox').get(patientId).n],
  ]
    .filter(([, , rows]) => rows > 0)
    .map(([key, label, rows]) => ({ key, label, count: rows }));
}

// The whole picture, for the UI's confirmation and for the 409 body.
export function deletionImpact(patientId) {
  const blocked = clinicalChapterCounts(patientId);
  return { blocked, removed: removalCounts(patientId), kept: detachedCounts(patientId) };
}

// «۳ ویزیت بالینی، ۲ نسخه» — one line the refusal and the dialog share.
export function chapterLine(chapters) {
  return chapters.map((c) => `${c.count.toLocaleString('en-US')} ${c.label}`).join('، ');
}
