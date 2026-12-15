// دادهٔ نمونهٔ idempotent برای آزمودن همهٔ ماژول‌ها — `npm run sample`.
// یک‌بار اجرا می‌شود؛ نشانگار در _migrations جلوی اجرای دوباره را می‌گیرد.
// ردیف‌های دمو را *کنار* دادهٔ موجود اضافه می‌کند (هیچ چیزی حذف نمی‌شود).
//
// M17 (بازبینی ۲۰۲۶-۱۲): برای محصولِ «دستیار پزشکی — مطب عمومی» از نو نوشته شد.
// سناریوهای طب عمومی، هر کدام از نظر بالینی با خودشان سازگارند: ویزیت با
// علائم حیاتی، شرح حال ساختاریافته، نسخه، فهرست مسائل، آزمایش عددی با نتیجه،
// ارجاع بیرونی، برنامهٔ پیگیری، بستری و تحویل شیفت، فاکتور و آموزش بیمار.
// هر روایتی که می‌گوید «جواب مرور شد» با reviewed_at پشتیبانی می‌شود؛ فقط یک
// پانل (چربی اخیر علیرضا) عمداً بررسی‌نشده می‌ماند تا صف بررسی خالی نباشد.
// اسامی، کدهای ملی و شماره‌های تماس همه ساختگی‌اند.
//
// ثبت‌ها از توابعِ خودِ ماژول‌ها می‌گذرد (نه SQL خام) تا مقدارهای پیش‌فرض و
// قواعد هر جدول رعایت شود؛ استثنا فاکتور است، چون insertInvoice تراکنش
// خودش را باز می‌کند و اینجا همه‌چیز داخل یک تراکنش است.
//
// قراردادِ تست (account-lifecycle A8) — نباید بشکند:
//   * دقیقاً سه کاربر دمو: reception1 / sara / accountant1 با رمز مشترک demo1234؛
//   * حداقل یک تصویر sample_*.png زیر <dataDir>/uploads/patient-files؛
//   * نشانگار __sample_data__ و اجرای idempotent.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import db from './index.js';
import { dataDir } from '../utils/dataDir.js';
import { jalaliYearOfIso } from '../utils/jalaali.js';
import { insertEncounter } from '../modules/encounters/queries.js';
import { insertPrescription, updatePrescriptionStatus } from '../modules/prescriptions/queries.js';
import { insertProblem } from '../modules/problems/queries.js';
import { insertReferral, updateReferralStatus } from '../modules/referrals/queries.js';
import { insertRequest, insertResult, reviewResult } from '../modules/lab-followup/queries.js';
import { insertPlan, planRow, insertPlanTask, setLastGeneratedDue } from '../modules/followup-plans/queries.js';
import { insertAdmission, insertHandover, dischargeAdmission } from '../modules/inpatient/queries.js';
import { insertShare } from '../modules/education/queries.js';
import { upsertHistory } from '../modules/medical-history/queries.js';
import { validateHistory } from '../modules/medical-history/schema.js';
import { nextInvoiceNo } from '../modules/invoices/queries.js';

const MARKER = '__sample_data__';

if (db.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(MARKER)) {
  console.log('داده‌های نمونه از قبل وجود دارند — کاری انجام نشد.');
  process.exit(0);
}
db.exec('PRAGMA busy_timeout = 8000');

// ---------- تاریخ (ISO میلادی = قالب رسمی دیتابیس؛ بر پایهٔ ساعت محلی) ----------
const fmt = (t) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const iso = (off = 0) => { const t = new Date(); t.setDate(t.getDate() + off); return fmt(t); };
const addDays = (date, n) => { const [y, m, d] = date.split('-').map(Number); return fmt(new Date(y, m - 1, d + n)); };

// ---------- سازندهٔ کوچک PNG (RGBA، بدون وابستگی) ----------
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function png(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const t = Buffer.from(type, 'ascii'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); }
function makePng(w, h, fn) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  let p = 0;
  for (let y = 0; y < h; y++) { raw[p++] = 0; for (let x = 0; x < w; x++) { const c = fn(x, y, w, h); raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2]; raw[p++] = c[3]; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), png('IHDR', ihdr), png('IDAT', zlib.deflateSync(raw)), png('IEND', Buffer.alloc(0))]);
}
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
// صفحهٔ جواب آزمایش چاپ‌شده: کاغذ روشن با خطوط جدول.
function labSheet(w, h) {
  return makePng(w, h, (x, y) => {
    const rowLine = y > 40 && y < h - 20 && (y - 40) % 22 < 1;
    const colLine = x === 60 || x === w - 90;
    const header = y >= 14 && y <= 28 && x >= 20 && x <= w * 0.6;
    return rowLine || colLine || header ? [90, 100, 110, 255] : [250, 250, 247, 255];
  });
}
// عکس بالینی (بی‌جزئیات، روشن).
function clinicalPhoto(w, h) {
  return makePng(w, h, (x, y) => {
    const v = 225 + 18 * Math.sin(x / 60) * Math.cos(y / 45);
    return [clamp(v), clamp(v - 6), clamp(v - 14), 255];
  });
}
// تصویر تشخیصی تیره (مثل رادیوگرافی) با ناحیهٔ روشن‌تر در میانه.
function radiograph(w, h) {
  return makePng(w, h, (x, y) => {
    const d = Math.hypot((x - w / 2) / (w * 0.3), (y - h / 2) / (h * 0.42));
    const v = clamp(26 + 70 * Math.max(0, 1 - d * d) + 10 * Math.sin(y / 23));
    return [v, clamp(v * 1.02), clamp(v * 1.06), 255];
  });
}

// S03: تصاویر دمو از ریشهٔ واحدِ دادهٔ قابل‌نوشتن (dataDir) می‌آیند — همان‌جایی که
// مسیر فایل‌ها سرو می‌شود؛ نه داخل پوشهٔ نصب.
const filesDir = path.join(dataDir, 'uploads', 'patient-files');
fs.mkdirSync(filesDir, { recursive: true });
// هر تصویری که در این اجرا نوشته می‌شود. دیتابیس یک‌جا rollback می‌شود، ولی
// فایل‌ها بیرون از تراکنش‌اند — اگر اجرا شکست بخورد، دوباره پاک می‌شوند تا
// فایل یتیمی روی دیسک نماند (بازبینی مستقل M17).
const writtenFiles = [];
function writeImage(kind) {
  const name = `sample_${kind}_${crypto.randomBytes(3).toString('hex')}.png`;
  const buf = kind === 'lab' ? labSheet(520, 360) : kind === 'xray' ? radiograph(560, 300) : clinicalPhoto(480, 320);
  const file = path.join(filesDir, name);
  fs.writeFileSync(file, buf);
  writtenFiles.push(file);
  return name;
}

// ---------- کمکی‌های upsert ----------
function insurerId(name, type, coverage, ceiling, extra = {}) {
  const found = db.prepare('SELECT id FROM insurers WHERE name = ?').get(name);
  if (found) return found.id;
  const info = db.prepare(
    `INSERT INTO insurers (name, type, coverage_percent, annual_ceiling, color, bg, phone, contract_no, active)
     VALUES (@name, @type, @coverage, @ceiling, @color, @bg, @phone, @contract, 1)`
  ).run({ name, type, coverage, ceiling, color: extra.color || '#1b7f9e', bg: extra.bg || '#e8f3f6', phone: extra.phone || null, contract: extra.contract || null });
  return info.lastInsertRowid;
}
function serviceId(name, category, price) {
  const found = db.prepare('SELECT id FROM services WHERE name = ?').get(name);
  if (found) return found.id;
  return db.prepare('INSERT INTO services (name, category, price, active) VALUES (?, ?, ?, 1)').run(name, category, price).lastInsertRowid;
}
function addPatient(p) {
  const info = db.prepare(
    `INSERT INTO patients (code, name, national_id, birth_date, sex, phone, address, job, insurer_id, insurance_number, insurance_expiry, insurance_ceiling, referrer, note)
     VALUES ('tmp', @name, @nid, @birth, @sex, @phone, @address, @job, @insurerId, @insNo, @insExp, @insCeiling, @referrer, @note)`
  ).run({ insCeiling: null, ...p });
  const id = Number(info.lastInsertRowid);
  // همان قاعدهٔ API: کد پرونده = ۱۰۰۰ + id (هرگز برای بیمار دیگری بازاستفاده نمی‌شود).
  db.prepare('UPDATE patients SET code = ? WHERE id = ?').run(String(1000 + id), id);
  return id;
}

