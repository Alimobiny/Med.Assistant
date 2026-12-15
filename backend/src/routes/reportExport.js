import { Router } from 'express';
import db from '../db/index.js';
import { requireModule } from '../middleware/auth.js';
import { can } from '../permissions.js';
import { isoToJalaliDisplay, todayIso } from '../utils/jalaali.js';
import { utcStamp } from '../utils/stamps.js';
import { buildXlsx } from '../utils/xlsx.js';
import { logActivity } from '../utils/activity.js';
// S05 (Path A): treatment rows are clinical per-patient content — the export
// follows the caller's patient read scope, which no role bypasses.
import { scopePatientIds } from '../utils/patientScope.js';
// ARCHITECTURE RULE: routes never import from other routes. The patients sheet
// reuses the patients route's summary builder through its dedicated serializer
// file — the routes-layer equivalent of a module's queries.js — so exported
// balances are computed exactly like the on-screen ones, never by a parallel
// formula that can drift.
import { patientSummaries } from './patients/serialize.js';

const router = Router();

// Excel export of the clinic's data. Entry to the feature needs reports:view,
// but every individual section is additionally gated on its own module — an
// accountant exporting "everything" gets the finance sheets, not the patient
// medical file. Sections the caller can't see are dropped, never errored on, so
// the checkbox list and the produced workbook always agree.

const TREATMENT_STATUS = { proposed: 'پیشنهادی', in_progress: 'شروع شده', done: 'تکمیل شده', cancelled: 'لغو شده' };
const APPT_STATUS = { scheduled: 'در انتظار', done: 'انجام شد', cancelled: 'لغو شده', no_show: 'عدم حضور' };
const CLAIM_STATUS = { pending: 'در انتظار ثبت', submitted: 'ارسال‌شده', approved: 'تأییدشده', rejected: 'ردشده', paid: 'پرداخت‌شده' };
const STAFF_STATUS = { active: 'شاغل', on_leave: 'در مرخصی', inactive: 'غیرفعال' };
const INSURER_TYPE = { basic: 'پایه', supplementary: 'تکمیلی' };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const jDate = (iso) => (iso ? isoToJalaliDisplay(iso) : '—');
const yesNo = (v) => (v ? 'بله' : 'خیر');
const activeLabel = (v) => (v ? 'فعال' : 'غیرفعال');

// created_at is stored as 'YYYY-MM-DD HH:MM:SS'; its date half is what we filter on.
const stampDate = (s) => (s ? String(s).slice(0, 10) : null);

// Build the WHERE fragment + params for an optional [from, to] range on `col`.
// Returns an empty clause when no range was given, so every section works unfiltered.
function rangeClause(col, range) {
  const parts = [];
  const params = [];
  if (range.from) {
    parts.push(`${col} >= ?`);
    params.push(range.from);
  }
  if (range.to) {
    parts.push(`${col} <= ?`);
    params.push(range.to);
  }
  return { sql: parts.length ? parts.join(' AND ') : '', params };
}

function where(clause) {
  return clause.sql ? `WHERE ${clause.sql}` : '';
}
function and(clause) {
  return clause.sql ? `AND ${clause.sql}` : '';
}

// --- section builders --------------------------------------------------------

