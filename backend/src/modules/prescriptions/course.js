// پایان دورهٔ مصرف — «نسخهٔ فعال» تا ابد فعال نمی‌ماند.
//
// A prescription row keeps status='active' until a clinician closes it (the
// PATCH /:id/status surface — that part is deliberately manual). But the
// interaction engine must not treat a 7-day antibiotic started three months
// ago as a medicine the patient is still taking: doing so kept every old
// prescription in the «مجموعهٔ فعال» forever, so standing warnings accumulated
// stale pairs and the doctor learned to ignore the banner.
//
// Doctrine (same as everywhere in this module): the software only does DATE
// ARITHMETIC on what the clinician typed. It never rewrites the row, never
// flips the status — the expiry is a derived flag consumers use to (a) leave
// finished courses out of the engine's active set and (b) show an honest
// «مدت مصرف تمام شده» hint so the clinician can close the row.
//
// Semantics: a course of N days started on day S covers S … S+N−1 inclusive
// (the first tablet counts as day 1). The course is «ended» once today is
// past that last day. A row with no duration (chronic medication —
// «تا اطلاع») never ends by this rule; only the clinician closes it.
//
// Pure: no DB, no env — safe to import from queries layers and the portal.

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// «YYYY-MM-DD» → UTC midnight milliseconds, or null for anything else. UTC is
// used only as a DST-free number line: both operands are plain clinic-local
// dates, so no time-zone shift is ever introduced.
function dayMs(iso) {
  const m = ISO_DAY.exec(String(iso ?? ''));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? ms : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// The last day the course covers ('YYYY-MM-DD'), or null when it never ends
// (no/invalid duration or start date).
export function courseLastDayIso(row) {
  const days = Number(row?.duration_days);
  const start = dayMs(row?.started_at);
  if (!Number.isInteger(days) || days <= 0 || start === null) return null;
  return new Date(start + (days - 1) * DAY_MS).toISOString().slice(0, 10);
}

// Has the recorded course run out by `todayIso` (a 'YYYY-MM-DD' clinic-local
// date)? Chronic rows (no duration) are never «ended» by this rule.
export function courseEnded(row, todayIso) {
  const last = courseLastDayIso(row);
  const today = dayMs(todayIso);
  if (last === null || today === null) return false;
  return today > dayMs(last);
}
