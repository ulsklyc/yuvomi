// --------------------------------------------------------
// Serie ändern: updateSeriesWithOverrides, verwaiste Ausnahmen und das
// Umschlüsseln, wenn sich die Uhr einer Serie ändert (#2034).
// Überblick und Schichtung: server/services/calendar-occurrence-overrides.js.
// --------------------------------------------------------

import { isOccurrenceKey, occurrenceClock, occurrenceSlotOf } from '../calendar-events.js';
import { rowVisible } from '../../authorize/index.ts';
import { fanOutEventReminders } from '../event-reminder-fanout.js';
import { hasExplicitZone, householdTimeZone, shiftDateKey } from '../../utils/timezone.js';
import { seriesDayStep } from '../series-day-step.ts';
import {
  CalendarOccurrenceError, CalendarAttachmentCloneRequiredError, parseOverrideFields,
  occurrencesForKey, baseOccurrenceFor, resolveOccurrence, SCALAR_OVERRIDE_FIELDS, runTransaction,
  normalizeScalar, orderedIds, canonicalIds, canonicalOffsets, assignmentIds, loadProjectedEvent,
  OVERRIDE_FIELDS, assignmentPrimary, sameNumberSet,
} from './core.js';
import { hasConfiguredOutlookAutoSyncTarget, loadSeriesForMutation } from './read.js';
import {
  attachmentValues, detachedAttachmentCloneRequests, syncOwnedAttachmentAccess, replaceAssignments,
  replaceReminders, shiftOwnedReminders, materializeDetachedChild,
} from './write.js';

/**
 * Die verknuepften Einzelvorkommen einer Serie, geordnet nach ihrer Lage.
 *
 * `fromDay`: nur die ab diesem Schleifentag. Verglichen wird ueber
 * `orderOf` (`occurrenceClock().keyOrder`), nicht als Text: seit Schritt 4
 * von #2034 tragen die Zeilen einer Serie zwei Schluesselformen nebeneinander,
 * und `recurrence_id >= ?` ordnete `2035-03-24T23:30:00Z` vor `2035-03-25`.
 */
export function linkedChildren(database, seriesId, fromDay = null, orderOf = null) {
  const rows = database.prepare(`
    SELECT * FROM calendar_events
    WHERE recurrence_parent_id = ?
    ORDER BY recurrence_id, id
  `).all(seriesId);
  if (!fromDay) return rows;
  const order = orderOf ?? ((key) => String(key ?? '').slice(0, 10));
  return rows
    .map((row) => ({ row, at: order(row.recurrence_id) }))
    .filter(({ at }) => at >= fromDay)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : Number(a.row.id) - Number(b.row.id)))
    .map(({ row }) => row);
}

/**
 * The occurrences of `children` that `actorId` does not see.
 * @param {any} database @param {any[]} children @param {any} actorId
 */
export function hiddenChildren(database, children, actorId) {
  return children.filter((child) => !rowVisible(database, 'events', child, actorId));
}

/**
 * An occurrence somebody closed for others keeps its people and its audience when
 * a person who does not see it changes them for the series: an inherited half
 * would open it. What the change touches becomes the occurrence's own value, the
 * rest is inherited as before. Changes the rows in `children` as well.
 *
 * @param {any} database @param {any[]} children @param {any} master @param {any} actorId
 * @param {{ assignments: any, visibility: any }} change
 */
export function keepHiddenChildrenClosed(database, children, master, actorId, { assignments, visibility }) {
  const people = canonicalIds(assignmentIds(database, master.id));
  const touched = [
    ...(sameNumberSet(people, canonicalIds(assignments)) ? [] : ['assignments']),
    ...(visibility === master.visibility ? [] : ['visibility']),
  ];
  if (touched.length === 0) return;
  for (const child of hiddenChildren(database, children, actorId)) {
    const own = parseOverrideFields(child.overridden_fields);
    const kept = touched.filter((field) => !own.includes(field));
    if (kept.length === 0) continue;
    if (kept.includes('assignments')) {
      replaceAssignments(database, child.id, people);
      child.assigned_to = assignmentPrimary(master, people);
    }
    if (kept.includes('visibility')) child.visibility = master.visibility;
    child.overridden_fields = JSON.stringify(OVERRIDE_FIELDS.filter((field) => own.includes(field) || kept.includes(field)));
    database.prepare('UPDATE calendar_events SET assigned_to = ?, visibility = ?, overridden_fields = ? WHERE id = ?')
      .run(child.assigned_to ?? null, child.visibility, child.overridden_fields, child.id);
  }
}