function buildSummary(range) {
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const r = rangeClause('txn_date', range);
  const money = one(
    `SELECT COALESCE(SUM(CASE WHEN type='in' THEN amount END), 0) AS income,
            COALESCE(SUM(CASE WHEN type='out' THEN amount END), 0) AS outgo
     FROM transactions ${where(r)}`,
    ...r.params
  );
  const appt = rangeClause('appt_date', range);
  const plans = rangeClause('planned_date', range);

  const rows = [
    { metric: 'تعداد کل بیماران', value: one('SELECT COUNT(*) AS n FROM patients').n },
    { metric: 'تعداد نوبت‌ها', value: one(`SELECT COUNT(*) AS n FROM appointments ${where(appt)}`, ...appt.params).n },
    { metric: 'تعداد طرح‌های درمان', value: one(`SELECT COUNT(*) AS n FROM treatment_plans ${where(plans)}`, ...plans.params).n },
    { metric: 'مجموع دریافتی (تومان)', value: money.income, money: true },
    { metric: 'مجموع پرداختی/عودت (تومان)', value: money.outgo, money: true },
    { metric: 'خالص درآمد (تومان)', value: money.income - money.outgo, money: true },
    { metric: 'تعداد خدمات فعال', value: one('SELECT COUNT(*) AS n FROM services WHERE active = 1').n },
    { metric: 'تعداد بیمه‌گرهای فعال', value: one('SELECT COUNT(*) AS n FROM insurers WHERE active = 1').n },
    { metric: 'تعداد اقلام انبار', value: one('SELECT COUNT(*) AS n FROM inventory_items').n },
    { metric: 'ارزش کل موجودی انبار (تومان)', value: one('SELECT COALESCE(SUM(qty * price), 0) AS v FROM inventory_items').v, money: true },
    { metric: 'اقلام رو به اتمام', value: one('SELECT COUNT(*) AS n FROM inventory_items WHERE qty <= low_at').n },
    { metric: 'تعداد پرسنل شاغل', value: one(`SELECT COUNT(*) AS n FROM staff WHERE status = 'active'`).n },
    { metric: 'تعداد کاربران فعال', value: one(`SELECT COUNT(*) AS n FROM users WHERE status = 'active'`).n },
  ];

  return {
    columns: [
      { header: 'شاخص', key: 'metric', width: 34 },
      { header: 'مقدار', key: 'value', width: 20, type: 'number' },
    ],
    rows,
  };
}

function buildPatients(range) {
  const r = rangeClause(`substr(created_at, 1, 10)`, range);
  const rows = db.prepare(`SELECT * FROM patients ${where(r)} ORDER BY id`).all(...r.params);
  return {
    columns: [
      { header: 'کد بیمار', key: 'code', width: 10 },
      { header: 'نام و نام خانوادگی', key: 'name', width: 24 },
      { header: 'کد ملی', key: 'nationalId', width: 14 },
      { header: 'تاریخ تولد', key: 'birthDate', width: 12 },
      { header: 'سن', key: 'age', width: 7, type: 'number' },
      { header: 'جنسیت', key: 'sex', width: 9 },
      { header: 'تلفن', key: 'phone', width: 14 },
      { header: 'شغل', key: 'job', width: 14 },
      { header: 'آدرس', key: 'address', width: 30 },
      { header: 'بیمه', key: 'insurance', width: 18 },
      { header: 'شماره بیمه', key: 'insuranceNumber', width: 14 },
      { header: 'اعتبار بیمه', key: 'insuranceExpiry', width: 12 },
      { header: 'سقف سالانه بیمه', key: 'annualCeiling', width: 15, type: 'number' },
      { header: 'سقف مصرف‌شده', key: 'ceilingUsed', width: 14, type: 'number' },
      { header: 'معرف', key: 'referrer', width: 14 },
      { header: 'جمع درمان', key: 'totalPlan', width: 14, type: 'number' },
      { header: 'تخفیف', key: 'totalDiscount', width: 12, type: 'number' },
      { header: 'سهم بیمه', key: 'totalInsuranceCovered', width: 14, type: 'number' },
      { header: 'پرداخت‌شده', key: 'paid', width: 14, type: 'number' },
      { header: 'مانده بدهی', key: 'balance', width: 14, type: 'number' },
      { header: 'تاریخ ثبت', key: 'createdAt', width: 12 },
      { header: 'یادداشت', key: 'note', width: 30 },
    ],
    // Reuse the app's own summary builder so the exported balances are computed
    // exactly like the ones on screen, not by a parallel formula that can drift.
    rows: patientSummaries(rows).map((p, i) => ({ ...p, createdAt: jDate(stampDate(rows[i].created_at)) })),
  };
}

function buildAppointments(range) {
  const r = rangeClause('a.appt_date', range);
  const rows = db
    .prepare(
      `SELECT a.appt_date, a.appt_time, a.treatment, a.status, a.doctor,
              p.name AS patient_name, p.code AS patient_code, p.phone AS patient_phone,
              s.name AS doctor_staff
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN staff s ON s.id = a.doctor_id
       ${where(r)}
       ORDER BY a.appt_date, a.appt_time`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'تاریخ', key: 'date', width: 12 },
      { header: 'ساعت', key: 'time', width: 9 },
      { header: 'کد بیمار', key: 'code', width: 10 },
      { header: 'بیمار', key: 'patient', width: 24 },
      { header: 'تلفن', key: 'phone', width: 14 },
      { header: 'درمان', key: 'treatment', width: 22 },
      { header: 'پزشک', key: 'doctor', width: 20 },
      { header: 'وضعیت', key: 'status', width: 12 },
    ],
    rows: rows.map((a) => ({
      date: jDate(a.appt_date),
      time: a.appt_time || '—',
      code: a.patient_code || '—',
      patient: a.patient_name || '—',
      phone: a.patient_phone || '—',
      treatment: a.treatment || '—',
      doctor: a.doctor_staff || a.doctor || '—',
      status: APPT_STATUS[a.status] || a.status,
    })),
  };
}

