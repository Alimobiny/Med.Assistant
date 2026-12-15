// Pure module tests for the course-expiry rule.
// Run through the backend test runner (npm test) — no app boot, no DB.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { courseEnded, courseLastDayIso } from './course.js';

const row = (started_at, duration_days) => ({ started_at, duration_days });

test('a 7-day course covers the start day through day 7 and ends the day after', () => {
  const r = row('2026-12-10', 7);
  assert.equal(courseLastDayIso(r), '2026-12-16');
  assert.equal(courseEnded(r, '2026-12-10'), false, 'first day: still on the course');
  assert.equal(courseEnded(r, '2026-12-16'), false, 'last covered day: still on the course');
  assert.equal(courseEnded(r, '2026-12-17'), true, 'the day after the last tablet');
});

test('a one-day course ends the next day', () => {
  const r = row('2026-12-10', 1);
  assert.equal(courseLastDayIso(r), '2026-12-10');
  assert.equal(courseEnded(r, '2026-12-10'), false);
  assert.equal(courseEnded(r, '2026-12-11'), true);
});

test('chronic rows (no duration) never end — only the clinician closes them', () => {
  for (const r of [row('2020-01-01', null), row('2020-01-01', undefined), row('2020-01-01', 0), row('2020-01-01', -3), row('2020-01-01', 'abc')]) {
    assert.equal(courseLastDayIso(r), null);
    assert.equal(courseEnded(r, '2026-12-15'), false);
  }
});

test('month and year boundaries are plain calendar arithmetic (no DST, no rollover bug)', () => {
  assert.equal(courseLastDayIso(row('2026-12-28', 7)), '2027-01-03');
  assert.equal(courseLastDayIso(row('2028-02-26', 5)), '2028-03-01', 'leap year 2028 has Feb 29 (26,27,28,29,01)');
  assert.equal(courseLastDayIso(row('2027-02-26', 5)), '2027-03-02', 'non-leap year (26,27,28,01,02)');
  assert.equal(courseEnded(row('2026-12-28', 7), '2027-01-04'), true);
  assert.equal(courseEnded(row('2026-12-28', 7), '2027-01-03'), false);
});

test('malformed dates degrade to «not ended» rather than throwing', () => {
  // started_at is always written by the server (todayIso) — these shapes can
  // only come from a hand-edited or legacy row; the rule must not throw.
  for (const bad of ['', null, undefined, '2026-12-1', '2026/12/10', '2026-13-40', 'last week']) {
    assert.equal(courseEnded(row(bad, 7), '2026-12-15'), false, `started_at=${String(bad)}`);
  }
  assert.equal(courseEnded(row('2026-12-10', 7), ''), false, 'no «today» given');
  assert.equal(courseEnded(row('2026-12-10', 7), undefined), false);
  assert.equal(courseEnded(null, '2026-12-15'), false, 'null row');
  assert.equal(courseEnded(undefined, '2026-12-15'), false, 'undefined row');
});
