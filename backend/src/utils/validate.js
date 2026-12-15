import { toEnDigits } from './jalaali.js';

// Normalize a user-entered value to plain Latin digits with no spaces/separators,
// so validation and storage are consistent regardless of Persian/Arabic digits.
export function normalizeDigits(value) {
  return toEnDigits(value ?? '')
    .replace(/[\s\-()]/g, '')
    .trim();
}

// Mobile number: must start with 09 and be exactly 11 digits. Empty is allowed
// (the field is optional); a non-empty value must match the format.
export function validatePhone(value) {
  const s = normalizeDigits(value);
  if (!s) return { ok: true, value: null };
  if (!/^09\d{9}$/.test(s)) return { ok: false, error: 'شماره موبایل باید با ۰۹ شروع شود و ۱۱ رقم باشد.' };
  return { ok: true, value: s };
}

// National ID (کد ملی): exactly 10 digits. Empty is allowed.
export function validateNationalId(value) {
  const s = normalizeDigits(value);
  if (!s) return { ok: true, value: null };
  if (!/^\d{10}$/.test(s)) return { ok: false, error: 'کد ملی باید ۱۰ رقم باشد.' };
  return { ok: true, value: s };
}