const begin = db.prepare('BEGIN');
let committed = false; // set right after COMMIT — see the catch below
try {
  begin.run();

  // ---------- بیمه‌ها ----------
  const tamin = insurerId('تأمین اجتماعی', 'basic', 60, 0, { color: '#1b7f9e', phone: '021-64501' });
  const dana = insurerId('بیمه دانا', 'supplementary', 80, 30000000, { color: '#7a5cbf', contract: 'DN-4821' });
  const asia = insurerId('بیمه آسیا', 'supplementary', 80, 25000000, { color: '#c2671f', contract: 'AS-1190' });

  // ---------- خدمات مطب عمومی ----------
  const svc = {
    visit: serviceId('ویزیت عمومی', 'ویزیت', 250000),
    revisit: serviceId('ویزیت پیگیری (تا ۷ روز)', 'ویزیت', 150000),
    dressing: serviceId('نوار و تعویض پانسمان', 'درمان سرپایی', 120000),
    injection: serviceId('تزریق عضلانی / زیرجلدی', 'درمان سرپایی', 80000),
    ivFluid: serviceId('سرم‌درمانی', 'درمان سرپایی', 350000),
    suture: serviceId('بخیه و نوار زخم', 'درمان سرپایی', 300000),
    sutureRemoval: serviceId('برداشتن بخیه', 'درمان سرپایی', 100000),
    ecg: serviceId('نوار قلب در مطب', 'تشخیص و پایش', 150000),
    spo2: serviceId('اندازه‌گیری اکسیژن خون', 'تشخیص و پایش', 50000),
  };
  // سهم بیمار نزد هر بیمه (بقیه = سهم بیمه).
  const addShare = (sid, insId, amount) => db.prepare('INSERT OR IGNORE INTO service_shares (service_id, insurer_id, amount) VALUES (?, ?, ?)').run(sid, insId, amount);
  addShare(svc.visit, tamin, 100000); addShare(svc.visit, dana, 50000);
  addShare(svc.revisit, tamin, 60000);
  addShare(svc.dressing, tamin, 60000); addShare(svc.dressing, dana, 24000);
  addShare(svc.ecg, tamin, 60000); addShare(svc.ecg, dana, 30000);
  addShare(svc.injection, tamin, 30000);
  addShare(svc.ivFluid, tamin, 150000);

  // ---------- انبار (مصرفی‌های مطب عمومی) ----------
  const addItem = (name, category, brand, qty, unit, price, expOff, supplier, low = 5) => {
    const id = db.prepare(
      `INSERT INTO inventory_items (name, category, brand, lot, expiry_date, qty, unit, price, low_at, supplier)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(name, category, brand, 'LOT' + Math.floor(Math.random() * 9000 + 1000), expOff == null ? null : iso(expOff), qty, unit, price, low, supplier).lastInsertRowid;
    db.prepare('INSERT INTO inventory_movements (item_id, qty, type, reason) VALUES (?, ?, ?, ?)').run(id, qty, 'in', 'ثبت موجودی اولیه');
    return id;
  };
  // دسته‌ها همان چیپ‌های فیلتر انبارند (INVENTORY_CATEGORIES در فرانت) — تست A8 این
  // هم‌خوانی را پین کرده است.
  addItem('دستکش لاتکس معاینه (M)', 'ملزومات مصرفی عمومی', 'Top Glove', 60, 'جعبه', 220000, 700, 'بهداشت‌گستر');
  addItem('ماسک جراحی', 'ملزومات مصرفی عمومی', 'آریا ماسک', 100, 'جعبه', 160000, 900, 'بهداشت‌گستر');
  addItem('سرنگ ۵ میلی‌لیتری', 'ملزومات تزریقات و نمونه‌گیری', 'NIPRO', 200, 'عدد', 6500, 900, 'پخش پزشکی');
  addItem('سرنگ انسولین ۱ میلی‌لیتری', 'ملزومات تزریقات و نمونه‌گیری', 'BD', 6, 'بسته', 98000, 500, 'پخش پزشکی', 10); // کمتر از حد
  addItem('ست سرم‌درمانی', 'ملزومات تزریقات و نمونه‌گیری', 'JMS', 20, 'ست', 42000, 600, 'پخش پزشکی');
  addItem('گاز استریل ۱۰×۱۰', 'مواد و اقلام مراقبت', 'سوزن‌وارن', 80, 'بسته', 38000, 800, 'بهداشت‌گستر');
  addItem('باند کشی ۵ سانتی', 'مواد و اقلام مراقبت', 'سوزن‌وارن', 30, 'عدد', 32000, 800, 'بهداشت‌گستر');
  addItem('نخ بخیه سیلک ۳/۰', 'مواد و اقلام مراقبت', 'Supa', 15, 'بسته', 145000, 800, 'سوپا');
  addItem('بتادین محلول ۱۰٪', 'مواد ضدعفونی و sterile', 'شیمی‌دارو', 12, 'بطری', 210000, 45, 'شیمی‌دارو'); // نزدیک انقضا
  addItem('الکل ۷۰٪', 'مواد ضدعفونی و sterile', 'شیمی‌دارو', 3, 'گالن', 190000, 400, 'شیمی‌دارو', 4); // کمتر از حد
  addItem('ویال لیدوکائین ۲٪', 'داروها و اقلام دارویی', 'کاسپین', 10, 'ویال', 28000, -12, 'پخش پزشکی'); // منقضی‌شده
  addItem('پد الکترود نوار قلب', 'تجهیزات و ابزار', 'JWR', 4, 'بسته', 95000, 500, 'پخش پزشکی', 5); // کمتر از حد

  // ---------- پرسنل ----------
  const docIds = {};
  const addStaff = (s) => {
    const info = db.prepare(
      `INSERT INTO staff (name, role, specialty, national_id, phone, is_doctor, employment_type, status, hire_date, hours, salary, leave_days, performance, color_id)
       VALUES (@name, @role, @specialty, @nid, @phone, @isDoctor, @etype, @status, @hire, @hours, @salary, @leave, @perf, @color)`
    ).run({ isDoctor: 0, ...s });
    if (s.isDoctor) docIds[s.name] = Number(info.lastInsertRowid);
    return Number(info.lastInsertRowid);
  };
  addStaff({ name: 'دکتر سارا رحیمی', role: 'پزشک عمومی', isDoctor: 1, specialty: 'طب خانواده', nid: '0079845612', phone: '09121234567', etype: 'تمام‌وقت', status: 'active', hire: '2021-03-20', hours: '۰۹:۰۰ - ۱۷:۰۰', salary: 90000000, leave: 3, perf: 94, color: 1 });
  addStaff({ name: 'دکتر امید نجفی', role: 'پزشک عمومی', isDoctor: 1, specialty: 'طب خانواده', nid: '0068457231', phone: '09122345678', etype: 'پاره‌وقت', status: 'active', hire: '2022-09-01', hours: '۱۴:۰۰ - ۲۰:۰۰', salary: 65000000, leave: 5, perf: 88, color: 2 });
  addStaff({ name: 'الهام رستمی', role: 'پرستار', specialty: 'پرستاری و پانسمان', nid: '0079123458', phone: '09125678901', etype: 'تمام‌وقت', status: 'active', hire: '2023-07-01', hours: '۰۹:۰۰ - ۱۷:۰۰', salary: 32000000, leave: 1, perf: 91, color: 5 });
  addStaff({ name: 'نگار موسوی', role: 'مسئول پذیرش', specialty: 'پذیرش و هماهنگی نوبت', nid: '0451237896', phone: '09123456789', etype: 'تمام‌وقت', status: 'active', hire: '2023-01-15', hours: '۰۸:۳۰ - ۱۶:۳۰', salary: 28000000, leave: 2, perf: 90, color: 3 });
  addStaff({ name: 'رضا کاظمی', role: 'حسابدار', specialty: 'امور مالی و بیمه', nid: '0062348519', phone: '09124567890', etype: 'قراردادی', status: 'on_leave', hire: '2022-05-10', hours: '۰۹:۰۰ - ۱۵:۰۰', salary: 35000000, leave: 8, perf: 85, color: 4 });
  const saraStaff = docIds['دکتر سارا رحیمی'];
  const omidStaff = docIds['دکتر امید نجفی'];

  // ---------- کاربران دمو (قرارداد A8: دقیقاً سه نفر) ----------
  const addUser = (name, username, role, label, color) => {
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return;
    db.prepare(
      `INSERT INTO users (name, username, password_hash, role, level_label, status, color_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?)`
    ).run(name, username, bcrypt.hashSync('demo1234', 10), role, label, color);
  };
  addUser('نگار موسوی', 'reception1', 'reception', 'دسترسی پذیرش', 3);
  addUser('دکتر سارا رحیمی', 'sara', 'doctor', 'دسترسی پزشک', 1);
  addUser('رضا کاظمی', 'accountant1', 'accountant', 'دسترسی مالی', 4);
  const saraUser = Number(db.prepare("SELECT id FROM users WHERE username = 'sara'").get().id);

  // ---------- کمکی‌های بالینی ----------
  // ویزیت. «چه کسی ثبت کرد» (حساب کاربری) و «پزشک» (ردیف پرسنل) دو چیزند.
  // علائم حیاتی: همان شیء JSON که مسیر ویزیت ذخیره می‌کند.
  const visit = (patientId, o) =>
    insertEncounter(
      {
        patientId, appointmentId: o.appointmentId ?? null, date: o.date, time: o.time || '10:00',
        chiefComplaint: o.cc, clinicalNote: o.note, examFindings: o.exam || '',
        assessment: o.assessment, plan: o.plan, followUp: o.followUp || '',
        doctorId: o.doctorId ?? saraStaff, status: 'completed',
        vitals: o.vitals ? JSON.stringify(o.vitals) : '',
      },
      saraUser
    );
  // نسخه. دورهٔ تمام‌شده عمداً «فعال» می‌ماند تا نشانِ «مدت مصرف تمام شده» را
  // در نسخه‌نویسی ببینید — بستنش تصمیم پزشک است.
  const rx = (patientId, o) => {
    const id = insertPrescription(
      { patientId, encounterId: o.encounterId ?? null, drugName: o.drug, dose: o.dose || '', frequency: o.freq || '', durationDays: o.days ?? null, note: o.note || '', startedAt: o.started },
      saraUser
    );
    if (o.status) updatePrescriptionStatus(id, o.status);
    return id;
  };
  const problem = (patientId, title, status, onset, note = '') =>
    insertProblem({ patientId, title, status, onsetDate: onset, note }, saraUser);
  // یک درخواست با یک نتیجهٔ عددی. is_abnormal را «پزشک» علامت زده است
  // (قاعدهٔ ۰۳۳: نرم‌افزار تفسیر نمی‌کند).
  // `review`: نتیجه‌ای که پزشک در روایتِ سناریو «مرور» کرده است — با تابعِ خودِ
  // ماژول بررسی‌شده می‌شود تا درخواست هم بسته شود (همان مسیر فرم بررسی، نه یک
  // UPDATE خام که درخواست را result_ready جا می‌گذارد). نتیجه‌ای که `review`
  // ندارد هنوز به تصمیم پزشک منتظر است و در صف بررسی می‌ماند.
  const lab = (patientId, o) => {
    const req = insertRequest(
      { patientId, encounterId: o.encounterId ?? null, category: 'lab', title: o.title, analyteKey: o.key, note: '',
        status: 'ordered', orderedDate: o.ordered, expectedDate: addDays(o.ordered, 2), ownerId: saraUser },
      saraUser
    );
    const resultId = insertResult(req, { valueText: String(o.value), isAbnormal: o.abnormal ? 1 : 0, source: 'external', valueNum: o.value, unit: o.unit, refLow: o.low ?? null, refHigh: o.high ?? null });
    if (o.review) {
      const r = o.review;
      reviewResult(resultId, { reviewAction: r.action, reviewNote: r.note, followupDate: r.followup ?? null }, saraUser);
      // ماژول «اکنون» را می‌نویسد (هم برای دریافت، هم برای بررسی)؛ در روایت،
      // جواب در موعدش رسیده و پزشک آن را در همان ویزیت دیده است. سه زمان به آن
      // لحظه برده می‌شود — تغییر وضعیت کار خودِ ماژول است، و بررسی هرگز پیش از
      // دریافت نیست. `received` فقط وقتی لازم است که جواب همان روز رسیده باشد.
      const receivedAt = `${r.received ?? `${addDays(o.ordered, 2)} 10:00`}:00`;
      db.prepare('UPDATE lab_results SET received_at = ?, reviewed_at = ?, closed_at = ? WHERE id = ?').run(receivedAt, `${r.at}:00`, `${r.at}:00`, resultId);
    }
    return req;
  };
  // درخواست تصویربرداریِ بی‌جواب (مثالِ کارِ عقب‌افتادهٔ پیگیری).
  const imaging = (patientId, o) =>
    insertRequest(
      { patientId, encounterId: o.encounterId ?? null, category: 'imaging', title: o.title, analyteKey: '', note: o.note || '',
        status: 'ordered', orderedDate: o.ordered, expectedDate: o.expected, ownerId: saraUser },
      saraUser
    );
  const referral = (patientId, kind, destination, note, date, returned = null) => {
    const r = insertReferral({ patientId, kind, destination, note, sentDate: date, handledBy: saraUser });
    if (returned) updateReferralStatus(r.id, 'returned', returned);
  };
  // برنامهٔ چکاپ دوره‌ای + نخستین وظیفهٔ تولیدشده.
  const plan = (patientId, title, everyDays, from) => {
    const id = insertPlan({ patientId, title, intervalDays: everyDays, note: '' }, saraUser);
    const due = addDays(from, everyDays);
    insertPlanTask(planRow(id), { dueDate: due, actorId: saraUser });
    setLastGeneratedDue(id, due);
  };
  // شرح حال ساختاریافته — از اعتبارسنجِ خودِ ماژول می‌گذرد؛ سندِ نمونهٔ نامعتبر
  // بلند شکست می‌خورد، نه اینکه خاموش ذخیره شود.
  const history = (patientId, doc, version = 1) => {
    const r = validateHistory(doc, version);
    if (!r.ok) throw new Error(`شرح حال نمونهٔ بیمار ${patientId} نامعتبر است: ${r.error}`);
    upsertHistory(patientId, version, JSON.stringify(r.value), saraUser);
  };
  const invoice = (patientId, lines, status, date) => {
    const invoiceNo = nextInvoiceNo(date, jalaliYearOfIso);
    const total = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
    const id = Number(db.prepare('INSERT INTO invoices (invoice_no, patient_id, issue_date, due_date, note, total, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(invoiceNo, patientId, date, addDays(date, 7), '', total, saraUser).lastInsertRowid);
    for (const l of lines) db.prepare('INSERT INTO invoice_lines (invoice_id, description, qty, unit_price, line_total) VALUES (?, ?, ?, ?, ?)').run(id, l.description, l.qty, l.unitPrice, l.unitPrice * l.qty);
    if (status !== 'draft') db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, id);
  };
  const appt = (patientId, date, time, title, status, doctorId = saraStaff) => {
    const r = db.prepare('INSERT INTO appointments (patient_id, appt_date, appt_time, treatment, doctor, doctor_id, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(patientId, date, time, title, doctorId === omidStaff ? 'دکتر امید نجفی' : 'دکتر سارا رحیمی', doctorId, status);
    return Number(r.lastInsertRowid);
  };
  // doctor_id تراکنش = ردیف پرسنل (همان‌جایی که گزارش عملکرد پزشک می‌خواند).
  const txn = (patientId, desc, method, amount, type, date, doctorId = saraStaff) =>
    db.prepare('INSERT INTO transactions (patient_id, description, method, amount, type, txn_date, doctor_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(patientId, desc, method, amount, type, date, doctorId);
  const file = (patientId, name, fileType, icon, kind) =>
    db.prepare('INSERT INTO patient_files (patient_id, name, file_type, icon, file_path, mime) VALUES (?, ?, ?, ?, ?, ?)')
      .run(patientId, name, fileType, icon, writeImage(kind), 'image/png');
  // فهرست‌های متنی قدیمیِ تب «سوابق پزشکی» (موتور نسخه هر دو منبع را می‌خواند).
  const legacy = (pid, o) => {
    (o.conditions || []).forEach((v) => db.prepare('INSERT INTO patient_conditions (patient_id, value) VALUES (?, ?)').run(pid, v));
    (o.allergies || []).forEach((v) => db.prepare('INSERT INTO patient_allergies (patient_id, value) VALUES (?, ?)').run(pid, v));
    (o.medications || []).forEach((v) => db.prepare('INSERT INTO patient_medications (patient_id, value) VALUES (?, ?)').run(pid, v));
    (o.history || []).forEach((h) => db.prepare('INSERT INTO patient_history (patient_id, title, event_date) VALUES (?, ?, ?)').run(pid, h.title, h.date));
  };

  // ===================== بیمار ۱: دیابت نوع ۲ + فشار خون، حساسیت به پنی‌سیلین =====================
  const zahra = addPatient({ name: 'زهرا کریمی', nid: '0068472913', birth: '1972-05-14', sex: 'زن', phone: '09121112233', address: 'تهران، سعادت‌آباد', job: 'معلم بازنشسته', insurerId: dana, insNo: 'DN-778112', insExp: '2027-03-19', referrer: 'معرفی بیمار قبلی', note: 'حساسیت به پنی‌سیلین (کهیر) — در هر نسخه‌ای در نظر گرفته شود.' });
  legacy(zahra, {
    conditions: ['دیابت نوع ۲', 'فشار خون بالا', 'چربی خون بالا'],
    allergies: ['پنی‌سیلین'],
    medications: ['متفورمین ۱۰۰۰', 'لوزارتان ۵۰', 'آملودیپین ۵', 'آتورواستاتین ۲۰'],
    history: [{ title: 'شروع انسولین را نمی‌پذیرد؛ با داروی خوراکی کنترل می‌شود', date: iso(-400) }, { title: 'کهیر پس از آموکسی‌سیلین — دارو قطع شد', date: '2019-11-02' }],
  });
  // ویزیت ۱: مرور روتین → سفارش آزمایش.
  const zahraAppt1 = appt(zahra, iso(-30), '10:30', 'ویزیت عمومی', 'done');
  const zahraVisit1 = visit(zahra, {
    appointmentId: zahraAppt1, date: iso(-30), time: '10:30', cc: 'مرور دیابت و فشار خون',
    note: 'نوسان قند در دو هفتهٔ اخیر، بدون افت قند و بدون سنکوپ. رعایت نسبی رژیم؛ فعالیت بدنی کم.',
    exam: 'وزن ۷۸ کیلوگرم. معاینهٔ پا: نبض‌های پشتی طبیعی، بدون زخم و ترک.',
    assessment: 'دیابت نوع ۲؛ پرفشاری خون؛ چاقی',
    plan: 'ادامهٔ داروها، آزمایش HbA1c و چربی و کراتینین و ادرار، مرور جواب در دو هفته',
    followUp: 'نوبت مرور جواب آزمایش',
    vitals: { bpSys: 142, bpDia: 90, hr: 80, rr: 16, temp: 36.6, spo2: 97, pain: 0 },
  });
  const zahraOrdered = iso(-30);
  const zahraReview = { at: `${iso(-14)} 11:00` }; // ویزیت ۲: «جواب آزمایش مرور شد»
  lab(zahra, { title: 'هموگلوبین گلیکوزیله (HbA1c)', key: 'hba1c', value: 8.1, unit: '%', low: 4, high: 5.7, abnormal: true, ordered: zahraOrdered, encounterId: zahraVisit1,
    review: { ...zahraReview, action: 'action_needed', note: 'بالاتر از هدف؛ دوز متفورمین افزایش یافت.' } });
  lab(zahra, { title: 'قند خون ناشتا', key: 'glucose_fasting', value: 168, unit: 'mg/dL', low: 70, high: 110, abnormal: true, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'action_needed', note: 'هم‌خوان با HbA1c؛ درمان اصلاح شد.' } });
  lab(zahra, { title: 'کلسترول LDL', key: 'cholesterol_ldl', value: 142, unit: 'mg/dL', low: 0, high: 100, abnormal: true, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'followup', note: 'ادامهٔ آتورواستاتین؛ تکرار پس از ۳ ماه.', followup: addDays(iso(-14), 90) } });
  lab(zahra, { title: 'کلسترول HDL', key: 'cholesterol_hdl', value: 46, unit: 'mg/dL', low: 45, high: 200, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'no_action', note: 'در محدودهٔ قابل قبول.' } });
  lab(zahra, { title: 'تری‌گلیسیرید', key: 'triglycerides', value: 190, unit: 'mg/dL', low: 0, high: 150, abnormal: true, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'repeat', note: 'کمی بالاتر از норм؛ با اصلاح رژیم تکرار می‌شود.' } });
  lab(zahra, { title: 'کراتینین', key: 'creatinine', value: 1.1, unit: 'mg/dL', low: 0.6, high: 1.2, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'no_action', note: 'طبیعی؛ پیش از افزایش دوز متفورمین بررسی شد.' } });
  lab(zahra, { title: 'نسبت آلبومین به کراتینین ادرار (UACR)', key: 'uacr', value: 42, unit: 'mg/g', low: 0, high: 30, abnormal: true, ordered: zahraOrdered,
    review: { ...zahraReview, action: 'followup', note: 'آلبومینوری خفیف؛ ادامهٔ لوزارتان و تکرار سالانه.' } });
  // ویزیت ۲: مرور جواب‌ها → تغییر درمان.
  const zahraAppt2 = appt(zahra, iso(-14), '11:00', 'ویزیت و مرور آزمایش', 'done');
  visit(zahra, {
    appointmentId: zahraAppt2, date: iso(-14), time: '11:00', cc: 'مرور جواب آزمایش‌ها',
    note: 'جواب آزمایش مرور شد: قند و چربی بالاتر از هدف. بیمار آمادهٔ افزایش دارو و اصلاح رژیم.',
    exam: 'بدون تغییر نسبت به معاینهٔ قبلی.',
    assessment: 'دیابت نوع ۲ با کنترل نامطلوب؛ دی‌س‌لیپیدمی؛ پرفشاری خون با کنترل نسبی؛ آلبومینوری خفیف',
    plan: 'افزایش متفورمین به ۱۰۰۰ میلی‌گرم دو بار در روز، افزودن آملودیپین ۵ میلی‌گرم، ادامهٔ آتورواستاتین، مشاورهٔ رژیم و فعالیت بدنی، ارجاع چشم‌پزشکی، تکرار آزمایش پس از ۳ ماه',
    followUp: 'ویزیت پیگیری و آموزش رژیم',
    vitals: { bpSys: 138, bpDia: 88, hr: 78, rr: 16, temp: 36.5, spo2: 97, pain: 0 },
  });
  problem(zahra, 'دیابت نوع ۲', 'active', '2018-04-01', 'تشخیص از ۱۳۹۷');
  problem(zahra, 'فشار خون بالا', 'active', '2015-09-01', 'آملودیپین اضافه شد — نیازمند مرور');
  problem(zahra, 'دی‌س‌لیپیدمی', 'active', '2020-02-01');
  rx(zahra, { drug: 'متفورمین', dose: '۵۰۰ میلی‌گرم', freq: '۲ بار در روز همراه غذا', started: iso(-400), status: 'cancelled', note: 'دوز افزایش یافت' });
  rx(zahra, { drug: 'متفورمین', dose: '۱۰۰۰ میلی‌گرم', freq: '۲ بار در روز همراه غذا', started: iso(-14) });
  rx(zahra, { drug: 'لوزارتان', dose: '۵۰ میلی‌گرم', freq: 'هر شب', started: iso(-300) });
  rx(zahra, { drug: 'آملودیپین', dose: '۵ میلی‌گرم', freq: 'هر شب', started: iso(-14) });
  rx(zahra, { drug: 'آتورواستاتین', dose: '۲۰ میلی‌گرم', freq: 'هر شب', started: iso(-200) });
  referral(zahra, 'specialist', 'چشم‌پزشکی', 'معاینهٔ ته‌چشم — بررسی رتینوپاتی دیابتی', iso(-14), 'بدون رتینوپاتی؛ مرور سالانه');
  plan(zahra, 'آزمایش قند و چربی خون', 90, iso(-14));
  insertShare({ patientId: zahra, itemId: null, sharedBy: saraUser, title: 'مراقبت از پا در دیابت', content: 'هر روز پاها را از نظر زخم، ترک و قرمزی بررسی کنید. کفش نرم و جوراب نخی بپوشید؛ پا را با آب داغ نشویید و پینه را خودتان برندارید.', sourcesJson: '[]' });
  history(zahra, {
    chiefComplaint: { category: 'chronic_followup', course: 'stable', symptoms: [] },
    pastMedical: { items: ['diabetes', 'hypertension', 'dyslipidemia', 'obesity_metabolic'], noneKnown: false, unclear: false },
    surgical: { surgeries: 'no', hospitalizations: 'no', trauma: 'no', transfusion: 'no', vaccination: 'unknown' },
    medications: {
      status: 'yes', adherence: 'as_prescribed',
      entries: [
        { name: 'متفورمین', dose: '۱۰۰۰ میلی‌گرم', frequency: '۲ بار در روز', kind: 'prescription' },
        { name: 'لوزارتان', dose: '۵۰ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' },
        { name: 'آملودیپین', dose: '۵ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' },
        { name: 'آتورواستاتین', dose: '۲۰ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' },
      ],
    },
    allergies: { status: 'has', entries: [{ allergen: 'پنی‌سیلین', category: 'drug', reaction: 'urticaria', severity: 'moderate', note: 'کهیر پس از آموکسی‌سیلین در ۱۳۹۸' }] },
    family: { entries: [{ condition: 'diabetes', relation: 'parent', ageAtOnset: '' }, { condition: 'hypertension', relation: 'sibling', ageAtOnset: '' }], noneKnown: false, unclear: false },
    social: { smoking: 'never', alcohol: 'no', substances: 'no', activity: 'low', diet: 'needs_review', sleep: 'satisfactory', occupation: 'معلم بازنشسته' },
    ros: { endocrine: { status: 'positive', symptoms: ['excessive_thirst', 'frequent_urination'] }, general: { status: 'positive', symptoms: ['fatigue'] } },
    womensHealth: { pregnancyStatus: 'not_pregnant' },
    historyMeta: { source: 'patient', reliability: 'reliable' },
  });
  invoice(zahra, [{ description: 'ویزیت عمومی', qty: 1, unitPrice: 250000 }], 'issued', iso(-30));
  invoice(zahra, [{ description: 'ویزیت عمومی', qty: 1, unitPrice: 250000 }], 'issued', iso(-14));
  file(zahra, 'جواب آزمایش خون', 'اسکن', 'document_scanner', 'lab');
  file(zahra, 'عکس معاینهٔ پا', 'تصویر بالینی', 'photo_camera', 'photo');
  appt(zahra, iso(-5), '09:30', 'آموزش رژیم', 'cancelled');
  appt(zahra, iso(-3), '15:00', 'آموزش رژیم', 'no_show');
  appt(zahra, iso(6), '11:00', 'ویزیت پیگیری و آموزش رژیم', 'scheduled');
  txn(zahra, 'دریافت بابت ویزیت', 'کارتخوان', 250000, 'in', iso(-30));
  txn(zahra, 'دریافت بابت ویزیت', 'نقدی', 250000, 'in', iso(-14));
  // پیش‌پرداختِ نوبت آموزش رژیم و بازپرداختش پس از لغو — هر دو طرف دفتر.
  txn(zahra, 'پیش‌پرداخت نوبت آموزش رژیم', 'نقدی', 50000, 'in', iso(-6));
  txn(zahra, 'عودت پیش‌پرداخت نوبت لغوشده', 'نقدی', 50000, 'out', iso(-5));

  // ===================== بیمار ۲: دیس‌لیپیدمی + سرفهٔ اخیر، سیگاری =====================
  const reza = addPatient({ name: 'علیرضا احمدی', nid: '0451239876', birth: '1980-03-02', sex: 'مرد', phone: '09354445566', address: 'کرج، عظیمیه', job: 'مهندس عمران', insurerId: tamin, insNo: 'TA-9981234', insExp: iso(14), referrer: 'معرفی دوست', note: 'سیگاری — مشاورهٔ ترک در دستور کار.' });
  legacy(reza, {
    conditions: ['چربی خون بالا'],
    medications: ['آتورواستاتین ۲۰'],
    history: [{ title: 'مشاورهٔ ترک سیگار — بار اول', date: iso(-120) }],
  });
  const rezaAppt1 = appt(reza, iso(-120), '17:00', 'مشاورهٔ ترک سیگار', 'done', omidStaff);
  const rezaVisit1 = visit(reza, {
    appointmentId: rezaAppt1, date: iso(-120), time: '17:00', doctorId: omidStaff, cc: 'مشاورهٔ ترک سیگار',
    note: 'مصرف روزانه ۱۰ عدد از سال ۱۳۸۴. آمادگی برای ترک: متوسط.',
    exam: 'صداهای تنفسی طبیعی. بدون خرخش.',
    assessment: 'مصرف سیگار؛ چربی خون بالا',
    plan: 'آزمایش چربی، مشاورهٔ ترک سیگار، پیگیری در سه ماه',
    followUp: 'مرور جواب آزمایش',
    vitals: { bpSys: 132, bpDia: 86, hr: 76, rr: 16, temp: 36.7, spo2: 97, pain: 0 },
  });
  // پانل نخست: در ویزیت ۲ مرور شده («دی‌س‌لیپیدمی با کنترل نامطلوب» بر پایهٔ همین جواب‌ها).
  const rezaFirstReview = { at: `${iso(-10)} 17:20` };
  lab(reza, { title: 'کلسترول توتال', key: 'cholesterol_total', value: 245, unit: 'mg/dL', low: 0, high: 200, abnormal: true, ordered: iso(-120), encounterId: rezaVisit1,
    review: { ...rezaFirstReview, action: 'action_needed', note: 'بالاتر از هدف؛ آتورواستاتین شروع شد.' } });
  lab(reza, { title: 'کلسترول LDL', key: 'cholesterol_ldl', value: 165, unit: 'mg/dL', low: 0, high: 100, abnormal: true, ordered: iso(-120),
    review: { ...rezaFirstReview, action: 'action_needed', note: 'بالاتر از هدف؛ آتورواستاتین شروع شد.' } });
  const rezaAppt2 = appt(reza, iso(-10), '17:20', 'ویزیت سرفه', 'done', omidStaff);
  const rezaVisit2 = visit(reza, {
    appointmentId: rezaAppt2, date: iso(-10), time: '17:20', doctorId: omidStaff, cc: 'سرفهٔ خشک از ۱۰ روز پیش',
    note: 'بدون تب و تنگی نفس؛ سرفه بیشتر شب‌ها. کار در محیط سرد و گرد‌وغبار.',
    exam: 'صداهای تنفسی طبیعی و بدون خرخش. گلو قرمز، بدون ترشح چرکی. SpO₂ ۹۶٪.',
    assessment: 'برونشیت حاد ویروسی؛ دی‌س‌لیپیدمی با کنترل نامطلوب؛ مصرف سیگار',
    plan: 'استراحت و مایعات کافی؛ ایبوپروفن در صورت درد یا تب و همراه غذا؛ ادامهٔ آتورواستاتین؛ رادیوگرافی قفسهٔ سینه اگر سرفه بیش از ۳ هفته طول کشید',
    followUp: 'مراجعه در صورت تداوم سرفه بیش از ۳ هفته، تنگی نفس یا خون در خلط',
    vitals: { bpSys: 128, bpDia: 82, hr: 80, rr: 16, temp: 37.0, spo2: 96, pain: 0 },
  });
  // پانل تکراری همان روز: هنوز بررسی نشده — نوبت «مرور چربی خون» (۳۰ روز بعد)
  // منتظر آن است. این تنها پنلِ بازصفهٔ بررسی در کل دادهٔ نمونه است.
  const rezaOrdered = iso(-10);
  lab(reza, { title: 'کلسترول توتال', key: 'cholesterol_total', value: 236, unit: 'mg/dL', low: 0, high: 200, abnormal: true, ordered: rezaOrdered, encounterId: rezaVisit2 });
  lab(reza, { title: 'کلسترول LDL', key: 'cholesterol_ldl', value: 158, unit: 'mg/dL', low: 0, high: 100, abnormal: true, ordered: rezaOrdered });
  lab(reza, { title: 'کلسترول HDL', key: 'cholesterol_hdl', value: 38, unit: 'mg/dL', low: 45, high: 200, abnormal: true, ordered: rezaOrdered });
  lab(reza, { title: 'تری‌گلیسیرید', key: 'triglycerides', value: 286, unit: 'mg/dL', low: 0, high: 150, abnormal: true, ordered: rezaOrdered });
  problem(reza, 'دی‌س‌لیپیدمی', 'active', iso(-120), 'شروع آتورواستاتین پس از آزمایش');
  problem(reza, 'مصرف سیگار', 'active', '2005-01-01', 'روزانه ۱۰ عدد؛ مشاورهٔ ترک در جریان');
  problem(reza, 'برونشیت حاد', 'active', iso(-10), 'مرور در صورت تداوم بیش از ۳ هفته');
  rx(reza, { drug: 'آتورواستاتین', dose: '۲۰ میلی‌گرم', freq: 'هر شب', started: iso(-118), encounterId: rezaVisit1 });
  rx(reza, { drug: 'ایبوپروفن', dose: '۴۰۰ میلی‌گرم', freq: 'هر ۸ ساعت همراه غذا', days: 5, started: iso(-10), encounterId: rezaVisit2, note: 'فقط در صورت درد یا تب' });
  referral(reza, 'imaging', 'رادیوگرافی قفسهٔ سینه', 'در صورت تداوم سرفه بیش از ۳ هفته — بیمار سیگاری', iso(-9));
  insertShare({ patientId: reza, itemId: null, sharedBy: saraUser, title: 'ترک سیگار — گام‌های اول', content: 'یک تاریخ مشخص برای ترک انتخاب کنید، سیگار و فندک را از محیط کار و خانه دور کنید و در هفتهٔ اول از جایگزین نیکوتین کمک بگیرید.', sourcesJson: '[]' });
  history(reza, {
    chiefComplaint: { category: 'respiratory', onset: 'gradual', course: 'stable', severity: 3, durationValue: 10, durationUnit: 'day', timing: 'nocturnal', note: 'سرفهٔ خشک، بیشتر شب‌ها' },
    pastMedical: { items: ['dyslipidemia'], itemDetails: [{ item: 'dyslipidemia', yearDiagnosed: '2026', status: 'active', note: '' }], noneKnown: false, unclear: false },
    medications: { status: 'yes', entries: [{ name: 'آتورواستاتین', dose: '۲۰ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' }], adherence: 'as_prescribed' },
    allergies: { status: 'none' },
    family: { entries: [{ condition: 'early_heart_disease', relation: 'parent', ageAtOnset: '' }], noneKnown: false, unclear: false },
    social: { smoking: 'current', smokingDetail: 'روزی ۱۰ عدد', packYears: 10.5, alcohol: 'no', substances: 'no', activity: 'low', diet: 'needs_review', sleep: 'satisfactory', occupation: 'مهندس عمران' },
    ros: { respiratory: { status: 'positive', symptoms: ['cough'] }, general: { status: 'not_reported' } },
    historyMeta: { source: 'patient', reliability: 'reliable' },
  }, 2);
  appt(reza, iso(0), '17:20', 'ویزیت پیگیری سرفه', 'scheduled', omidStaff);
  appt(reza, iso(30), '10:00', 'مرور چربی خون', 'scheduled');
  txn(reza, 'دریافت بابت ویزیت', 'کارتخوان', 100000, 'in', iso(-120), omidStaff);
  txn(reza, 'دریافت بابت ویزیت', 'نقدی', 100000, 'in', iso(-10), omidStaff);

  // ===================== بیمار ۳: بارداری =====================
  const narges = addPatient({ name: 'نرگس محمدی', nid: '0079331245', birth: '1997-08-19', sex: 'زن', phone: '09197778899', address: 'تهران، نارمک', job: 'کارمند', insurerId: null, insNo: null, insExp: null, referrer: 'معرفی دوست', note: 'بدون بیمهٔ تکمیلی.' });
  legacy(narges, {
    medications: ['فولیک اسید', 'قرص آهن'],
    history: [{ title: 'تأیید بارداری', date: iso(-98) }, { title: 'کم‌خونی آهن‌کم — شروع قرص آهن', date: iso(-39) }],
  });
  // آخرین قاعدگی = iso(-118): در ویزیت (iso(-20)) دقیقاً ۱۴ هفته، و «هفتهٔ ۱۸»
  // روز iso(+8) می‌شود — همان نوبت پیگیری. سونوگرافی در پنجرهٔ ۱۸ تا ۲۰ هفته.
  const nargesOrdered = iso(-41);
  const nargesReview = { at: `${iso(-20)} 12:00` }; // ویزیت: «کم‌خونی آهن‌کم خفیف» بر پایهٔ همین جواب‌ها
  lab(narges, { title: 'هموگلوبین', key: 'hemoglobin', value: 11.2, unit: 'g/dL', low: 11.5, high: 16, abnormal: true, ordered: nargesOrdered,
    review: { ...nargesReview, action: 'action_needed', note: 'کم‌خونی آهن‌کم؛ قرص آهن شروع شد.' } });
  lab(narges, { title: 'فریتین', key: 'ferritin', value: 14, unit: 'ng/mL', low: 15, high: 150, abnormal: true, ordered: nargesOrdered,
    review: { ...nargesReview, action: 'action_needed', note: 'فریتین پایین؛ قرص آهن شروع شد، تکرار پس از ۸ هفته.', followup: addDays(iso(-20), 56) } });
  lab(narges, { title: 'TSH', key: 'tsh', value: 2.1, unit: 'mIU/L', low: 0.4, high: 4, ordered: nargesOrdered,
    review: { ...nargesReview, action: 'no_action', note: 'طبیعی.' } });
  const nargesAppt = appt(narges, iso(-20), '12:00', 'ویزیت بارداری', 'done');
  visit(narges, {
    appointmentId: nargesAppt, date: iso(-20), time: '12:00', cc: 'مرور بارداری',
    note: 'تهوع صبحگاهی خفیف. بدون لکه‌بینی و بدون درد شکم. حرکت جنین هنوز احساس نمی‌شود.',
    exam: 'وزن ۶۲ کیلوگرم (افزایش ۱ کیلوگرم). رحم متناسب با هفتهٔ ۱۴.',
    assessment: 'بارداری تک‌قلو، هفتهٔ ۱۴ — طبیعی؛ کم‌خونی آهن‌کم خفیف',
    plan: 'ادامهٔ فولیک اسید و قرص آهن، سونوگرافی جنین در هفتهٔ ۱۸ تا ۲۰، مرور در هفتهٔ ۱۸',
    followUp: 'مراجعهٔ فوری در صورت خونریزی، درد شکم یا ترشح مایعات',
    vitals: { bpSys: 110, bpDia: 70, hr: 72, rr: 16, temp: 36.5, spo2: 99, pain: 0 },
  });
  problem(narges, 'بارداری', 'active', iso(-118), 'هفتهٔ ۱۴ در ویزیت — بر پایهٔ آخرین قاعدگی');
  problem(narges, 'کم‌خونی آهن‌کم', 'active', iso(-39), 'در درمان با قرص آهن');
  rx(narges, { drug: 'فولیک اسید', dose: '۱ میلی‌گرم', freq: 'روزانه یک عدد', started: iso(-70) });
  rx(narges, { drug: 'فروس سولفات', dose: '۲۰۰ میلی‌گرم', freq: 'روزانه یک عدد', started: iso(-39), note: 'به‌همراه ویتامین C و با معدهٔ خالی در صورت تحمل' });
  imaging(narges, { title: 'سونوگرافی جنین (هفتهٔ ۱۸ تا ۲۰)', ordered: iso(-20), expected: iso(14) });
  history(narges, {
    chiefComplaint: { category: 'checkup', course: 'stable' },
    pastMedical: { noneKnown: true },
    medications: {
      status: 'yes', adherence: 'as_prescribed',
      entries: [
        { name: 'فولیک اسید', dose: '۱ میلی‌گرم', frequency: 'روزانه', kind: 'supplement' },
        { name: 'فروس سولفات', dose: '۲۰۰ میلی‌گرم', frequency: 'روزانه', kind: 'prescription' },
      ],
    },
    allergies: { status: 'none' },
    family: { noneKnown: true },
    social: { smoking: 'never', alcohol: 'no', substances: 'no', activity: 'moderate', diet: 'needs_review', sleep: 'problematic', occupation: 'کارمند' },
    ros: { gastrointestinal: { status: 'positive', symptoms: ['nausea'] } },
    womensHealth: { pregnancyStatus: 'pregnant', lmpApprox: 'حدود ۱۴ هفته پیش', menopauseStatus: 'pre', gravidity: 1, parity: 0 },
    historyMeta: { source: 'patient', reliability: 'reliable' },
  }, 2);
  invoice(narges, [{ description: 'ویزیت عمومی', qty: 1, unitPrice: 250000 }], 'issued', iso(-20));
  appt(narges, iso(8), '12:00', 'مرور بارداری — هفتهٔ ۱۸', 'scheduled');
  txn(narges, 'دریافت بابت ویزیت', 'کارتخوان', 250000, 'in', iso(-20));

  // ===================== بیمار ۴: نارسایی قلبی + بیماری مزمن کلیه، بستری =====================
  const hossein = addPatient({ name: 'حسین عبداللهی', nid: '0062119384', birth: '1958-07-11', sex: 'مرد', phone: '09301239876', address: 'تهران، تهرانپارس', job: 'بازنشسته', insurerId: asia, insNo: 'AS-55217', insExp: '2027-06-20', insCeiling: 40000000, referrer: '', note: 'سقف بیمهٔ تکمیلی بالاتر (۴۰ میلیون) طبق توافق.' });
  legacy(hossein, {
    conditions: ['نارسایی قلبی', 'بیماری مزمن کلیه', 'فیبریلاسیون دهلیزی'],
    medications: ['وارفارین ۵', 'کارودیلول ۶/۲۵', 'فوروزماید ۸۰', 'لوزارتان ۲۵'],
    history: [{ title: 'بستری به دلیل تشدید نارسایی قلبی', date: iso(-300) }],
  });
  // ویزیت ۱ (۴۰ روز پیش): عفونت تنفسی — دورهٔ آنتی‌بیوتیکش تمام شده است.
  const hosseinAppt1 = appt(hossein, iso(-40), '09:00', 'ویزیت سرفه و تب', 'done');
  const hosseinVisit1 = visit(hossein, {
    appointmentId: hosseinAppt1, date: iso(-40), time: '09:00', cc: 'سرفه با خلط و تب کم‌درجه از ۵ روز پیش',
    note: 'بدون درد قفسهٔ سینه. تنگی نفس همانند همیشگی.',
    exam: 'گلو قرمز. شنود ریه: بدون صدای اضافهٔ جدید.',
    assessment: 'عفونت دستگاه تنفسی تحتانی خفیف روی زمینهٔ نارسایی قلبی',
    plan: 'آموکسی‌سیلین ۵۰۰ میلی‌گرم هر ۸ ساعت به مدت ۷ روز، ادامهٔ داروهای قلبی، استامینوفن در صورت تب یا درد (در این بیمار NSAID نه)، کنترل INR در طول آنتی‌بیوتیک، رادیوگرافی قفسهٔ سینه',
    followUp: 'مراجعه در صورت تشدید تنگی نفس یا تب بالا',
    vitals: { bpSys: 118, bpDia: 70, hr: 72, rr: 20, temp: 38.0, spo2: 93, pain: 0 },
  });
  // ویزیت ۲ (دیروز): تشدید — پذیرش و بستری کوتاه.
  const hosseinAppt2 = appt(hossein, iso(-1), '09:15', 'ویزیت و پذیرش', 'done');
  const hosseinVisit2 = visit(hossein, {
    appointmentId: hosseinAppt2, date: iso(-1), time: '09:15', cc: 'تنگی نفس در فعالیت سبک و تورم پاها',
    note: 'افزایش وزن ۳ کیلوگرم در یک هفته. سرفهٔ شبانه؛ خواب با دو بالش. ادرار کمتر از همیشه.',
    exam: 'خرخش در دو قاعدهٔ ریه. ادم ۲+ در دو اندام تحتانی. ورید گردنی بالا. SpO₂ ۹۲٪ در هوای اتاق.',
    assessment: 'تشدید نارسایی قلبی؛ بیماری مزمن کلیه — مرحلهٔ ۳؛ فیبریلاسیون دهلیزی تحت کنترل',
    plan: 'بستری کوتاه در اتاق مشاهده، راه وریدی فقط برای تزریق دارو (بدون حجم اضافی — بیمار پرحجم است)، دوز دیورتیک دو برابر شد، کنترل الکترولیت و عملکرد کلیه، نوار قلب',
    followUp: 'مرور روزانه؛ تحویل وضعیت در پایان شیفت',
    vitals: { bpSys: 112, bpDia: 68, hr: 88, rr: 24, temp: 36.9, spo2: 92, pain: 0 },
  });
  const hosseinOrdered = iso(-1);
  // جواب‌ها (سریع، همان روز) عصر رسیده و در تحویل شیفت عصر بررسی شده‌اند.
  const hosseinReview = { at: `${iso(-1)} 20:00`, received: `${iso(-1)} 17:00` };
  lab(hossein, { title: 'کراتینین', key: 'creatinine', value: 1.6, unit: 'mg/dL', low: 0.6, high: 1.2, abnormal: true, ordered: hosseinOrdered, encounterId: hosseinVisit2,
    review: { ...hosseinReview, action: 'followup', note: 'نسبت به قبل بالاتر؛ هم‌زمان با دیورتیک تکرار شود.', followup: iso(1) } });
  lab(hossein, { title: 'اوره (BUN)', key: 'bun', value: 48, unit: 'mg/dL', low: 7, high: 20, abnormal: true, ordered: hosseinOrdered,
    review: { ...hosseinReview, action: 'no_action', note: 'هم‌خوان با احتقان و کاهش ادرار؛ با درمان پیگیری می‌شود.' } });
  lab(hossein, { title: 'پتاسیم', key: 'potassium', value: 4.3, unit: 'mmol/L', low: 3.5, high: 5.1, ordered: hosseinOrdered,
    review: { ...hosseinReview, action: 'no_action', note: 'طبیعی؛ روی وارفارین و دیورتیک پایش می‌شود.' } });
  lab(hossein, { title: 'سدیم', key: 'sodium', value: 133, unit: 'mmol/L', low: 135, high: 145, abnormal: true, ordered: hosseinOrdered,
    review: { ...hosseinReview, action: 'repeat', note: 'هیپوناترمی رقیق‌شدگی؛ با بهبود احتقان تکرار شود.', followup: iso(2) } });
  lab(hossein, { title: 'هموگلوبین', key: 'hemoglobin', value: 10.8, unit: 'g/dL', low: 13, high: 17, abnormal: true, ordered: hosseinOrdered,
    review: { ...hosseinReview, action: 'followup', note: 'آنمی؛ پس از تثبیت وضعیت، بررسی علت (آهن، B12، احتمال خونریزی گوارشی با وارفارین).' } });
  imaging(hossein, { title: 'رادیوگرافی قفسهٔ سینه', ordered: iso(-40), expected: iso(-38), encounterId: hosseinVisit1, note: 'انجام نشده — در پیگیری یادآوری شود' });
  problem(hossein, 'نارسایی قلبی', 'active', '2019-01-01', 'فشار پمپاژ بطن چپ (EF) ۳۵٪ در اکوی ۱۴۰۳');
  problem(hossein, 'بیماری مزمن کلیه', 'active', '2021-06-01', 'مرحلهٔ ۳');
  problem(hossein, 'فیبریلاسیون دهلیزی', 'controlled', '2020-03-01', 'تحت درمان با وارفارین');
  rx(hossein, { drug: 'وارفارین', dose: '۵ میلی‌گرم', freq: 'هر شب', started: iso(-2000), note: 'INR هدف ۲ تا ۳ — کنترل ماهانه' });
  rx(hossein, { drug: 'کارودیلول', dose: '۶/۲۵ میلی‌گرم', freq: '۲ بار در روز', started: iso(-1500) });
  rx(hossein, { drug: 'لوزارتان', dose: '۲۵ میلی‌گرم', freq: 'هر شب', started: iso(-1500) });
  rx(hossein, { drug: 'فوروزماید', dose: '۴۰ میلی‌گرم', freq: 'صبح‌ها', started: iso(-800), status: 'cancelled', note: 'دوز دو برابر شد' });
  rx(hossein, { drug: 'فوروزماید', dose: '۸۰ میلی‌گرم', freq: 'صبح‌ها', started: iso(-1) });
  rx(hossein, { drug: 'آموکسی‌سیلین', dose: '۵۰۰ میلی‌گرم', freq: 'هر ۸ ساعت', days: 7, started: iso(-40), encounterId: hosseinVisit1, note: 'دورهٔ ۷ روزه' });
  const oldAdmission = insertAdmission({ patientId: hossein, admittingDoctorId: saraUser, ward: 'اتاق مشاهده ۲', reason: 'تنگی نفس و ادم اندام تحتانی', admittedAt: iso(-300) });
  insertHandover(oldAdmission, saraUser, 'morning', 'پذیرش شد؛ دیورتیک وریدی و ثبت وزن روزانه. پاسخ خوب به درمان.');
  dischargeAdmission(oldAdmission, iso(-296), 'بهبود علائم؛ وزن ۴ کیلوگرم کم شد. وزن خشک (بدون احتقان) ۷۴ کیلوگرم — در صورت افزایش ۲ کیلوگرمی در ۳ روز مراجعه. ادامهٔ داروها.');
  const admission = insertAdmission({ patientId: hossein, admittingDoctorId: saraUser, ward: 'اتاق مشاهده ۱', reason: 'تنگی نفس در فعالیت سبک و ادم اندام تحتانی', admittedAt: iso(-1) });
  // بیمارِ پرحجمِ هیپوناترمیک حجم وریدی نمی‌گیرد: رگ فقط برای تزریق دارو باز
  // می‌ماند (نمک طبیعی، سرعت بسیار کم). «سرم نیمه‌نرمال» برای این بیمار غلط بود.
  insertHandover(admission, saraUser, 'morning', 'پذیرش شد. راه وریدی با سرم نمکی طبیعی، فقط برای باز نگه‌داشتن رگ و با سرعت بسیار کم — بیمار پرحجم است و حجم اضافی نمی‌گیرد. فوروزماید ۴۰ میلی‌گرم وریدی. نمونهٔ خون برای کراتینین، الکترولیت و هموگلوبین فرستاده شد. ادرار کافی.');
  insertHandover(admission, saraUser, 'evening', 'SpO₂ ۹۴٪ با اکسیژن ۲ لیتر. جواب آزمایش رسید و پزشک بررسی کرد: کراتینین ۱٫۶، اوره ۴۸، پتاسیم ۴٫۳، سدیم ۱۳۳، هموگلوبین ۱۰٫۸. دیورتیک ساعت ۱۸ داده شد؛ ادرار ۸۰۰ سی‌سی. وزن فردا صبح خالی‌معده.');
  history(hossein, {
    pastMedical: { items: ['heart_failure', 'arrhythmia', 'ckd'], noneKnown: false, unclear: false },
    surgical: { surgeries: 'no', hospitalizations: 'yes', hospNote: 'دو بستری به دلیل تشدید نارسایی قلبی', trauma: 'no', transfusion: 'no', vaccination: 'unknown' },
    medications: {
      status: 'yes', adherence: 'sometimes_forgets',
      entries: [
        { name: 'وارفارین', dose: '۵ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' },
        { name: 'کارودیلول', dose: '۶/۲۵ میلی‌گرم', frequency: '۲ بار در روز', kind: 'prescription' },
        { name: 'فوروزماید', dose: '۸۰ میلی‌گرم', frequency: 'صبح‌ها', kind: 'prescription' },
        { name: 'لوزارتان', dose: '۲۵ میلی‌گرم', frequency: 'هر شب', kind: 'prescription' },
      ],
    },
    allergies: { status: 'none' },
    family: { entries: [{ condition: 'early_heart_disease', relation: 'parent', ageAtOnset: '' }], noneKnown: false, unclear: false },
    social: { smoking: 'former', smokingDetail: 'ترک از ۱۳۸۰ — پیش‌تر روزی یک بسته', alcohol: 'no', substances: 'no', activity: 'low', diet: 'needs_review', sleep: 'problematic', occupation: 'بازنشسته' },
    ros: {
      cardiovascular: { status: 'positive', symptoms: ['leg_swelling', 'exercise_intolerance'] },
      respiratory: { status: 'positive', symptoms: ['shortness_of_breath', 'cough'] },
    },
    note: 'شرح حال را همسر بیمار اعلام کرد؛ بیمار در زمان پرسش خسته بود.',
    historyMeta: { source: 'family', reliability: 'partially_reliable' },
  });
  invoice(hossein, [{ description: 'ویزیت عمومی', qty: 1, unitPrice: 250000 }, { description: 'سرم‌درمانی', qty: 1, unitPrice: 350000 }, { description: 'نوار قلب در مطب', qty: 1, unitPrice: 150000 }], 'draft', iso(-1));
  file(hossein, 'نوار قلب — پذیرش', 'اسکن', 'document_scanner', 'scan');
  txn(hossein, 'دریافت بابت ویزیت', 'کارتخوان', 250000, 'in', iso(-40));
  txn(hossein, 'دریافت بابت ویزیت', 'نقدی', 250000, 'in', iso(-1));

  // ===================== بیمار ۵: کودک با آسم =====================
  const fatemeh = addPatient({ name: 'فاطمه اکبری', nid: '0079556677', birth: '2017-03-08', sex: 'زن', phone: '09126667788', address: 'تهران، ونک', job: 'دانش‌آموز', insurerId: dana, insNo: 'DN-330091', insExp: '2027-01-10', insCeiling: 15000000, referrer: 'مادر (بیمار قبلی)', note: 'کودک — نیاز به همراهی والدین.' });
  legacy(fatemeh, {
    conditions: ['آسم'],
    allergies: ['سولفامید'],
    medications: ['سالبوتامول (اسپیر نجات‌دهنده)'],
    history: [{ title: 'شروع خس‌خس شبانه — شروع اسپیر', date: '2022-10-01' }],
  });
  const fatemehAppt = appt(fatemeh, iso(-3), '17:30', 'ویزیت سرفه و خس‌خس', 'done');
  const fatemehVisit = visit(fatemeh, {
    appointmentId: fatemehAppt, date: iso(-3), time: '17:30', cc: 'سرفه و خس‌خس از ۳ روز پیش',
    note: 'تب ۳۸٫۲ شب گذشته که با تب‌بر کنترل شد. بی‌اشتهایی خفیف. بدون تنگی نفس در زمان معاینه. سابقهٔ بستری ندارد.',
    exam: 'ترشح چرکی روی لوزه‌ها و قرمزی گلو. غدد لنفاوی گردنی حساس. وزوز بازدمی در دو ریه. گوش‌ها طبیعی.',
    assessment: 'آمیگدالیت حاد (احتمال باکتریایی)؛ تشدید خفیف آسم',
    plan: 'آموکسی‌سیلین ۲۵۰ میلی‌گرم هر ۸ ساعت به مدت ۱۰ روز — دورهٔ کامل برای پیشگیری از تب روماتیسمی؛ سالبوتامول ۲ پاف در صورت نیاز (هر ۴ تا ۶ ساعت)؛ تب‌بر بر پایهٔ استامینوفن طبق وزن؛ مایعات کافی',
    followUp: 'معاینهٔ مجدد پس از پایان آنتی‌بیوتیک — مراجعهٔ فوری در صورت تشدید تنگی نفس، بی‌نوشی یا تداوم تب بیش از ۳ روز',
    vitals: { bpSys: 100, bpDia: 62, hr: 104, rr: 26, temp: 38.0, spo2: 96, pain: 2 },
  });
  problem(fatemeh, 'آسم', 'active', '2022-10-01', 'تشخیص در ۵ سالگی؛ بدون بستری');
  problem(fatemeh, 'آمیگدالیت حاد', 'active', iso(-3), 'درمان ۱۰ روزه — مرور پس از پایان دوره');
  rx(fatemeh, { drug: 'سالبوتامول', dose: '۱۰۰ میکروگرم', freq: '۲ پاف در صورت نیاز (هر ۴ تا ۶ ساعت)', started: iso(-900), note: 'اسپیر نجات‌دهنده — با سپیسِر' });
  // فارنژیت استرپتوکوکی: ۱۰ روز — نه ۷ روز (پیشگیری از تب روماتیسمی).
  rx(fatemeh, { drug: 'آموکسی‌سیلین', dose: '۲۵۰ میلی‌گرم', freq: 'هر ۸ ساعت', days: 10, started: iso(-3), encounterId: fatemehVisit, note: 'دورهٔ کامل ۱۰ روزه — پیشگیری از تب روماتیسمی' });
  insertShare({ patientId: fatemeh, itemId: null, sharedBy: saraUser, title: 'استفادهٔ صحیح از اسپیر و سپیسِر', content: 'قبل از استفاده شیک بزنید. بازدم کامل، دهانهٔ اسپیر را در دهان قرار دهید، هم‌زمان با دم یک پاف بدهید و ۱۰ ثانیه نفس را نگه دارید. پس از هر استفاده دهان را بشویید.', sourcesJson: '[]' });
  history(fatemeh, {
    pastMedical: { items: ['asthma'], noneKnown: false, unclear: false },
    medications: { status: 'yes', entries: [{ name: 'سالبوتامول', dose: '۱۰۰ میکروگرم', frequency: 'در صورت نیاز', kind: 'prescription' }], adherence: 'as_prescribed' },
    allergies: { status: 'has', entries: [{ allergen: 'سولفامید', category: 'drug', reaction: 'urticaria', severity: 'mild', note: 'کهیر خفیف در ۱۴۰۱' }] },
    family: { entries: [{ condition: 'other_major', relation: 'parent', ageAtOnset: '' }], noneKnown: false, unclear: false },
    social: { smoking: 'never', alcohol: 'no', substances: 'no', activity: 'moderate', diet: 'balanced', sleep: 'satisfactory', occupation: 'دانش‌آموز' },
    ros: {
      general: { status: 'positive', symptoms: ['fever', 'appetite_loss'] },
      eyes_ears_throat: { status: 'positive', symptoms: ['sore_throat'] },
      respiratory: { status: 'positive', symptoms: ['cough', 'wheeze'] },
    },
    note: 'شرح حال را مادر بیمار اعلام کرد.',
    historyMeta: { source: 'family', reliability: 'reliable' },
  });
  appt(fatemeh, iso(11), '17:30', 'معاینهٔ مجدد پس از آنتی‌بیوتیک', 'scheduled');
  txn(fatemeh, 'دریافت بابت ویزیت', 'کارتخوان', 50000, 'in', iso(-3));

  db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(MARKER);
  db.exec('COMMIT');
  committed = true;
  console.log('✅ داده‌های نمونه با موفقیت اضافه شد.');
  const c = (t) => db.prepare('SELECT COUNT(*) n FROM ' + t).get().n;
  console.log(`   بیماران:${c('patients')}  ویزیت‌ها:${c('encounters')}  شرح حال:${c('patient_medical_history')}  نسخه‌ها:${c('prescriptions')}  مسائل:${c('patient_problems')}  آزمایش‌ها:${c('service_requests')}  ارجاع‌ها:${c('referrals')}  بستری:${c('inpatient_admissions')}  فاکتورها:${c('invoices')}  نوبت‌ها:${c('appointments')}  تراکنش‌ها:${c('transactions')}  فایل‌ها:${c('patient_files')}`);
} catch (e) {
  // «committed» is set the moment COMMIT returns: an error AFTER it (in the
  // summary print) must not undo a successful run by deleting its images.
  if (!committed) {
    // A transaction that never opened has nothing to roll back — a bare
    // ROLLBACK would throw «cannot rollback» and hide the real error. The
    // rollback's own failure is reported, never thrown over the original.
    try {
      db.exec('ROLLBACK');
    } catch (rollbackErr) {
      console.error('ROLLBACK انجام نشد:', rollbackErr.message);
    }
    // Files live outside the transaction: whatever this run wrote goes again.
    for (const file of writtenFiles) fs.rmSync(file, { force: true });
    console.error(`   هیچ ردیفی ثبت نشد؛ ${writtenFiles.length} تصویر نوشته‌شده پاک شد.`);
  }
  console.error('خطا در افزودن داده نمونه:', e.message);
  // exitCode, not exit(): the lines above reach the console before the
  // process ends — process.exit() can cut them off on a Windows pipe.
  process.exitCode = 1;
}
