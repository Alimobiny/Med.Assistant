import jalaali from 'jalaali-js';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
// Dates/numbers render with Latin (English) digits app-wide; passthrough keeps
// all existing call sites working.
export function toFaDigits(input) {
  return String(input);
}

const WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه', 'شنبه'];
const MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
const G_MONTHS = ['ژانویه', 'فوریه', 'مارس', 'آوریل', 'مه', 'ژوئن', 'ژوئیه', 'اوت', 'سپتامبر', 'اکتبر', 'نوامبر', 'دسامبر'];
const pad2 = (n) => String(n).padStart(2, '0');

// --- calendar-system preference (display of record date values) ---
const DATE_KEY = 'dentclinic_datesystem';
let _dateSystem = 'jalali';
try {
  const saved = localStorage.getItem(DATE_KEY);
  if (saved === 'jalali' || saved === 'gregorian') _dateSystem = saved;
} catch { /* ignore */ }

export function getDateSystem() { return _dateSystem; }
export function setDateSystemPref(s) {
  _dateSystem = s === 'gregorian' ? 'gregorian' : 'jalali';
  try { localStorage.setItem(DATE_KEY, _dateSystem); } catch { /* ignore */ }
}
const isGreg = () => _dateSystem === 'gregorian';

const toEn = (s) => String(s ?? '').replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));

// Convert a backend-formatted Jalali date string («۱۴۰۵/۰۴/۱۲») to the user's
// chosen calendar system. Non-date values (—, empty, with time) pass through.
export function displayDate(value) {
  if (value === null || value === undefined) return value;
  const str = String(value).trim();
  if (_dateSystem === 'jalali' || !str || str === '—') return value;
  const m = toEn(str).match(/^(\d{3,4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return value; // not a plain Jalali date → leave as-is
  const [, jy, jm, jd] = m.map(Number);
  const { gy, gm, gd } = jalaali.toGregorian(jy, jm, jd);
  return toFaDigits(`${gy}/${String(gm).padStart(2, '0')}/${String(gd).padStart(2, '0')}`);
}

export function persianMonthName(jm) {
  return MONTHS[jm - 1] || '';
}

// Chart-axis label for a Gregorian 'YYYY-MM' bucket (what the API groups by).
// In Jalali mode, label with the Jalali month at that month's midpoint — e.g.
// '2026-07' → «تیر ۱۴۰۵». In Gregorian mode the raw bucket is already right.
export function displayMonth(isoMonth) {
  const m = String(isoMonth || '').match(/^(\d{4})-(\d{2})$/);
  if (!m || isGreg()) return toFaDigits(isoMonth);
  const { jy, jm } = jalaali.toJalaali(Number(m[1]), Number(m[2]), 15);
  return `${persianMonthName(jm)} ${toFaDigits(jy)}`;
}

// Local-time ISO 'YYYY-MM-DD'.
//
// Always use this instead of date.toISOString().slice(0, 10): toISOString()
// converts to UTC, and Iran is UTC+03:30 — so between midnight and 03:30 local
// it returns YESTERDAY. That silently shifted "today" and every date-range
// filter in the app during those hours.
export function isoOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// Calendar-system-aware date info. `dayNum`, `monthName`, `year` and `display`
// follow the active calendar (Jalali or Gregorian); jy/jm/jd + gy/gm/gd are both
// exposed for callers that need a specific system.
export function dateInfo(date) {
  const { jy, jm, jd } = jalaali.toJalaali(date.getFullYear(), date.getMonth() + 1, date.getDate());
  const gy = date.getFullYear();
  const gm = date.getMonth() + 1;
  const gd = date.getDate();
  const greg = isGreg();
  return {
    iso: isoOf(date),
    weekday: WEEKDAYS[date.getDay()],
    jy, jm, jd, gy, gm, gd,
    dayNum: toFaDigits(greg ? gd : jd),
    monthName: greg ? G_MONTHS[gm - 1] : MONTHS[jm - 1],
    year: toFaDigits(greg ? gy : jy),
    display: greg ? toFaDigits(`${gy}/${pad2(gm)}/${pad2(gd)}`) : toFaDigits(`${jy}/${pad2(jm)}/${pad2(jd)}`),
  };
}

// Parse a 'YYYY-MM-DD' string into a local Date (no timezone drift).
export function isoToDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function todayIso() {
  return dateInfo(new Date()).iso;
}

export function addDays(iso, n) {
  const d = isoToDate(iso);
  d.setDate(d.getDate() + n);
  return dateInfo(d).iso;
}

// Saturday that starts the Persian week containing `date`.
function startOfPersianWeek(date) {
  const d = new Date(date);
  const persianIdx = (d.getDay() + 1) % 7; // Saturday=0 … Friday=6
  d.setDate(d.getDate() - persianIdx);
  d.setHours(0, 0, 0, 0);
  return d;
}

// The 7 days (Sat→Fri) of the Persian week containing the given ISO date.
export function weekDays(baseIso) {
  const start = startOfPersianWeek(isoToDate(baseIso));
  const today = todayIso();
  const out = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const info = dateInfo(d);
    out.push({ ...info, isToday: info.iso === today });
  }
  return out;
}

// A concise label for a week strip, in the active calendar, e.g.
// «۴ تا ۱۰ تیر ۱۴۰۵» or «۲۹ خرداد تا ۴ تیر ۱۴۰۵» (Gregorian analog when enabled).
export function weekRangeLabel(week) {
  const a = week[0];
  const b = week[6];
  const greg = isGreg();
  const yy = (x) => (greg ? x.gy : x.jy);
  const mm = (x) => (greg ? x.gm : x.jm);
  const dd = (x) => (greg ? x.gd : x.jd);
  const mName = (m) => (greg ? G_MONTHS[m - 1] : MONTHS[m - 1]);
  if (mm(a) === mm(b) && yy(a) === yy(b)) {
    return `${toFaDigits(dd(a))} تا ${toFaDigits(dd(b))} ${mName(mm(b))} ${toFaDigits(yy(b))}`;
  }
  const aYear = yy(a) === yy(b) ? '' : ` ${toFaDigits(yy(a))}`;
  return `${toFaDigits(dd(a))} ${mName(mm(a))}${aYear} تا ${toFaDigits(dd(b))} ${mName(mm(b))} ${toFaDigits(yy(b))}`;
}

export function nextDays(count = 7) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    out.push(dateInfo(d));
  }
  return out;
}

