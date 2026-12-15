const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// Numbers, dates and times are shown with Latin (English) digits throughout the
// app by product decision. This is kept as a passthrough so the many existing
// call sites keep working without change.
export function toFaDigits(input) {
  return String(input);
}

export function toEnDigits(input) {
  return String(input ?? '')
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

// --- currency preference ---
// Amounts are stored everywhere in Toman (the base unit). The display unit is a
// user preference; Rial = Toman × 10. fmtMoney converts for display, parseMoney
// converts back to Toman on input, so storage stays consistent.
const CURRENCY_KEY = 'dentclinic_currency';
let _currency = 'toman';
try {
  const saved = localStorage.getItem(CURRENCY_KEY);
  if (saved === 'toman' || saved === 'rial') _currency = saved;
} catch { /* SSR / no storage */ }

export function getCurrency() { return _currency; }
export function setCurrencyPref(c) {
  _currency = c === 'rial' ? 'rial' : 'toman';
  try { localStorage.setItem(CURRENCY_KEY, _currency); } catch { /* ignore */ }
}
export function moneyUnit() { return _currency === 'rial' ? 'ریال' : 'تومان'; }

export function fmtMoney(n) {
  const v = _currency === 'rial' ? Number(n || 0) * 10 : Number(n || 0);
  return v.toLocaleString('en-US');
}

// Full display string incl. unit, e.g. «123,456 تومان».
export function fmtMoneyUnit(n) {
  return `${fmtMoney(n)} ${moneyUnit()}`;
}

// ONLY for money. The Rial/Toman conversion below silently divides by 10, so
// using this on a plain count (stock quantity, days, a percentage) corrupts it —
// use parseCount for those.
export function parseMoney(input) {
  const raw = Number(toEnDigits(input).replace(/[^\d]/g, '')) || 0;
  // Entered in the display unit → normalize back to Toman for storage.
  return _currency === 'rial' ? Math.round(raw / 10) : raw;
}

// A plain non-negative integer from user input (Persian or Latin digits), with
// no currency conversion: quantities, thresholds, day counts, percentages.
export function parseCount(input) {
  return Number(toEnDigits(input).replace(/[^\d]/g, '')) || 0;
}

export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/);
  return (parts[0]?.[0] || '') + (parts[1] ? '‌' + parts[1][0] : '');
}

// --- field validation (mirrors backend/src/utils/validate.js) ---
export function normalizeDigits(value) {
  return toEnDigits(value ?? '').replace(/[\s\-()]/g, '').trim();
}

// Mobile: must start with 09 and be exactly 11 digits. Empty allowed (optional).
export function validatePhone(value) {
  const s = normalizeDigits(value);
  if (!s) return null;
  if (!/^09\d{9}$/.test(s)) return 'شماره موبایل باید با ۰۹ شروع شود و ۱۱ رقم باشد.';
  return null;
}

// National ID (کد ملی): exactly 10 digits. Empty allowed (optional).
export function validateNationalId(value) {
  const s = normalizeDigits(value);
  if (!s) return null;
  if (!/^\d{10}$/.test(s)) return 'کد ملی باید ۱۰ رقم باشد.';
  return null;
}