function buildTreatments(range) {
  const r = rangeClause('tp.planned_date', range);
  const rows = db
    .prepare(
      `SELECT tp.*, p.name AS patient_name, p.code AS patient_code,
              sv.name AS service_name, st.name AS doctor_name
       FROM treatment_plans tp
       LEFT JOIN patients p ON p.id = tp.patient_id
       LEFT JOIN services sv ON sv.id = tp.service_id
       LEFT JOIN staff st ON st.id = tp.doctor_id
       ${where(r)}
       ORDER BY tp.planned_date, tp.id`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'کد بیمار', key: 'code', width: 10 },
      { header: 'بیمار', key: 'patient', width: 24 },
      { header: 'دندان', key: 'tooth', width: 9 },
      { header: 'درمان', key: 'treatment', width: 24 },
      { header: 'خدمت مرتبط', key: 'service', width: 20 },
      { header: 'پزشک', key: 'doctor', width: 20 },
      { header: 'هزینه', key: 'cost', width: 14, type: 'number' },
      { header: 'تخفیف', key: 'discount', width: 12, type: 'number' },
      { header: 'سهم بیمه', key: 'insurance', width: 14, type: 'number' },
      { header: 'قابل پرداخت بیمار', key: 'payable', width: 16, type: 'number' },
      { header: 'وضعیت', key: 'status', width: 12 },
      { header: 'تاریخ برنامه', key: 'planned', width: 12 },
      { header: 'تاریخ انجام', key: 'done', width: 12 },
    ],
    rows: rows.map((t) => ({
      // S05 (Path A): carrying the owning patient id lets the export route
      // drop out-of-scope treatment rows (clinical content) below; the extra
      // key never reaches the workbook — sheets are built from `columns`.
      pid: t.patient_id,
      code: t.patient_code || '—',
      patient: t.patient_name || '—',
      tooth: t.tooth || '—',
      treatment: t.treatment || '—',
      service: t.service_name || '—',
      doctor: t.doctor_name || '—',
      cost: t.cost,
      discount: t.discount,
      insurance: t.insurance_covered,
      payable: t.cost - t.discount - t.insurance_covered,
      status: TREATMENT_STATUS[t.status] || t.status,
      planned: jDate(t.planned_date),
      done: jDate(t.done_date),
    })),
  };
}

function buildTransactions(range) {
  const r = rangeClause('t.txn_date', range);
  const rows = db
    .prepare(
      `SELECT t.*, p.name AS patient_name, p.code AS patient_code, tp.treatment AS treatment_name,
              COALESCE(st.name, sp.name) AS doctor_name
       FROM transactions t
       LEFT JOIN patients p ON p.id = t.patient_id
       LEFT JOIN treatment_plans tp ON tp.id = t.treatment_plan_id
       LEFT JOIN staff st ON st.id = t.doctor_id
       LEFT JOIN staff sp ON sp.id = tp.doctor_id
       ${where(r)}
       ORDER BY t.txn_date, t.id`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'تاریخ', key: 'date', width: 12 },
      { header: 'کد بیمار', key: 'code', width: 10 },
      { header: 'بیمار', key: 'patient', width: 24 },
      { header: 'شرح', key: 'description', width: 30 },
      { header: 'درمان مرتبط', key: 'treatment', width: 22 },
      { header: 'پزشک', key: 'doctor', width: 20 },
      { header: 'روش پرداخت', key: 'method', width: 14 },
      { header: 'نوع', key: 'type', width: 12 },
      { header: 'دریافت', key: 'income', width: 14, type: 'number' },
      { header: 'پرداخت/عودت', key: 'outgo', width: 14, type: 'number' },
    ],
    rows: rows.map((t) => ({
      date: jDate(t.txn_date),
      code: t.patient_code || '—',
      patient: t.patient_name || '—',
      description: t.description || '—',
      treatment: t.treatment_name || '—',
      doctor: t.doctor_name || '—',
      method: t.method || '—',
      type: t.type === 'in' ? 'دریافت' : 'پرداخت/عودت',
      // Split into two columns so the sheet totals with a plain SUM per column.
      income: t.type === 'in' ? t.amount : null,
      outgo: t.type === 'out' ? t.amount : null,
    })),
  };
}

