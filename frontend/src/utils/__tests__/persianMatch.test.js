import { describe, it, expect } from 'vitest';
import { normalizePersian, matchesSuggestion } from '../persianMatch.js';

// «تطبیق فارسی» — the normalizer must absorb the keyboard/layout noise real
// Persian text carries (Arabic yeh/kaf, alef variants, ZWNJ, diacritics).
// The letters are nearly identical on screen, so these pins use escapes: a
// literal could silently test a character against itself.

describe('normalizePersian', () => {
  it('maps Arabic yeh, yeh-hamza and kaf to their Persian forms', () => {
    expect(normalizePersian('\u064A')).toBe('\u06CC'); // ي → ی
    expect(normalizePersian('\u0626')).toBe('\u06CC'); // ئ → ی
    expect(normalizePersian('\u0643')).toBe('\u06A9'); // ك → ک
  });

  it('maps the alef variants to plain alef', () => {
    expect(normalizePersian('\u0622\u0623\u0625')).toBe('\u0627\u0627\u0627'); // آ أ إ → ا
  });

  it('strips ZWNJ and the whole U+064B-065F diacritic range, and collapses whitespace', () => {
    expect(normalizePersian('\u062F\u06CC\u200C\u0646')).toBe('\u062F\u06CC\u0646'); // دی‌ن → دین
    expect(normalizePersian('\u062D\u064B\u0633\u065F\u0646')).toBe('\u062D\u0633\u0646'); // both range ends
    expect(normalizePersian('  دارو   نام\t ')).toBe('دارو نام');
  });

  it('lowercases Latin text and tolerates null', () => {
    expect(normalizePersian('Amoxicillin')).toBe('amoxicillin');
    expect(normalizePersian(null)).toBe('');
    expect(normalizePersian(undefined)).toBe('');
  });
});

describe('matchesSuggestion', () => {
  const NAMES = ['ایزوسورباید دی\u200Cنیترات', 'Isosorbide'];

  it('matches through ZWNJ and Arabic/Persian character variants', () => {
    expect(matchesSuggestion('دینیترات', NAMES)).toBe(true); // the name carries a ZWNJ
    expect(matchesSuggestion('\u0646\u064A\u062A\u0631\u0627\u062A', NAMES)).toBe(true); // نیترات, Arabic yeh
    expect(matchesSuggestion('isos', NAMES)).toBe(true); // Latin, case-folded
  });

  it('matches in the other direction: a longer query containing a name', () => {
    expect(matchesSuggestion('وارفارین 5 میلی‌گرم', ['وارفارین'])).toBe(true);
  });

  it('rejects too-short queries, empty names and non-matches', () => {
    expect(matchesSuggestion('ن', NAMES)).toBe(false); // min query length 2
    expect(matchesSuggestion('', NAMES)).toBe(false);
    expect(matchesSuggestion('کلیندامایسین', NAMES)).toBe(false);
    expect(matchesSuggestion('هرچی', [''])).toBe(false);
  });
});
