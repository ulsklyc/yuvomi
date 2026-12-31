// --------------------------------------------------------
// Struktur einer Serie: ein Vorkommen löschen, die Serie kürzen oder an einem
// Vorkommen teilen (splitSeries).
// Überblick und Schichtung: server/services/calendar-occurrence-overrides.js.
// --------------------------------------------------------

import { ATTACHMENT_NARROW_ONLY } from '../../authorize/index.ts';
import { endsBeforeStart, hasAnyOccurrence, parseRRule } from '../recurrence.js';
import { expandRecurringEvents, occurrenceClock, occurrenceSlotOf } from '../calendar-events.js';
import { fanOutEventReminders } from '../event-reminder-fanout.js';
import {
  householdTimeZone, shiftDateKey, storedDayDiffersFromSeriesDay,
} from '../../utils/timezone.js';
import {
  OVERRIDE_FIELDS, DATE_ONLY_RE, CalendarOccurrenceError, CalendarAttachmentCloneRequiredError,
  invalidRecurrenceIdentity, parseOverrideFields, exactLookupIterationLimit, baseOccurrenceFor,
  slotKeyForms, findSlotChild, assertOccurrenceSlotCanBeMutated, resolveOccurrence,
  SCALAR_OVERRIDE_FIELDS, runTransaction, normalizeScalar, sameScalar, orderedIds, canonicalIds,
  canonicalOffsets, assignmentIds, assignmentPrimary, loadProjectedEvent, sameNumberSet,
} from './core.js';
import { assertSlotChildVisible, hasConfiguredOutlookAutoSyncTarget, loadSeriesForMutation } from './read.js';
import {
  attachmentValues, sameAttachment, attachmentDocumentExists, detachedAttachmentCloneRequests,
  independentAttachmentValues, syncOwnedAttachmentAccess, wallTimeMs, assertValidEffectiveInterval,
  shiftedDateTimeLike, reminderState, sameReminderState, replaceAssignments, replaceReminders,
  deleteEventReminders, shiftOwnedReminders, copyResolvedReminderState, materializeDetachedChild,
} from './write.js';
import {
  linkedChildren, hasOutboundTarget, orphanConflict, classifyOrphans, slotRekeyer, rekeyChildren,
  hiddenChildren, keepHiddenChildrenClosed,
  updateSeriesWithOverrides,
} from './series.js';

function firstSlotSeriesChanges(master, selected, changes) {
  const normalized = { ...changes };
  const slotShift = wallTimeMs(master.start_datetime) - wallTimeMs(selected.start_datetime);
  for (const field of ['start_datetime', 'end_datetime']) {
    if (!Object.hasOwn(changes, field) || changes[field] === null) continue;
    if (Number.isFinite(slotShift)) {
      const shifted = shiftedDateTimeLike(changes[field], slotShift);
      const representationChanged = DATE_ONLY_RE.test(String(master[field] ?? ''))
        !== DATE_ONLY_RE.test(String(changes[field]));
      normalized[field] = !representationChanged
          && wallTimeMs(shifted) === wallTimeMs(master[field])
        ? master[field]
        : shifted;
    }
  }
  return normalized;
}

function previousDateKey(dateKey) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function recurrenceIsEmptyAtAnchor(source, householdZone) {
  const start = String(source.start_datetime ?? '');
  // Dieselbe Zonenfrage wie die Expansion, ueber denselben Leser (#1993).
  const utcDiffersFromLocal = storedDayDiffersFromSeriesDay(start, source.tzid, householdZone);
  if (!hasAnyOccurrence(start, source.recurrence_rule, { utcDiffersFromLocal })) return true;
  // Ein Nachfolger, dessen Regel vor seinem eigenen Start endet (#1607). Nur
  // hier, wo eine Folgeserie GESCHRIEBEN wird - nicht in `hasAnyOccurrence`,
  // das auch Lesepfade fragen.
  return !utcDiffersFromLocal && endsBeforeStart(start, source.recurrence_rule);
}

export function assertSuccessorHasOccurrence(source, householdZone) {
  if (recurrenceIsEmptyAtAnchor(source, householdZone)) {
    throw new CalendarOccurrenceError(
      'The successor recurrence rule has no occurrence on or after its start date.',
      { status: 400, code: 'empty_successor_series' },
    );
  }
}

/**
 * COUNT des Nachfolgers: die Vorkommen ab dem gewaehlten Slot.
 *
 * Gezaehlt wird auf Schleifentagen bis zum Schleifentag des Slots, verglichen
 * wird sein exakter Schluessel (#2034). Vorher lief das Fenster bis zum
 * Schluessel selbst - einem UTC-Tag -, und oestlich von UTC liegt der
 * Schleifentag einen Tag DAHINTER: das gewaehlte Vorkommen fiel aus dem
 * Fenster, und "dieser und folgende" scheiterte (Codex-Review zu #2031).
 * Das Fenster beginnt am ersten Schleifentag, nicht am gespeicherten Datum:
 * westlich von UTC liegt der vor dem UTC-Datum des Starts.
 */
