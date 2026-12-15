import crypto from 'node:crypto';
import db, { tx } from '../../db/index.js';
import { jalaliToIso, isValidJalaliDate, currentJalaliYear, toEnDigits } from '../../utils/jalaali.js';
import { validatePhone, validateNationalId, normalizeDigits } from '../../utils/validate.js';

// Patient bulk import from a CSV file (Excel users: Save As → «CSV UTF-8») —
// the logic behind POST /api/patients/import. routes/patients/import.js only
// does transport (multer, permission gate, mode dispatch, activity log).
// Two phases over the SAME analysis: previewImport() parses and validates
// every row and writes nothing; commitImport() re-runs it and inserts only
// the valid, non-duplicate rows inside ONE transaction.
//
// Validation reuse: the create route (routes/patients/demographics.js) keeps
// its wrappers (validateContact / jalaliDateError) module-private and is
// frozen for this feature, so this file calls the SAME exported validators
// those wrappers are built from — validatePhone / validateNationalId and
// jalaliToIso + isValidJalaliDate — with the same rules: empty is allowed, a
// non-empty value must validate, the stored value is the validator's
// normalized output, and the error texts are the validators' own. Sex follows
// the create route's rule (only 'مرد' stays 'مرد', everything else is 'زن')
// after the import-only synonyms below are mapped.
//
// Duplicates: the create route has no duplicate check and patients has no
// unique index on national_id/phone, so «duplicate» is defined here — a row
// whose normalized nationalId or phone equals an existing patient's (legacy
// values are normalized with the same normalizeDigits before comparing), or
// an earlier row of the same file.

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;

// A file-level rejection (not UTF-8, an .xlsx, no name column, too many
// rows…). status < 500 lets the app's error handler pass the Persian message
// through unchanged (SEC-02).
export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const SAVE_AS_HINT = 'در اکسل با «Save As» قالب «CSV UTF-8» را انتخاب و فایل را دوباره ذخیره کنید.';

// UTF-8 only (v1). xlsx/xlsm are ZIP containers (PK\x03\x04) and legacy .xls
// is OLE2 (D0 CF 11 E0) — named explicitly so the user knows what to do.
// TextDecoder drops one leading BOM itself; any leftover is stripped too.
function decodeCsv(buf) {
  const zip = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const ole = buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  if (zip || ole) throw new ImportError(`این فایل اکسل است، نه CSV. ${SAVE_AS_HINT}`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF+/, '');
  } catch {
    throw new ImportError(`کدگذاری فایل UTF-8 نیست. ${SAVE_AS_HINT}`);
  }
}

// Excel writes «CSV» with the Windows list separator: ',' on most systems,
// ';' or the Arabic '؛' under some regional settings. The candidate seen most
// often in the header line (outside quotes) wins; ',' by default.
const DELIMITERS = [',', ';', '\t', '؛'];
export function detectDelimiter(text) {
  const counts = new Map(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const ch of text.replace(/^[\r\n]+/, '')) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  return DELIMITERS.reduce((best, d) => (counts.get(d) > counts.get(best) ? d : best), ',');
}

const tooManyRows = (count) =>
  `حداکثر ${MAX_IMPORT_ROWS} ردیف در هر بار ورود مجاز است؛ این فایل ${count} ردیف دارد. فایل را به چند بخش تقسیم کنید.`;