function buildClaims(range) {
  const r = rangeClause('c.submitted_date', range);
  const rows = db
    .prepare(
      `SELECT c.*, i.name AS insurer_name, p.name AS patient_name, p.code AS patient_code,
              tp.treatment AS treatment_name
       FROM insurance_claims c
       LEFT JOIN insurers i ON i.id = c.insurer_id
       LEFT JOIN patients p ON p.id = c.patient_id
       LEFT JOIN treatment_plans tp ON tp.id = c.treatment_plan_id
       ${where(r)}
       ORDER BY c.submitted_date, c.id`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'بیمه‌گر', key: 'insurer', width: 20 },
      { header: 'کد بیمار', key: 'code', width: 10 },
      { header: 'بیمار', key: 'patient', width: 24 },
      { header: 'درمان', key: 'treatment', width: 24 },
      { header: 'مبلغ', key: 'amount', width: 14, type: 'number' },
      { header: 'وضعیت', key: 'status', width: 14 },
      { header: 'تاریخ ارسال', key: 'submitted', width: 12 },
      { header: 'تاریخ تعیین تکلیف', key: 'resolved', width: 14 },
      { header: 'توضیح', key: 'note', width: 28 },
    ],
    rows: rows.map((c) => ({
      insurer: c.insurer_name || '—',
      code: c.patient_code || '—',
      patient: c.patient_name || '—',
      treatment: c.treatment_name || '—',
      amount: c.amount,
      status: CLAIM_STATUS[c.status] || c.status,
      submitted: jDate(c.submitted_date),
      resolved: jDate(c.resolved_date),
      note: c.note || '—',
    })),
  };
}

function buildInsurers() {
  const rows = db
    .prepare(
      `SELECT i.*,
              (SELECT COUNT(*) FROM patients WHERE insurer_id = i.id) AS patient_count,
              (SELECT COUNT(*) FROM insurance_claims WHERE insurer_id = i.id) AS claim_count,
              (SELECT COALESCE(SUM(amount), 0) FROM insurance_claims WHERE insurer_id = i.id) AS claim_total,
              (SELECT COALESCE(SUM(amount), 0) FROM insurance_claims WHERE insurer_id = i.id AND status = 'paid') AS claim_paid
       FROM insurers i ORDER BY i.name`
    )
    .all();
  return {
    columns: [
      { header: 'نام بیمه‌گر', key: 'name', width: 22 },
      { header: 'نوع', key: 'type', width: 10 },
      { header: 'درصد پوشش', key: 'coverage', width: 12, type: 'number' },
      { header: 'سقف سالانه', key: 'ceiling', width: 15, type: 'number' },
      { header: 'تلفن', key: 'phone', width: 14 },
      { header: 'شماره قرارداد', key: 'contract', width: 14 },
      { header: 'تعداد بیماران', key: 'patients', width: 13, type: 'number' },
      { header: 'تعداد پرونده', key: 'claims', width: 13, type: 'number' },
      { header: 'مبلغ کل پرونده‌ها', key: 'total', width: 16, type: 'number' },
      { header: 'پرداخت‌شده', key: 'paid', width: 14, type: 'number' },
      { header: 'وضعیت', key: 'status', width: 10 },
      { header: 'توضیح', key: 'note', width: 26 },
    ],
    rows: rows.map((i) => ({
      name: i.name,
      type: INSURER_TYPE[i.type] || i.type,
      coverage: i.coverage_percent,
      // 0 means "no ceiling" in the data model; spell that out rather than
      // exporting a bare 0 that reads as "zero coverage".
      ceiling: i.annual_ceiling > 0 ? i.annual_ceiling : 'بدون سقف',
      phone: i.phone || '—',
      contract: i.contract_no || '—',
      patients: i.patient_count,
      claims: i.claim_count,
      total: i.claim_total,
      paid: i.claim_paid,
      status: activeLabel(i.active),
      note: i.note || '—',
    })),
  };
}