function remainingCountRule(master, selected, householdZone = null) {
  const count = parseRRule(master.recurrence_rule)?.count ?? null;
  if (count === null) return master.recurrence_rule;
  const placed = occurrenceSlotOf(selected);
  const clock = occurrenceClock(master, householdZone);
  const occurrences = expandRecurringEvents(
    [master],
    shiftDateKey(clock.seriesStart, -1),
    placed.day,
    new Map(),
    {
      includeRecurrenceIdentity: true,
      maxIterations: exactLookupIterationLimit(master, shiftDateKey(placed.day, 1)),
      householdZone,
    },
  );
  const selectedIndex = occurrences.findIndex((row) => occurrenceSlotOf(row)?.key === placed.key);
  if (selectedIndex < 0) {
    throw invalidRecurrenceIdentity(
      'The validated recurrence_id could not be indexed within the bounded series reach.',
    );
  }
  return String(master.recurrence_rule).replace(/COUNT=\d+/i, `COUNT=${count - selectedIndex}`);
}

/**
 * Kuerzt eine Regel so, dass sie vor dem SCHLEIFENTAG `seriesDay` endet -
 * dem Tag, an dem die Regel das gewaehlte Vorkommen zaehlt (#2034). Der
 * Schluessel selbst taugt dafuer nicht: fuer Los Angeles 23:30 nennt er den
 * UTC-Folgetag, und ein UNTIL auf dessen Vortag liess das gewaehlte Vorkommen
 * in der alten Serie stehen, waehrend die neue es noch einmal zeigte.
 */
function truncateRuleBefore(rule, seriesDay) {
  const raw = String(rule ?? '').replace(/^RRULE:/, '');
  const kept = raw.split(';').filter((segment) =>
    !/^UNTIL=/i.test(segment) && !/^COUNT=/i.test(segment)
  );
  return [...kept, `UNTIL=${previousDateKey(seriesDay).replaceAll('-', '')}`].join(';');
}

/** Deletes one original slot while leaving the master's EXDATE in place. */
export function deleteOccurrence(database, {
  seriesId,
  recurrenceId,
  actorId,
  isAdmin = false,
}) {
  return runTransaction(database, () => {
    const master = loadSeriesForMutation(database, seriesId, actorId, isAdmin);
    const zone = householdTimeZone(database);
    const slot = baseOccurrenceFor(master, recurrenceId, zone, { ambiguous: 'reject' });
    const forms = slotKeyForms(master, slot, zone);
    const child = findSlotChild(database, master.id, forms);
    assertSlotChildVisible(database, child, actorId);
    if (child) {
      deleteEventReminders(database, [child.id]);
      database.prepare('DELETE FROM calendar_events WHERE id = ?').run(child.id);
    }
    // Die Ausnahme in exakter Form: sie blendet genau dieses Vorkommen aus,
    // auch in der Umstellungsnacht (#2034).
    database.prepare(`
      INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date)
      VALUES (?, ?)
    `).run(master.id, forms.key);
    return { eventId: Number(master.id), recurrenceId: forms.key };
  });
}

/**
 * Occurrences the deleting person does not see stay: they become events of their
 * own, with what they show today. Nobody is told, the answer is the same as
 * without them. Call it before the series is deleted or shortened, in the same
 * transaction. An inherited attachment needs a copy, as for every detached
 * occurrence (CalendarAttachmentCloneRequiredError).
 *
 * @param {any} database @param {any} master @param {any[]} children @param {any} actorId
 * @param {any} cloneDetachedAttachment
 * @returns {any[]} the rows of `children` that go with the series
 */
function keepHiddenOccurrences(database, master, children, actorId, cloneDetachedAttachment) {
  const hidden = hiddenChildren(database, children, actorId);
  if (hidden.length === 0) return children;
  const requests = detachedAttachmentCloneRequests(database, hidden, master);
  if (requests.length > 0 && typeof cloneDetachedAttachment !== 'function') {
    throw new CalendarAttachmentCloneRequiredError(requests);
  }
  const claimedDocumentIds = new Set([
    Number(master.attachment_document_id),
    ...linkedChildren(database, master.id).map((child) => Number(child.attachment_document_id)),
  ].filter((documentId) => Number.isInteger(documentId) && documentId > 0));
  const tz = householdTimeZone(database);
  for (const child of hidden) {
    materializeDetachedChild(database, child, master, /** @type {any} */ ({
      cloneDetachedAttachment,
      claimedDocumentIds,
      tz,
      // The copy was made here and carries the rights of the source: it follows the
      // audience of its event, or it would show the household what was closed.
      mayWidenAttachment: () => ATTACHMENT_NARROW_ONLY,
    }));
  }
  const kept = new Set(hidden.map((child) => child.id));
  return children.filter((child) => !kept.has(child.id));
}

