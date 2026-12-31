/**
 * Module: which calendar event rows share one comment thread (#3799)
 * Purpose: a comment on a recurring event belongs to the whole series, and a series is
 *          not always one row: a changed occurrence of a local series is a linked row,
 *          a synced one a row of its own, and an ICS subscription stores one row per
 *          occurrence with no row for the series. A comment stays on one row and is
 *          read through the thread, only from rows the reader may see.
 *          Also the two sync runs that delete a row whose event is still there.
 * Dependencies: ../authorize/index.ts, utils/sql-in-list.ts
 */

import { readerBinds, readerVisibleWhere, sameEventAudience } from '../authorize/index.ts';
import type { Database, RowReader } from '../authorize/index.ts';
import { sqlInList } from '../utils/sql-in-list.ts';
import { rowsOfSameObject } from './calendar-outbound/shared-object.js';

interface EventRow {
  id: number;
  title: string;
  visibility: string;
  created_by: number | null;
  recurrence_parent_id: number | null;
  external_source: string;
  external_calendar_id: string | null;
  subscription_id: number | null;
  caldav_account_id: number | null;
  external_object_url: string | null;
  calendar_ref_id: number | null;
}

const COLUMNS = `id, title, visibility, created_by, recurrence_parent_id, external_source,
  external_calendar_id, subscription_id, caldav_account_id, external_object_url, calendar_ref_id`;

/** The provider's id of the series an occurrence row belongs to; a plain id stays. */
function seriesUid(source: string, externalId: string): string {
  if (source === 'google') return externalId.replace(/_\d{8}(T\d{6}Z?)?$/, '');
  const uid = externalId.replace(/::\d{4}-?\d{2}-?\d{2}(T[\d:.]+(Z|[+-][\d:]+)?)?$/, '');
  // `~id`: a hand-edited row that gave its day to another one (followSeriesStarts()).
  return source === 'ics' ? uid.replace(/__\d{4}-\d{2}-\d{2}(~\d+)?$/, '') : uid;
}

const rowById = (database: Database, id: number) => database.prepare(
  `SELECT ${COLUMNS} FROM calendar_events WHERE id = ?`
).get(id) as EventRow | undefined;

/** Every row of the series `event` belongs to, and the series row when there is one. */
function threadOf(database: Database, event: EventRow): { rows: EventRow[]; master: EventRow | undefined } {
  const root = event.recurrence_parent_id ?? event.id;
  const rows = database.prepare(
    `SELECT ${COLUMNS} FROM calendar_events WHERE id = ? OR recurrence_parent_id = ?`
  ).all(root, root) as EventRow[];
  let master = rows.find((row) => row.id === root);

  if (event.external_source !== 'local' && event.external_calendar_id) {
    const base = seriesUid(event.external_source, event.external_calendar_id);
    const seriesOf = (row: EventRow) => seriesUid(row.external_source, row.external_calendar_id!);
    // At CalDAV and iCloud a UID may itself end in `::<date>`, so the object decides (#4053), and an
    // event with such a UID can be the series: its own occurrences count as well.
    const own = event.external_calendar_id;
    const siblings = event.external_source === 'caldav' || event.external_source === 'apple'
      ? (rowsOfSameObject(database, event) as unknown as EventRow[])
        .filter((row) => row.external_calendar_id === base || [base, own].includes(seriesOf(row)))
      : (database.prepare(`
        SELECT ${COLUMNS} FROM calendar_events
         WHERE external_source = ? AND substr(external_calendar_id, 1, length(?)) = ?
           AND subscription_id IS ? AND caldav_account_id IS ?
      `).all(event.external_source, base, base, event.subscription_id, event.caldav_account_id) as EventRow[])
        .filter((row) => seriesOf(row) === base);
    for (const row of siblings) if (!rows.some((known) => known.id === row.id)) rows.push(row);
    master = siblings.find((row) => row.external_calendar_id === base) ?? master;
  }
  return { rows, master };
}

/** The ids among `rows` that `reader` sees: both rules an event carries. */
function visibleIds(database: Database, reader: RowReader, rows: readonly { id: number }[]): number[] {
  const list = sqlInList(rows.map((row) => row.id));
  return (database.prepare(`
    SELECT e.id FROM calendar_events e
     WHERE e.id IN (${list.sql})
       AND ${readerVisibleWhere(reader, 'ics_subscriptions', 'e', '?')}
       AND ${readerVisibleWhere(reader, 'events', 'e', '?')}
  `).all(list.param, ...readerBinds(reader, 'ics_subscriptions'), ...readerBinds(reader, 'events')) as { id: number }[])
    .map((row) => row.id);
}