// RFC 4180 subset: records end at CRLF, LF or a lone CR; a field that starts
// with '"' (leading spaces allowed) is quoted and may hold the delimiter,
// line breaks and doubled quotes ("" → "). Stray text after a closing quote
// and quotes inside an unquoted field stay literal (lenient, like Excel). An
// unterminated quote is a file-level error — silently folding the rest of the
// file into one cell would hide every later row. Cost stays bounded on a full
// 2 MB file: fields are sliced (never grown char by char), delimiter-only
// lines — Excel pads its used range with «,,,,» — share one empty record, and
// parsing stops past maxRecords non-blank records.
const BLANK = Object.freeze([]);
export function parseCsv(text, delimiter = ',', maxRecords = Infinity) {
  const records = [];
  const n = text.length;
  const atBreak = (k) => k >= n || text[k] === delimiter || text[k] === '\n' || text[k] === '\r';
  const blankLine = new RegExp(`[ ${delimiter.replace(/[\]\\^-]/g, '\\$&')}]*(?:\r\n|\n|\r)`, 'y');
  let record = [];
  let filled = 0;
  let i = 0;
  while (i < n) {
    blankLine.lastIndex = i;
    if (!record.length && blankLine.test(text)) {
      records.push(BLANK);
      i = blankLine.lastIndex;
      continue;
    }
    let j = i;
    while (text[j] === ' ') j++;
    let value = '';
    if (text[j] === '"') {
      let k = j + 1;
      for (;;) {
        const q = text.indexOf('"', k);
        if (q === -1) throw new ImportError('ساختار CSV نامعتبر است: یک گیومه (") باز مانده و بسته نشده است.');
        value += text.slice(k, q);
        k = q + 1;
        if (text[k] !== '"') break;
        value += '"';
        k++;
      }
      i = k;
    }
    let end = i;
    while (!atBreak(end)) end++;
    record.push(value + text.slice(i, end));
    i = end;
    if (text[i] === delimiter) {
      if (++i < n) continue;
      record.push(''); // «a,» at the very end: the empty last field
    } else if (i < n) {
      i += text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1;
    }
    if (++filled > maxRecords) throw new ImportError(tooManyRows(`بیش از ${maxRecords}`));
    records.push(record);
    record = [];
  }
  return records;
}

// Header aliases. Matching ignores case, spaces, ZWNJ/bidi marks, '_' and
// '-', and folds Arabic ي/ى/ك to Persian ی/ک (common in Excel files typed on
// an Arabic keyboard layout).
export const FIELD_ALIASES = {
  name: ['نام', 'نام و نام خانوادگی', 'name', 'full name'],
  nationalId: ['کد ملی', 'national id'],
  phone: ['تلفن', 'شماره تماس', 'موبایل', 'phone', 'mobile'],
  birthDate: ['تاریخ تولد', 'birth date'],
  sex: ['جنسیت', 'sex', 'gender'],
  address: ['نشانی', 'آدرس', 'address'],
  job: ['شغل', 'job'],
  insuranceNumber: ['کد بیمه', 'شماره بیمه', 'insurance number'],
};
const FIELDS = Object.keys(FIELD_ALIASES);

export function normKey(s) {
  return String(s ?? '')
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\s\u200B-\u200F\uFEFF_-]/g, '')
    .toLowerCase();
}

const ALIAS_TO_FIELD = new Map(FIELDS.flatMap((f) => FIELD_ALIASES[f].map((a) => [normKey(a), f])));
const MAX_COLUMNS = 100;

function mapHeader(record) {
  // Trailing untitled cells are Excel used-range padding, not columns.
  let length = record.length;
  while (length && !String(record[length - 1]).trim()) length--;
  if (length > MAX_COLUMNS) throw new ImportError(`سطر عنوان بیش از ${MAX_COLUMNS} ستون دارد؛ فقط ستون‌های اطلاعات بیماران را نگه دارید.`);
  const columns = {};
  const unknown = new Map(); // column index → header label ('' when untitled)
  record.slice(0, length).forEach((raw, index) => {
    const label = String(raw).trim();
    const field = ALIAS_TO_FIELD.get(normKey(label));
    if (!field) return unknown.set(index, label);
    if (columns[field] !== undefined) throw new ImportError(`ستون «${label}» بیش از یک بار در سطر عنوان آمده است.`);
    columns[field] = index;
  });
  if (columns.name === undefined) {
    throw new ImportError('ستون «نام» در سطر اول فایل پیدا نشد؛ سطر اول باید عنوان ستون‌ها باشد (مثل: نام، کد ملی، تلفن).');
  }
  return { columns, unknown, length };
}

const MALE = new Set(['مرد', 'آقا', 'male', 'm'].map(normKey));
const FEMALE = new Set(['زن', 'خانم', 'female', 'f'].map(normKey));
const EXCEL_ZEROS = ' احتمالاً اکسل صفرهای ابتدای عدد را حذف کرده است.';
const BIRTH_ERROR = 'تاریخ تولد معتبر نیست؛ تاریخ شمسی مانند 1368-05-12 بنویسید.';

