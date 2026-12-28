// --------------------------------------------------------
// Kern: Fehler, Felder einer Ausnahme, Identität und Auflösung eines Vorkommens,
// Spaltenprüfung, Transaktion und die kleinen Vergleichshelfer.
// Überblick und Schichtung: server/services/calendar-occurrence-overrides.js.
// --------------------------------------------------------

import {
  ASSIGNED_USERS_SQL, expandRecurringEvents, isOccurrenceKey, MAX_EXPANSION_ITERATIONS,
  occurrenceClock, occurrenceSlotOf, seriesReadingZone,
} from '../calendar-events.js';
import { shiftDateKey } from '../../utils/timezone.js';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { withTx } from '../../db/tx.ts';

export const OVERRIDE_FIELDS = Object.freeze([
  'title',
  'description',
  'start_datetime',
  'end_datetime',
  'all_day',
  'location',
  'color',
  'icon',
  'assignments',
  'visibility',
  'countdown',
  'is_marker',
  'attachment',
  'reminders',
]);

const OVERRIDE_FIELD_SET = new Set(OVERRIDE_FIELDS);

export const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export class CalendarOccurrenceError extends Error {
  constructor(message, {
    status = 400,
    code = 'invalid_override_fields',
    conflict = null,
    orphanedOverrideCount = null,
  } = {}) {
    super(message);
    this.name = 'CalendarOccurrenceError';
    this.status = status;
    this.code = code;
    if (conflict) this.conflict = conflict;
    if (orphanedOverrideCount !== null) {
      this.orphanedOverrideCount = orphanedOverrideCount;
    }
  }
}

/** Internal two-phase signal: storage copies must be staged before the write transaction. */
export class CalendarAttachmentCloneRequiredError extends Error {
  constructor(requests) {
    super('Independent attachment copies must be staged before detaching recurrence owners.');
    this.name = 'CalendarAttachmentCloneRequiredError';
    this.requests = requests;
  }
}

function invalidOverrideFields(message) {
  return new CalendarOccurrenceError(message, {
    status: 400,
    code: 'invalid_override_fields',
  });
}

export function invalidRecurrenceIdentity(message, { status = 400 } = {}) {
  return new CalendarOccurrenceError(message, {
    status,
    code: 'invalid_recurrence_id',
  });
}

/**
 * Parses the persisted closed override vocabulary into canonical order of first
 * appearance. Empty, partial, or unknown metadata cannot identify an override.
 */
export function parseOverrideFields(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalidOverrideFields('overridden_fields must be a non-empty JSON array.');
  }

  let fields;
  try {
    fields = JSON.parse(value);
  } catch {
    throw invalidOverrideFields('overridden_fields must be valid JSON.');
  }
  if (!Array.isArray(fields) || fields.length === 0) {
    throw invalidOverrideFields('overridden_fields must be a non-empty JSON array.');
  }

  const unique = [];
  for (const field of fields) {
    if (typeof field !== 'string' || !OVERRIDE_FIELD_SET.has(field)) {
      throw invalidOverrideFields('overridden_fields contains an unsupported field.');
    }
    if (!unique.includes(field)) unique.push(field);
  }
  return unique;
}

export function isLinkedOccurrence(row) {
  const hasIdentity = Number.isInteger(Number(row?.recurrence_parent_id))
    && Number(row.recurrence_parent_id) > 0
    && typeof row.recurrence_id === 'string'
    && row.recurrence_id.trim() !== ''
    && typeof row.overridden_fields === 'string'
    && row.overridden_fields.trim() !== '';
  if (!hasIdentity) return false;
  try {
    parseOverrideFields(row.overridden_fields);
    return true;
  } catch {
    return false;
  }
}

export function seriesIdFor(row) {
  return isLinkedOccurrence(row) ? Number(row.recurrence_parent_id) : row?.id ?? null;
}

/**
 * Der Schluessel, unter dem eine Zeile ihr Vorkommen nennt. Eine nicht
 * expandierte Serienzeile nennt den ihres ersten Schleifentags, in Format A
 * (#2034); `householdZone` braucht nur eine Zeile mit zonenlosem Start neben
 * einer `tzid` (#1993) - fehlt sie dort, bleibt es beim Datum.
 */
export function recurrenceIdFor(row, householdZone = null) {
  if (isLinkedOccurrence(row)) return row.recurrence_id;
  if (!row?.recurrence_rule) return null;
  if (typeof row.recurrence_identity === 'string' && row.recurrence_identity.trim() !== '') {
    return row.recurrence_identity;
  }
  if (typeof row.start_datetime !== 'string') return null;
  try {
    const clock = occurrenceClock(row, householdZone);
    return clock.keyFor(clock.seriesStart);
  } catch {
    return row.start_datetime.slice(0, 10);
  }
}

