/**
 * Named in a birthday (#2233), and what that means for its calendar event.
 * The people a birthday matters to are mirrored onto `event_assignments`, so the calendar's person
 * filter finds the event. That is no right to change it: the rule is that of the birthday itself
 * (refuseForeignBirthday in routes/birthdays.js), so the account whose birthday it is keeps it.
 */
interface Database { prepare(sql: string): { get(...params: unknown[]): unknown } }

/** Is this account on the event only because somebody named it in the birthday of someone else? */
export function namedInForeignBirthday(database: Database, eventId: number, userId: number): boolean {
  return !!database.prepare(`
    SELECT 1 FROM birthdays b JOIN birthday_people p ON p.birthday_id = b.id AND p.user_id = ?
    WHERE ? IN (b.calendar_event_id, b.name_day_calendar_event_id) AND b.family_user_id IS NOT p.user_id
  `).get(userId, eventId);
}

/** These assignees of a series without those a birthday only names: whoever copies them to an occurrence would turn the name into a right. */
export function withoutNamed(database: Database, seriesId: number, userIds: number[]): number[] {
  return userIds.filter((userId) => !namedInForeignBirthday(database, seriesId, userId));
}

/** The mark on a calendar answer for the account that reads it; absent for everybody else. */
export function namedInBirthdayMark(
  context: { database?: Database; actorId?: number | null } | null, eventId: number, assigned: { id: number }[],
): { named_in_birthday?: true } {
  const me = Number(context?.actorId);
  if (!context?.database || !me || !assigned.some((user) => Number(user.id) === me)) return {};
  return namedInForeignBirthday(context.database, eventId, me) ? { named_in_birthday: true } : {};
}
