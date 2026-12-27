/**
 * Shared domain definitions for yearly day kinds stored in `birthdays` (#3789).
 * Used by both server and browser so kinds, icons, and year-count math live in one place.
 */

const YEARLY_DAY_KINDS = Object.freeze(['birthday', 'anniversary', 'memorial', 'other'] as const);

export type YearlyDayKind = (typeof YEARLY_DAY_KINDS)[number];

/** Returns true when `value` is one of the four fixed yearly day kinds. */
function isYearlyDayKind(value: unknown): value is YearlyDayKind {
  return typeof value === 'string' && (YEARLY_DAY_KINDS as readonly string[]).includes(value);
}

/** Normalizes any stored or missing kind to a valid YearlyDayKind (`birthday` by default). */
function normalizeYearlyDayKind(value: unknown): YearlyDayKind {
  return isYearlyDayKind(value) ? value : 'birthday';
}

/** True for regular birthdays (and legacy rows where kind is absent). */
function isBirthdayKind(value: unknown): boolean {
  return normalizeYearlyDayKind(value) === 'birthday';
}

/**
 * Number of years completed in `targetYear`, or null when the year is unknown
 * or the date string does not start with a 4-digit year.
 */
function yearlyDayYearsForDate(
  birthDate: string | null | undefined,
  targetYear: number | null | undefined,
  yearUnknown: unknown = false,
): number | null {
  if (yearUnknown === true || yearUnknown === 1) return null;
  if (!birthDate || typeof targetYear !== 'number' || !Number.isFinite(targetYear)) return null;
  const match = /^(\d{4})-/.exec(String(birthDate));
  if (!match) return null;
  return targetYear - Number.parseInt(match[1]!, 10);
}

/** Calendar and detail icon per kind; every value is in EVENT_ICONS / VALID_EVENT_ICONS. */
function yearlyDayIcon(kind: unknown): string {
  switch (normalizeYearlyDayKind(kind)) {
    case 'anniversary':
      return 'star';
    case 'memorial':
      return 'flower';
    case 'other':
      return 'calendar';
    default:
      return 'cake';
  }
}

export {
  YEARLY_DAY_KINDS,
  isBirthdayKind,
  isYearlyDayKind,
  normalizeYearlyDayKind,
  yearlyDayIcon,
  yearlyDayYearsForDate,
};
