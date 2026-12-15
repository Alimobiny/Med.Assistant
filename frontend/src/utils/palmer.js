import { toFaDigits } from './format.js';

// Palmer (Zsigmondy–Palmer) notation. Internally teeth are stored in FDI/ISO-3950
// two-digit form (e.g. 11–48 permanent, 51–85 primary). Palmer keeps the same
// per-quadrant position (1–8, or A–E for primary) but shows the quadrant with an
// L-shaped bracket — the corner of the central "+" nearest that quadrant:
//   UR = right+bottom   UL = left+bottom   LL = left+top   LR = right+top
const QUAD = {
  1: { v: 'right', h: 'bottom', name: 'بالا راست' }, // permanent upper right
  2: { v: 'left', h: 'bottom', name: 'بالا چپ' }, //   permanent upper left
  3: { v: 'left', h: 'top', name: 'پایین چپ' }, //      permanent lower left
  4: { v: 'right', h: 'top', name: 'پایین راست' }, //   permanent lower right
  5: { v: 'right', h: 'bottom', name: 'بالا راست (شیری)' }, // primary
  6: { v: 'left', h: 'bottom', name: 'بالا چپ (شیری)' },
  7: { v: 'left', h: 'top', name: 'پایین چپ (شیری)' },
  8: { v: 'right', h: 'top', name: 'پایین راست (شیری)' },
};

// Returns { label, v, h, name, primary } for a valid FDI tooth, or null otherwise
// (e.g. free-text values like «فک» or «—»).
export function palmerOf(fdi) {
  const n = Number(String(fdi).trim());
  if (!Number.isInteger(n)) return null;
  const q = Math.floor(n / 10);
  const pos = n % 10;
  const quad = QUAD[q];
  if (!quad || pos < 1 || pos > 8) return null;
  const primary = q >= 5;
  if (primary && pos > 5) return null; // primary teeth are A–E (1–5)
  const label = primary ? 'ABCDE'[pos - 1] : toFaDigits(pos);
  return { label, v: quad.v, h: quad.h, name: quad.name, primary };
}

// Plain-text Palmer for tooltips/aria, e.g. «۶ (پایین راست)» — falls back to the
// raw value for non-FDI strings.
export function palmerText(fdi) {
  const p = palmerOf(fdi);
  if (!p) return String(fdi ?? '');
  return `${p.label} (${p.name})`;
}