export function exactLookupIterationLimit(master, recurrenceId) {
  const start = new Date(`${master.start_datetime.slice(0, 10)}T00:00:00Z`).getTime();
  const requested = new Date(`${String(recurrenceId).slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(requested) || requested < start) return 1;
  const calendarDays = Math.floor((requested - start) / 86400000);
  return Math.min(calendarDays + 2, MAX_EXPANSION_ITERATIONS);
}

/**
 * Alle Vorkommen der Serie, die `recurrenceId` treffen kann - ohne EXDATEs.
 *
 * Ein Schluessel in Format A (#2034) trifft hoechstens eines. Die alte Form
 * `YYYY-MM-DD` an einer getimten Serie meint, was sie auf main meinte (den
 * UTC-Tag ueber die alte Uhr, eingefroren in legacy-occurrence-key.js), und
 * kann in der Umstellungsnacht zwei Vorkommen treffen.
 */
export function occurrencesForKey(master, recurrenceId, householdZone) {
  // EIN TAG LUFT AUF BEIDEN SEITEN, und zwar seit #985: das Fenster [from, to]
  // laeuft auf Schleifentagen, und die liegen bei einer Serie mit eigener Zone
  // einen Tag neben dem Datum im Schluessel (UTC-Tag oder Ortstag). Ein
  // Punktfenster verfehlte das gesuchte Vorkommen dann um genau einen Tag -
  // `while (currentDate <= to)` bricht ab, bevor es entsteht. Gemessen an der
  // Tokio-Probe in test-ics-export.js: Master 07.01. 08:00 Tokio = 06.01.
  // 23:00 UTC, gesucht `2026-01-07`, die Schleife steht bei diesem Vorkommen
  // auf dem lokalen `2026-01-08`. Mehr als ein Tag kann es nicht sein. Die
  // AUSWAHL bleibt exakt - verglichen wird der Schluessel, das groessere
  // Fenster liefert nur die Kandidaten.
  const day = recurrenceId.slice(0, 10);
  const occurrences = expandRecurringEvents(
    [master],
    shiftDateKey(day, -1),
    shiftDateKey(day, 1),
    new Map(),
    {
      includeRecurrenceIdentity: true,
      maxIterations: exactLookupIterationLimit(master, recurrenceId),
      householdZone,
    },
  );
  const exact = occurrences.filter((candidate) => occurrenceSlotOf(candidate)?.key === recurrenceId);
  if (exact.length > 0 || master.all_day || recurrenceId.length !== 10) return exact;
  return occurrences.filter((candidate) => occurrenceSlotOf(candidate)?.legacyKey === recurrenceId);
}

/**
 * Expands one original recurrence slot without applying the master's EXDATEs.
 * The displayed child start is deliberately irrelevant to this lookup.
 *
 * `householdZone`: in ihr liest die Expansion einen zonenlosen Start neben
 * einer `tzid` (#1993). Dieselbe Zone wie beim Lesen des Kalenders, sonst
 * verfehlt die Suche das Vorkommen, das der Kalender gezeigt hat.
 *
 * Beide Schluesselformen (#2034): Format A trifft genau ein Vorkommen. Die
 * alte Form trifft, was sie auf main traf; trifft sie zwei (Umstellungsnacht),
 * gilt wie auf main das erste - es sei denn, der Aufrufer verlangt mit
 * `ambiguous: 'reject'` Eindeutigkeit (eine Eingabe von aussen, die ein
 * Vorkommen erst AUSWAEHLT): dann 409 `ambiguous_recurrence_id`.
 */
export function baseOccurrenceFor(master, recurrenceId, householdZone = null, { ambiguous = 'first' } = {}) {
  if (!master?.recurrence_rule || !isOccurrenceKey(recurrenceId)) {
    throw invalidRecurrenceIdentity('recurrence_id must identify a recurring series date.');
  }
  const matches = occurrencesForKey(master, recurrenceId, householdZone);
  if (matches.length === 0) {
    throw invalidRecurrenceIdentity('recurrence_id is not an occurrence of this series.');
  }
  if (matches.length > 1 && ambiguous === 'reject') {
    throw new CalendarOccurrenceError(
      'recurrence_id in the date-only form matches more than one occurrence of this series; send the exact recurrence_id.',
      { status: 409, code: 'ambiguous_recurrence_id' },
    );
  }
  return matches[0];
}

/**
 * Die beiden Schluessel eines aufgeloesten Slots - und welche Altzeilen ihm
 * gehoeren (#2034).
 *
 * Geschrieben wird immer `key` (Format A). Gelesen werden beide Formen, weil
 * Ausnahmen und Einzelvorkommen von vor Schritt 4 die alte tragen:
 *   - `legacyClaims`: ein altes Einzelvorkommen gehoert diesem Slot. Teilen
 *     sich zwei Slots einen alten Schluessel (Umstellungsnacht), loest es wie
 *     auf main auf den ERSTEN auf - nur der darf es also als seins behandeln.
 *   - `legacyExclusive`: der alte Schluessel trifft nur diesen Slot. Eine alte
 *     Ausnahme darf nur dann durch die exakte ersetzt werden; sonst blendet sie
 *     weiter auch den Nachbarn aus, wie auf main.
 */
export function slotKeyForms(master, slot, householdZone) {
  const placed = occurrenceSlotOf(slot);
  const key = placed?.key;
  const legacyKey = placed?.legacyKey ?? key;
  if (!key || legacyKey === key) {
    return { key, legacyKey: key, legacyClaims: true, legacyExclusive: true, day: placed?.day ?? null };
  }
  const sharing = occurrencesForKey(master, legacyKey, householdZone);
  return {
    key,
    legacyKey,
    legacyClaims: sharing.length === 0 || occurrenceSlotOf(sharing[0])?.day === placed.day,
    legacyExclusive: sharing.length <= 1,
    day: placed.day,
  };
}

/** Das verknuepfte Einzelvorkommen eines Slots, in exakter oder alter Form. */
export function findSlotChild(database, seriesId, forms) {
  const byKey = database.prepare(`
    SELECT * FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id = ?
  `);
  return byKey.get(seriesId, forms.key)
    ?? (forms.legacyClaims && forms.legacyKey !== forms.key
      ? byKey.get(seriesId, forms.legacyKey)
      : undefined);
}

/**
 * Das verknuepfte Einzelvorkommen hinter `recurrenceId`, gleich in welcher
 * Form es gespeichert ist (#2034) - fuer die Routen, die vor dem Schreiben den
 * gespeicherten Stand eines Vorkommens lesen (Zuweisungen, Anhang).
 */
export function linkedOccurrenceChild(database, master, recurrenceId, householdZone) {
  const slot = baseOccurrenceFor(master, recurrenceId, householdZone, { ambiguous: 'reject' });
  return findSlotChild(database, master.id, slotKeyForms(master, slot, householdZone)) ?? null;
}

export function assertOccurrenceSlotCanBeMutated(database, seriesId, forms) {
  const state = {
    excluded: !!database.prepare(`
      SELECT 1 FROM calendar_event_exceptions
      WHERE event_id = ? AND exception_date IN (?, ?)
    `).get(seriesId, forms.key, forms.legacyKey),
    has_linked_child: !!findSlotChild(database, seriesId, forms),
  };
  if (state.excluded && !state.has_linked_child) {
    throw invalidRecurrenceIdentity(
      'recurrence_id identifies an excluded slot without a linked occurrence.',
    );
  }
}

const OVERRIDE_PROPERTIES = Object.freeze({
  title: ['title'],
  description: ['description'],
  start_datetime: ['start_datetime'],
  end_datetime: ['end_datetime'],
  all_day: ['all_day'],
  location: ['location'],
  color: ['color'],
  icon: ['icon'],
  assignments: [
    'assigned_to', 'assigned_name', 'assigned_color', 'assigned_users_json', 'assigned_users',
  ],
  visibility: ['visibility'],
  countdown: ['countdown'],
  is_marker: ['is_marker'],
  attachment: [
    'attachment_name', 'attachment_mime', 'attachment_size', 'attachment_data',
    'attachment_document_id', 'attachment_preview_url', 'attachment_download_url',
  ],
  reminders: [],
});

function copyMarkedProperties(target, child, fields) {
  for (const field of fields) {
    for (const property of OVERRIDE_PROPERTIES[field]) {
      if (Object.hasOwn(child, property)) target[property] = child[property];
    }
  }
}

export function loadOccurrenceMasters(database, parentIds) {
  if (parentIds.length === 0) return [];
  const parentList = sqlInList(parentIds);
  return database.prepare(`
    SELECT e.*,
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           ${ASSIGNED_USERS_SQL}
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    WHERE e.id IN (${parentList.sql})
  `).all(parentList.param);
}

/**
 * Composes one linked replacement from its current series defaults and the
 * child's explicit override markers.
 */
export function resolveOccurrence(database, child, master = null) {
  if (!isLinkedOccurrence(child)) {
    throw invalidRecurrenceIdentity('The event is not a linked occurrence override.');
  }

  const parentId = Number(child.recurrence_parent_id);
  if (master && Number(master.id) !== parentId) {
    throw invalidRecurrenceIdentity('The recurrence parent does not match the linked occurrence.');
  }
  const hasAssignmentProjection = master
    && Object.hasOwn(master, 'assigned_name')
    && Object.hasOwn(master, 'assigned_color')
    && Object.hasOwn(master, 'assigned_users_json');
  const parent = hasAssignmentProjection ? master : loadOccurrenceMasters(database, [parentId])[0];
  if (!parent) {
    throw invalidRecurrenceIdentity('The recurrence parent does not exist.', { status: 404 });
  }
  if (Number(parent.id) !== parentId) {
    throw invalidRecurrenceIdentity('The recurrence parent does not match the linked occurrence.');
  }

  const fields = parseOverrideFields(child.overridden_fields);
  const base = baseOccurrenceFor(parent, child.recurrence_id, seriesReadingZone(database, parent));
  const resolved = {
    ...base,
    id: child.id,
    recurrence_parent_id: parentId,
    recurrence_id: child.recurrence_id,
    recurrence_identity: child.recurrence_id,
    overridden_fields: child.overridden_fields,
  };
  copyMarkedProperties(resolved, child, fields);

  const ownsAssignments = fields.includes('assignments');
  const ownsAttachment = fields.includes('attachment');
  const ownsReminders = fields.includes('reminders');
  return {
    ...resolved,
    series_id: Number(parent.id),
    recurrence_id: child.recurrence_id,
    is_occurrence_override: true,
    is_recurring_instance: 1,
    assignment_owner_id: ownsAssignments ? Number(child.id) : Number(parent.id),
    attachment_owner_id: ownsAttachment ? Number(child.id) : Number(parent.id),
    reminder_owner_id: ownsReminders ? Number(child.id) : Number(parent.id),
    reminder_anchor_start: ownsReminders ? resolved.start_datetime : parent.start_datetime,
  };
}

const schemaColumnsByDatabase = new WeakMap();

function tableColumns(database, table) {
  let databaseCache = schemaColumnsByDatabase.get(database);
  if (!databaseCache) {
    databaseCache = new Map();
    schemaColumnsByDatabase.set(database, databaseCache);
  }
  if (!databaseCache.has(table)) {
    databaseCache.set(
      table,
      new Set(database.prepare(`PRAGMA table_info(${table})`).all().map((entry) => entry.name)),
    );
  }
  return databaseCache.get(table);
}

export function hasColumn(database, table, column) {
  return tableColumns(database, table).has(column);
}

export const SCALAR_OVERRIDE_FIELDS = Object.freeze([
  'title', 'description', 'start_datetime', 'end_datetime', 'all_day', 'location',
  'color', 'icon', 'visibility', 'countdown', 'is_marker',
]);

/**
 * Eine Transaktion um einen Schreibweg (withTx: beide Treiber, in einer offenen
 * Transaktion ein SAVEPOINT). Die Rueckgabe bleibt bewusst untypisiert, wie vor
 * dem Umzug auf withTx: die Schreibwege liefern je nach Zweig andere Formen.
 * @param {import('../../db/tx.ts').TxDatabase} database
 * @param {() => any} work
 * @returns {any}
 */
export function runTransaction(database, work) {
  return withTx(database, work);
}

export function normalizeScalar(field, value) {
  if (field === 'all_day' || field === 'countdown' || field === 'is_marker') return value ? 1 : 0;
  if (['description', 'end_datetime', 'location', 'color'].includes(field)) return value || null;
  if (field === 'local_calendar_id') return value == null ? null : Number(value);
  return value;
}

export function sameScalar(left, right) {
  return (left ?? null) === (right ?? null);
}

export function orderedIds(values) {
  return [...new Set((values ?? [])
    .map(Number)
    .filter((value) => Number.isInteger(value) && value > 0))];
}

export function canonicalIds(values) {
  return orderedIds(values).sort((left, right) => left - right);
}

export function canonicalOffsets(values) {
  return [...new Set((values ?? [])
    .map(Number)
    .filter((value) => Number.isInteger(value) && value >= 0))]
    .sort((left, right) => left - right);
}

export function assignmentIds(database, eventId) {
  return database.prepare(`
    SELECT user_id FROM event_assignments
    WHERE event_id = ?
    ORDER BY user_id
  `).all(eventId).map((row) => Number(row.user_id));
}

export function assignmentPrimary(row, ids) {
  const stored = Number(row?.assigned_to);
  return ids.includes(stored) ? stored : (ids[0] ?? null);
}

export function loadProjectedEvent(database, eventId) {
  return database.prepare(`
    SELECT e.*,
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           ${ASSIGNED_USERS_SQL}
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    WHERE e.id = ?
  `).get(eventId);
}

export function sameNumberSet(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