function buildServices() {
  const rows = db.prepare('SELECT * FROM services ORDER BY category, name').all();
  const insurers = db.prepare('SELECT id, name FROM insurers ORDER BY name').all();
  const shares = new Map();
  for (const s of db.prepare('SELECT service_id, insurer_id, amount FROM service_shares').all()) {
    if (!shares.has(s.service_id)) shares.set(s.service_id, new Map());
    shares.get(s.service_id).set(s.insurer_id, s.amount);
  }
  return {
    columns: [
      { header: 'نام خدمت', key: 'name', width: 26 },
      { header: 'دسته', key: 'category', width: 16 },
      { header: 'تعرفه (تومان)', key: 'price', width: 15, type: 'number' },
      { header: 'وضعیت', key: 'status', width: 10 },
      // One column per insurer showing the patient's out-of-pocket share.
      ...insurers.map((i) => ({ header: `سهم بیمار — ${i.name}`, key: `ins_${i.id}`, width: 18, type: 'number' })),
    ],
    rows: rows.map((s) => {
      const row = {
        name: s.name,
        category: s.category,
        price: s.price,
        status: activeLabel(s.active),
      };
      const map = shares.get(s.id);
      for (const i of insurers) row[`ins_${i.id}`] = map?.get(i.id) ?? s.price;
      return row;
    }),
  };
}

function buildInventory() {
  const today = todayIso();
  const soon = new Date();
  soon.setDate(soon.getDate() + 60);
  const soonIso = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
  const rows = db.prepare('SELECT * FROM inventory_items ORDER BY category, name').all();
  return {
    columns: [
      { header: 'نام کالا', key: 'name', width: 24 },
      { header: 'دسته', key: 'category', width: 16 },
      { header: 'برند', key: 'brand', width: 14 },
      { header: 'شماره لات', key: 'lot', width: 12 },
      { header: 'تاریخ انقضا', key: 'expiry', width: 12 },
      { header: 'موجودی', key: 'qty', width: 10, type: 'number' },
      { header: 'واحد', key: 'unit', width: 9 },
      { header: 'حد هشدار', key: 'lowAt', width: 11, type: 'number' },
      { header: 'قیمت واحد', key: 'price', width: 14, type: 'number' },
      { header: 'ارزش کل', key: 'value', width: 14, type: 'number' },
      { header: 'تأمین‌کننده', key: 'supplier', width: 18 },
      { header: 'وضعیت', key: 'status', width: 14 },
    ],
    rows: rows.map((it) => {
      let status = 'عادی';
      if (it.expiry_date && it.expiry_date < today) status = 'منقضی';
      else if (it.expiry_date && it.expiry_date <= soonIso) status = 'نزدیک انقضا';
      else if (it.qty <= it.low_at) status = 'رو به اتمام';
      return {
        name: it.name,
        category: it.category,
        brand: it.brand || '—',
        lot: it.lot || '—',
        expiry: jDate(it.expiry_date),
        qty: it.qty,
        unit: it.unit,
        lowAt: it.low_at,
        price: it.price,
        value: it.qty * it.price,
        supplier: it.supplier || '—',
        status,
      };
    }),
  };
}

function buildMovements(range) {
  const r = rangeClause(`substr(m.created_at, 1, 10)`, range);
  const rows = db
    .prepare(
      `SELECT m.*, it.name AS item_name, it.unit, p.name AS patient_name
       FROM inventory_movements m
       LEFT JOIN inventory_items it ON it.id = m.item_id
       LEFT JOIN patients p ON p.id = m.patient_id
       ${where(r)}
       ORDER BY m.created_at DESC, m.id DESC`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'تاریخ', key: 'date', width: 12 },
      { header: 'کالا', key: 'item', width: 24 },
      { header: 'نوع', key: 'type', width: 10 },
      { header: 'تعداد', key: 'qty', width: 10, type: 'number' },
      { header: 'واحد', key: 'unit', width: 9 },
      { header: 'دلیل', key: 'reason', width: 26 },
      { header: 'بیمار', key: 'patient', width: 22 },
    ],
    rows: rows.map((m) => ({
      date: jDate(stampDate(m.created_at)),
      item: m.item_name || '—',
      type: m.type === 'in' ? 'ورود' : 'خروج',
      qty: m.qty,
      unit: m.unit || '—',
      reason: m.reason || '—',
      patient: m.patient_name || '—',
    })),
  };
}