/**
 * Deletes an event, or a series with the occurrences the person sees.
 * @param {any} database @param {any} event @param {any} actorId
 * @param {{ cloneDetachedAttachment?: any }} [options]
 */
export function deleteEventWithOccurrences(database, event, actorId, { cloneDetachedAttachment } = {}) {
  return runTransaction(database, () => {
    const children = keepHiddenOccurrences(
      database, event, linkedChildren(database, event.id), actorId, cloneDetachedAttachment,
    );
    deleteEventReminders(database, [event.id, ...children.map((row) => row.id)]);
    return database.prepare('DELETE FROM calendar_events WHERE id = ?').run(event.id).changes > 0;
  });
}

/** Truncates immediately before an original slot, or deletes from the first slot. */
export function truncateSeries(database, {
  seriesId,
  recurrenceId,
  actorId,
  isAdmin = false,
  cloneDetachedAttachment = /** @type {any} */ (undefined),
}) {
  return runTransaction(database, () => {
    const master = loadSeriesForMutation(database, seriesId, actorId, isAdmin);
    const zone = householdTimeZone(database);
    const selected = baseOccurrenceFor(master, recurrenceId, zone, { ambiguous: 'reject' });
    assertSlotChildVisible(
      database, findSlotChild(database, master.id, slotKeyForms(master, selected, zone)), actorId,
    );
    const seriesDay = occurrenceSlotOf(selected).day;
    if (selected.is_series_start) {
      const row = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(master.id);
      deleteEventWithOccurrences(database, row, actorId, { cloneDetachedAttachment });
      return { wholeSeries: true, eventId: Number(master.id) };
    }
    const futureChildren = keepHiddenOccurrences(database, master, linkedChildren(
      database, master.id, seriesDay, occurrenceClock(master, zone).keyOrder,
    ), actorId, cloneDetachedAttachment);

    deleteEventReminders(database, futureChildren.map((row) => row.id));
    const deleteChild = database.prepare('DELETE FROM calendar_events WHERE id = ?');
    for (const child of futureChildren) deleteChild.run(child.id);
    const recurrenceRule = truncateRuleBefore(master.recurrence_rule, seriesDay);
    database.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
      .run(recurrenceRule, master.id);
    return { wholeSeries: false, eventId: Number(master.id), recurrenceRule };
  });
}

