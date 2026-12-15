import jalaali from 'jalaali-js';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// Dates are displayed with Latin (English) digits app-wide (product decision);
// passthrough so isoToJalaliDisplay and all callers stay unchanged.
export function toFaDigits(input) {
  return String(input);
}

export function toEnDigits(input) {
  return String(input ?? '')
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

// ISO 'YYYY-MM-DD' (Gregorian, used as the DB's canonical date) -> 'YYYY/MM/DD' Jalali w/ Persian digits
export function isoToJalaliDisplay(iso) {
  if (!iso) return '—';
  const [gy, gm, gd] = iso.split('-').map(Number);
  const { jy, jm, jd } = jalaali.toJalaali(gy, gm, gd);
  return toFaDigits(`${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`);
}

// 'YYYY/MM/DD' Jalali (Persian or Latin digits) -> ISO 'YYYY-MM-DD' Gregorian
// سال همیشه ۴ رقمی است (مرور خلاف‌گر 2026-11-03، یافتهٔ ۳: «999/1/1» با
// بازهٔ ۳رقمی بی‌صدا به تاریخِ بی‌معنای قرن هفتم تبدیل و round-trip هم
// قبولش می‌کرد).
export function jalaliToIso(input) {
  const s = toEnDigits(input).trim();
  const m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return null;
  const [, jy, jm, jd] = m.map(Number);
  const { gy, gm, gd } = jalaali.toGregorian(jy, jm, jd);
  return `${gy}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
}

// Jalali VALIDITY (not just parseability): jalaali-js's toGregorian silently
// ROLLS over out-of-range components (1370/6/32 becomes 1405-…-shifted), so a
// wrong date would store as a valid-but-wrong ISO. Round-trip: the conversion
// back must land on exactly the same (jy, jm, jd) — otherwise the input named
// a day that does not exist. (P2 finding closed 2026-11-03.)
export function isValidJalaliDate(input) {
  const s = toEnDigits(input).trim();
  const m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!m) return false;
  const [, jy, jm, jd] = m.map(Number);
  const { gy, gm, gd } = jalaali.toGregorian(jy, jm, jd);
  const back = jalaali.toJalaali(gy, gm, gd);
  return back.jy === jy && back.jm === jm && back.jd === jd;
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function currentJalaliYear() {
  return jalaali.toJalaali(new Date()).jy;
}

// The Persian (Jalali) year that an ISO 'YYYY-MM-DD' Gregorian date falls in.
export function jalaliYearOfIso(iso) {
  if (!iso) return null;
  const [gy, gm, gd] = iso.split('-').map(Number);
  return jalaali.toJalaali(gy, gm, gd).jy;
}

export function ageFromBirthIso(birthIso) {
  if (!birthIso) return null;
  const today = jalaali.toJalaali(new Date());
  const [by, bm, bd] = birthIso.split('-').map(Number);
  const birthJ = jalaali.toJalaali(by, bm, bd);
  let age = today.jy - birthJ.jy;
  if (today.jm < birthJ.jm || (today.jm === birthJ.jm && today.jd < birthJ.jd)) age--;
  return age >= 0 && age <= 130 ? age : null;
}