function buildStaff() {
  const rows = db
    .prepare(
      `SELECT s.*, u.username, u.status AS user_status
       FROM staff s LEFT JOIN users u ON u.id = s.user_id
       ORDER BY s.name`
    )
    .all();
  return {
    columns: [
      { header: 'نام و نام خانوادگی', key: 'name', width: 24 },
      { header: 'سمت', key: 'role', width: 18 },
      { header: 'تخصص', key: 'specialty', width: 18 },
      { header: 'پزشک', key: 'isDoctor', width: 9 },
      { header: 'کد ملی', key: 'nationalId', width: 14 },
      { header: 'تلفن', key: 'phone', width: 14 },
      { header: 'نوع همکاری', key: 'employment', width: 13 },
      { header: 'تاریخ استخدام', key: 'hireDate', width: 13 },
      { header: 'ساعت کاری', key: 'hours', width: 16 },
      { header: 'حقوق (تومان)', key: 'salary', width: 15, type: 'number' },
      { header: 'مرخصی (روز)', key: 'leave', width: 12, type: 'number' },
      { header: 'عملکرد (٪)', key: 'performance', width: 11, type: 'number' },
      { header: 'وضعیت', key: 'status', width: 11 },
      { header: 'نام کاربری', key: 'username', width: 16 },
    ],
    rows: rows.map((s) => ({
      name: s.name,
      role: s.role || '—',
      specialty: s.specialty || '—',
      isDoctor: yesNo(s.is_doctor),
      nationalId: s.national_id || '—',
      phone: s.phone || '—',
      employment: s.employment_type || '—',
      hireDate: jDate(s.hire_date),
      hours: s.hours || '—',
      salary: s.salary,
      leave: s.leave_days,
      performance: s.performance,
      status: STAFF_STATUS[s.status] || s.status,
      username: s.username || 'بدون حساب',
    })),
  };
}

