import * as XLSX from 'xlsx';

// The ESM build (what Vite ships) exports SSF as a named export; the CJS
// interop path (plain node) hides it on `default`. Both carry the same is_date.
const SSF = XLSX.SSF || XLSX.default?.SSF;

// «تبدیل اکسل به CSV» — client-side .xlsx/.xlsm/.xls → CSV UTF-8 for the
// patients import. The backend pipeline (backend/src/modules/patients/import.js)
// is CSV-only by design and stays untouched: the browser converts the workbook
// to exactly the text that parser expects — UTF-8, ',' delimiter, RFC 4180
// quoting, first row = headers verbatim (the server does its own alias
// mapping), Jalali 'YYYY/MM/DD' strings in date cells (the server's jalaliToIso
// accepts both '/' and '-' with a 4-digit year).
//
// Date cells are deliberately NOT read through SheetJS `cellDates: true`.
// 0.18.5's fast xlsx parser builds those Dates with numdate(), which anchors
// the 1900 epoch to `new Date(1899,11,31)` and shifts the result by V8's
// integer-minute rounding of the 1899 LMT offset — in Tehran (+3:25:44) every
// date-only cell lands at 23:59:16 of the PREVIOUS calendar day (measured:
// serial 32654 → local 1989-05-25 23:59:16 instead of 1989-05-26). Birth dates
// would silently shift a day. Instead the workbook is read with `cellNF: true`
// so numeric cells keep their raw Excel serial + number format; date cells are
// detected with SSF.is_date (the same check cellDates uses) and converted with
// pure UTC calendar math, which no timezone can bend. The Jalali conversion
// itself is dependency-injected (`jalaliConverter(Date) → 'YYYY/MM/DD'`) so
// tests can mock it and the modal can wire jalaliClient's helpers.

export const EMPTY_SHEET_ERROR = 'شیفت خالی است؛ سطر اول باید عنوان ستون‌ها باشد (مثل: نام، کد ملی، تلفن).';
export const READ_ERROR = 'خواندن فایل اکسل ناموفق بود؛ فایل ممکن است خراب یا رمزگذاری‌شده باشد.';

// Excel day serial → [gy, gm, gd] via UTC arithmetic only (25569 = 1970-01-01).
// date1904 workbooks (old Mac) count from 1904-01-01, which sits 1462 serial
// days later on the 1900 scale, so the serial is SHIFTED UP before converting
// (same adjustment SSF itself applies: 1904-serial 32722 → 1993-08-03).
// Math.floor keeps a date+time serial on its own day; the 1e-6 epsilon (≈ 86 ms)
// only absorbs float noise around an integer serial, never a real time part.
function serialToYmd(serial, date1904) {
  const days = Math.floor(serial + 1e-6) + (date1904 ? 1462 : 0) - 25569;
  const d = new Date(days * 86400000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

// RFC 4180: a field holding ',' '"' or a line break is wrapped in quotes with
// every inner quote doubled. The backend parser understands exactly this
// subset («" → "» included), and \r counts as a record break there too.
const escapeCsv = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

function cellToText(cell, jalaliConverter, date1904) {
  if (!cell || cell.t === 'z') return '';
  // Date cell: raw serial + a date number format (what Excel itself writes for
  // date-only cells). The converter gets a clean local Date built from the
  // exact calendar date, so its local-getter logic works in every timezone.
  // is_date(undefined) throws, so the format is checked first.
  if (cell.t === 'n' && cell.z && SSF.is_date(cell.z)) {
    const [y, m, d] = serialToYmd(cell.v, date1904);
    return jalaliConverter(new Date(y, m - 1, d));
  }
  if (cell.v instanceof Date) return jalaliConverter(cell.v); // defensive: pre-built Date cells
  if (cell.v === null || cell.v === undefined) return cell.w || '';
  if (cell.t === 'e') return cell.w || ''; // error cell («#DIV/0!»…): keep the text so row validation flags it
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  // Strings pass through verbatim except a stray BOM (Excel's «CSV UTF-8» habit
  // that can survive inside xlsx shared strings); trimming is the server's job.
  return String(cell.v).replace(/\uFEFF/g, '');
}

// Core conversion (sync, ArrayBuffer in → CSV text out). The FIRST sheet wins,
// rows are anchored at A1 so the server's «ردیف N» matches the Excel row the
// user sees, and the header row is emitted untouched — alias mapping,
// validation and the 500-row cap all stay server-side.
export function arrayBufferToCsv(buffer, jalaliConverter) {
  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'array', cellNF: true });
  } catch {
    throw new Error(READ_ERROR);
  }
  const firstName = wb.SheetNames[0];
  const sheet = firstName ? wb.Sheets[firstName] : null;
  const range = sheet && sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
  const date1904 = !!(wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904);
  const rows = [];
  let hasValue = false;
  if (range) {
    for (let r = 0; r <= range.e.r; r++) {
      const row = [];
      for (let c = 0; c <= range.e.c; c++) {
        const text = cellToText(sheet[XLSX.utils.encode_cell({ r, c })], jalaliConverter, date1904);
        row.push(text);
        if (text !== '') hasValue = true;
      }
      rows.push(row);
    }
  }
  if (!hasValue) throw new Error(EMPTY_SHEET_ERROR);
  // Trailing all-blank rows (Excel's used-range padding) are dropped — they'd
  // only add «,,» noise; earlier rows keep their numbering.
  while (rows.length && rows[rows.length - 1].every((t) => t === '')) rows.pop();
  return rows.map((row) => row.map(escapeCsv).join(',')).join('\n');
}

// File/Blob → ArrayBuffer. Browsers have Blob#arrayBuffer; jsdom (the unit-test
// environment) does not, so FileReader is the fallback there.
async function readAsArrayBuffer(file) {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error(READ_ERROR));
    reader.readAsArrayBuffer(file);
  });
}

// File/Blob-based helper for the import modal: reads the file and converts it.
export async function xlsxToCsv(file, jalaliConverter) {
  return arrayBufferToCsv(await readAsArrayBuffer(file), jalaliConverter);
}
