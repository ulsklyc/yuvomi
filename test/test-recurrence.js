/**
 * Module: shared recurrence engine (#1063 Phase 9) - ordinal BYDAY
 * Purpose: server/services/recurrence.js's first dedicated unit-test file.
 *          Prior coverage was entirely indirect, through consumers
 *          (test-caldav-recurrence.js, test-tasks-recurrence.js, ...).
 *          This file exercises parseRRule/nextOccurrence/matchesRRuleByday/
 *          nextOccurrenceAfter/hasAnyOccurrence/seriesStartFor directly for
 *          the new ordinal-BYDAY shape ("2MO", "-1FR"), added once here and
 *          shared by every existing caller (Tasks, Calendar/CalDAV/ICS,
 *          Waste) rather than as a Waste-only branch.
 * Ausführen: node --test test/test-recurrence.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { rrule } from '../server/api/formats.ts';

const {
  parseRRule, nextOccurrence, nextOccurrenceAfter, matchesRRuleByday, hasAnyOccurrence, seriesStartFor,
} = await import('../server/services/recurrence.js');
const { expandRecurringEvents } = await import('../server/services/calendar-events.js');

// -------------------------------------------------------------------------
// parseRRule: what gets recognized as ordinal BYDAY, and what deliberately doesn't
// -------------------------------------------------------------------------

test('parseRRule: a single ordinal BYDAY token at FREQ=MONTHLY is recognized', () => {
  assert.deepEqual(parseRRule('FREQ=MONTHLY;BYDAY=2MO').bydayOrdinal, { ordinal: 2, weekday: 1 });
  assert.deepEqual(parseRRule('FREQ=MONTHLY;BYDAY=-1FR').bydayOrdinal, { ordinal: -1, weekday: 5 });
  assert.deepEqual(parseRRule('FREQ=MONTHLY;BYDAY=4SU').bydayOrdinal, { ordinal: 4, weekday: 0 });
  // A recognized ordinal token contributes nothing to the plain weekday-set filter.
  assert.deepEqual(parseRRule('FREQ=MONTHLY;BYDAY=2MO').byday, []);
});

test('parseRRule: a plain (non-ordinal) BYDAY is unaffected, at any FREQ', () => {
  assert.equal(parseRRule('FREQ=WEEKLY;BYDAY=MO,TH').bydayOrdinal, null);
  assert.deepEqual(parseRRule('FREQ=WEEKLY;BYDAY=MO,TH').byday, [1, 4]);
  assert.equal(parseRRule('FREQ=MONTHLY;BYDAY=MO').bydayOrdinal, null);
});

test('parseRRule: an ordinal outside 1-4/-1 (e.g. "5MO") is not accepted - not every month has a fifth', () => {
  const parsed = parseRRule('FREQ=MONTHLY;BYDAY=5MO');
  assert.equal(parsed.bydayOrdinal, null);
  assert.deepEqual(parsed.byday, [], 'an unaccepted ordinal token must not leak into the plain weekday filter either');
});

test('parseRRule: an ordinal BYDAY at FREQ=WEEKLY/YEARLY is not accepted (only MONTHLY is unambiguous here)', () => {
  assert.equal(parseRRule('FREQ=WEEKLY;BYDAY=2MO').bydayOrdinal, null);
  assert.equal(parseRRule('FREQ=YEARLY;BYDAY=2MO').bydayOrdinal, null);
});

test('parseRRule: multiple BYDAY tokens (ordinal or mixed) are not accepted as a single ordinal rule', () => {
  assert.equal(parseRRule('FREQ=MONTHLY;BYDAY=2MO,2TU').bydayOrdinal, null);
  assert.equal(parseRRule('FREQ=MONTHLY;BYDAY=2MO,FR').bydayOrdinal, null);
});

// -------------------------------------------------------------------------
// nextOccurrence: the concrete date an ordinal rule computes
// -------------------------------------------------------------------------

test('nextOccurrence: "2nd Monday" resolves to the correct calendar date, jumping to next month once this month\'s own has passed', () => {
  // December 2025: Mondays are 1, 8, 15, 22, 29 - 2nd Monday is Dec 8, already
  // behind Dec 15 - so the next occurrence is next month's: January 2026
  // (Mondays 5, 12, 19, 26), 2nd = Jan 12.
  assert.equal(nextOccurrence('2025-12-15', 'FREQ=MONTHLY;BYDAY=2MO'), '2026-01-12');
});

test('nextOccurrence: "last Friday" can still be ahead within the SAME month (mirrors BYMONTHDAY=-1\'s own same-month rule)', () => {
  // December 2025: Fridays are 5, 12, 19, 26 - the last Friday (26th) is still
  // ahead of Dec 15, so the next occurrence stays in December.
  assert.equal(nextOccurrence('2025-12-15', 'FREQ=MONTHLY;BYDAY=-1FR'), '2025-12-26');
});

test('nextOccurrence: the 4th weekday always exists, even in February', () => {
  // January 2026: Thursdays are 1, 8, 15, 22, 29 - the 4th (22nd) has already
  // passed by the 23rd, so the next occurrence is February's. February 2026
  // (not a leap year, 28 days): Thursdays are 5, 12, 19, 26 - the 4th is the
  // 26th, right at the edge of the month.
  assert.equal(nextOccurrence('2026-01-23', 'FREQ=MONTHLY;BYDAY=4TH'), '2026-02-26');
});

test('nextOccurrence: leap-year February still resolves correctly', () => {
  // January 2028: Mondays are 3, 10, 17, 24, 31 - the last Monday IS the 31st
  // itself, so starting exactly there jumps to next month. February 2028 IS a
  // leap year (29 days); Mondays: 7, 14, 21, 28 - last Monday is the 28th.
  assert.equal(nextOccurrence('2028-01-31', 'FREQ=MONTHLY;BYDAY=-1MO'), '2028-02-28');
});

test('nextOccurrence: the next occurrence can land in the SAME month as base, mirroring BYMONTHDAY=-1\'s own rule', () => {
  // Anchored series created on the 1st: the 2nd Monday of that same month is
  // still ahead, so it must not skip straight to next month.
  assert.equal(nextOccurrence('2026-01-01', 'FREQ=MONTHLY;BYDAY=2MO', { anchor: '2026-01-01' }), '2026-01-12');
  // But once base is already past this month's target day, it jumps forward.
  assert.equal(nextOccurrence('2026-01-15', 'FREQ=MONTHLY;BYDAY=2MO', { anchor: '2026-01-01' }), '2026-02-09');
});

test('nextOccurrence: INTERVAL > 1 steps whole months at a time, not just +1', () => {
  // Every 3rd month, 2nd Monday: Jan 12 2026 -> Apr 13 2026 (Mondays in April: 6,13,20,27).
  assert.equal(nextOccurrence('2026-01-12', 'FREQ=MONTHLY;INTERVAL=3;BYDAY=2MO'), '2026-04-13');
});

test('nextOccurrence: fromArbitraryDate suppresses the same-month check (task "from completion" anchoring)', () => {
  // Completing on the 5th (before the 2nd Monday of that same month) must
  // still count the FULL interval forward from THIS arbitrary date, not
  // collapse onto this month's own occurrence - same rule fromArbitraryDate
  // already applies to BYMONTHDAY=-1.
  const withFlag = nextOccurrence('2026-01-05', 'FREQ=MONTHLY;BYDAY=2MO', { fromArbitraryDate: true });
  assert.equal(withFlag, '2026-02-09', 'must jump a full month ahead, not resolve to the 12th');
});

// -------------------------------------------------------------------------
// matchesRRuleByday: the occurrence-membership predicate
// -------------------------------------------------------------------------

test('matchesRRuleByday: only the exact nth/last weekday of ITS OWN month passes', () => {
  assert.equal(matchesRRuleByday('2026-01-12', 'FREQ=MONTHLY;BYDAY=2MO'), true);
  assert.equal(matchesRRuleByday('2026-01-05', 'FREQ=MONTHLY;BYDAY=2MO'), false, 'the 1st Monday is not the 2nd');
  assert.equal(matchesRRuleByday('2026-01-19', 'FREQ=MONTHLY;BYDAY=2MO'), false, 'the 3rd Monday is not the 2nd');
  assert.equal(matchesRRuleByday('2026-01-12', 'FREQ=MONTHLY;BYDAY=-1FR'), false, 'wrong weekday entirely');
  assert.equal(matchesRRuleByday('2026-01-30', 'FREQ=MONTHLY;BYDAY=-1FR'), true);
});

test('matchesRRuleByday: utcDiffersFromLocal disables the ordinal check the same way it disables BYMONTHDAY=-1', () => {
  assert.equal(matchesRRuleByday('2026-01-05', 'FREQ=MONTHLY;BYDAY=2MO', { utcDiffersFromLocal: true }), true);
});

// -------------------------------------------------------------------------
// nextOccurrenceAfter: catch-up, COUNT non-enforcement, UNTIL
// -------------------------------------------------------------------------

test('nextOccurrenceAfter: catches up to a future lower bound and still lands on the correct ordinal date', () => {
  const result = nextOccurrenceAfter('2025-06-01', 'FREQ=MONTHLY;BYDAY=2MO', '2026-01-01', { seriesStart: '2025-06-01' });
  assert.equal(result, '2026-01-12');
});

test('nextOccurrenceAfter: COUNT IS enforced on an ordinal rule - a single ordinal token has exactly one occurrence per interval, unlike plain BYDAY', () => {
  // 2026-01-12 is the 2nd Monday of January 2026 (DTSTART already on the
  // rule), so COUNT=1 means the series has exactly one occurrence ever.
  const result = nextOccurrenceAfter('2026-01-12', 'FREQ=MONTHLY;BYDAY=2MO;COUNT=1', '2026-02-01', { seriesStart: '2026-01-12' });
  assert.equal(result, null, 'COUNT=1 must end the series at its one occurrence, not silently produce a 2nd');
});

test('nextOccurrenceAfter: COUNT=3 on an ordinal rule allows exactly three occurrences, INTERVAL respected', () => {
  const seriesStart = '2026-01-12'; // 2nd Monday of January 2026
  const rrule = 'FREQ=MONTHLY;BYDAY=2MO;COUNT=3';
  // 2nd Monday of Feb 2026 (occurrence 2) is still within bounds.
  assert.equal(
    nextOccurrenceAfter(seriesStart, rrule, '2026-02-01', { seriesStart }),
    '2026-02-09',
  );
  // 2nd Monday of March 2026 (occurrence 3, the last) is still within bounds.
  assert.equal(
    nextOccurrenceAfter(seriesStart, rrule, '2026-03-01', { seriesStart }),
    '2026-03-09',
  );
  // 2nd Monday of April 2026 would be occurrence 4 - COUNT=3 has run out.
  assert.equal(
    nextOccurrenceAfter(seriesStart, rrule, '2026-04-01', { seriesStart }),
    null,
    'the series must end after its 3rd occurrence, not silently produce a 4th',
  );
});

test('nextOccurrenceAfter: an unsynchronized DTSTART (not itself on the ordinal rule) still counts from the correct first occurrence', () => {
  // 2026-01-25 is a Sunday, not the 2nd Monday of January (2026-01-12,
  // already past) - the first real occurrence is the 2nd Monday of
  // FEBRUARY, not January. COUNT=2 must therefore end after March's 2nd
  // Monday (occurrence 2), not February's.
  const seriesStart = '2026-01-25';
  const rrule = 'FREQ=MONTHLY;BYDAY=2MO;COUNT=2';
  assert.equal(
    nextOccurrenceAfter(seriesStart, rrule, '2026-03-01', { seriesStart }),
    '2026-03-09',
    'occurrence 2 (2nd Monday of March) is still within bounds',
  );
  assert.equal(
    nextOccurrenceAfter(seriesStart, rrule, '2026-04-01', { seriesStart }),
    null,
    'occurrence 3 would be April - COUNT=2 has already run out',
  );
});

test('nextOccurrenceAfter: UNTIL still ends the series', () => {
  const result = nextOccurrenceAfter('2026-01-12', 'FREQ=MONTHLY;BYDAY=2MO;UNTIL=20260201', '2026-02-01', { seriesStart: '2026-01-12' });
  assert.equal(result, null, 'Feb 9 is after the Feb 1 UNTIL cutoff');
});

// -------------------------------------------------------------------------
// hasAnyOccurrence / seriesStartFor: an unsynchronized DTSTART
// -------------------------------------------------------------------------

test('hasAnyOccurrence: a DTSTART that does not itself land on the ordinal day still has occurrences', () => {
  assert.equal(hasAnyOccurrence('2026-01-05', 'FREQ=MONTHLY;BYDAY=2MO'), true);
});

test('seriesStartFor: an unsynchronized DTSTART resolves to the real first occurrence, same guarantee as BYMONTHDAY=-1', () => {
  assert.equal(seriesStartFor('2026-01-05', 'FREQ=MONTHLY;BYDAY=2MO'), '2026-01-12');
  // Already-synchronized DTSTART is returned unchanged.
  assert.equal(seriesStartFor('2026-01-12', 'FREQ=MONTHLY;BYDAY=2MO'), '2026-01-12');
});

// --------------------------------------------------------
// #2876: die Form, die der Kalender selbst schreibt, und die aus Fremdkalendern
// --------------------------------------------------------

test('#2876 rrule(): an ordinal weekday passes under FREQ=MONTHLY and nowhere else', () => {
  for (const rule of ['FREQ=MONTHLY;BYDAY=3SU', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO;COUNT=5',
    'FREQ=MONTHLY;BYDAY=4TH;UNTIL=20271231', 'FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1;COUNT=2']) {
    assert.equal(rrule(rule, 'r').error, null, rule);
  }
  for (const rule of ['FREQ=WEEKLY;BYDAY=3SU', 'FREQ=YEARLY;BYDAY=3SU', 'FREQ=MONTHLY;BYDAY=5SU', 'FREQ=MONTHLY;BYDAY=-2SU',
    'FREQ=MONTHLY;BYDAY=1SU,3SU', 'FREQ=MONTHLY;BYDAY=3SU;BYMONTHDAY=15', 'FREQ=WEEKLY;BYDAY=3SU;BYMONTHDAY=-1']) {
    assert.ok(rrule(rule, 'r').error, rule);
  }
});

test('#2876 parseRRule: BYDAY=SU;BYSETPOS=3 means the same as BYDAY=3SU', () => {
  assert.deepEqual(parseRRule('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3')?.bydayOrdinal, { ordinal: 3, weekday: 0 });
  assert.deepEqual(parseRRule('RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=FR')?.bydayOrdinal, { ordinal: -1, weekday: 5 });
  assert.equal(nextOccurrence('2026-01-18', 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3'), '2026-02-15');
});

test('#2876 parseRRule: a BYSETPOS it cannot express stays unread', () => {
  for (const rule of ['FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=3', 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=5', 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=1,3',
    'FREQ=YEARLY;BYDAY=SU;BYSETPOS=3', 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTHDAY=15']) {
    assert.equal(parseRRule(rule)?.bydayOrdinal, null, rule);
  }
});

test('#2876 expandRecurringEvents: a monthly nth weekday lands on that weekday, with INTERVAL, COUNT and UNTIL', () => {
  const days = (/** @type {string} */ rule, /** @type {string} */ start) => expandRecurringEvents(
    [{ id: 1, start_datetime: start, end_datetime: null, all_day: 1, recurrence_rule: rule }], '2026-01-01', '2026-12-31',
  ).map((/** @type {any} */ event) => event.start_datetime.slice(0, 10));

  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=3SU;COUNT=3', '2026-01-18'), ['2026-01-18', '2026-02-15', '2026-03-15']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;COUNT=3', '2026-01-18'), ['2026-01-18', '2026-02-15', '2026-03-15']);
  assert.deepEqual(days('FREQ=MONTHLY;INTERVAL=2;BYDAY=-1SU;UNTIL=20260601', '2026-03-29'), ['2026-03-29', '2026-05-31']);
});

