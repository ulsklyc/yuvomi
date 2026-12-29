/**
 * Named in a birthday (#2233), and what that means for its calendar event.
 * The people a birthday matters to are mirrored onto `event_assignments`, so the calendar's person
 * filter finds the event. That is no right to change it: the rule is that of the birthday itself
 * (refuseForeignBirthday in routes/birthdays.js), so the account whose birthday it is keeps it, and
 * so does the one who created the birthday.
 */
interface Database { prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] } }

/**
 * FROM clause: each birthday `ib` with its series `bs` and every changed occurrence `be` of it that
 * a sync imported. Such a row has no `recurrence_parent_id`, only the provider's id under that of
 * the series: `<uid>::<day>` for CalDAV and iCloud, `<id>_<day>` for Google. The unary plus keeps
 * SQLite on the range of idx_calendar_external_id instead of one index per source.
 */
export const IMPORTED_BIRTHDAYS_SQL = `birthdays ib
    JOIN calendar_events bs ON bs.id IN (ib.calendar_event_id, ib.name_day_calendar_event_id)
    JOIN calendar_events be ON be.external_calendar_id > bs.external_calendar_id
      AND be.external_calendar_id < bs.external_calendar_id || '~'
      AND +be.external_source = bs.external_source
      AND substr(be.external_calendar_id, 1, length(bs.external_calendar_id)) = bs.external_calendar_id
      AND CASE bs.external_source
        WHEN 'google' THEN substr(be.external_calendar_id, length(bs.external_calendar_id) + 1) GLOB '_${'[0-9]'.repeat(8)}*'
        ELSE substr(be.external_calendar_id, length(bs.external_calendar_id) + 1, 2) = '::' END`;

/**
 * The people each imported occurrence of a birthday is for, by event id (#4030). They are not
 * assigned to it, that would be a right; the person filter asks here instead.
 */
export function peopleOfImportedBirthdays(database: Database, eventId: number | null = null): Map<number, number[]> {
  const rows = database.prepare(`
    SELECT be.id, (SELECT json_group_array(p.user_id) FROM birthday_people p WHERE p.birthday_id = ib.id) AS people
    FROM ${IMPORTED_BIRTHDAYS_SQL}
    ${eventId == null ? '' : 'WHERE be.id = ?'}
  `).all(...(eventId == null ? [] : [eventId])) as { id: number; people: string }[];
  return new Map(rows.map((row) => [Number(row.id), JSON.parse(row.people)]));
}

/** Is this account on the event only because somebody named it in the birthday of someone else? */
export function namedInForeignBirthday(database: Database, eventId: number, userId: number): boolean {
  return !!database.prepare(`
    SELECT 1 FROM birthdays b JOIN birthday_people p ON p.birthday_id = b.id AND p.user_id = ?
    WHERE ? IN (b.calendar_event_id, b.name_day_calendar_event_id) AND b.family_user_id IS NOT p.user_id
      AND b.created_by IS NOT p.user_id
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
