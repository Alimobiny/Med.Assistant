// «تطبیق فارسی» — normalization + substring matching for live suggestion
// lists (drug names here). Persian text arrives from many hands and many
// keyboards: Arabic ي/ك vs Persian ی/ک, alef variants, ZWNJ half-spaces,
// diacritics, stray double spaces. Normalizing both sides before comparing
// means «نیترات» typed on an Arabic keyboard still finds «دی‌نیترات».

// Code points are written as escapes because these letters are nearly
// indistinguishable on screen (same convention as the backend engine's
// normalizeChars, whose character rules this mirrors).
export function normalizePersian(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u064A\u0626]/g, '\u06CC') // ي ئ → ی
    .replace(/\u0643/g, '\u06A9') // ك → ک
    .replace(/[\u0622\u0623\u0625]/g, '\u0627') // آ أ إ → ا
    .replace(/[\u200C\u064B-\u065F]/g, '') // ZWNJ, diacritics
    .replace(/\s+/g, ' ')
    .trim();
}

// True when the query (normalized) is a substring of any name or any name is
// a substring of it — «نیترات» finds «دی‌نیترات», and «وارفارین 5 میلی‌گرم»
// still finds «وارفارین». Queries shorter than 2 characters match nothing (a
// single letter would flood the list).
export function matchesSuggestion(query, names) {
  const q = normalizePersian(query);
  if (q.length < 2) return false;
  return (Array.isArray(names) ? names : []).some((name) => {
    const n = normalizePersian(name);
    if (!n) return false;
    return n.includes(q) || q.includes(n);
  });
}