const SERIES_UPDATE_FIELDS = Object.freeze([
  ...SCALAR_OVERRIDE_FIELDS,
  'local_calendar_id',
  'recurrence_rule',
  'target_google_calendar_id',
  'target_caldav_account_id',
  'target_caldav_calendar_url',
  'target_outlook_account_id',
  'target_outlook_calendar_id',
]);

export function hasOutboundTarget(row) {
  return row.target_google_calendar_id != null
    || row.target_caldav_account_id != null
    || row.target_caldav_calendar_url != null
    || row.target_outlook_account_id != null
    || row.target_outlook_calendar_id != null;
}

export function orphanConflict(count) {
  return new CalendarOccurrenceError(
    'Edited occurrences no longer fit this recurrence rule.',
    {
      status: 409,
      code: 'calendar_override_orphans',
      conflict: 'calendar_override_orphans',
      orphanedOverrideCount: count,
    },
  );
}

export function classifyOrphans(children, proposed, detachAll, householdZone = null, keyOf = (child) => child.recurrence_id) {
  if (detachAll) return children;
  return children.filter((child) => {
    try {
      baseOccurrenceFor(proposed, keyOf(child), householdZone);
      return false;
    } catch {
      return true;
    }
  });
}

// --------------------------------------------------------
// UMSCHLUESSELN (#2034, Auflage 2 und F5).
//
// Der Schluessel in Format A traegt die Uhrzeit des Originalstarts. Aendert
// sich die Uhr einer Serie - Start, Ganztaegigkeit, `tzid`, oder bei einer
// Zeile mit zonenlosem Start neben `tzid` die Haushaltszone (#1993) -, nennen
// ihre gespeicherten Ausnahmen und Einzelvorkommen Zeitpunkte, die es nicht
// mehr gibt. Sie werden deshalb in DERSELBEN Transaktion auf die neue Uhr
// umgeschrieben: ein Schluessel bleibt an seinem SCHLEIFENTAG, so wie der
// alte Tagesschluessel an seinem Tag blieb. Ein alter Schluessel wird dabei
// nach der Lesart von main aufgeloest und exakt geschrieben; trifft er zwei
// Vorkommen (Umstellungsnacht) oder keines, bleibt er, wie er ist.
// --------------------------------------------------------

/** Aendert sich zwischen zwei Fassungen einer Serie die Uhr ihrer Vorkommen? */
function seriesClockChanged(before, after, beforeZone, afterZone = beforeZone) {
  if (!before?.recurrence_rule && !after?.recurrence_rule) return false;
  return String(before.start_datetime ?? '') !== String(after.start_datetime ?? '')
    || Boolean(before.all_day) !== Boolean(after.all_day)
    || (before.tzid ?? null) !== (after.tzid ?? null)
    || (beforeZone !== afterZone && (seriesReadsHouseholdZone(before) || seriesReadsHouseholdZone(after)));
}

/** Liest die Uhr dieser Zeile die Haushaltszone (#1993)? */
function seriesReadsHouseholdZone(row) {
  return !!row?.tzid && !row.all_day && !hasExplicitZone(row.start_datetime);
}

/**
 * Bildet einen Schluessel der alten Fassung auf den der neuen ab, ueber den
 * Schleifentag. `null` heisst: bleibt, wie er ist.
 * `dayStep`: um so viele Tage zaehlt die neue Fassung ihre Vorkommen anders (`seriesDayStep`, #4186).
 */
export function slotRekeyer(fromSeries, toSeries, fromZone, toZone = fromZone, dayStep = 0) {
  const from = occurrenceClock(fromSeries, fromZone);
  const to = occurrenceClock(toSeries, toZone);
  return (key) => {
    if (!isOccurrenceKey(key)) return null;
    let days = from.dayCandidatesOfKey(key);
    if (from.isLegacyKey(key) && days.length > 1) {
      // Nur Tage, an denen die Regel wirklich ein Vorkommen hat.
      days = occurrencesForKey(fromSeries, key, fromZone).map((row) => occurrenceSlotOf(row).day);
    }
    if (days.length !== 1) return null;
    const next = to.keyFor(dayStep ? shiftDateKey(days[0], dayStep) : days[0]);
    return next === key ? null : next;
  };
}

