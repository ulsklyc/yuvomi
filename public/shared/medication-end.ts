/**
 * The end date of a medication (#1942): `medications.end_date` is the LAST day of
 * intake, a calendar day (YYYY-MM-DD) of the household. One rule for every
 * reader - the reminder run, the start page and the health page - so they cannot
 * disagree about the day a course stops.
 *
 * "Ended" is computed when read, never stored: moving or clearing the date makes
 * the medication current again. It is independent of `medications.active`, which
 * stays what the person set.
 */

/** Is `dateKey` after the last day of intake? No date: never. */
export function medicationEndedOn(med: { end_date?: string | null } | null | undefined, dateKey: string): boolean {
  return Boolean(med?.end_date) && dateKey > (med!.end_date as string);
}
