// --------------------------------------------------------
// Lesen: Ausnahmen in gelesene Zeilen auflösen, verknüpfte Ausnahmen laden und
// entscheiden, welche Serie lokal geändert werden darf.
// Überblick und Schichtung: server/services/calendar-occurrence-overrides.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { rowVisible } from '../../authorize/index.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import {
  CalendarOccurrenceError, isLinkedOccurrence, seriesIdFor, loadOccurrenceMasters,
  resolveOccurrence, hasColumn, canonicalIds, assignmentIds,
} from './core.js';
import { canExcludeSyncedOccurrences, pendingExclusions } from '../caldav-occurrence-delete.js';

const log = createLogger('CalendarOccurrenceOverrides');

/**
 * Resolves a mixed row set while loading every referenced parent once.
 * Reader orchestration may supply a projection-aware loader; the authoritative
 * merge and recurrence model remain here regardless of row shape.
 */
export function resolveEventRows(database, rows, { loadMasters = loadOccurrenceMasters } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const parentIds = [...new Set(rows
    .filter(isLinkedOccurrence)
    .map((row) => Number(row.recurrence_parent_id)))];
  if (parentIds.length === 0) return rows;

  const masters = loadMasters(database, parentIds);
  const mastersById = new Map(masters.map((master) => [Number(master.id), master]));
  return rows.map((row) => {
    if (!isLinkedOccurrence(row)) return row;
    try {
      return resolveOccurrence(database, row, mastersById.get(Number(row.recurrence_parent_id)));
    } catch (error) {
      if (!(error instanceof CalendarOccurrenceError)
          || error.code !== 'invalid_recurrence_id') throw error;
      log.warn('Linked calendar occurrence is no longer reachable; serving it standalone.', {
        eventId: row.id,
        recurrenceParentId: row.recurrence_parent_id,
        recurrenceId: row.recurrence_id,
        error: error.message,
      });
      return {
        ...row,
        recurrence_parent_id: null,
        recurrence_id: null,
        overridden_fields: null,
        recurrence_rule: null,
        series_id: Number(row.id),
        is_occurrence_override: false,
        occurrence_override_unreachable: true,
        assignment_owner_id: Number(row.id),
        attachment_owner_id: Number(row.id),
        reminder_owner_id: Number(row.id),
        reminder_anchor_start: row.start_datetime,
      };
    }
  });
}

