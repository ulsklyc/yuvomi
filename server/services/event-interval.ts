/**
 * Module: does an event end before it starts? (#4021, #4051)
 * Purpose: the one rule for every write of an event, a series or a single occurrence.
 *          Compared is the household's wall time, which is what gets stored; for an
 *          all-day event only the date counts, and an end without a time lies on the
 *          whole of its day. The dialog asks the same isEndBeforeStart().
 * Dependencies: public/shared/date.ts, utils/timezone.js
 */

import { isEndBeforeStart } from '../../public/shared/date.ts';
import { hasExplicitZone, utcToWall } from '../utils/timezone.js';

/** The time of an event as it is compared: the wall time of `zone`, or the day alone. */
export function comparableEventTime(value: string | null | undefined, allDay: boolean, zone: string): string | null {
  if (!value) return null;
  const raw = String(value);
  if (allDay) return raw.slice(0, 10);
  if (hasExplicitZone(raw)) {
    const wall = utcToWall(raw, zone);
    if (wall) return `${wall.date}T${wall.time.slice(0, 5)}`;
  }
  return raw.slice(0, 16);
}

export function eventEndsBeforeStart(
  start: string | null | undefined,
  end: string | null | undefined,
  allDay: boolean,
  zone: string,
): boolean {
  if (!start || !end) return false;
  return isEndBeforeStart(
    comparableEventTime(start, allDay, zone)!,
    comparableEventTime(end, allDay, zone),
  );
}
