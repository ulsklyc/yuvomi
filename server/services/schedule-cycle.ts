/** The one arithmetic of a cycle from an anchor date: rotations and the week letter of a timetable plan. */
import { daysBetweenDateKeys } from '../utils/timezone.js';

export function cyclePosition(anchorDate: string, cycleLength: number, dateKey: string): number | null {
  const days = daysBetweenDateKeys(anchorDate, dateKey);
  const length = Number(cycleLength);
  if (days === null || !Number.isInteger(length) || length < 1) return null;
  return ((days % length) + length) % length;
}