// --- Jalali month-grid helpers (for the full calendar picker) ---
export const PERSIAN_WEEK_LABELS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

export function jalaliOf(iso) {
  const d = isoToDate(iso);
  const { jy, jm, jd } = jalaali.toJalaali(d.getFullYear(), d.getMonth() + 1, d.getDate());
  return { jy, jm, jd };
}

export function jalaliToIsoDate(jy, jm, jd) {
  const { gy, gm, gd } = jalaali.toGregorian(jy, jm, jd);
  return `${gy}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
}

// Bridges between the DateField (which works in ISO) and the backend, which
// accepts/returns Jalali 'YYYY/MM/DD' strings. Independent of the display
// preference — always Jalali on the wire, since that's what the API converts.
export function isoToJalaliInput(iso) {
  if (!iso) return '';
  const { jy, jm, jd } = jalaliOf(iso);
  return `${jy}/${pad2(jm)}/${pad2(jd)}`;
}

export function jalaliInputToIso(str) {
  const s = toEn(String(str ?? '')).trim();
  const m = s.match(/^(\d{3,4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return '';
  const [, jy, jm, jd] = m.map(Number);
  return jalaliToIsoDate(jy, jm, jd);
}

export function addJalaliMonths(jy, jm, delta) {
  let idx = jm - 1 + delta;
  const y = jy + Math.floor(idx / 12);
  idx = ((idx % 12) + 12) % 12;
  return { jy: y, jm: idx + 1 };
}

// Weeks (Sat→Fri) of a Jalali month; each cell is { jd, iso, isToday } or null.
export function monthGrid(jy, jm) {
  const days = jalaali.jalaaliMonthLength(jy, jm);
  const firstDate = isoToDate(jalaliToIsoDate(jy, jm, 1));
  const firstIdx = (firstDate.getDay() + 1) % 7; // Saturday = 0
  const today = todayIso();
  const cells = [];
  for (let i = 0; i < firstIdx; i += 1) cells.push(null);
  for (let d = 1; d <= days; d += 1) {
    const iso = jalaliToIsoDate(jy, jm, d);
    cells.push({ jd: d, iso, isToday: iso === today });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// --- calendar-system-aware helpers (used by the month picker) ---
// These branch on the active system so the picker shows Jalali OR Gregorian.
export function calOf(iso) {
  const d = isoToDate(iso);
  if (isGreg()) return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  const { jy, jm, jd } = jalaali.toJalaali(d.getFullYear(), d.getMonth() + 1, d.getDate());
  return { y: jy, m: jm, d: jd };
}

export function calToIso(y, m, d) {
  if (isGreg()) return `${y}-${pad2(m)}-${pad2(d)}`;
  return jalaliToIsoDate(y, m, d);
}

export function addCalMonths(y, m, delta) {
  let idx = m - 1 + delta;
  const ny = y + Math.floor(idx / 12);
  idx = ((idx % 12) + 12) % 12;
  return { y: ny, m: idx + 1 };
}

export function calMonthName(m) {
  return isGreg() ? G_MONTHS[m - 1] : MONTHS[m - 1];
}

// Weeks (Sat→Fri) of a month in the active calendar; cell = { d, iso, isToday }.
export function calMonthGrid(y, m) {
  const days = isGreg() ? new Date(y, m, 0).getDate() : jalaali.jalaaliMonthLength(y, m);
  const firstDate = isoToDate(calToIso(y, m, 1));
  const firstIdx = (firstDate.getDay() + 1) % 7; // Saturday = 0
  const today = todayIso();
  const cells = [];
  for (let i = 0; i < firstIdx; i += 1) cells.push(null);
  for (let d = 1; d <= days; d += 1) {
    const iso = calToIso(y, m, d);
    cells.push({ d, iso, isToday: iso === today });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
