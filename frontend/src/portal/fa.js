// The patient portal renders display-only numbers/dates in Persian digits —
// unlike the staff app (Latin digits by product decision), this surface is
// for patients on their phones. Input payloads still carry Latin digits
// after normalization; faDigits is ONLY for what the patient reads.
const FA = '۰۱۲۳۴۵۶۷۸۹';

export function faDigits(value) {
  return String(value ?? '').replace(/\d/g, (d) => FA[Number(d)]);
}

// Money amounts in the portal (ریال, integers off the wire) shown with Persian
// digits AND Persian thousand separators — display-only; nothing is ever sent
// back from this format.
export function faAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('fa-IR');
}