function buildUsers() {
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.username, u.role, u.level_label, u.status, u.created_at, r.label AS role_label
       FROM users u LEFT JOIN roles r ON r.key = u.role
       ORDER BY u.id`
    )
    .all();
  return {
    columns: [
      { header: 'نام', key: 'name', width: 24 },
      { header: 'نام کاربری', key: 'username', width: 18 },
      { header: 'نقش', key: 'role', width: 16 },
      { header: 'عنوان سطح', key: 'level', width: 16 },
      { header: 'وضعیت', key: 'status', width: 11 },
      { header: 'تاریخ ایجاد', key: 'createdAt', width: 12 },
    ],
    // Deliberately no password material: temp_password stays out of a file that
    // gets emailed around, even though users:view can see it in the app.
    rows: rows.map((u) => ({
      name: u.name,
      username: u.username,
      role: u.role_label || u.role,
      level: u.level_label || '—',
      status: u.status === 'active' ? 'فعال' : 'غیرفعال',
      createdAt: jDate(stampDate(u.created_at)),
    })),
  };
}

function buildDoctorPerformance(range) {
  const r = rangeClause('tp.planned_date', range);
  const rows = db
    .prepare(
      `SELECT s.id, s.name, s.specialty,
              COUNT(tp.id) AS plan_count,
              COALESCE(SUM(tp.cost - tp.discount), 0) AS revenue,
              COALESCE(SUM(CASE WHEN tp.status = 'done' THEN 1 END), 0) AS done_count
       FROM staff s
       LEFT JOIN treatment_plans tp ON tp.doctor_id = s.id AND tp.status != 'cancelled' ${and(r)}
       WHERE s.is_doctor = 1
       GROUP BY s.id ORDER BY revenue DESC`
    )
    .all(...r.params);
  const appt = rangeClause('a.appt_date', range);
  const apptCounts = new Map();
  for (const a of db
    .prepare(`SELECT doctor_id, COUNT(*) AS n FROM appointments a ${where(appt)} GROUP BY doctor_id`)
    .all(...appt.params))
    apptCounts.set(a.doctor_id, a.n);

  return {
    columns: [
      { header: 'پزشک', key: 'name', width: 24 },
      { header: 'تخصص', key: 'specialty', width: 18 },
      { header: 'تعداد طرح درمان', key: 'plans', width: 15, type: 'number' },
      { header: 'تکمیل‌شده', key: 'done', width: 12, type: 'number' },
      { header: 'تعداد نوبت', key: 'appointments', width: 12, type: 'number' },
      { header: 'درآمد ناخالص (تومان)', key: 'revenue', width: 18, type: 'number' },
    ],
    rows: rows.map((d) => ({
      name: d.name,
      specialty: d.specialty || '—',
      plans: d.plan_count,
      done: d.done_count,
      appointments: apptCounts.get(d.id) || 0,
      revenue: d.revenue,
    })),
  };
}

function buildActivity(range) {
  const r = rangeClause(`substr(a.created_at, 1, 10)`, range);
  const rows = db
    .prepare(
      `SELECT a.*, u.name AS user_name, u.username
       FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
       ${where(r)}
       ORDER BY a.created_at DESC, a.id DESC`
    )
    .all(...r.params);
  return {
    columns: [
      { header: 'تاریخ', key: 'date', width: 12 },
      { header: 'ساعت', key: 'time', width: 9 },
      { header: 'کاربر', key: 'user', width: 22 },
      { header: 'نام کاربری', key: 'username', width: 16 },
      { header: 'شرح فعالیت', key: 'action', width: 52 },
    ],
    rows: rows.map((a) => ({
      date: jDate(stampDate(a.created_at)),
      time: String(a.created_at || '').slice(11, 16) || '—',
      user: a.user_name || 'سیستم',
      username: a.username || '—',
      action: a.action,
    })),
  };
}

// --- section registry --------------------------------------------------------

// `dated` marks sections the date range applies to; the UI greys the range hint
// for the rest so nobody expects a filter that can't exist (an insurer has no date).
const SECTIONS = [
  { id: 'summary', label: 'خلاصهٔ کلی', icon: 'analytics', module: 'dashboard', dated: true, build: buildSummary },
  { id: 'patients', label: 'بیماران', icon: 'group', module: 'patients', dated: true, build: buildPatients },
  { id: 'appointments', label: 'نوبت‌ها', icon: 'event', module: 'appointments', dated: true, build: buildAppointments },
  { id: 'treatments', label: 'طرح‌های درمان', icon: 'clinical_notes', module: 'patients', dated: true, build: buildTreatments },
  { id: 'transactions', label: 'تراکنش‌های مالی', icon: 'payments', module: 'finance', dated: true, build: buildTransactions },
  { id: 'claims', label: 'پرونده‌های بیمه', icon: 'assignment', module: 'insurance', dated: true, build: buildClaims },
  { id: 'insurers', label: 'بیمه‌گرها', icon: 'verified_user', module: 'insurance', dated: false, build: buildInsurers },
  { id: 'services', label: 'خدمات و تعرفه', icon: 'medical_services', module: 'services', dated: false, build: buildServices },
  { id: 'inventory', label: 'موجودی انبار', icon: 'inventory_2', module: 'inventory', dated: false, build: buildInventory },
  { id: 'movements', label: 'گردش انبار', icon: 'swap_vert', module: 'inventory', dated: true, build: buildMovements },
  { id: 'staff', label: 'پرسنل', icon: 'badge', module: 'staff', dated: false, build: buildStaff },
  { id: 'doctors', label: 'عملکرد پزشکان', icon: 'stethoscope', module: 'reports', financeOnly: true, dated: true, build: buildDoctorPerformance },
  { id: 'users', label: 'کاربران', icon: 'manage_accounts', module: 'users', dated: false, build: buildUsers },
  // The activity log spans every user's actions, so it follows activityLog.js:
  // only an admin sees more than their own trail.
  { id: 'activity', label: 'گزارش فعالیت‌ها', icon: 'history', module: 'users', adminOnly: true, dated: true, build: buildActivity },
];

function availableFor(user) {
  return SECTIONS.filter((s) => {
    if (s.adminOnly && user.role !== 'admin') return false;
    // Sections that are money through and through need finance:view on top of
    // their own module; mixed sections instead get their money columns stripped
    // at build time (see sanitizeForNonFinance).
    if (s.financeOnly && !can(user.role, 'finance', 'view')) return false;
    return can(user.role, s.module, 'view');
  });
}

// Financial columns/rows removed from mixed sections for roles without
// finance:view — mirrors the dashboard and patients endpoints.
const MONEY_COLUMNS = {
  patients: ['totalPlan', 'totalDiscount', 'totalInsuranceCovered', 'paid', 'balance'],
  treatments: ['cost', 'discount', 'insurance', 'payable'],
};
function sanitizeForNonFinance(id, data) {
  if (id === 'summary') data.rows = data.rows.filter((r) => !r.money);
  const drop = MONEY_COLUMNS[id];
  if (drop) data.columns = data.columns.filter((c) => !drop.includes(c.key));
  return data;
}

function parseRange(query) {
  const clean = (v) => (typeof v === 'string' && ISO_DATE_RE.test(v) ? v : null);
  const from = clean(query.from);
  const to = clean(query.to);
  // A reversed range would silently return nothing; swap it instead.
  if (from && to && from > to) return { from: to, to: from };
  return { from, to };
}

// The per-section data BOTH export formats are assembled from — one builder so
// the xlsx bytes and the print-preview json can never drift apart. The date
// range, the finance sanitization and the treatments patient-scope filter all
// apply HERE; the format branches below only repackage the result.
function buildChosenSections(chosen, range, canFinance, treatmentScope) {
  return chosen.map((s) => {
    const data = s.build(range);
    // S05 (Path A): treatment rows are clinical per-patient content — rows of
    // patients outside the caller's read scope are dropped before any format
    // is built. The helper `pid` key never reaches either format: sheets are
    // read through `columns`, json rows through the same column order.
    if (s.id === 'treatments') data.rows = data.rows.filter((row) => treatmentScope.has(row.pid));
    return { section: s, ...(canFinance ? data : sanitizeForNonFinance(s.id, data)) };
  });
}

// Print cell: on paper everything is text — numbers keep their digits (no
// locale grouping; the preview sheet renders the string as-is) and a missing
// value becomes '' so an empty cell prints blank, never "null".
const printCell = (v) => (v === null || v === undefined ? '' : String(v));

// 'YYYY-MM-DD HH:MM:SS' in UTC — the stored-stamp contract utcStamp parses, so
// generatedAt comes out zone-correct and Jalali-formatted like every other
// display stamp in the app.
function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

// --- routes ------------------------------------------------------------------

// The checkbox list the settings card renders — only sections this caller may export.
router.get('/export/sections', requireModule('reports', 'view'), (req, res) => {
  res.json({
    sections: availableFor(req.user).map((s) => ({ id: s.id, label: s.label, icon: s.icon, dated: s.dated })),
  });
});

// format=json feeds the print preview (the settings card's «پیش‌نمایش چاپ» —
// the user prints to PDF from the browser); the default stays the xlsx file.
// Both branches read the SAME built sections, so the gates above are the only
// place they could ever diverge — and they can't.
router.get('/export', requireModule('reports', 'view'), (req, res) => {
  const range = parseRange(req.query);
  const allowed = availableFor(req.user);
  const requested = String(req.query.sections || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (requested.length === 0) return res.status(400).json({ error: 'حداقل یک بخش را برای گزارش انتخاب کنید.' });

  const chosen = allowed.filter((s) => requested.includes(s.id));
  if (chosen.length === 0) return res.status(403).json({ error: 'به هیچ‌یک از بخش‌های انتخاب‌شده دسترسی ندارید.' });

  const canFinance = can(req.user.role, 'finance', 'view');
  // S05 (Path A): treatment rows are clinical per-patient content (tooth,
  // treatment, doctor — the same class as the tooth chart). Rows of patients
  // outside the caller's read scope are dropped before anything is built,
  // mirroring the per-patient reads; the section itself stays available so the
  // sections a role may see still agree with the checkbox list.
  const treatmentScope = new Set(scopePatientIds(req.user.id));
  const asJson = String(req.query.format || '') === 'json';

  let payload;
  try {
    const built = buildChosenSections(chosen, range, canFinance, treatmentScope);
    if (asJson) {
      payload = {
        generatedAt: utcStamp(nowStamp()),
        range: range.from || range.to ? range : null,
        sections: built.map(({ section, columns, rows }) => ({
          id: section.id,
          title: section.label,
          columns: columns.map((c) => c.header),
          rows: rows.map((row) => columns.map((c) => printCell(row[c.key]))),
        })),
      };
    } else {
      payload = buildXlsx(built.map(({ section, columns, rows }) => ({ name: section.label, columns, rows })));
    }
  } catch (e) {
    console.error('report export failed:', e);
    return res.status(500).json({ error: 'ساخت فایل گزارش ناموفق بود.' });
  }

  logActivity(req, `گزارش ${asJson ? 'چاپی' : 'اکسل'} گرفت (${chosen.map((s) => s.label).join('، ')})`, 'download');

  if (asJson) return res.json(payload);

  const stamp = todayIso();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="dentclinic-report-${stamp}.xlsx"`);
  res.send(payload);
});

export default router;