export interface EventThread {
  /** The title of the row the reader asked for or a comment is stored on. */
  titleOf(id: number): string;
  /** The rows whose comments the reader reads here. */
  ids: number[];
  /** Where the reader's next comment is stored. */
  anchorId: number;
}

/**
 * The thread of the event `eventId` as `reader` sees it, or null when the event does not
 * exist for them.
 */
export function eventThread(database: Database, eventId: number, reader: RowReader): EventThread | null {
  const event = rowById(database, eventId);
  if (!event) return null;
  const { rows, master } = threadOf(database, event);
  const ids = visibleIds(database, reader, rows);
  if (!ids.includes(event.id)) return null;
  // The series row takes the comment, so it outlives the occurrence. Not when its
  // audience differs: what was written at a narrower occurrence stays there.
  const onSeries = master && ids.includes(master.id) && sameEventAudience(database, master, event);
  return {
    ids,
    anchorId: onSeries ? master.id : event.id,
    titleOf: (id) => rows.find((row) => row.id === id)!.title,
  };
}

/**
 * An ICS run is about to delete `dyingIds`. An occurrence that left the window or moved
 * to another date is not a deleted series: its comments go to a row of the series that
 * stays.
 */
export function carrySeriesComments(database: Database, dyingIds: readonly number[]): void {
  if (!dyingIds.length) return;
  const list = sqlInList([...dyingIds]);
  const commented = database.prepare(`
    SELECT DISTINCT entity_id AS id FROM comments
     WHERE entity_type = 'calendar_event' AND entity_id IN (${list.sql})
  `).all(list.param) as { id: number }[];
  for (const { id } of commented) {
    const event = rowById(database, id)!;
    const heir = threadOf(database, event).rows
      .find((row) => !dyingIds.includes(row.id) && sameEventAudience(database, row, event));
    if (heir) {
      database.prepare("UPDATE comments SET entity_id = ? WHERE entity_type = 'calendar_event' AND entity_id = ?")
        .run(heir.id, id);
    }
  }
}

/**
 * A Google calendar reports `externalId` as cancelled. It may have moved to another
 * calendar, which then delivers it again under the same id. The new row is visible to
 * the household, so only comments the household already read wait for it; those of a
 * narrower row go with that row.
 */
export function holdGoogleComments(database: Database, externalId: string, calRefId: number | null): void {
  const rows = database.prepare(`
    SELECT ${COLUMNS} FROM calendar_events
     WHERE external_calendar_id = ? AND external_source = 'google'
       AND (? IS NULL OR calendar_ref_id IS NULL OR calendar_ref_id = ?)
  `).all(externalId, calRefId, calRefId) as EventRow[];
  // What the next import inserts: a row the whole household sees.
  const imported = { id: 0, visibility: 'all', created_by: null };
  const list = sqlInList(rows.filter((row) => sameEventAudience(database, row, imported)).map((row) => row.id));
  database.prepare(`
    UPDATE comments SET entity_id = NULL, held_key = ?, held_at = ?
     WHERE entity_type = 'calendar_event' AND entity_id IN (${list.sql})
  `).run(`google:${externalId}`, new Date().toISOString(), list.param);
}

/**
 * Held comments go back to the row that carries their event id. Runs before each calendar
 * is read, so a later one that keeps failing does not hide comments of an event already back.
 */
export function returnHeldGoogleComments(database: Database): void {
  database.prepare(`
    UPDATE comments SET
           entity_id = (SELECT e.id FROM calendar_events e
                         WHERE e.external_source = 'google' AND 'google:' || e.external_calendar_id = comments.held_key),
           held_key = NULL, held_at = NULL
     WHERE held_key IN (SELECT 'google:' || external_calendar_id FROM calendar_events WHERE external_source = 'google')
  `).run();
}

/**
 * The end of a complete Google run. What was already held when this run began (`runStart`)
 * and still has no row belonged to a deleted event.
 */
export function releaseHeldGoogleComments(database: Database, runStart: string): void {
  returnHeldGoogleComments(database);
  database.prepare("DELETE FROM comments WHERE held_key LIKE 'google:%' AND held_at < ?").run(runStart);
}
