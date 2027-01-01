/**
 * Module: deleting single occurrences of a series in a CalDAV calendar (#1711)
 * Purpose: "this occurrence" and "this and all following" of a synced series.
 *          The route changes the local series and notes the exclusion in
 *          `calendar_pending_exclusions`; the outbound (caldav-outbound.js)
 *          writes it into the object it has just fetched and only then drops the
 *          note. Until it does, the inbound applies the note to what it reads.
 * Not here: editing an occurrence, Google, Outlook, iCloud, ICS subscriptions.
 */

import { readSeriesObject, editSeriesObject } from '../utils/ics-exclude.js';
import { parseICS } from './ics-parser.js';
import {
  expandRecurringEvents, loadEventExceptions, exceptionsInclude, occurrenceSlotOf, MAX_EXPANSION_ITERATIONS,
} from './calendar-events.js';
import {
  householdTimeZone, isValidTimeZone, localToUTCOccurrence, shiftDateKey, utcToWall,
} from '../utils/timezone.js';
import { occurrenceRowsOf } from './calendar-outbound/shared-object.js';
import { CalendarOccurrenceError, baseOccurrenceFor } from './calendar-occurrence-overrides/core.js';
import { parseRRule } from './recurrence.js';

/** @typedef {any} Db a connection of server/db.js; the driver has no types */
/** @typedef {{ id: number, reach: 'this'|'following', recurrence_id: string, day: string, until_day: string|null, failed: number }} Exclusion */

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/**
 * Does the expansion of this app give the occurrences of the rule as every
 * client counts them? A part it does not read (BYMONTHDAY=1,15, BYWEEKNO)
 * would make UNTIL end the series somewhere else than the person saw.
 */
function countableRule(/** @type {string} */ rule, /** @type {string} */ startDay) {
  const parts = Object.fromEntries(String(rule).replace(/^RRULE:/i, '').split(';')
    .filter(Boolean).map((part) => part.toUpperCase().split('=')));
  const known = ['FREQ', 'INTERVAL', 'UNTIL', 'COUNT', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'WKST'];
  if (!parseRRule(rule) || Object.keys(parts).some((key) => !known.includes(key))) return false;
  const { FREQ: freq, BYDAY: byday, BYMONTHDAY: monthday, BYMONTH: month, BYSETPOS: setPos, WKST: wkst } = parts;
  if (wkst && wkst !== 'MO' && Number(parts.INTERVAL ?? 1) > 1) return false;
  if (month && !(freq === 'YEARLY' && Number(month) === Number(startDay.slice(5, 7)))) return false;
  if (monthday && !(Number(monthday) === Number(startDay.slice(8, 10)) && !byday && (freq === 'MONTHLY' || freq === 'YEARLY'))
    && !(monthday === '-1' && freq === 'MONTHLY' && !byday)) return false;
  if (setPos && !(freq === 'MONTHLY' && ['-1', '1', '2', '3', '4'].includes(setPos) && WEEKDAYS.includes(byday))) return false;
  if (!byday) return true;
  if (freq === 'DAILY' || freq === 'WEEKLY') return byday.split(',').every((/** @type {string} */ day) => WEEKDAYS.includes(day));
  return freq === 'MONTHLY' && (setPos ? WEEKDAYS.includes(byday) : /^(-1|\+?[1-4])(SU|MO|TU|WE|TH|FR|SA)$/.test(byday));
}

/**
 * May occurrences of this series be taken out of its CalDAV calendar? It needs
 * an account to write through, a calendar that accepts writes and a rule the
 * app can count.
 * @param {Db} conn
 * @param {any} series a whole row of calendar_events
 */
export function canExcludeSyncedOccurrences(conn, series) {
  if (series?.external_source !== 'caldav' || !series.recurrence_rule || series.recurrence_parent_id != null
    || !series.external_calendar_id || series.caldav_account_id == null) return false;
  // The day the rule counts from: with a zone, the one on its clock.
  const start = String(series.start_datetime);
  const startDay = series.tzid && start.endsWith('Z') ? utcToWall(start, series.tzid)?.date ?? start.slice(0, 10) : start.slice(0, 10);
  if (!countableRule(series.recurrence_rule, startDay)) return false;
  if (!conn.prepare('SELECT 1 FROM caldav_accounts WHERE id = ?').get(series.caldav_account_id)) return false;
  const calendarUrl = series.calendar_ref_id
    ? conn.prepare("SELECT external_id FROM external_calendars WHERE id = ? AND source = 'caldav'").get(series.calendar_ref_id)?.external_id
    : series.target_caldav_calendar_url;
  const calendar = conn.prepare(
    'SELECT writable FROM caldav_calendar_selection WHERE account_id = ? AND calendar_url = ? AND enabled = 1'
  ).get(series.caldav_account_id, calendarUrl ?? null);
  if (!calendar || calendar.writable === 0) return false;
  // A birthday comes back from its birthday, and a series with linked
  // replacements of this app has its own routes.
  return !conn.prepare(`
    SELECT 1 FROM birthdays WHERE calendar_event_id = @id OR name_day_calendar_event_id = @id
    UNION ALL SELECT 1 FROM calendar_events WHERE recurrence_parent_id = @id
  `).get({ id: series.id });
}

