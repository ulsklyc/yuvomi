/**
 * Module: rows that live in one object at the provider
 * Purpose: a CalDAV object holds a series together with its changed
 *          occurrences. Yuvomi keeps each of them as a row of its own
 *          (`<uid>::<key>`, services/ics-parser.js), all with the address of the
 *          one object - and a DELETE takes the object, not the occurrence.
 *          Google gives every occurrence its own id and has no such rows.
 */

import { sameObjectAddress } from '../../utils/caldav-client.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Db */
/** @typedef {{ id: number, uid: string, url: string|null, calendar_ref_id: number|null } & Record<string, any>} ObjectRow the whole row of calendar_events, with `uid` and `url` as short names */
/**
 * A calendar_events row, or a queued deletion in the same words. Without
 * `calendar_ref_id` the calendar is unknown and does not tell two rows apart.
 * @typedef {{ id?: number, external_source?: string|null, external_calendar_id?: string|null, external_object_url?: string|null, caldav_account_id?: number|null, calendar_ref_id?: number|null }} ObjectMember
 */

export const OBJECT_SOURCES = ['caldav', 'apple'];

/** The UID of the series an occurrence row was split off from, or null. */
function seriesUidOf(/** @type {string|null|undefined} */ uid) {
  const cut = String(uid ?? '').lastIndexOf('::');
  return cut > 0 ? String(uid).slice(0, cut) : null;
}

const isOccurrenceOf = (/** @type {string} */ uid, /** @type {string} */ seriesUid) => uid.startsWith(`${seriesUid}::`);

/**
 * Do two rows with related UIDs live in one object? The addresses decide; where
 * one of them has none yet, the calendar stands in.
 * @param {ObjectMember} a
 * @param {ObjectMember} b
 */
export function sameObject(a, b) {
  const [left, right] = [a.external_object_url, b.external_object_url];
  if (left && right) return left === right || sameObjectAddress(left, right);
  return a.calendar_ref_id == null || b.calendar_ref_id == null || a.calendar_ref_id === b.calendar_ref_id;
}

/**
 * The other rows of the object this row lives in.
 *
 * The address decides, not the UID: `abc` and `abc::x` may be two objects. Only
 * where a row has no address yet (synced before migration v106) do the UID and
 * the calendar stand in for it.
 * @param {Db} conn
 * @param {ObjectMember} event
 * @returns {ObjectRow[]}
 */
export function rowsOfSameObject(conn, event) {
  const uid = event.external_calendar_id;
  if (!uid || !OBJECT_SOURCES.includes(event.external_source ?? '')) return [];
  const candidates = /** @type {ObjectRow[]} */ (conn.prepare(`
    SELECT *, external_calendar_id AS uid, external_object_url AS url
    FROM calendar_events
    WHERE external_source = @source AND caldav_account_id IS @accountId AND id <> @id
      AND external_calendar_id IS NOT NULL
      AND (external_calendar_id = @series
        OR substr(external_calendar_id, 1, length(@series) + 2) = @series || '::'
        OR substr(external_calendar_id, 1, length(@uid) + 2) = @uid || '::')
  `).all({
    source: event.external_source, accountId: event.caldav_account_id ?? null, id: event.id ?? 0,
    uid, series: seriesUidOf(uid),
  }));
  return candidates.filter((row) => sameObject(event, row));
}

/**
 * Would deleting the object of this row take other events with it that the row
 * does not stand for? The series stands for its occurrences, an occurrence for
 * nobody.
 * @param {Db} conn
 * @param {ObjectMember} event
 * @returns {{ seriesId: number|null }|null} null when the object may go;
 *   `seriesId` is null when the object holds occurrences without their series
 */
export function sharedObjectOf(conn, event) {
  const uid = event.external_calendar_id ?? '';
  const seriesUid = seriesUidOf(uid);
  if (seriesUid === null) return null;
  const others = rowsOfSameObject(conn, event)
    // A provider's own UID may carry the separator (`vendor::meeting`): what
    // hangs below this row belongs to it and makes it the series.
    .filter((row) => row.uid === seriesUid || (isOccurrenceOf(row.uid, seriesUid) && !isOccurrenceOf(row.uid, uid)));
  if (!others.length) return null;
  return { seriesId: others.find((row) => row.uid === seriesUid)?.id ?? null };
}

/**
 * The changed occurrences that go with the object of this series.
 * @param {Db} conn
 * @param {ObjectMember} event
 * @returns {ObjectRow[]}
 */
export function occurrenceRowsOf(conn, event) {
  const uid = event.external_calendar_id ?? '';
  return rowsOfSameObject(conn, event).filter((row) => isOccurrenceOf(row.uid, uid));
}

/** @param {Db} conn @param {ObjectMember} event @returns {number[]} */
export const occurrencesInObjectOf = (conn, event) => occurrenceRowsOf(conn, event).map((row) => row.id);