test('#2876 expandRecurringEvents: the weekday is that of the series zone, across DST and past midnight', () => {
  const starts = (/** @type {string} */ start_datetime, /** @type {string} */ tzid, /** @type {string} */ recurrence_rule) => expandRecurringEvents(
    [{ id: 1, start_datetime, end_datetime: null, all_day: 0, tzid, recurrence_rule }], '2026-01-01', '2026-05-31',
  ).map((/** @type {any} */ event) => event.start_datetime);

  // 23:30 on the third Sunday in New York is already Monday in UTC.
  assert.deepEqual(starts('2026-02-16T04:30:00Z', 'America/New_York', 'FREQ=MONTHLY;BYDAY=3SU'),
    ['2026-02-16T04:30:00Z', '2026-03-16T03:30:00Z', '2026-04-20T03:30:00Z', '2026-05-18T03:30:00Z']);
  // 00:30 on the third Sunday in Berlin is still Saturday in UTC.
  assert.deepEqual(starts('2026-01-17T23:30:00Z', 'Europe/Berlin', 'RRULE:FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3'),
    ['2026-01-17T23:30:00Z', '2026-02-14T23:30:00Z', '2026-03-14T23:30:00Z', '2026-04-18T22:30:00Z', '2026-05-16T22:30:00Z']);
});