/** @returns {Exclusion[]} */
export function pendingExclusions(/** @type {Db} */ conn, /** @type {number} */ eventId) {
  return /** @type {Exclusion[]} */ (conn.prepare(
    'SELECT id, reach, recurrence_id, day, until_day, failed FROM calendar_pending_exclusions WHERE event_id = ? ORDER BY id'
  ).all(eventId));
}

export function dropExclusions(/** @type {Db} */ conn, /** @type {number[]} */ ids) {
  const drop = conn.prepare('DELETE FROM calendar_pending_exclusions WHERE id = ?');
  for (const id of ids) drop.run(id);
}

/**
 * Call before an attempt to write to an account, and the returned function after
 * it: what waited then and still waits did not get through, whatever the reason
 * (server away, refusal, calendar no longer selected), and the app says so.
 */
export function noteUnsentExclusions(/** @type {Db} */ conn, /** @type {number} */ accountId) {
  const waiting = /** @type {{ id: number }[]} */ (conn.prepare(`
    SELECT p.id FROM calendar_pending_exclusions p JOIN calendar_events e ON e.id = p.event_id
    WHERE e.external_source = 'caldav' AND e.caldav_account_id = ?
  `).all(accountId));
  const mark = conn.prepare('UPDATE calendar_pending_exclusions SET failed = 1 WHERE id = ?');
  return () => { for (const { id } of waiting) mark.run(id); };
}