// One data row → normalized insert values + row-level errors/warnings.
function analyzeRow(cells, n, { columns, unknown, length: headerLength }) {
  const cell = (f) => (columns[f] === undefined ? '' : String(cells[columns[f]] ?? '').trim());
  const errors = [];
  const warnings = [];
  const values = { name: cell('name'), nationalId: null, phone: null, birthDate: null, sex: 'زن' };
  if (!values.name) errors.push('نام بیمار الزامی است.');

  // validateContact's two calls in the create route.
  const phone = validatePhone(cell('phone'));
  if (phone.ok) values.phone = phone.value;
  else errors.push(phone.error + (/^9\d{9}$/.test(normalizeDigits(cell('phone'))) ? EXCEL_ZEROS : ''));
  const nid = validateNationalId(cell('nationalId'));
  if (nid.ok) values.nationalId = nid.value;
  else errors.push(nid.error + (/^\d{8,9}$/.test(normalizeDigits(cell('nationalId'))) ? EXCEL_ZEROS : ''));
  // Duplicates are matched on these two only — say so when both are empty
  // (re-importing the same file would create this patient again).
  if (phone.ok && nid.ok && !values.phone && !values.nationalId) {
    warnings.push('کد ملی و تلفن خالی است؛ تکراری بودن این ردیف قابل بررسی نیست.');
  }

  // jalaliDateError's rule (parse + round-trip), plus a future-year guard: a
  // Gregorian «1989-08-03» parses as a real Jalali date in the year 1989.
  const birth = cell('birthDate');
  if (birth) {
    const year = Number(toEnDigits(birth).slice(0, 4));
    if (jalaliToIso(birth) && isValidJalaliDate(birth) && year <= currentJalaliYear()) values.birthDate = jalaliToIso(birth);
    else errors.push(BIRTH_ERROR);
  }

  const sexKey = normKey(cell('sex'));
  if (MALE.has(sexKey)) values.sex = 'مرد';
  else if (sexKey && !FEMALE.has(sexKey)) errors.push(`جنسیت «${cell('sex')}» شناخته نشد؛ مرد یا زن بنویسید.`);

  for (const f of ['address', 'job', 'insuranceNumber']) values[f] = cell(f) || null;

  // Unknown / untitled columns are never fatal: a non-empty value there is
  // dropped with a warning on its row.
  cells.forEach((v, index) => {
    if (!String(v).trim() || (index < headerLength && !unknown.has(index))) return;
    const label = unknown.get(index);
    warnings.push(label ? `ستون «${label}» شناخته نشد و مقدار آن نادیده گرفته شد.` : `مقدار ستون بدون عنوان (ستون ${index + 1}) نادیده گرفته شد.`);
  });
  return { n, values, errors, warnings, dupReasons: [] };
}

// Parse + validate the whole file (no DB access). Throws ImportError for
// file-level problems; row problems land on the rows.
function analyze(buffer) {
  const text = decodeCsv(buffer);
  // The record bound only stops runaway files early (blank lines excluded);
  // the real 500-data-row cap is checked below.
  const records = parseCsv(text, detectDelimiter(text), MAX_IMPORT_ROWS * 20);
  const isBlank = (rec) => rec.every((c) => !String(c).trim());
  const headerIdx = records.findIndex((r) => !isBlank(r));
  if (headerIdx === -1) throw new ImportError('فایل خالی است؛ سطر اول باید عنوان ستون‌ها باشد.');
  const header = mapHeader(records[headerIdx]);
  const known = Object.values(header.columns);
  const data = [];
  for (let i = headerIdx + 1; i < records.length; i++) {
    // A row with no value in any recognised column carries nothing to import
    // (e.g. Excel's pre-numbered «ردیف» rows below the real data) — skipped.
    if (known.every((idx) => !String(records[i][idx] ?? '').trim())) continue;
    data.push({ n: i + 1, cells: records[i] }); // n = spreadsheet row (header = 1)
  }
  if (!data.length) throw new ImportError('فایل هیچ ردیف بیماری ندارد.');
  if (data.length > MAX_IMPORT_ROWS) throw new ImportError(tooManyRows(data.length));
  return {
    rows: data.map(({ n, cells }) => analyzeRow(cells, n, header)),
    ignoredColumns: [...header.unknown.values()].filter(Boolean),
  };
}