/** Schreibt die Ausnahmen einer Serie um (`rekey` aus `slotRekeyer`). */
function rekeySeriesExceptions(database, seriesId, rekey) {
  const moves = database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?
  `).all(seriesId)
    .map((row) => [row.exception_date, rekey(row.exception_date)])
    .filter(([, next]) => next);
  const remove = database.prepare(`
    DELETE FROM calendar_event_exceptions WHERE event_id = ? AND exception_date = ?
  `);
  const insert = database.prepare(`
    INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `);
  for (const [old] of moves) remove.run(seriesId, old);
  for (const [, next] of moves) insert.run(seriesId, next);
  return moves.length;
}

/**
 * Schreibt die Schluessel verknuepfter Einzelvorkommen um, zweiphasig: der
 * Unique-Index (recurrence_parent_id, recurrence_id) darf auch zwischendurch
 * keine Doppelung sehen.
 */
export function rekeyChildren(database, moves) {
  const pending = moves.filter(({ from, to }) => to && to !== from);
  const update = database.prepare('UPDATE calendar_events SET recurrence_id = ? WHERE id = ?');
  for (const { id } of pending) update.run(`~rekey~${id}`, id);
  for (const { id, to } of pending) update.run(to, id);
}

/**
 * Wechsel der Haushaltszone (F5 zu #2034): Zeilen mit `tzid` und zonenlosem
 * Start (#1993) lesen ihren Start in der Haushaltszone, ihre Vorkommen
 * wandern also mit. Ihre Ausnahmen und Einzelvorkommen werden in derselben
 * Transaktion wie der Wechsel umgeschluesselt. Der Aufrufer haelt die
 * Transaktion.
 * @returns {number} Anzahl umgeschriebener Schluessel
 */
export function rekeyForHouseholdZoneChange(database, fromZone, toZone) {
  if (!fromZone || !toZone || fromZone === toZone) return 0;
  const series = database.prepare(`
    SELECT * FROM calendar_events
    WHERE recurrence_rule IS NOT NULL AND tzid IS NOT NULL AND COALESCE(all_day, 0) = 0
  `).all().filter(seriesReadsHouseholdZone);
  let moved = 0;
  for (const row of series) {
    const rekey = slotRekeyer(row, row, fromZone, toZone);
    moved += rekeySeriesExceptions(database, row.id, rekey);
    const children = linkedChildren(database, row.id)
      .map((child) => ({ id: child.id, from: child.recurrence_id, to: rekey(child.recurrence_id) }));
    rekeyChildren(database, children);
    moved += children.filter(({ to }) => to).length;
  }
  return moved;
}

/**
 * Umschluesseln nach einer Aenderung an einer Serie, die NICHT ueber
 * `updateSeriesWithOverrides` laeuft (PUT /calendar/:id ohne Einzelvorkommen):
 * nur ihre Ausnahmen. Der Aufrufer haelt die Transaktion.
 */
export function rekeySeriesAfterUpdate(database, before, after, householdZone) {
  if (!seriesClockChanged(before, after, householdZone)) return 0;
  return rekeySeriesExceptions(database, before.id, slotRekeyer(
    before, after, householdZone, householdZone, seriesDayStep(before, after, householdZone),
  ));
}

function applySeriesChanges(database, seriesId, changes) {
  const entries = SERIES_UPDATE_FIELDS
    .filter((field) => Object.hasOwn(changes, field))
    .map((field) => [field, normalizeScalar(field, changes[field])]);
  if (entries.length === 0) return;
  database.prepare(`
    UPDATE calendar_events
    SET ${entries.map(([field]) => `${field} = ?`).join(', ')}
    WHERE id = ?
  `).run(...entries.map(([, value]) => value), seriesId);
}

function refreshInheritedChild(database, child, oldResolved, updatedMaster, tz, mayWidenAttachment = () => false) {
  const fields = parseOverrideFields(child.overridden_fields);
  const newBase = baseOccurrenceFor(updatedMaster, child.recurrence_id, tz);
  const values = { ...newBase };
  for (const field of fields) {
    if (SCALAR_OVERRIDE_FIELDS.includes(field)) values[field] = oldResolved[field];
  }
  const ownsAssignments = fields.includes('assignments');
  const ownsAttachment = fields.includes('attachment');
  const assignmentsBefore = canonicalIds(assignmentIds(database, child.id));
  const effectiveAssignments = ownsAssignments
    ? assignmentsBefore
    : canonicalIds(assignmentIds(database, updatedMaster.id));
  if (!ownsAssignments) {
    replaceAssignments(database, child.id, effectiveAssignments);
  }
  if (fields.includes('reminders')) {
    shiftOwnedReminders(
      database,
      child.id,
      oldResolved.start_datetime,
      values.start_datetime,
      tz,
    );
  }
  const effectiveAttachment = ownsAttachment
    ? attachmentValues(child)
    : attachmentValues(updatedMaster);

  database.prepare(`
    UPDATE calendar_events
    SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
        all_day = ?, location = ?, color = ?, icon = ?, assigned_to = ?,
        visibility = ?, countdown = ?, is_marker = ?, attachment_name = ?, attachment_mime = ?,
        attachment_size = ?, attachment_data = ?, attachment_document_id = ?
    WHERE id = ?
  `).run(
    values.title,
    values.description ?? null,
    values.start_datetime,
    values.end_datetime ?? null,
    values.all_day ? 1 : 0,
    values.location ?? null,
    values.color ?? null,
    values.icon ?? 'calendar',
    ownsAssignments ? child.assigned_to : (updatedMaster.assigned_to ?? null),
    values.visibility ?? 'all',
    values.countdown ? 1 : 0,
    /** @type {any} */ (values).is_marker ? 1 : 0,
    effectiveAttachment.attachment_name,
    effectiveAttachment.attachment_mime,
    effectiveAttachment.attachment_size,
    effectiveAttachment.attachment_data,
    effectiveAttachment.attachment_document_id,
    child.id,
  );
  if (ownsAttachment) {
    syncOwnedAttachmentAccess(
      database,
      effectiveAttachment.attachment_document_id,
      values.visibility,
      effectiveAssignments,
      mayWidenAttachment,
      { before: { visibility: oldResolved.visibility, userIds: assignmentsBefore } },
    );
  }
}

/** Applies a whole-series update with exact-count orphan confirmation. */
export function updateSeriesWithOverrides(database, {
  mayWidenAttachment = () => false,
  seriesId,
  actorId,
  isAdmin = false,
  changes = {},
  assignments,
  attachment,
  createAttachment,
  cloneDetachedAttachment,
  reminderOffsets: requestedReminderOffsets,
  confirmedOrphanCount,
  applyUpdate,
  authorizeActor = true,
}) {
  return runTransaction(database, () => {
    const master = loadSeriesForMutation(database, seriesId, actorId, isAdmin, authorizeActor);
    const current = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(master.id);
    const proposed = { ...current };
    for (const field of SERIES_UPDATE_FIELDS) {
      if (Object.hasOwn(changes, field)) proposed[field] = normalizeScalar(field, changes[field]);
    }
    const children = linkedChildren(database, master.id);
    const resolvedById = new Map(children.map((child) => [
      Number(child.id),
      resolveOccurrence(database, child, current),
    ]));
    const currentAssignments = canonicalIds(assignmentIds(database, master.id));
    const proposedAssignments = assignments === undefined
      ? currentAssignments
      : orderedIds(assignments);
    keepHiddenChildrenClosed(database, children, current, actorId, {
      assignments: proposedAssignments, visibility: proposed.visibility,
    });
    const detachAll = (!hasOutboundTarget(current) && hasOutboundTarget(proposed))
      || (!hasConfiguredOutlookAutoSyncTarget(database, current, currentAssignments)
        && hasConfiguredOutlookAutoSyncTarget(database, proposed, proposedAssignments));
    // Aendert sich die Uhr der Serie, wandern die Schluessel ihrer
    // Einzelvorkommen mit (#2034, Auflage 2) - verwaist ist nur, was auch am
    // umgeschluesselten Schleifentag kein Vorkommen mehr hat.
    const seriesZone = householdTimeZone(database);
    const proposedRekey = seriesClockChanged(current, proposed, seriesZone)
      ? slotRekeyer(current, proposed, seriesZone, seriesZone, seriesDayStep(current, proposed, seriesZone))
      : () => null;
    const orphans = classifyOrphans(
      children, proposed, detachAll, seriesZone,
      (child) => proposedRekey(child.recurrence_id) ?? child.recurrence_id,
    );
    const confirmationSupplied = confirmedOrphanCount !== undefined;
    if ((orphans.length > 0 || confirmationSupplied)
        && confirmedOrphanCount !== orphans.length) {
      throw orphanConflict(orphans.length);
    }

    const detachedCloneRequests = detachedAttachmentCloneRequests(database, orphans, current);
    if (detachedCloneRequests.length > 0 && typeof cloneDetachedAttachment !== 'function') {
      throw new CalendarAttachmentCloneRequiredError(detachedCloneRequests);
    }
    const claimedDocumentIds = new Set([
      Number(current.attachment_document_id),
      ...children.map((child) => Number(child.attachment_document_id)),
    ].filter((documentId) => Number.isInteger(documentId) && documentId > 0));

    // Die Zone des Haushalts einmal je Vorgang, nicht je Kind: die Schleife
    // unten laeuft ueber jedes Kind der Serie (siehe `reminderState()`).
    const reminderZone = householdTimeZone(database);
    for (const child of orphans) {
      materializeDetachedChild(database, child, current, {
        cloneDetachedAttachment,
        claimedDocumentIds,
        tz: reminderZone,
        mayWidenAttachment,
      });
    }
    if (typeof applyUpdate === 'function') applyUpdate(database, current);
    else applySeriesChanges(database, master.id, changes);
    if (Object.hasOwn(changes, 'local_calendar_id')) {
      database.prepare('UPDATE calendar_events SET local_calendar_id = ? WHERE recurrence_parent_id = ?')
        .run(changes.local_calendar_id ?? null, master.id);
    }
    const updatedAnchor = database.prepare(
      'SELECT start_datetime FROM calendar_events WHERE id = ?'
    ).get(master.id).start_datetime;
    shiftOwnedReminders(database, master.id, current.start_datetime, updatedAnchor, reminderZone);
    if (assignments !== undefined) {
      const userIds = orderedIds(assignments);
      database.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?')
        .run(userIds[0] ?? null, master.id);
      replaceAssignments(database, master.id, userIds);
    }
    const createdAttachment = typeof createAttachment === 'function'
      ? createAttachment()
      : attachment;
    if (createdAttachment !== undefined) {
      const values = attachmentValues(createdAttachment);
      database.prepare(`
        UPDATE calendar_events
        SET attachment_name = ?, attachment_mime = ?, attachment_size = ?,
            attachment_data = ?, attachment_document_id = ?
        WHERE id = ?
      `).run(
        values.attachment_name,
        values.attachment_mime,
        values.attachment_size,
        values.attachment_data,
        values.attachment_document_id,
        master.id,
      );
    }
    if (requestedReminderOffsets !== undefined) {
      const anchor = database.prepare('SELECT start_datetime FROM calendar_events WHERE id = ?')
        .get(master.id).start_datetime;
      replaceReminders(
        database,
        master.id,
        actorId,
        anchor,
        canonicalOffsets(requestedReminderOffsets),
        reminderZone,
      );
      fanOutEventReminders(database, master.id, master.created_by, { dropDerivedWhenOwn: true });
    }
    const updated = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(master.id);
    if (createdAttachment !== undefined) {
      syncOwnedAttachmentAccess(
        database,
        updated.attachment_document_id,
        updated.visibility,
        canonicalIds(assignmentIds(database, master.id)),
        mayWidenAttachment,
        { before: { visibility: current.visibility, userIds: currentAssignments }, attachmentSet: true },
      );
    }
    const orphanIds = new Set(orphans.map((child) => Number(child.id)));
    // Umschluesseln gegen die GESPEICHERTE neue Fassung, nicht gegen den
    // Vorschlag: PUT schreibt den Start in Speicherform (Wanduhr), und die
    // Schluessel muessen zu dem passen, was die Expansion ab jetzt liest.
    const rekey = seriesClockChanged(current, updated, seriesZone)
      ? slotRekeyer(current, updated, seriesZone, seriesZone, seriesDayStep(current, updated, seriesZone))
      : null;
    const keyed = new Map(children.map((child) => [
      Number(child.id),
      rekey?.(child.recurrence_id) ?? child.recurrence_id,
    ]));
    if (rekey) {
      rekeySeriesExceptions(database, master.id, rekey);
      rekeyChildren(database, children
        .filter((child) => !orphanIds.has(Number(child.id)))
        .map((child) => ({ id: child.id, from: child.recurrence_id, to: keyed.get(Number(child.id)) })));
    }
    for (const child of children) {
      if (!orphanIds.has(Number(child.id))) {
        refreshInheritedChild(
          database,
          { ...child, recurrence_id: keyed.get(Number(child.id)) },
          resolvedById.get(Number(child.id)),
          updated,
          reminderZone,
          mayWidenAttachment,
        );
      }
    }

    // A deleted or detached slot stays suppressed even if a temporary rule
    // cannot reach it; a later rule change must not resurrect the master slot.

    return {
      series: loadProjectedEvent(database, master.id),
      orphanedOverrideCount: orphans.length,
    };
  });
}