function insertSeriesRow(database, source) {
  return Number(database.prepare(`
    INSERT INTO calendar_events (
      title, description, start_datetime, end_datetime, all_day, location,
      color, icon, assigned_to, created_by, external_source, recurrence_rule,
      visibility, countdown, is_marker, attachment_name, attachment_mime, attachment_size,
      attachment_data, attachment_document_id, tzid, target_google_calendar_id,
      target_caldav_account_id, target_caldav_calendar_url,
      target_outlook_account_id, target_outlook_calendar_id, local_calendar_id, series_authored
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    source.title,
    source.description ?? null,
    source.start_datetime,
    source.end_datetime ?? null,
    source.all_day ? 1 : 0,
    source.location ?? null,
    source.color ?? null,
    source.icon ?? 'calendar',
    source.assigned_to ?? null,
    source.created_by,
    source.recurrence_rule,
    source.visibility ?? 'all',
    source.countdown ? 1 : 0,
    source.is_marker ? 1 : 0,
    source.attachment_name ?? null,
    source.attachment_mime ?? null,
    source.attachment_size ?? null,
    source.attachment_data ?? null,
    source.attachment_document_id ?? null,
    source.tzid ?? null,
    source.target_google_calendar_id ?? null,
    source.target_caldav_account_id ?? null,
    source.target_caldav_calendar_url ?? null,
    source.target_outlook_account_id ?? null,
    source.target_outlook_calendar_id ?? null,
    source.local_calendar_id ?? null,
  ).lastInsertRowid);
}

function scalarDifferencesFromBase(values, base, limitedTo = SCALAR_OVERRIDE_FIELDS) {
  return limitedTo.filter((field) => !sameScalar(values[field], base[field]));
}

function refreshReparentedChild(database, child, oldResolved, successor, successorAssignments, tz, mayWidenAttachment = () => false) {
  database.prepare('UPDATE calendar_events SET local_calendar_id = ? WHERE id = ?').run(successor.local_calendar_id ?? null, child.id);
  let newBase;
  try {
    newBase = baseOccurrenceFor(successor, child.recurrence_id, tz);
  } catch {
    throw new CalendarOccurrenceError(
      'A linked occurrence cannot belong to the successor recurrence rule.',
      { status: 400, code: 'invalid_successor_override' },
    );
  }
  const oldFields = parseOverrideFields(child.overridden_fields);
  const values = { ...newBase };
  for (const field of oldFields) {
    if (SCALAR_OVERRIDE_FIELDS.includes(field)) values[field] = oldResolved[field];
  }

  const fields = scalarDifferencesFromBase(values, newBase, oldFields.filter((field) =>
    SCALAR_OVERRIDE_FIELDS.includes(field)
  ));
  const effectiveAssignments = oldFields.includes('assignments')
    ? canonicalIds(assignmentIds(database, child.id))
    : successorAssignments;
  const childPrimary = assignmentPrimary(child, effectiveAssignments);
  const successorPrimary = assignmentPrimary(successor, successorAssignments);
  if (!sameNumberSet(effectiveAssignments, successorAssignments)
      || childPrimary !== successorPrimary) fields.push('assignments');
  const effectiveAttachment = oldFields.includes('attachment')
    ? attachmentValues(child)
    : attachmentValues(successor);
  if (!sameAttachment(effectiveAttachment, attachmentValues(successor))) fields.push('attachment');
  if (oldFields.includes('reminders')) {
    const childState = reminderState(database, child.id, oldResolved.start_datetime, tz);
    const seriesState = reminderState(database, successor.id, successor.start_datetime, tz);
    if (!sameReminderState(childState, seriesState)) {
      fields.push('reminders');
      shiftOwnedReminders(
        database,
        child.id,
        oldResolved.start_datetime,
        values.start_datetime,
        tz,
      );
    } else {
      deleteEventReminders(database, [child.id]);
    }
  }
  const orderedFields = OVERRIDE_FIELDS.filter((field) => fields.includes(field));

  if (orderedFields.length === 0) {
    deleteEventReminders(database, [child.id]);
    database.prepare('DELETE FROM calendar_events WHERE id = ?').run(child.id);
    database.prepare(`
      DELETE FROM calendar_event_exceptions
      WHERE event_id = ? AND exception_date = ?
    `).run(successor.id, child.recurrence_id);
    return true;
  }

  database.prepare(`
    UPDATE calendar_events
    SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
        all_day = ?, location = ?, color = ?, icon = ?, assigned_to = ?,
        visibility = ?, countdown = ?, is_marker = ?, attachment_name = ?, attachment_mime = ?,
        attachment_size = ?, attachment_data = ?, attachment_document_id = ?,
        recurrence_parent_id = ?, overridden_fields = ?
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
    orderedFields.includes('assignments') ? child.assigned_to : successor.assigned_to,
    values.visibility ?? 'all',
    values.countdown ? 1 : 0,
    /** @type {any} */ (values).is_marker ? 1 : 0,
    effectiveAttachment.attachment_name,
    effectiveAttachment.attachment_mime,
    effectiveAttachment.attachment_size,
    effectiveAttachment.attachment_data,
    effectiveAttachment.attachment_document_id,
    successor.id,
    JSON.stringify(orderedFields),
    child.id,
  );
  const assignmentsBefore = canonicalIds(assignmentIds(database, child.id));
  replaceAssignments(database, child.id, effectiveAssignments);
  if (orderedFields.includes('attachment')) {
    syncOwnedAttachmentAccess(
      database,
      effectiveAttachment.attachment_document_id,
      values.visibility,
      effectiveAssignments,
      mayWidenAttachment,
      { before: { visibility: oldResolved.visibility, userIds: assignmentsBefore } },
    );
  }
  return true;
}

/**
 * Splits a series at one original slot and reparents all later override state.
 *
 * Die Schritte in Reihenfolge, alle in einer Transaktion: Slot und spaetere
 * Ersatzvorkommen laden, Werte und Zuweisungen der Folgeserie bestimmen,
 * verwaiste Ersatzvorkommen und wandernde Ausnahmen bestimmen, den Anhang
 * klaeren (wirft, bevor geschrieben wird), dann schreiben: Waisen loesen,
 * Serie kuerzen, Folgeserie anlegen, Erinnerungen, Ausnahmen und Kinder
 * umhaengen, Anhangsrechte nachziehen, Kinder auf die Folgeserie aufloesen.
 */
export function splitSeries(database, {
  mayWidenAttachment = () => false,
  seriesId,
  recurrenceId,
  actorId,
  isAdmin = false,
  changes = {},
  assignments,
  attachment,
  createAttachment,
  cloneAttachment,
  cloneDetachedAttachment,
  reminderOffsets: requestedReminderOffsets,
  confirmedOrphanCount,
}) {
  return runTransaction(database, () => {
    const master = loadSeriesForMutation(database, seriesId, actorId, isAdmin);
    const seriesZone = householdTimeZone(database);
    const selectedBase = baseOccurrenceFor(master, recurrenceId, seriesZone, { ambiguous: 'reject' });
    const forms = slotKeyForms(master, selectedBase, seriesZone);
    assertOccurrenceSlotCanBeMutated(database, master.id, forms);
    assertSlotChildVisible(database, findSlotChild(database, master.id, forms), actorId);
    if (selectedBase.is_series_start) {
      const normalizedChanges = firstSlotSeriesChanges(master, selectedBase, changes);
      assertValidEffectiveInterval({ ...master, ...normalizedChanges }, master, seriesZone);
      const result = updateSeriesWithOverrides(database, {
        seriesId,
        actorId,
        isAdmin,
        changes: normalizedChanges,
        assignments,
        attachment,
        createAttachment,
        cloneDetachedAttachment,
        mayWidenAttachment,
        reminderOffsets: requestedReminderOffsets,
        confirmedOrphanCount,
      });
      return { series: result.series, wholeSeries: true };
    }

    const split = loadSplitSlot(database, master, forms, selectedBase, seriesZone);
    const successorValues = successorSeriesValues(master, selectedBase, split.selectedResolved, changes, seriesZone);
    const people = successorAssignmentState(database, master, split, assignments);
    successorValues.assigned_to = people.assignedTo;
    assertValidEffectiveInterval(successorValues, split.selectedResolved, seriesZone);
    assertSuccessorHasOccurrence(successorValues, seriesZone);
    keepHiddenChildrenClosed(database, split.children, master, actorId, {
      assignments: people.successor, visibility: successorValues.visibility,
    });
    const orphans = confirmedSplitOrphans(database, master, split, successorValues, people.successor, {
      seriesZone, confirmedOrphanCount,
    });
    const orphanIds = new Set(orphans.map((child) => Number(child.id)));
    const exceptions = splitExceptions(database, master, split.masterClock, forms);
    const files = successorAttachmentPlan(database, master, split, orphans, {
      attachment, createAttachment, cloneAttachment, cloneDetachedAttachment,
    });
    Object.assign(successorValues, files.successorAttachment);

    // Die Zone des Haushalts einmal je Vorgang, nicht je Kind: siehe die Regel
    // am Docblock von `reminderState()`.
    const reminderZone = householdTimeZone(database);
    for (const child of orphans) {
      materializeDetachedChild(database, child, master, {
        cloneDetachedAttachment,
        claimedDocumentIds: files.claimedDocumentIds,
        tz: reminderZone,
        mayWidenAttachment,
      });
    }
    database.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
      .run(truncateRuleBefore(master.recurrence_rule, forms.day), master.id);
    const successorId = insertSeriesRow(database, successorValues);
    const successorRow = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(successorId);
    const rekey = slotRekeyer(master, successorRow, seriesZone);
    const successorKey = (key) => rekey(key) ?? key;
    replaceAssignments(database, successorId, people.successor);
    deriveSuccessorReminders(database, master, split, successorId, successorValues, {
      requestedReminderOffsets, actorId, reminderZone,
    });
    moveSplitState(database, master, split.children, successorId, {
      exceptions, orphanIds, rekey, successorKey,
    });

    const successor = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(successorId);
    syncOwnedAttachmentAccess(
      database,
      successor.attachment_document_id,
      successor.visibility,
      people.successor,
      mayWidenAttachment,
      {
        // Verglichen wird mit dem Publikum, dem das Dokument bisher folgte: dem
        // des Serientermins, wenn er den Anhang selbst trug, sonst dem des
        // Serienkopfs - eine geerbte Kopie folgt einem engeren Termin (Review #1443).
        before: split.selectedFields.includes('attachment')
          ? { visibility: split.selectedResolved.visibility, userIds: people.selected }
          : { visibility: master.visibility, userIds: canonicalIds(assignmentIds(database, master.id)) },
        attachmentSet: files.createdAttachment !== undefined,
      },
    );
    settleSplitChildren(database, split, successor, {
      orphanIds, successorKey, successorAssignments: people.successor, reminderZone, mayWidenAttachment, forms,
    });
    return {
      series: loadProjectedEvent(database, successorId),
      wholeSeries: false,
      orphanedOverrideCount: orphans.length,
    };
  });
}

/**
 * @typedef {any} SplitConnection  Verbindung (better-sqlite3, in Tests node:sqlite); Zeilen bleiben ungetypt wie in core.js
 * @typedef {any} SplitRow  Zeile aus calendar_events bzw. aufgeloestes Vorkommen (core.js typt sie nicht)
 * @typedef {{
 *   masterClock: any, children: SplitRow[], resolvedById: Map<number, SplitRow>,
 *   selectedChild: SplitRow | undefined, selectedResolved: SplitRow, selectedFields: string[],
 * }} SplitSlot
 * @typedef {{ selected: number[], successor: number[], assignedTo: number | null }} SuccessorAssignments
 * @typedef {{ futureExceptions: { exception_date: string }[], transferableExceptions: { exception_date: string }[] }} SplitExceptions
 */

/**
 * Ab dem Schleifentag des gewaehlten Slots, nach Lage statt nach Text
 * (#2034: zwei Schluesselformen in einer Serie): die Ersatzvorkommen, ihre
 * aufgeloesten Werte und das des gewaehlten Slots.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {any} forms
 * @param {SplitRow} selectedBase
 * @param {string} seriesZone
 * @returns {SplitSlot}
 */
function loadSplitSlot(database, master, forms, selectedBase, seriesZone) {
  const masterClock = occurrenceClock(master, seriesZone);
  const children = linkedChildren(database, master.id, forms.day, masterClock.keyOrder);
  const resolvedById = new Map(children.map((row) => [
    Number(row.id),
    resolveOccurrence(database, row, master),
  ]));
  const selectedRow = findSlotChild(database, master.id, forms);
  const selectedChild = selectedRow
    ? children.find((row) => Number(row.id) === Number(selectedRow.id))
    : undefined;
  const selectedResolved = selectedChild
    ? resolvedById.get(Number(selectedChild.id))
    : selectedBase;
  const selectedFields = selectedChild ? parseOverrideFields(selectedChild.overridden_fields) : [];
  return { masterClock, children, resolvedById, selectedChild, selectedResolved, selectedFields };
}

/**
 * Werte der Folgeserie: das gewaehlte Vorkommen mit den Aenderungen, die
 * Ziele der Ausgaenge, die Regel (geaendert oder der Rest der alten) und
 * ohne Verweis auf eine Elternserie.
 *
 * @param {SplitRow} master
 * @param {SplitRow} selectedBase
 * @param {SplitRow} selectedResolved
 * @param {Record<string, any>} changes
 * @param {string} seriesZone
 * @returns {SplitRow}
 */
function successorSeriesValues(master, selectedBase, selectedResolved, changes, seriesZone) {
  const successorValues = { ...selectedResolved };
  for (const field of SCALAR_OVERRIDE_FIELDS) {
    if (Object.hasOwn(changes, field)) successorValues[field] = normalizeScalar(field, changes[field]);
  }
  for (const field of [
    'local_calendar_id',
    'target_google_calendar_id',
    'target_caldav_account_id',
    'target_caldav_calendar_url',
    'target_outlook_account_id',
    'target_outlook_calendar_id',
  ]) {
    if (Object.hasOwn(changes, field)) successorValues[field] = changes[field] ?? null;
  }
  successorValues.recurrence_rule = Object.hasOwn(changes, 'recurrence_rule')
    && changes.recurrence_rule !== master.recurrence_rule
    ? changes.recurrence_rule
    : remainingCountRule(master, selectedBase, seriesZone);
  successorValues.recurrence_parent_id = null;
  successorValues.recurrence_id = null;
  successorValues.overridden_fields = null;
  successorValues.created_by = master.created_by;
  return successorValues;
}

/**
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {SplitSlot} split
 * @param {unknown[] | undefined} assignments
 * @returns {SuccessorAssignments}
 */
function successorAssignmentState(database, master, { selectedChild, selectedFields }, assignments) {
  const requestedAssignments = assignments === undefined ? undefined : orderedIds(assignments);
  const selectedAssignments = selectedFields.includes('assignments')
    ? canonicalIds(assignmentIds(database, selectedChild.id))
    : canonicalIds(assignmentIds(database, master.id));
  const successorAssignments = requestedAssignments === undefined
    ? selectedAssignments
    : requestedAssignments;
  const assignedTo = requestedAssignments === undefined
    ? selectedFields.includes('assignments')
      ? assignmentPrimary(selectedChild, successorAssignments)
      : assignmentPrimary(master, successorAssignments)
    : requestedAssignments[0] ?? null;
  return { selected: selectedAssignments, successor: successorAssignments, assignedTo };
}

/**
 * Spaetere Ersatzvorkommen, die in der Folgeserie keinen Slot mehr haetten.
 * Ihre Zahl muss der Aufrufer bestaetigt haben, sonst Konflikt.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {SplitSlot} split
 * @param {SplitRow} successorValues
 * @param {number[]} successorAssignments
 * @param {{ seriesZone: string, confirmedOrphanCount: number | undefined }} options
 * @returns {SplitRow[]}
 */
function confirmedSplitOrphans(database, master, { children, selectedChild }, successorValues, successorAssignments, {
  seriesZone, confirmedOrphanCount,
}) {
  const futureChildren = children.filter((child) =>
    !selectedChild || Number(child.id) !== Number(selectedChild.id));
  // Die Folgeserie hat ihre eigene Uhr (ihr Start ist der des gewaehlten
  // Vorkommens, ggf. geaendert): Einzelvorkommen und Ausnahmen, die zu ihr
  // wandern, werden in DERSELBEN Transaktion auf sie umgeschluesselt (#2034).
  const proposedRekey = slotRekeyer(master, successorValues, seriesZone);
  const orphans = classifyOrphans(
    futureChildren,
    successorValues,
    hasOutboundTarget(successorValues)
      || hasConfiguredOutlookAutoSyncTarget(database, successorValues, successorAssignments),
    seriesZone,
    (child) => proposedRekey(child.recurrence_id) ?? child.recurrence_id,
  );
  const confirmationSupplied = confirmedOrphanCount !== undefined;
  if ((orphans.length > 0 || confirmationSupplied)
      && confirmedOrphanCount !== orphans.length) {
    throw orphanConflict(orphans.length);
  }
  return orphans;
}

/**
 * Ausnahmen ab dem Schleifentag; die des gewaehlten Slots (und eine alte, nur
 * ihm gehoerende) wandern nicht mit.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {any} masterClock
 * @param {any} forms
 * @returns {SplitExceptions}
 */
function splitExceptions(database, master, masterClock, forms) {
  const futureExceptions = database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ?
    ORDER BY exception_date
  `).all(master.id)
    .filter((exception) => masterClock.keyOrder(exception.exception_date) >= forms.day);
  const transferableExceptions = futureExceptions.filter((exception) =>
    exception.exception_date !== forms.key
    && !(exception.exception_date === forms.legacyKey && forms.legacyExclusive));
  return { futureExceptions, transferableExceptions };
}

/**
 * Anhang der Folgeserie. Fehlt ein noetiger Klon-Rueckruf, wirft der Schritt
 * `CalendarAttachmentCloneRequiredError`, bevor irgendetwas geschrieben ist;
 * sonst ruft er `createAttachment()` und ggf. `cloneAttachment()` je einmal.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {SplitSlot} split
 * @param {SplitRow[]} orphans
 * @param {{
 *   attachment: SplitRow | undefined, createAttachment: (() => SplitRow | undefined) | undefined,
 *   cloneAttachment: any, cloneDetachedAttachment: unknown,
 * }} options
 */
function successorAttachmentPlan(database, master, { children, selectedChild, selectedFields }, orphans, {
  attachment, createAttachment, cloneAttachment, cloneDetachedAttachment,
}) {
  const inheritedDocumentId = !selectedFields.includes('attachment')
    ? Number(master.attachment_document_id)
    : null;
  const inheritedDocumentExists = attachmentDocumentExists(database, inheritedDocumentId);
  const detachedCloneRequests = detachedAttachmentCloneRequests(database, orphans, master);
  const cloneRequests = [];
  const successorInheritsDocument = createAttachment === undefined
    && attachment === undefined
    && inheritedDocumentExists;
  if (successorInheritsDocument && typeof cloneAttachment !== 'function') {
    cloneRequests.push({
      owner: 'successor',
      sourceDocumentId: inheritedDocumentId,
      attachment: attachmentValues(master),
    });
  }
  if (detachedCloneRequests.length > 0 && typeof cloneDetachedAttachment !== 'function') {
    cloneRequests.push(...detachedCloneRequests);
  }
  if (cloneRequests.length > 0) {
    throw new CalendarAttachmentCloneRequiredError(cloneRequests);
  }
  const claimedDocumentIds = new Set([
    Number(master.attachment_document_id),
    ...children.map((child) => Number(child.attachment_document_id)),
  ].filter((documentId) => Number.isInteger(documentId) && documentId > 0));
  const createdAttachment = typeof createAttachment === 'function'
    ? createAttachment()
    : attachment;
  const clonedAttachment = createdAttachment === undefined && inheritedDocumentExists
    ? independentAttachmentValues(
        database,
        cloneAttachment(inheritedDocumentId),
        inheritedDocumentId,
        claimedDocumentIds,
      )
    : undefined;
  const successorAttachment = createdAttachment === undefined
    ? selectedFields.includes('attachment')
      ? attachmentValues(selectedChild)
      : attachmentValues(clonedAttachment ?? master)
    : attachmentValues(createdAttachment);
  return { claimedDocumentIds, createdAttachment, successorAttachment };
}

/**
 * Erinnerungen der Folgeserie: der aufgeloeste Zustand des gewaehlten
 * Vorkommens (oder der Serie), angefragte Abstaende ersetzen ihn, dann die
 * Verteilung an die Empfaenger.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {SplitSlot} split
 * @param {number} successorId
 * @param {SplitRow} successorValues
 * @param {{ requestedReminderOffsets: unknown[] | undefined, actorId: number, reminderZone: string }} options
 */
function deriveSuccessorReminders(database, master, { selectedChild, selectedResolved, selectedFields }, successorId, successorValues, {
  requestedReminderOffsets, actorId, reminderZone,
}) {
  const reminderSource = selectedFields.includes('reminders') ? selectedChild : master;
  copyResolvedReminderState(database, {
    sourceEventId: reminderSource.id,
    targetEventId: successorId,
    sourceAnchor: selectedFields.includes('reminders')
      ? selectedResolved.start_datetime
      : master.start_datetime,
    targetAnchor: successorValues.start_datetime,
    tz: reminderZone,
  });
  if (requestedReminderOffsets !== undefined) {
    replaceReminders(
      database,
      successorId,
      actorId,
      successorValues.start_datetime,
      canonicalOffsets(requestedReminderOffsets),
      reminderZone,
    );
  }
  fanOutEventReminders(database, successorId, master.created_by, { dropDerivedWhenOwn: true });
}

/**
 * Ausnahmen wandern umgeschluesselt zur Folgeserie und fallen bei der alten;
 * die nicht verwaisten Ersatzvorkommen haengen danach an der Folgeserie.
 *
 * @param {SplitConnection} database
 * @param {SplitRow} master
 * @param {SplitRow[]} children
 * @param {number} successorId
 * @param {{
 *   exceptions: SplitExceptions, orphanIds: Set<number>,
 *   rekey: (key: string) => string | null | undefined, successorKey: (key: string) => string,
 * }} options
 */
function moveSplitState(database, master, children, successorId, {
  exceptions, orphanIds, rekey, successorKey,
}) {
  const insertException = database.prepare(`
    INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, ?)
  `);
  for (const exception of exceptions.transferableExceptions) {
    insertException.run(successorId, successorKey(exception.exception_date));
  }
  const removeException = database.prepare(`
    DELETE FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = ?
  `);
  for (const exception of exceptions.futureExceptions) removeException.run(master.id, exception.exception_date);
  const reparent = database.prepare('UPDATE calendar_events SET recurrence_parent_id = ? WHERE id = ?');
  const moving = children.filter((child) => !orphanIds.has(Number(child.id)));
  for (const child of moving) reparent.run(successorId, child.id);
  rekeyChildren(database, moving.map((child) => ({
    id: child.id, from: child.recurrence_id, to: rekey(child.recurrence_id),
  })));
}

/**
 * Der Ersatz des gewaehlten Slots geht in der Folgeserie auf (Zeile und ihre
 * Ausnahme fallen); jedes andere umgehaengte Kind wird gegen die Folgeserie
 * neu aufgeloest.
 *
 * @param {SplitConnection} database
 * @param {SplitSlot} split
 * @param {SplitRow} successor
 * @param {{
 *   orphanIds: Set<number>, successorKey: (key: string) => string, successorAssignments: number[],
 *   reminderZone: string, mayWidenAttachment: () => boolean, forms: any,
 * }} options
 */
function settleSplitChildren(database, { children, selectedChild, resolvedById }, successor, {
  orphanIds, successorKey, successorAssignments, reminderZone, mayWidenAttachment, forms,
}) {
  const successorId = successor.id;
  for (const child of children) {
    if (orphanIds.has(Number(child.id))) continue;
    if (selectedChild && Number(child.id) === Number(selectedChild.id)) {
      deleteEventReminders(database, [child.id]);
      database.prepare('DELETE FROM calendar_events WHERE id = ?').run(child.id);
      database.prepare(`
        DELETE FROM calendar_event_exceptions
        WHERE event_id = ? AND exception_date = ?
      `).run(successorId, successorKey(forms.key));
      continue;
    }
    refreshReparentedChild(
      database,
      { ...child, recurrence_parent_id: successorId, recurrence_id: successorKey(child.recurrence_id) },
      resolvedById.get(Number(child.id)),
      successor,
      successorAssignments,
      reminderZone,
      mayWidenAttachment,
    );
  }
}