/** Loads linked replacements by series owner and their displayed overlap. */
export function loadLinkedOverrides(database, parentIds, from = null, to = null) {
  const ids = [...new Set((parentIds ?? [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return [];

  const idList = sqlInList(ids);
  const where = [`recurrence_parent_id IN (${idList.sql})`];
  const params = [idList.param];
  if (from) {
    where.push('DATE(COALESCE(end_datetime, start_datetime)) >= DATE(?)');
    params.push(from);
  }
  if (to) {
    where.push('DATE(start_datetime) <= DATE(?)');
    params.push(to);
  }
  return database.prepare(`
    SELECT * FROM calendar_events
    WHERE ${where.join('\n      AND ')}
    ORDER BY start_datetime ASC, id ASC
  `).all(...params);
}

function configuredOutlookWritableTargets(database) {
  const requiredColumns = [
    ['outlook_accounts', 'id'],
    ['outlook_accounts', 'auto_sync_calendar_id'],
    ['outlook_accounts', 'owner_user_id'],
    ['outlook_calendar_selection', 'account_id'],
    ['outlook_calendar_selection', 'calendar_id'],
    ['outlook_calendar_selection', 'enabled'],
    ['outlook_calendar_selection', 'can_edit'],
    ['calendar_events', 'visibility'],
    ['calendar_events', 'created_by'],
    ['event_assignments', 'event_id'],
    ['event_assignments', 'user_id'],
  ];
  if (!requiredColumns.every(([table, column]) => hasColumn(database, table, column))) return [];
  // needs_reauth ist nur vorübergehend: ein Reconnect darf die Serie nicht
  // unbemerkt mit verknüpften Einzelausnahmen an ein beschreibbares Ziel senden.
  return database.prepare(`
    SELECT a.id, a.owner_user_id, a.auto_sync_calendar_id, c.calendar_id
    FROM outlook_accounts a
    JOIN outlook_calendar_selection c ON c.account_id = a.id
    WHERE a.auto_sync_calendar_id IS NOT NULL AND a.owner_user_id IS NOT NULL
      AND c.enabled = 1 AND c.can_edit = 1
  `).all();
}

export function hasConfiguredOutlookAutoSyncTarget(database, row, assignments,
  targets = configuredOutlookWritableTargets(database)) {
  if (!row || row.external_source !== 'local') return false;
  const assignedIds = assignments === undefined
    ? canonicalIds(assignmentIds(database, row.id))
    : canonicalIds(assignments);
  return targets.some((target) => {
    const calendarId = Number(row.target_outlook_account_id) === Number(target.id)
      ? row.target_outlook_calendar_id
      : target.auto_sync_calendar_id;
    // Would the target's owner see the series? The assignments are handed in: the
    // row may carry proposed values that are not stored yet, so nothing is read.
    return calendarId === target.calendar_id
      && rowVisible(database, 'events', row, target.owner_user_id, { assignedIds });
  });
}

function hasLocalSeriesOrigin(row) {
  return !!row?.recurrence_rule
    && row.external_source === 'local'
    && row.external_calendar_id == null
    && row.calendar_ref_id == null
    && row.subscription_id == null
    && row.external_object_url == null
    && row.recurrence_parent_id == null;
}

function structurallyIneligible(row) {
  return !row?.recurrence_rule
    || row.external_source !== 'local'
    || row.external_calendar_id != null
    || row.calendar_ref_id != null
    || row.subscription_id != null
    || row.external_object_url != null
    || row.target_google_calendar_id != null
    || row.target_caldav_account_id != null
    || row.target_caldav_calendar_url != null
    || row.target_outlook_account_id != null
    || row.target_outlook_calendar_id != null
    || row.recurrence_parent_id != null;
}

/** Classifies distinct persisted masters with shared schema and ownership queries. */
function classifyLocalSeriesBatch(database, rows) {
  const masters = [...new Map((rows ?? [])
    .filter((row) => row && Number.isInteger(Number(row.id)))
    .map((row) => [Number(row.id), row])).values()];
  const result = new Map(masters.map((row) => [
    Number(row.id),
    !hasLocalSeriesOrigin(row)
      ? { eligible: false, reason: 'ineligible_series', local: false }
      : null,
  ]));
  const candidates = masters.filter((row) => result.get(Number(row.id)) === null);
  if (candidates.length === 0) return result;

  const idList = sqlInList(candidates.map((row) => Number(row.id)));
  const disqualified = new Set();
  const generatedOwnerColumns = [
    ['birthdays', 'calendar_event_id'],
    ['birthdays', 'name_day_calendar_event_id'],
    ['housekeeping_work_sessions', 'calendar_event_id'],
  ].filter(([table, column]) => hasColumn(database, table, column));
  if (generatedOwnerColumns.length > 0) {
    const unions = generatedOwnerColumns.map(([table, column]) =>
      `SELECT ${column} AS event_id FROM ${table} WHERE ${column} IN (${idList.sql})`);
    const params = generatedOwnerColumns.map(() => idList.param);
    for (const row of database.prepare(unions.join('\nUNION\n')).all(...params)) {
      disqualified.add(Number(row.event_id));
    }
  }
  if (hasColumn(database, 'outlook_event_links', 'event_id')) {
    for (const row of database.prepare(`
      SELECT DISTINCT event_id FROM outlook_event_links
      WHERE event_id IN (${idList.sql})
    `).all(idList.param)) disqualified.add(Number(row.event_id));
  }

  const autoSyncTargets = configuredOutlookWritableTargets(database);
  if (autoSyncTargets.length > 0) {
    const assignments = new Map();
    for (const row of database.prepare(`
      SELECT event_id, user_id FROM event_assignments
      WHERE event_id IN (${idList.sql})
    `).all(idList.param)) {
      if (!assignments.has(Number(row.event_id))) assignments.set(Number(row.event_id), []);
      assignments.get(Number(row.event_id)).push(Number(row.user_id));
    }
    for (const row of candidates) {
      if (hasConfiguredOutlookAutoSyncTarget(database, row,
        assignments.get(Number(row.id)) ?? [], autoSyncTargets)) {
        disqualified.add(Number(row.id));
      }
    }
  }

  for (const row of candidates) {
    const eligible = !structurallyIneligible(row) && !disqualified.has(Number(row.id));
    result.set(Number(row.id), {
      eligible,
      reason: eligible ? null : 'ineligible_series',
      local: true,
    });
  }
  return result;
}

/** Classifies persisted series ownership independently of the requesting actor. */
export function classifyLocalSeries(database, row) {
  if (!row || !Number.isInteger(Number(row.id))) {
    return { eligible: false, reason: 'ineligible_series' };
  }
  const { eligible, reason } = classifyLocalSeriesBatch(database, [row]).get(Number(row.id));
  return { eligible, reason };
}

/** Local origin is independent of whether the provider can carry linked overrides. */
export function isLocallyOwnedSeries(database, row) {
  return classifyLocalSeriesBatch(database, [row]).get(Number(row?.id))?.local === true;
}

/** Builds request-local capability metadata once per distinct recurring master. */
export function buildRecurrenceCapabilityMap(database, events, {
  actorId = null,
} = {}) {
  const mastersById = new Map();
  for (const event of events ?? []) {
    const linked = event?.is_occurrence_override === true || isLinkedOccurrence(event);
    if (!linked && !event?.recurrence_rule) continue;
    const seriesId = Number(event.series_id ?? seriesIdFor(event));
    if (!Number.isInteger(seriesId) || seriesId < 1) continue;
    if (!linked && Number(event.id) === seriesId) mastersById.set(seriesId, event);
    else if (!mastersById.has(seriesId)) mastersById.set(seriesId, null);
  }
  const missing = [...mastersById].filter(([, master]) => !master).map(([id]) => id);
  if (missing.length > 0) {
    const missingList = sqlInList(missing);
    const loaded = database.prepare(`
      SELECT * FROM calendar_events WHERE id IN (${missingList.sql})
    `).all(missingList.param);
    for (const master of loaded) mastersById.set(Number(master.id), master);
  }

  const masters = [...mastersById.values()].filter(Boolean);
  const classifications = classifyLocalSeriesBatch(database, masters);
  // Provider write access can change outside our configuration endpoints. A
  // linked series must never fall back to the standalone+EXDATE workflow: that
  // workflow cannot remove or replace an existing linked child.
  const legacyCandidates = masters.filter((master) => {
    const classification = classifications.get(Number(master.id));
    return classification?.local && !classification.eligible;
  }).map((master) => Number(master.id));
  const legacyList = sqlInList(legacyCandidates);
  const linkedParents = new Set(legacyCandidates.length === 0 ? [] : database.prepare(`
    SELECT DISTINCT recurrence_parent_id FROM calendar_events
    WHERE recurrence_parent_id IN (${legacyList.sql})
  `).all(legacyList.param).map((row) => Number(row.recurrence_parent_id)));
  const capabilities = new Map();
  // Whether the actor sees a master: rowVisible(database, 'events', ...), the
  // rule of the whole-series routes that loaded the row. Visibility deliberately
  // has no admin bypass (#474).
  for (const [seriesId, master] of mastersById) {
    if (!master) continue;
    const classification = classifications.get(seriesId)
      ?? { eligible: false, reason: 'ineligible_series' };
    // A synced series (#1711). `master` may be an expanded occurrence with its
    // own start; the stored row answers.
    const synced = master.external_source === 'caldav'
      ? database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId) : null;
    capabilities.set(seriesId, {
      master,
      canDeleteSyncedOccurrence: !!synced && canExcludeSyncedOccurrences(database, synced)
        && rowVisible(database, 'events', synced, actorId),
      syncedDeletionPending: !!synced && pendingExclusions(database, seriesId).some((p) => p.failed),
      isLocalRecurringSeries: classification.local === true,
      canOverrideOccurrence: classification.eligible
        && rowVisible(database, 'events', master, actorId),
      canDetachOccurrence: classification.local === true && !classification.eligible
        && !linkedParents.has(seriesId)
        && rowVisible(database, 'events', master, actorId),
    });
  }
  return capabilities;
}

/** Returns structural eligibility; route visibility supplies actor authorization. */
export function isEligibleLocalSeries(database, row, actorId) {
  const classification = classifyLocalSeries(database, row);
  if (!classification.eligible) return classification;
  // Occurrence mutations use the same policy as the whole-series routes that
  // loaded the row; no admin bypass (#474).
  if (!rowVisible(database, 'events', row, actorId)) {
    return { eligible: false, reason: 'not_authorized' };
  }
  return classification;
}

/**
 * Ein Vorkommen traegt eine eigene Sichtbarkeit: die der Serie sagt nichts
 * darueber, ob dieses eine zu sehen ist. Wer es nicht sieht, bekommt dieselbe
 * 404 wie auf eine unsichtbare Serie, ohne Admin-Ausnahme (#474). `child` ist
 * die Zeile hinter dem Slot, `null`/`undefined` heisst: der Slot folgt der Serie.
 *
 * Jede Mutation eines Slots fragt hier (loadOverrideSlot, splitSeries,
 * deleteOccurrence, truncateSeries), in ihrer Transaktion.
 *
 * @param {any} database
 * @param {any} child
 * @param {any} actorId
 */
export function assertSlotChildVisible(database, child, actorId) {
  if (!child || rowVisible(database, 'events', child, actorId)) return;
  throw new CalendarOccurrenceError('Calendar series not found.', {
    status: 404,
    code: 'calendar_series_not_found',
  });
}

export function loadSeriesForMutation(database, seriesId, actorId, isAdmin, authorizeActor = true) {
  const id = Number(seriesId);
  const master = Number.isInteger(id) && id > 0
    ? database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id)
    : null;
  if (!master) {
    throw new CalendarOccurrenceError('Calendar series not found.', {
      status: 404,
      code: 'calendar_series_not_found',
    });
  }
  const eligibility = authorizeActor
    ? isEligibleLocalSeries(database, master, actorId)
    : classifyLocalSeries(database, master);
  if (!eligibility.eligible) {
    const unauthorized = eligibility.reason === 'not_authorized';
    throw new CalendarOccurrenceError(
      unauthorized ? 'Not authorized.' : 'This calendar series cannot use occurrence overrides.',
      {
        status: unauthorized ? 403 : 400,
        code: eligibility.reason,
      },
    );
  }
  return master;
}
