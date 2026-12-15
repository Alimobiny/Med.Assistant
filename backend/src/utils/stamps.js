import { isoToJalaliDisplay } from './jalaali.js';

// Shared display formatter for recorded timestamps.
//
// Contract of the whole repo: audit stamps (`created_at`, `done_at`,
// `reviewed_at`, `received_at`, …) are written by SQLite `datetime('now')`,
// i.e. UTC 'YYYY-MM-DD HH:MM:SS'. Due moments are a DIFFERENT contract:
// `due_date`/`due_time` (and plain date fields) are clinic wall-clock local
// values and must never be shifted.
//
// This util converts only the first kind, for display, from UTC to the
// machine's active timezone via the OS tz database (Date + local getters) —
// DST and any future zone change are handled by the OS, never by a fixed
// +03:30. Stored values are NOT rewritten: `at` keeps the raw UTC string, so
// audit trails and API consumers stay on the old contract.
//
// Anything without a time part (a plain 'YYYY-MM-DD' local date) or an
// unrecognized shape passes through unchanged — a local date must not drift.

const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 'YYYY-MM-DD HH:MM[:SS]' (UTC) → { at, date: 'YYYY/MM/DD' Jalali, time: 'HH:MM' }
// in the local timezone. Mirrors the historical `stamp()` shape so every
// existing caller keeps working; only the values become zone-correct.
export function utcStamp(s) {
  if (!s) return null;
  const str = String(s);
  const m = str.match(STAMP_RE);
  if (!m) {
    // Date-only / already-local value: display as-is (no shift, ever).
    return { at: str, date: isoToJalaliDisplay(str.slice(0, 10)), time: str.length >= 16 ? str.slice(11, 16) : '' };
  }
  const local = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])));
  const date = `${local.getFullYear()}-${pad2(local.getMonth() + 1)}-${pad2(local.getDate())}`;
  const time = `${pad2(local.getHours())}:${pad2(local.getMinutes())}`;
  return { at: str, date: isoToJalaliDisplay(date), time };
}
