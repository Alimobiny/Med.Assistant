import { toFaDigits } from '../../../utils/format.js';

// Lab-value formatting shared by the «جواب آزمایش» sheet (LabReportPrint) and
// the lab table of «خلاصهٔ پرونده» (patients/prints/CaseSummaryPrint).
//
// DOCTRINE (blueprint §5, the 033 rule): the software RECORDS lab values, it
// never interprets them. Nothing in this module — or in any sheet — compares
// valueNum with refLow/refHigh: the range is printed as the reference the lab
// reported, and the ONLY «غیرطبیعی» that reaches paper is the clinician's
// manual isAbnormal flag, passed through verbatim (a strict `=== true`).

export const LAB_FLAG_LABEL = 'غیرطبیعی';

export const LAB_DOCTRINE_NOTE =
  'علامت «غیرطبیعی» فقط علامت‌گذاری دستی پزشک است؛ نرم‌افزار هیچ مقداری را با محدودهٔ مرجع مقایسه یا تفسیر نمی‌کند.';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// «14.2 mg/dL» — the recorded number with its unit; «—» when the result is
// text-only (valueText carries it).
export function formatLabValue(valueNum, unit) {
  if (!isNum(valueNum)) return '—';
  return unit ? `${toFaDigits(valueNum)} ${unit}` : toFaDigits(valueNum);
}

// The reference range exactly as recorded. Words rather than ≤/≥ glyphs:
// those are bidi-mirrored inside RTL text and would print reversed.
export function formatRefRange(refLow, refHigh) {
  const lo = isNum(refLow);
  const hi = isNum(refHigh);
  if (lo && hi) return `${toFaDigits(refLow)} تا ${toFaDigits(refHigh)}`;
  if (lo) return `حداقل ${toFaDigits(refLow)}`;
  if (hi) return `حداکثر ${toFaDigits(refHigh)}`;
  return '—';
}