// Existing patients' contacts, normalized like the incoming values.
function existingContacts() {
  const byNid = new Map();
  const byPhone = new Map();
  const rows = db
    .prepare("SELECT name, code, national_id, phone FROM patients WHERE COALESCE(national_id, '') <> '' OR COALESCE(phone, '') <> '' ORDER BY id")
    .all();
  for (const r of rows) {
    const nid = normalizeDigits(r.national_id);
    const ph = normalizeDigits(r.phone);
    if (nid && !byNid.has(nid)) byNid.set(nid, r);
    if (ph && !byPhone.has(ph)) byPhone.set(ph, r);
  }
  return { byNid, byPhone };
}

const DUP_KEYS = [
  ['nationalId', 'byNid', 'کد ملی'],
  ['phone', 'byPhone', 'شماره موبایل'],
];

function markDuplicates(rows, existing) {
  const seen = { nationalId: new Map(), phone: new Map() };
  for (const row of rows) {
    for (const [key, index, label] of DUP_KEYS) {
      const value = row.values[key];
      if (!value) continue;
      const hit = existing[index].get(value);
      if (hit) row.dupReasons.push(`${label} قبلاً برای بیمار «${hit.name}» (پرونده ${hit.code}) ثبت شده است.`);
      else if (seen[key].has(value)) row.dupReasons.push(`${label} با ردیف ${seen[key].get(value)} همین فایل تکراری است.`);
      else seen[key].set(value, row.n);
    }
  }
}

// Validation errors decide «invalid»; a row that only collides is «duplicate».
const statusOf = (row) => (row.errors.length ? 'invalid' : row.dupReasons.length ? 'duplicate' : 'valid');
const problemsOf = (row) => [...row.errors, ...row.dupReasons];

// Row shape shared by both responses. status: 'valid' | 'invalid' (has a
// validation error) | 'duplicate' (valid but collides); duplicate is true
// whenever a collision exists, even on a row that is also invalid.
const rowReport = (row, status) => ({ n: row.n, name: row.values.name, status, ok: status === 'valid', duplicate: row.dupReasons.length > 0, errors: problemsOf(row) });

export function previewImport(buffer) {
  const { rows, ignoredColumns } = analyze(buffer);
  markDuplicates(rows, existingContacts());
  const summary = { total: rows.length, valid: 0, invalid: 0, duplicates: 0 };
  const out = rows.map((row) => {
    const status = statusOf(row);
    summary[status === 'duplicate' ? 'duplicates' : status]++;
    return { ...rowReport(row, status), warnings: row.warnings };
  });
  return { rows: out, summary, ignoredColumns };
}

// Same columns/values the create route writes for these fields; the rest
// (insurer, expiry, ceiling, referrer, note) stay NULL and location takes
// its '' default — exactly what the create route stores when they are absent.
const INSERT_SQL = `INSERT INTO patients (code, name, national_id, birth_date, sex, phone, address, job, insurance_number)
  VALUES (@code, @name, @nationalId, @birthDate, @sex, @phone, @address, @job, @insuranceNumber)`;

export function commitImport(buffer) {
  const { rows } = analyze(buffer);
  // Duplicate lookup and inserts share ONE transaction: no row can slip in
  // between the check and the write, and any failure rolls the batch back.
  return tx(() => {
    markDuplicates(rows, existingContacts());
    const insert = db.prepare(INSERT_SQL);
    // M17: the chart code is 1000 + the row's OWN id, exactly as the create
    // route derives it. It used to be 1000 + MAX(id) + 1: delete the patient
    // with the highest id, import, and the deleted patient's code was handed
    // to a stranger. ids are never reused (AUTOINCREMENT), so codes are not
    // either.
    const setCode = db.prepare('UPDATE patients SET code = ? WHERE id = ?');
    const result = { created: 0, skippedInvalid: 0, skippedDuplicate: 0, errors: [] };
    for (const row of rows) {
      const status = statusOf(row);
      if (status !== 'valid') {
        result[status === 'invalid' ? 'skippedInvalid' : 'skippedDuplicate']++;
        result.errors.push(rowReport(row, status));
        continue;
      }
      const v = row.values;
      const info = insert.run({ code: `TMP-${crypto.randomUUID()}`, name: v.name, nationalId: v.nationalId, birthDate: v.birthDate, sex: v.sex, phone: v.phone, address: v.address, job: v.job, insuranceNumber: v.insuranceNumber });
      const id = Number(info.lastInsertRowid);
      setCode.run(String(1000 + id), id);
      result.created++;
    }
    return result;
  });
}