/** The date written in the UNTIL of a rule, or null without one. */
function untilDayOf(/** @type {string|null} */ rule) {
  const m = /(?:^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})/i.exec(rule ?? '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** `rule` ending on the local day `untilDay`, Yuvomi's own form of an end (#1974). */
function ruleEndingOn(/** @type {string} */ rule, /** @type {string} */ untilDay) {
  const kept = rule.split(';').filter((part) => !/^(RRULE:)?(UNTIL|COUNT)=/i.test(part));
  return [...kept, `UNTIL=${untilDay.replace(/-/g, '')}`].join(';');
}

/** The day a changed occurrence row is named by (`<uid>::<day>`). */
const dayOfRow = (/** @type {{ uid: string }} */ row) => row.uid.slice(row.uid.lastIndexOf('::') + 2);

/**
 * Takes an occurrence, or it and all following ones, out of the local series and
 * notes it for the calendar object. The caller has checked the rights and runs
 * this in a transaction.
 *
 * @param {Db} conn
 * @param {any} series the series row
 * @param {{ recurrenceId: string, scope: 'this'|'following' }} what
 * @returns {{ wholeSeries: true }|{ wholeSeries: false, removedRows: number[] }}
 *   `wholeSeries`: nothing would stay before the cut, so nothing was changed and
 *   the caller deletes the series. `removedRows`: changed occurrences that are
 *   rows of their own and go along.
 */
export function excludeSyncedOccurrence(conn, series, { recurrenceId, scope }) {
  if (!canExcludeSyncedOccurrences(conn, series)) {
    throw new CalendarOccurrenceError('Single occurrences of this series cannot be deleted in its calendar.',
      { status: 400, code: 'ineligible_series' });
  }
  const zone = householdTimeZone(conn);
  const selected = baseOccurrenceFor(series, recurrenceId, /** @type {any} */ (zone), { ambiguous: 'reject' });
  const slot = /** @type {{ key: string, day: string, legacyKey?: string }} */ (occurrenceSlotOf(selected));
  const day = String(slot.legacyKey ?? slot.key).slice(0, 10);
  const rows = occurrenceRowsOf(conn, series);
  let untilDay = null;
  let removed;

  if (scope === 'following') {
    const before = expandRecurringEvents([series], shiftDateKey(series.start_datetime.slice(0, 10), -2), shiftDateKey(slot.day, 1), null,
      { includeRecurrenceIdentity: true, householdZone: zone, maxIterations: MAX_EXPANSION_ITERATIONS })
      .filter((instance) => occurrenceSlotOf(instance).day < slot.day);
    const exceptions = loadEventExceptions(conn, [series.id]).get(series.id);
    const stays = before.some((instance) => {
      const at = occurrenceSlotOf(instance);
      return !exceptions || !exceptionsInclude(exceptions, at.key, at.legacyKey);
    });
    if (!stays && !rows.some((row) => dayOfRow(row) < day)) return { wholeSeries: true };
    untilDay = occurrenceSlotOf(before[before.length - 1])?.day ?? shiftDateKey(slot.day, -1);
    conn.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
      .run(ruleEndingOn(series.recurrence_rule, untilDay), series.id);
    removed = rows.filter((row) => dayOfRow(row) >= day);
  } else {
    conn.prepare('INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)')
      .run(series.id, slot.key);
    removed = rows.filter((row) => dayOfRow(row) === day);
  }

  conn.prepare(`
    INSERT OR IGNORE INTO calendar_pending_exclusions (event_id, reach, recurrence_id, day, until_day)
    VALUES (?, ?, ?, ?, ?)
  `).run(series.id, scope, slot.key, day, untilDay);
  return { wholeSeries: false, removedRows: removed.map((row) => row.id) };
}

/**
 * Is the changed occurrence the inbound just read one that is on its way out?
 * @param {Db} conn
 * @param {{ uid: string, seriesUid?: string|null }} incoming
 * @param {number} accountId
 */
export function awaitsExclusion(conn, incoming, accountId) {
  if (!incoming.seriesUid) return false;
  const day = dayOfRow(incoming);
  return !!conn.prepare(`
    SELECT 1 FROM calendar_pending_exclusions p
    JOIN calendar_events e ON e.id = p.event_id
    WHERE e.external_calendar_id = ? AND e.external_source = 'caldav' AND e.caldav_account_id = ?
      AND ((p.reach = 'this' AND p.day = ?) OR (p.reach = 'following' AND p.day <= ?))
  `).get(incoming.seriesUid, accountId, day, day);
}

/**
 * The inbound has written the rule of the server, which does not know the cut
 * yet: put it back.
 * @param {Db} conn
 */
export function reapplyPendingCut(conn, /** @type {number} */ eventId) {
  const days = pendingExclusions(conn, eventId).flatMap((p) => (p.until_day ? [p.until_day] : [])).sort();
  if (!days.length) return;
  const rule = conn.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?').get(eventId)?.recurrence_rule;
  if (!rule) return;
  // Somebody may have ended it earlier on the server: that end stays.
  const until = untilDayOf(rule);
  if (until && until < days[0]) return;
  conn.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?').run(ruleEndingOn(rule, days[0]), eventId);
}

/**
 * A rule somebody sets on the series afterwards is their answer to where it
 * ends: a cut that is still waiting must not undo it.
 * @param {Db} conn
 */
export function forgetSupersededCuts(conn, /** @type {number} */ eventId, /** @type {string|null} */ newRule) {
  const until = untilDayOf(newRule);
  conn.prepare(`
    DELETE FROM calendar_pending_exclusions
    WHERE event_id = ? AND reach = 'following' AND (? IS NULL OR until_day < ?)
  `).run(eventId, until, until);
}

const stamp = (/** @type {string} */ value) =>
  `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  + (value.length > 8 ? `T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}` : '');
const icsStamp = (/** @type {string} */ iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const tzidOf = (/** @type {string} */ params) => /;TZID="?([^;:"]+)/i.exec(params)?.[1]?.trim() ?? null;

/**
 * The pending exclusions written into the object as it is on the server now.
 *
 * Everything is counted in the form of its DTSTART: an occurrence is the one on
 * a day of that clock, so a series whose time was changed in between still loses
 * the day the person chose. EXDATE takes the form of DTSTART; UNTIL is the start
 * of the last occurrence that stays, in UTC where DTSTART names a zone or UTC
 * (RFC 5545 §3.3.10).
 *
 * @param {Db} conn
 * @param {string} ics
 * @param {string} uid
 * @param {Exclusion[]} exclusions
 * @returns {{ ics: string, done: number[] }} `done`: what the returned object
 *   holds. The others could not be placed in it and stay.
 */
export function writeExclusions(conn, ics, uid, exclusions) {
  const unwritten = { ics, done: /** @type {number[]} */ ([]) };
  const object = readSeriesObject(ics, uid);
  const master = object && parseICS(ics).find((ev) => ev.uid === uid && !ev.recurrenceId && ev.rrule);
  if (!object || !master) return unwritten;

  const household = householdTimeZone(conn);
  const { params, value } = object.dtstart;
  const zone = tzidOf(params);
  const kind = /^\d{8}$/.test(value.trim()) ? 'date' : value.trim().endsWith('Z') ? 'utc' : zone ? 'zoned' : 'floating';
  if (kind === 'zoned' && !isValidTimeZone(/** @type {string} */ (zone))) return unwritten;

  /** The day, on the clock of DTSTART, of an instant (`...Z`), a wall time or a date. */
  const dayOf = (/** @type {string} */ iso, /** @type {string|null} */ readIn = null) => {
    if (kind === 'date' || !iso.includes('T')) return iso.slice(0, 10);
    const zulu = iso.endsWith('Z');
    if (kind === 'floating') return zulu ? /** @type {{ date: string }} */ (utcToWall(iso, household)).date : iso.slice(0, 10);
    const clock = kind === 'utc' ? 'UTC' : /** @type {string} */ (zone);
    const from = readIn && isValidTimeZone(readIn) ? readIn : null;
    if (!zulu && !from) return iso.slice(0, 10);
    return /** @type {{ date: string }} */ (utcToWall(zulu ? iso : localToUTCOccurrence(iso, /** @type {string} */ (from)), clock)).date;
  };
  // A key without a zone was made by the household clock.
  const dayOfKey = (/** @type {string} */ key) => dayOf(key, household);
  const dayOfProperty = (/** @type {{ params: string, value: string }} */ p) =>
    dayOf(stamp(p.value) + (p.value.endsWith('Z') ? 'Z' : ''), tzidOf(p.params));

  const thisDays = new Map(exclusions.filter((x) => x.reach === 'this').map((x) => [x.id, dayOfKey(x.recurrence_id)]));
  const cuts = exclusions.filter((x) => x.reach === 'following').map((x) => ({ id: x.id, day: dayOfKey(x.recurrence_id) }));
  const cutDay = cuts.map((c) => c.day).sort()[0] ?? null;
  const lastDay = [...thisDays.values(), ...(cutDay ? [cutDay] : [])].sort().pop();
  if (!lastDay) return unwritten;

  const pseudo = {
    id: 0, start_datetime: master.dtstart, end_datetime: master.dtend, all_day: master.allDay ? 1 : 0,
    tzid: master.tzid, recurrence_rule: master.rrule,
  };
  const occurrences = /** @type {{ start_datetime: string }[]} */ (expandRecurringEvents([pseudo], shiftDateKey(master.dtstart.slice(0, 10), -2), shiftDateKey(lastDay, 2), null,
    { householdZone: household, maxIterations: MAX_EXPANSION_ITERATIONS }))
    .map((instance) => ({ start: instance.start_datetime, day: dayOf(instance.start_datetime) }));

  const done = [];
  let rrule = null;
  // Another client may have given the series a rule this app cannot count: an
  // UNTIL worked out from it could end the series earlier than the person chose.
  if (cutDay && countableRule(object.rrule, dayOf(master.dtstart))) {
    const last = occurrences.filter((o) => o.day < cutDay).pop();
    // RDATE adds occurrences that UNTIL does not end.
    if (last && !object.hasRDate) {
      const until = kind === 'date' ? last.day.replace(/-/g, '')
        : kind === 'floating' ? last.day.replace(/-/g, '') + value.trim().slice(8)
          : icsStamp(new Date(last.start).toISOString());
      rrule = [...object.rrule.split(';').filter((part) => part && !/^(UNTIL|COUNT)=/i.test(part)), `UNTIL=${until}`].join(';');
      done.push(...cuts.map((c) => c.id));
    }
  }

  const addExdates = [];
  const excluded = new Set(object.exdates.map(dayOfProperty));
  // THISANDFUTURE changes every later occurrence too: its component stays.
  const ranged = new Set(object.overrides.filter((o) => /;RANGE=/i.test(o.params)).map(dayOfProperty));
  const replaced = new Set(object.overrides.map(dayOfProperty));
  const dropped = new Set();
  for (const [id, day] of thisDays) {
    if (ranged.has(day) || (!replaced.has(day) && !excluded.has(day) && !occurrences.some((o) => o.day === day))) continue;
    dropped.add(day);
    if (!excluded.has(day)) {
      excluded.add(day);
      addExdates.push(`EXDATE${params}:${day.replace(/-/g, '')}${value.trim().slice(8)}`);
    }
    done.push(id);
  }

  return {
    ics: editSeriesObject(ics, uid, {
      addExdates,
      rrule,
      dropOverride: (id) => dropped.has(dayOfProperty(id)) || (rrule !== null && dayOfProperty(id) >= /** @type {string} */ (cutDay)),
    }),
    done,
  };
}
