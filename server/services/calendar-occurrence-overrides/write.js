// --------------------------------------------------------
// Schreiben: ein Vorkommen ändern (upsertOccurrenceOverride), Anhänge,
// Zuweisungen und Erinnerungen samt ihrer Verschiebung, das Herauslösen eines Kindes.
// Überblick und Schichtung: server/services/calendar-occurrence-overrides.js.
// --------------------------------------------------------

import {
  dropInheritedEventReminders, eventAuthorId, fanOutEventReminders,
} from '../event-reminder-fanout.js';
import {
  hasExplicitZone, householdTimeZone, storedToInstantMsPrecise,
} from '../../utils/timezone.js';
import {
  applyDocumentAccess, attachmentAccessMode, eventAudienceChanged,
} from '../../authorize/index.ts';
import { comparableEventTime, eventEndsBeforeStart } from '../event-interval.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { forgetReminderDeliveries } from '../reminder-delivery-log.js';
import {
  OVERRIDE_FIELDS, DATE_ONLY_RE, CalendarOccurrenceError, parseOverrideFields, baseOccurrenceFor,
  slotKeyForms, findSlotChild, assertOccurrenceSlotCanBeMutated, resolveOccurrence, hasColumn,
  SCALAR_OVERRIDE_FIELDS, runTransaction, normalizeScalar, sameScalar, orderedIds, canonicalIds,
  canonicalOffsets, assignmentIds, assignmentPrimary, loadProjectedEvent, sameNumberSet,
} from './core.js';
import { assertSlotChildVisible, loadSeriesForMutation } from './read.js';

/** The end rule of POST and PUT /calendar (event-interval.ts), for one occurrence or the rest of a series (#4051).
 * As in PUT it is checked only when the times change: what was stored with its end before its start can still be renamed.
 * @param {any} values @param {any} previous the times before this write @param {string} zone */
export function assertValidEffectiveInterval(values, previous, zone) {
  if (!values.end_datetime) return;
  const times = (/** @type {any} */ row) => [Boolean(row.all_day), ...[row.start_datetime, row.end_datetime]
    .map((value) => comparableEventTime(value, Boolean(row.all_day), zone))].join();
  if (times(values) === times(previous)) return;
  const start = wallTimeMs(values.start_datetime);
  const end = wallTimeMs(values.end_datetime);
  if (!Number.isFinite(start) || !Number.isFinite(end)
    || eventEndsBeforeStart(values.start_datetime, values.end_datetime, Boolean(values.all_day), zone)) {
    throw new CalendarOccurrenceError(
      'end_datetime must not precede the effective start_datetime.',
      { status: 400, code: 'invalid_occurrence_interval' },
    );
  }
}

const ATTACHMENT_PROPERTIES = Object.freeze([
  'attachment_name', 'attachment_mime', 'attachment_size', 'attachment_data',
  'attachment_document_id',
]);

export function attachmentValues(source) {
  const result = {};
  for (const property of ATTACHMENT_PROPERTIES) result[property] = source?.[property] ?? null;
  return result;
}

export function sameAttachment(left, right) {
  return ATTACHMENT_PROPERTIES.every((property) => sameScalar(left[property], right[property]));
}

export function attachmentDocumentExists(database, documentId) {
  return Number(documentId) > 0
    && hasColumn(database, 'family_documents', 'id')
    && Boolean(database.prepare('SELECT 1 FROM family_documents WHERE id = ?').get(documentId));
}

export function detachedAttachmentCloneRequests(database, children, master) {
  const sourceDocumentId = Number(master.attachment_document_id);
  if (!attachmentDocumentExists(database, sourceDocumentId)) return [];
  return children
    .filter((child) => !parseOverrideFields(child.overridden_fields).includes('attachment'))
    .map((child) => ({
      owner: 'detached',
      childId: Number(child.id),
      sourceDocumentId,
      attachment: attachmentValues(master),
    }));
}

export function independentAttachmentValues(database, cloned, sourceDocumentId, claimedDocumentIds) {
  // `null`: der Aufrufer verweigert die Kopie (#1358 - ohne Sicht auf das
  // Quelldokument oder ohne Dokumente-Schreibrecht). Der Nachfolger bekommt
  // dann keinen Anhang, das Original bleibt an der urspruenglichen Serie.
  if (cloned === null) return attachmentValues(null);
  const values = attachmentValues(cloned);
  const documentId = Number(values.attachment_document_id);
  if (!Number.isInteger(documentId)
      || documentId < 1
      || documentId === Number(sourceDocumentId)
      || claimedDocumentIds.has(documentId)
      || !attachmentDocumentExists(database, documentId)) {
    throw new Error('Attachment clone callback must create a distinct document row.');
  }
  claimedDocumentIds.add(documentId);
  return values;
}

/**
 * Das Anhang-Dokument folgt dem Termin, soweit `mayWiden(documentId)` das
 * zugesteht - der Aufrufer reicht es als `mayWidenAttachment` herein: `true`
 * (Dokumente schreiben, das Dokument sehen UND verwalten, #1358) gleicht voll
 * ab, `ATTACHMENT_NARROW_ONLY` (in diesem Schreiben neu hochgeladen) verengt
 * nur. Ohne Urteil bleibt das Dokument unangetastet (#1443): `applyDocumentAccess()`.
 *
 * Und nur, wenn sich das Publikum aendert (#1443): `before` ist, wer den Termin
 * vor diesem Speichern sah (`{ visibility, userIds }`, `null` ohne Vorzustand).
 * Bleibt es gleich, bleibt das Dokument - ausser der Anhang ist in diesem
 * Speichern neu gesetzt (`attachmentSet`). Eine Kopie (Split, Abloesen) zaehlt
 * nicht als neu gesetzt: sie traegt schon die Rechte ihrer Quelle.
 */
export function syncOwnedAttachmentAccess(database, documentId, visibility, userIds, mayWiden = () => false, {
  before = null, attachmentSet = false,
} = {}) {
  if (!attachmentSet && !eventAudienceChanged(before, { visibility, userIds })) return;
  if (!documentId
      || !hasColumn(database, 'family_documents', 'visibility')
      || !hasColumn(database, 'family_document_access', 'document_id')
      || !hasColumn(database, 'family_document_access', 'user_id')) return;
  const documentVisibility = visibility === 'private'
    ? 'private'
    : visibility === 'assignees'
      ? 'restricted'
      : 'family';
  applyDocumentAccess(database, documentId, {
    visibility: documentVisibility,
    userIds,
    ...attachmentAccessMode(mayWiden(documentId)),
  });
}

/**
 * Ein Termin-Zeitwert auf der WANDUHR-Achse: die zonenlose Ortszeit wird als
 * UTC gelesen, damit sich zwei Wanduhrzeiten voneinander abziehen lassen, ohne
 * dass eine DST-Grenze dazwischen die Rechnung verbiegt.
 *
 * Das ist genau das Richtige fuer start_datetime/end_datetime (Reihenfolge
 * pruefen, eine Serie um ganze Tage verschieben) und genau das FALSCHE fuer
 * alles, was einen Zeitpunkt meint. Der Erinnerungs-Vergleich laeuft deshalb
 * auf der anderen Achse: der Anker durch `reminderAnchorInstantMs()`, die
 * Zeile durch `remindAtInstantMs()` (#1291), und ihre Verschiebung beim
 * Verschieben des Termins durch `reminderShiftMs()` (#1300).
 */
export function wallTimeMs(value) {
  const raw = String(value ?? '');
  const normalized = raw.includes('T') ? raw : `${raw}T09:00:00`;
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized);
  return Date.parse(zoned ? normalized : `${normalized}Z`);
}

/**
 * Derselbe Terminbeginn auf der ZEITPUNKT-Achse: die Wanduhrzeit des Haushalts
 * in echte Millisekunden seit Epoch, DST des jeweiligen Tages eingerechnet.
 *
 * Ein reines Datum (ganztaegig) zaehlt als 09:00 Ortszeit - dieselbe Annahme,
 * die `reminderStartValue()` in public/pages/calendar.js trifft, damit Server
 * und Dialog denselben Anker haben.
 *
 * GELESEN WIRD MIT `storedToInstantMsPrecise()`, NICHT `storedToInstantMs()`
 * (#1300). Die einfache Fassung rechnet ueber `localToUTC()`, und das bildet
 * rund um eine DST-Grenze ein ganzes Wanduhr-Band auf denselben Zeitpunkt ab:
 * 00:30 und 01:30 am 29.03.2026 ergeben in Europe/Berlin beide 23:30Z. Hier
 * wird die Differenz zweier solcher Anker auf `remind_at` addiert - aus einer
 * echten Verschiebung um eine Stunde wuerde damit eine Verschiebung um null,
 * und der Vorlauf waechse still mit.
 *
 * @param {string} anchorStart  start_datetime des Vorkommens (Wanduhrzeit)
 * @param {string} tz           IANA-Zone aus householdTimeZone()
 * @returns {number} ms seit Epoch, oder NaN bei unlesbarem Wert
 */
function reminderAnchorInstantMs(anchorStart, tz) {
  const raw = String(anchorStart ?? '');
  const normalized = raw.includes('T') ? raw : `${raw}T09:00:00`;
  return storedToInstantMsPrecise(normalized, tz) ?? NaN;
}

/**
 * Die andere Seite desselben Vergleichs: `reminders.remind_at` als Zeitpunkt.
 *
 * Die Spalte ist naiv-UTC - ein zonenloser Wert IST die UTC-Zeit, ein Wert mit
 * eigener Zone (ueber `PUT /api/v1/reminders` moeglich, der Validator laesst
 * `Z` und Offset durch) ist der Zeitpunkt, der er ist. Dieselbe Regel wie
 * `parseRemindAtAsUtc()` in public/utils/reminder-offset.ts.
 *
 * Die Rechnung ist dieselbe wie in `wallTimeMs()`, die Bedeutung nicht: dort
 * ist das angehaengte "Z" eine Notluege, damit sich zwei Wanduhrzeiten abziehen
 * lassen, hier benennt es die Zone, in der die Zeile wirklich steht. Genau
 * diese zwei Bedeutungen unter einem Namen waren #1291 - darum bekommt die
 * Erinnerungs-Seite einen eigenen.
 *
 * @param {string} value  Wert aus reminders.remind_at
 * @returns {number} ms seit Epoch, oder NaN bei unlesbarem Wert
 */
function remindAtInstantMs(value) {
  const raw = String(value ?? '');
  const normalized = raw.includes('T') ? raw : `${raw}T09:00:00`;
  return Date.parse(hasExplicitZone(normalized) ? normalized : `${normalized}Z`);
}

export function shiftedDateTimeLike(value, shiftMs) {
  const shifted = new Date(wallTimeMs(value) + shiftMs).toISOString();
  const source = String(value);
  if (DATE_ONLY_RE.test(source)) return shifted.slice(0, 10);
  const local = shifted.slice(0, /T\d{2}:\d{2}:\d{2}/.test(source) ? 19 : 16);
  return /Z$/.test(source) ? `${local}Z` : local;
}

/**
 * Der Abstand zweier Terminanker auf der ZEITPUNKT-Achse: das Mass, um das eine
 * Erinnerung mitwandert, wenn ihr Termin verschoben wird.
 *
 * NICHT `wallTimeMs()`, obwohl beide Anker Wanduhrzeiten sind (#1300). Der
 * Wanduhr-Abstand zaehlt Kalendertage, der echte zaehlt Sekunden, und ueber
 * einer DST-Grenze gehen beide um den Zonenversatz auseinander: zwischen dem
 * 20.03. und dem 20.07. liegen in Europe/Berlin 122 Wanduhr-Tage, aber nur 121
 * Tage und 23 Stunden. Auf `remind_at` addiert - eine Spalte, die einen
 * Zeitpunkt meint - verschob diese Stunde den Vorlauf: aus 60 Minuten wurden 0,
 * die Erinnerung lag auf dem Terminbeginn. Weil "zum Startzeitpunkt" ein
 * gueltiges Preset ist, sah das gewollt aus und hat sich nie gemeldet.
 *
 * Fuer `start_datetime` bleibt `shiftedDateTimeLike()` oben richtig: eine Serie
 * um ganze Tage zu schieben heisst, die Wanduhrzeit zu behalten.
 *
 * @param {string} sourceAnchor  alter start_datetime (Wanduhrzeit)
 * @param {string} targetAnchor  neuer start_datetime (Wanduhrzeit)
 * @param {string} tz  IANA-Zone; der Aufrufer loest sie EINMAL auf (siehe
 *        `reminderState()`), statt sie hier je Aufruf zu holen
 * @returns {number} ms, oder NaN wenn ein Anker unlesbar ist
 */
function reminderShiftMs(sourceAnchor, targetAnchor, tz) {
  return reminderAnchorInstantMs(targetAnchor, tz) - reminderAnchorInstantMs(sourceAnchor, tz);
}

/**
 * Eine verschobene Erinnerungszeile: `remind_at` als Zeitpunkt gelesen, um
 * `shiftMs` bewegt und in der Form zurueckgeschrieben, in der sie ankam.
 */
function shiftedRemindAt(remindAt, shiftMs) {
  const shifted = new Date(remindAtInstantMs(remindAt) + shiftMs).toISOString();
  return /Z$/.test(String(remindAt)) ? shifted : shifted.slice(0, 19);
}

/**
 * Der Erinnerungszustand eines Termins als Vorlaeufe - die Form, in der sich
 * ein Vorkommen und seine Serie vergleichen lassen.
 *
 * BEIDE SEITEN LIEGEN AUF DER ZEITPUNKT-ACHSE (#1291). Der Anker ist eine
 * Wanduhrzeit und muss dafuer umgerechnet werden, `remind_at` ist bereits ein
 * Zeitpunkt. Lief der Anker durch `wallTimeMs()`, stand in `offsetMs` nicht der
 * Vorlauf, sondern `Vorlauf + Zonenoffset`, und der Zonenoffset wechselt an der
 * DST-Grenze: 60 Minuten Vorlauf in der Sommerzeit und 120 in der Winterzeit
 * ergaben in Europe/Berlin beide 180. `sameReminderState()` meldete sie als
 * gleich, und der Aufrufer loescht bei "gleich" die Erinnerungen des Kindes -
 * die abweichende Erinnerung verschwand still.
 *
 * DIE ZONE KOMMT VON AUSSEN - DIE REGEL FUER DEN GANZEN ERINNERUNGSPFAD DIESER
 * DATEI. `householdTimeZone()` ist ein `SELECT` auf `sync_config` plus eine
 * `Intl`-Pruefung, und diese Helfer stehen in Schleifen: `refreshInheritedChild()`
 * laeuft ueber JEDES Kind einer Serie, und `reminderState()` wird paarweise
 * gerufen. Wer die Zone innen holt, bezahlt sie je Aufruf statt je Vorgang.
 * Deshalb loest der aeusserste Aufrufer sie einmal auf und reicht sie durch -
 * `reminderShiftMs()`, `shiftOwnedReminders()`, `copyReminderState()`,
 * `copyResolvedReminderState()`, `replaceReminders()` und `remindAtForOffset()`
 * halten sich alle daran.
 *
 * @param {object} database
 * @param {number} eventId
 * @param {string} anchorStart  start_datetime, Wanduhrzeit in der Haushaltszone
 * @param {string} tz  IANA-Zone aus `householdTimeZone(database)`
 */
export function reminderState(database, eventId, anchorStart, tz) {
  const anchor = reminderAnchorInstantMs(anchorStart, tz);
  if (!Number.isFinite(anchor)) return [];
  return database.prepare(`
    SELECT remind_at, dismissed, created_by, assigned_from
    FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from, remind_at, dismissed
  `).all(eventId).map((row) => ({
    offsetMs: anchor - remindAtInstantMs(row.remind_at),
    dismissed: Number(row.dismissed),
    createdBy: Number(row.created_by),
    assignedFrom: row.assigned_from === null ? null : Number(row.assigned_from),
  }));
}

export function sameReminderState(left, right) {
  return left.length === right.length && left.every((row, index) => {
    const other = right[index];
    return row.offsetMs === other.offsetMs
      && row.dismissed === other.dismissed
      && row.createdBy === other.createdBy
      && row.assignedFrom === other.assignedFrom;
  });
}

/**
 * Der Erinnerungszeitpunkt fuer einen Vorlauf, als naiv-UTC - dieselbe Form,
 * die der Dialog fuer den ganzen Termin schreibt (`reminderTimesFromOffsets()`
 * in public/pages/calendar.js) und die die Zustellung gegen die aktuelle
 * UTC-Zeit haelt (`remind_at <= now`, server/services/notifications.js).
 *
 * DER ANKER IST EIN ZEITPUNKT, KEINE WANDUHRZEIT (#1291). Bis hierher lief der
 * Beginn durch `wallTimeMs()`, das die zonenlose Ortszeit als UTC liest: in
 * einem Haushalt auf UTC+2 wurde aus "09:00 minus 60 Minuten" die Zeile
 * `08:00:00`, gelesen als 08:00 UTC und damit 10:00 Ortszeit - eine Stunde NACH
 * dem Beginn. Westlich von UTC kam die Erinnerung um den Offset zu frueh, in
 * einem UTC-Haushalt stimmte sie, weshalb es lange nicht aufgefallen ist.
 */
function remindAtForOffset(anchorStart, offset, tz) {
  const anchor = reminderAnchorInstantMs(anchorStart, tz);
  const result = new Date(anchor - offset * 60000).toISOString();
  return /Z$/.test(String(anchorStart)) ? result : result.slice(0, 19);
}

export function replaceAssignments(database, eventId, userIds) {
  const before = assignmentIds(database, eventId);
  database.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(eventId);
  const insert = database.prepare(`
    INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)
  `);
  for (const userId of userIds) insert.run(eventId, userId);
  const removed = before.filter((userId) => !userIds.includes(userId));
  dropInheritedEventReminders(database, eventId, removed);
  const authorId = eventAuthorId(database, eventId);
  if (authorId !== null) fanOutEventReminders(database, eventId, authorId, { dropDerivedWhenOwn: true });
}

export function replaceReminders(database, eventId, actorId, anchorStart, offsets, tz) {
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
  `).run(eventId, actorId);
  const insert = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, ?, ?)
  `);
  for (const offset of offsets) {
    insert.run(eventId, remindAtForOffset(anchorStart, offset, tz), actorId);
  }
}

/**
 * Die Erinnerungen einer Serie auf ein Vorkommen kopieren - um den Abstand der
 * beiden Anker verschoben, damit jede Zeile ihren Vorlauf behaelt (#1300).
 */
function copyReminderState(database, sourceId, targetId, sourceAnchor, targetAnchor, tz) {
  const shift = reminderShiftMs(sourceAnchor, targetAnchor, tz);
  if (!Number.isFinite(shift)) return;
  const insert = database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, ?, ?, ?, ?)
  `);
  for (const row of database.prepare(`
    SELECT remind_at, dismissed, created_by, assigned_from
    FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).all(sourceId)) {
    insert.run(
      targetId,
      shiftedRemindAt(row.remind_at, shift),
      row.dismissed,
      row.created_by,
      row.assigned_from,
    );
  }
}

function pruneInheritedRemindersToAssignments(database, eventId, userIds) {
  const effective = new Set(userIds.map(Number));
  const removedRecipients = database.prepare(`
    SELECT DISTINCT created_by FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND assigned_from IS NOT NULL
  `).all(eventId)
    .map((row) => Number(row.created_by))
    .filter((userId) => !effective.has(userId));
  dropInheritedEventReminders(database, eventId, removedRecipients);
}

/**
 * Creates or updates one local replacement and its EXDATE in one transaction.
 * `changes` is already validated route data; omitted properties retain the
 * existing replacement value or continue inheriting from the master.
 *
 * Die Schritte in Reihenfolge: Slot laden, wirksamen Zustand bestimmen
 * (Skalare, Zuweisungen, Anhang - `createAttachment()` laeuft erst nach den
 * Zuweisungen), Feldliste bilden, Kindzeile schreiben, Erinnerungen ableiten,
 * EXDATE setzen, Anhangsrechte nachziehen. Alles innerhalb einer Transaktion.
 */
export function upsertOccurrenceOverride(database, {
  mayWidenAttachment = () => false,
  seriesId,
  recurrenceId,
  actorId,
  isAdmin = false,
  changes = {},
  assignments,
  attachment,
  createAttachment,
  reminderOffsets: requestedReminderOffsets,
}) {
  return runTransaction(database, () => {
    const slot = loadOverrideSlot(database, seriesId, recurrenceId, actorId, isAdmin);
    const { master, base, forms, existing } = slot;
    const materialized = materializeScalarChanges(slot.current, changes);
    assertValidEffectiveInterval(materialized, slot.current, householdTimeZone(database));
    const people = effectiveAssignmentState(database, slot, assignments);
    const files = effectiveAttachmentState(slot, attachment, createAttachment);
    const remindersWereOwned = slot.existingFields.includes('reminders');
    const remindersMayDiffer = remindersWereOwned
      || requestedReminderOffsets !== undefined
      || people.differ;
    let fields = overriddenFieldList(base, materialized, people, files, remindersMayDiffer);
    if (fields.length === 0) {
      if (existing) {
        deleteEventReminders(database, [existing.id]);
        database.prepare('DELETE FROM calendar_events WHERE id = ?').run(existing.id);
        dropSlotExceptions(database, slot);
      }
      return { event: base, restored: true };
    }

    const childId = writeOverrideRow(database, slot, materialized, people, files, fields);
    replaceAssignments(database, childId, people.effective);
    if (remindersMayDiffer) {
      deriveOverrideReminders(database, slot, childId, materialized, {
        remindersWereOwned,
        requestedReminderOffsets,
        actorId,
        effectiveAssignments: people.effective,
      });
      fields = dropInheritedReminderField(database, slot, childId, materialized, fields);
      if (fields.length === 0) return { event: base, restored: true };
    }

    markSlotReplaced(database, master.id, forms);
    const child = loadProjectedEvent(database, childId);
    if (files.differ) {
      syncOwnedAttachmentAccess(
        database,
        child.attachment_document_id,
        child.visibility,
        people.effective,
        mayWidenAttachment,
        {
          before: { visibility: slot.current.visibility, userIds: people.current },
          attachmentSet: files.created !== undefined
            && !sameAttachment(files.effective, files.current),
        },
      );
    }
    return { event: resolveOccurrence(database, child, master), restored: false };
  });
}

/**
 * @typedef {any} OverrideConnection  Verbindung (better-sqlite3, in Tests node:sqlite); Zeilen bleiben ungetypt wie in core.js
 * @typedef {any} EventRow  Zeile aus calendar_events bzw. aufgeloestes Vorkommen (core.js typt sie nicht)
 * @typedef {{ key: string, legacyKey: string, legacyExclusive: boolean }} SlotForms
 * @typedef {{
 *   master: EventRow, base: EventRow, forms: SlotForms, existing: EventRow | undefined,
 *   current: EventRow, existingFields: string[],
 * }} OverrideSlot
 * @typedef {{
 *   current: number[], effective: number[] | undefined, effectivePrimary: number | null, differ: boolean,
 * }} AssignmentState
 * @typedef {{
 *   current: EventRow, created: EventRow | undefined, effective: EventRow, differ: boolean,
 * }} AttachmentState
 */

/**
 * Laedt Serie, Basisvorkommen und den Slot eines Ersatzes. Geschrieben wird
 * der exakte Schluessel (#2034); ein Einzelvorkommen in alter Form wird beim
 * Speichern auf ihn umgeschrieben.
 *
 * @param {OverrideConnection} database
 * @param {number} seriesId
 * @param {any} recurrenceId  Slot-Schluessel aus der Route
 * @param {number} actorId
 * @param {boolean} isAdmin
 * @returns {OverrideSlot}
 */
function loadOverrideSlot(database, seriesId, recurrenceId, actorId, isAdmin) {
  const master = loadSeriesForMutation(database, seriesId, actorId, isAdmin);
  const slotZone = householdTimeZone(database);
  const base = baseOccurrenceFor(master, recurrenceId, slotZone, { ambiguous: 'reject' });
  const forms = slotKeyForms(master, base, slotZone);
  assertOccurrenceSlotCanBeMutated(database, master.id, forms);
  const existing = findSlotChild(database, master.id, forms);
  assertSlotChildVisible(database, existing, actorId);
  const current = existing ? resolveOccurrence(database, existing, master) : base;
  const existingFields = existing ? parseOverrideFields(existing.overridden_fields) : [];
  return { master, base, forms, existing, current, existingFields };
}

/**
 * Loescht die EXDATE eines Slots, dessen Ersatz entfaellt.
 *
 * @param {OverrideConnection} database
 * @param {OverrideSlot} slot
 */
function dropSlotExceptions(database, { master, forms, existing }) {
  database.prepare(`
    DELETE FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = ?
  `).run(master.id, forms.key);
  // Die alte Ausnahme nur, wenn sie allein diesem Slot gehoerte - sonst
  // blendete sie wie auf main auch den Nachbarn aus der Umstellungsnacht aus.
  if (forms.legacyKey !== forms.key
      && (forms.legacyExclusive || existing?.recurrence_id === forms.legacyKey)) {
    database.prepare(`
      DELETE FROM calendar_event_exceptions
      WHERE event_id = ? AND exception_date = ?
    `).run(master.id, forms.legacyKey);
  }
}

/**
 * @param {EventRow} current
 * @param {Record<string, unknown>} changes
 * @returns {EventRow}
 */
function materializeScalarChanges(current, changes) {
  const materialized = { ...current };
  for (const field of SCALAR_OVERRIDE_FIELDS) {
    if (Object.hasOwn(changes, field)) {
      materialized[field] = normalizeScalar(field, changes[field]);
    }
  }
  return materialized;
}

/**
 * Zuweisungen von Serie, bisherigem Ersatz und Anfrage. `differ` vergleicht
 * gegen die Serie: Menge und Hauptperson.
 *
 * @param {OverrideConnection} database
 * @param {OverrideSlot} slot
 * @param {unknown[] | undefined} assignments
 * @returns {AssignmentState}
 */
function effectiveAssignmentState(database, { master, existing, existingFields }, assignments) {
  const baseAssignments = canonicalIds(assignmentIds(database, master.id));
  const currentAssignments = existingFields.includes('assignments')
    ? canonicalIds(assignmentIds(database, existing.id))
    : baseAssignments;
  const requestedAssignments = assignments === undefined ? undefined : orderedIds(assignments);
  const effectiveAssignments = assignments === undefined
    ? currentAssignments
    : requestedAssignments;
  const basePrimary = assignmentPrimary(master, baseAssignments);
  const currentPrimary = existingFields.includes('assignments')
    ? assignmentPrimary(existing, currentAssignments)
    : basePrimary;
  const effectivePrimary = requestedAssignments === undefined
    ? currentPrimary
    : requestedAssignments[0] ?? null;
  const differ = !sameNumberSet(
    canonicalIds(effectiveAssignments),
    baseAssignments,
  ) || effectivePrimary !== basePrimary;
  return {
    current: currentAssignments,
    effective: effectiveAssignments,
    effectivePrimary,
    differ,
  };
}

/**
 * Anhang von Serie, bisherigem Ersatz und Anfrage; ruft `createAttachment()` genau einmal.
 *
 * @param {OverrideSlot} slot
 * @param {EventRow | undefined} attachment
 * @param {(() => EventRow | undefined) | undefined} createAttachment
 * @returns {AttachmentState}
 */
function effectiveAttachmentState({ master, existing, existingFields }, attachment, createAttachment) {
  const baseAttachment = attachmentValues(master);
  const currentAttachment = existingFields.includes('attachment')
    ? attachmentValues(existing)
    : baseAttachment;
  const createdAttachment = typeof createAttachment === 'function'
    ? createAttachment()
    : attachment;
  const effectiveAttachment = createdAttachment === undefined
    ? currentAttachment
    : attachmentValues(createdAttachment);
  return {
    current: currentAttachment,
    created: createdAttachment,
    effective: effectiveAttachment,
    differ: !sameAttachment(effectiveAttachment, baseAttachment),
  };
}

/**
 * @param {EventRow} base
 * @param {EventRow} materialized
 * @param {AssignmentState} people
 * @param {AttachmentState} files
 * @param {boolean} remindersMayDiffer
 * @returns {string[]}
 */
function overriddenFieldList(base, materialized, people, files, remindersMayDiffer) {
  const scalarDifferences = new Set(SCALAR_OVERRIDE_FIELDS.filter((field) =>
    !sameScalar(materialized[field], base[field])
  ));
  return OVERRIDE_FIELDS.filter((field) =>
    scalarDifferences.has(field)
    || (field === 'assignments' && people.differ)
    || (field === 'attachment' && files.differ)
    || (field === 'reminders' && remindersMayDiffer)
  );
}

/**
 * Schreibt die Kindzeile des Slots (UPDATE des bisherigen Ersatzes oder INSERT) und liefert ihre id.
 *
 * @param {OverrideConnection} database
 * @param {OverrideSlot} slot
 * @param {EventRow} materialized
 * @param {AssignmentState} people
 * @param {AttachmentState} files
 * @param {string[]} fields
 * @returns {number}
 */
function writeOverrideRow(database, { master, forms, existing }, materialized, people, files, fields) {
  const overriddenFields = JSON.stringify(fields);
  const effectiveAttachment = files.effective;
  if (existing) {
    database.prepare(`
      UPDATE calendar_events
      SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
          all_day = ?, location = ?, color = ?, icon = ?, assigned_to = ?,
          visibility = ?, countdown = ?, is_marker = ?, attachment_name = ?,
          attachment_mime = ?, attachment_size = ?, attachment_data = ?,
          attachment_document_id = ?, recurrence_parent_id = ?, recurrence_id = ?,
          overridden_fields = ?, local_calendar_id = ?
      WHERE id = ?
    `).run(
      materialized.title,
      materialized.description ?? null,
      materialized.start_datetime,
      materialized.end_datetime ?? null,
      materialized.all_day ? 1 : 0,
      materialized.location ?? null,
      materialized.color ?? null,
      materialized.icon ?? 'calendar',
      people.differ ? people.effectivePrimary : (materialized.assigned_to ?? null),
      materialized.visibility ?? 'all',
      materialized.countdown ? 1 : 0,
      materialized.is_marker ? 1 : 0,
      effectiveAttachment.attachment_name,
      effectiveAttachment.attachment_mime,
      effectiveAttachment.attachment_size,
      effectiveAttachment.attachment_data,
      effectiveAttachment.attachment_document_id,
      master.id,
      forms.key,
      overriddenFields,
      master.local_calendar_id ?? null,
      existing.id,
    );
    return existing.id;
  }
  return database.prepare(`
    INSERT INTO calendar_events (
      title, description, start_datetime, end_datetime, all_day, location,
      color, icon, assigned_to, created_by, external_source, recurrence_rule,
      visibility, countdown, is_marker, attachment_name, attachment_mime, attachment_size,
      attachment_data, attachment_document_id, recurrence_parent_id,
      recurrence_id, overridden_fields, local_calendar_id, series_authored
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    materialized.title,
    materialized.description ?? null,
    materialized.start_datetime,
    materialized.end_datetime ?? null,
    materialized.all_day ? 1 : 0,
    materialized.location ?? null,
    materialized.color ?? null,
    materialized.icon ?? 'calendar',
    people.differ ? people.effectivePrimary : (materialized.assigned_to ?? null),
    master.created_by,
    materialized.visibility ?? 'all',
    materialized.countdown ? 1 : 0,
    materialized.is_marker ? 1 : 0,
    effectiveAttachment.attachment_name,
    effectiveAttachment.attachment_mime,
    effectiveAttachment.attachment_size,
    effectiveAttachment.attachment_data,
    effectiveAttachment.attachment_document_id,
    master.id,
    forms.key,
    overriddenFields,
    master.local_calendar_id ?? null,
  ).lastInsertRowid;
}

/**
 * Erinnerungen eines Kindes, dessen Erinnerungen abweichen koennen: eigene
 * verschieben, sonst die der Serie neu ableiten; angefragte Abstaende
 * ersetzen; geerbte auf die Zuweisungen beschneiden und an die Empfaenger
 * verteilen.
 *
 * @param {OverrideConnection} database
 * @param {OverrideSlot} slot
 * @param {number} childId
 * @param {EventRow} materialized
 * @param {{
 *   remindersWereOwned: boolean, requestedReminderOffsets: unknown[] | undefined,
 *   actorId: number, effectiveAssignments: number[] | undefined,
 * }} options
 */
function deriveOverrideReminders(database, { master, current }, childId, materialized, {
  remindersWereOwned, requestedReminderOffsets, actorId, effectiveAssignments,
}) {
  const reminderZone = householdTimeZone(database);
  if (remindersWereOwned) {
    shiftOwnedReminders(
      database,
      childId,
      current.start_datetime,
      materialized.start_datetime,
      reminderZone,
    );
  } else {
    deleteEventReminders(database, [childId]);
    copyReminderState(
      database,
      master.id,
      childId,
      master.start_datetime,
      materialized.start_datetime,
      reminderZone,
    );
  }
  if (requestedReminderOffsets !== undefined) {
    replaceReminders(
      database,
      childId,
      actorId,
      materialized.start_datetime,
      canonicalOffsets(requestedReminderOffsets),
      reminderZone,
    );
  }
  pruneInheritedRemindersToAssignments(database, childId, effectiveAssignments);
  fanOutEventReminders(database, childId, master.created_by, { dropDerivedWhenOwn: true });
}

/**
 * Gleicht der Erinnerungszustand des Kindes dem der Serie, faellt
 * `reminders` aus der Feldliste. Bleibt kein Feld, wird das Kind geloescht
 * (Rueckgabe leere Liste); sonst die verbleibende Liste.
 *
 * @param {OverrideConnection} database
 * @param {OverrideSlot} slot
 * @param {number} childId
 * @param {EventRow} materialized
 * @param {string[]} fields
 * @returns {string[]}
 */
function dropInheritedReminderField(database, slot, childId, materialized, fields) {
  const { master, existing } = slot;
  const reminderZone = householdTimeZone(database);
  if (!sameReminderState(
    reminderState(database, childId, materialized.start_datetime, reminderZone),
    reminderState(database, master.id, master.start_datetime, reminderZone),
  )) return fields;
  deleteEventReminders(database, [childId]);
  const remaining = fields.filter((field) => field !== 'reminders');
  if (remaining.length === 0) {
    database.prepare('DELETE FROM calendar_events WHERE id = ?').run(childId);
    if (existing) dropSlotExceptions(database, slot);
    return remaining;
  }
  database.prepare('UPDATE calendar_events SET overridden_fields = ? WHERE id = ?')
    .run(JSON.stringify(remaining), childId);
  return remaining;
}

/**
 * Setzt die EXDATE unter dem exakten Schluessel; eine alte, nur diesem Slot gehoerende faellt.
 *
 * @param {OverrideConnection} database
 * @param {number} masterId
 * @param {SlotForms} forms
 */
function markSlotReplaced(database, masterId, forms) {
  database.prepare(`
    INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, ?)
  `).run(masterId, forms.key);
  if (forms.legacyKey !== forms.key && forms.legacyExclusive) {
    database.prepare(`
      DELETE FROM calendar_event_exceptions
      WHERE event_id = ? AND exception_date = ?
    `).run(masterId, forms.legacyKey);
  }
}

export function deleteEventReminders(database, eventIds) {
  const ids = [...new Set(eventIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return;
  const idList = sqlInList(ids);
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND entity_id IN (${idList.sql})
  `).run(idList.param);
}

/**
 * Wie `copyReminderState()`, nur fuer den aufgeloesten Zustand eines Kindes:
 * die geerbten Zeilen des Ziels werden ersetzt, die eigenen bleiben.
 *
 * Der Riegel auf `shift` steht VOR dem Loeschen, nicht erst vor dem Einfuegen
 * (#1300): ein unlesbarer Anker heisst "diese Kopie ueberspringen", und ein
 * Loeschen ohne die nachfolgende Kopie liesse das Ziel schlechter zurueck, als
 * es war. Bis #1300 fehlte er hier ganz, waehrend `copyReminderState()` ihn
 * hatte - dieselbe Rechnung, zwei verschiedene Antworten auf denselben Fall.
 */
export function copyResolvedReminderState(database, {
  sourceEventId,
  targetEventId,
  sourceAnchor,
  targetAnchor,
  tz,
}) {
  const shift = reminderShiftMs(sourceAnchor, targetAnchor, tz);
  if (!Number.isFinite(shift)) return;
  const rows = database.prepare(`
    SELECT remind_at, dismissed, created_by, assigned_from
    FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY id
  `).all(sourceEventId);
  const targetOwn = new Set(database.prepare(`
    SELECT DISTINCT created_by
    FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND assigned_from IS NULL
  `).all(targetEventId).map((row) => Number(row.created_by)));
  const targetAssignees = new Set(assignmentIds(database, targetEventId).map(Number));
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND assigned_from IS NOT NULL
  `).run(targetEventId);
  const insert = database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    const createdBy = Number(row.created_by);
    if (targetOwn.has(createdBy)) continue;
    if (row.assigned_from !== null && !targetAssignees.has(createdBy)) continue;
    insert.run(
      targetEventId,
      shiftedRemindAt(row.remind_at, shift),
      row.dismissed,
      createdBy,
      row.assigned_from,
    );
  }
}

export function materializeDetachedChild(database, child, master, {
  cloneDetachedAttachment,
  claimedDocumentIds,
  tz,
  mayWidenAttachment = () => false,
} = {}) {
  const fields = parseOverrideFields(child.overridden_fields);
  const resolved = resolveOccurrence(database, child, master);
  const effectiveAssignments = fields.includes('assignments')
    ? canonicalIds(assignmentIds(database, child.id))
    : canonicalIds(assignmentIds(database, master.id));
  if (!fields.includes('assignments')) {
    replaceAssignments(database, child.id, effectiveAssignments);
  }
  if (!fields.includes('reminders')) {
    copyResolvedReminderState(database, {
      sourceEventId: master.id,
      targetEventId: child.id,
      sourceAnchor: master.start_datetime,
      targetAnchor: resolved.start_datetime,
      tz,
    });
  }
  fanOutEventReminders(database, child.id, master.created_by, { dropDerivedWhenOwn: true });
  const inheritsAttachment = !fields.includes('attachment')
    && attachmentDocumentExists(database, resolved.attachment_document_id);
  const detachedAttachment = inheritsAttachment
    ? independentAttachmentValues(
        database,
        cloneDetachedAttachment(child.id, Number(resolved.attachment_document_id)),
        resolved.attachment_document_id,
        claimedDocumentIds,
      )
    : attachmentValues(resolved);
  database.prepare(`
    UPDATE calendar_events
    SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
        all_day = ?, location = ?, color = ?, icon = ?, assigned_to = ?,
        visibility = ?, countdown = ?, is_marker = ?, attachment_name = ?, attachment_mime = ?,
        attachment_size = ?, attachment_data = ?, attachment_document_id = ?,
        recurrence_parent_id = NULL, recurrence_id = NULL, overridden_fields = NULL
    WHERE id = ?
  `).run(
    resolved.title,
    resolved.description ?? null,
    resolved.start_datetime,
    resolved.end_datetime ?? null,
    resolved.all_day ? 1 : 0,
    resolved.location ?? null,
    resolved.color ?? null,
    resolved.icon ?? 'calendar',
    resolved.assigned_to ?? null,
    resolved.visibility ?? 'all',
    resolved.countdown ? 1 : 0,
    /** @type {any} */ (resolved).is_marker ? 1 : 0,
    detachedAttachment.attachment_name,
    detachedAttachment.attachment_mime,
    detachedAttachment.attachment_size,
    detachedAttachment.attachment_data,
    detachedAttachment.attachment_document_id,
    child.id,
  );
  if (inheritsAttachment) {
    syncOwnedAttachmentAccess(
      database,
      detachedAttachment.attachment_document_id,
      resolved.visibility,
      effectiveAssignments,
      mayWidenAttachment,
      // Die Kopie traegt die Rechte der Quelle, und die folgte dem Serienkopf:
      // abgeglichen wird, wenn der abgeloeste Termin ein anderes Publikum hat
      // als der Serienkopf (Review #1443).
      { before: { visibility: master.visibility, userIds: canonicalIds(assignmentIds(database, master.id)) } },
    );
  }
}

/**
 * Die eigenen Erinnerungen eines Termins mitnehmen, wenn er verschoben wird.
 *
 * Verschoben wird um den Abstand der beiden Anker auf der Zeitpunkt-Achse: der
 * Vorlauf bleibt, die Uhrzeit darf sich aendern (#1300).
 *
 * DER RIEGEL FRAGT DEN ANKER, NICHT DAS ERGEBNIS. Gespart werden soll die
 * Abfrage in dem Fall, der in der Kinderschleife von `updateSeriesWithOverrides()`
 * der haeufige ist: der Termin hat sich gar nicht bewegt, weil nur Titel oder
 * Farbe geaendert wurden. Dafuer taugt allein ein UNVERAENDERTER Anker als
 * Merkmal. `shift === 0` war das falsche: die Umrechnung ist an einer
 * DST-Grenze nicht eindeutig, und dann liefert eine echte Verschiebung
 * ebenfalls 0 - der Termin bewegte sich, die Erinnerung nicht, und ihr Vorlauf
 * wuchs still um eine Stunde. Bleibt `shift` heute 0, obwohl der Anker sich
 * geaendert hat, schreibt die Schleife dieselben Zeitpunkte zurueck; das kostet
 * eine Abfrage und behauptet nichts Falsches.
 *
 * Wer in die Zukunft wandert, verliert sein Zustellprotokoll: sonst gaelte ein
 * schon bedientes Ziel auch fuer die neue Zeit als bedient.
 */
export function shiftOwnedReminders(database, eventId, oldAnchor, newAnchor, tz, nowMs = Date.now()) {
  if (String(oldAnchor ?? '') === String(newAnchor ?? '')) return;
  const shift = reminderShiftMs(oldAnchor, newAnchor, tz);
  if (!Number.isFinite(shift)) return;
  const rows = database.prepare(`
    SELECT id, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
  `).all(eventId);
  const update = database.prepare('UPDATE reminders SET remind_at = ? WHERE id = ?');
  for (const row of rows) {
    const next = shiftedRemindAt(row.remind_at, shift);
    update.run(next, row.id);
    const instant = remindAtInstantMs(next);
    if (instant !== remindAtInstantMs(row.remind_at) && instant > nowMs) {
      forgetReminderDeliveries(database, row.id);
    }
  }
}

/**
 * Die Erinnerungen eines Termins mitnehmen, den ein Anbieter verschoben hat
 * (#1377) - die EINE Stelle fuer jeden Inbound (Google, CalDAV, Apple, ICS-Abo).
 *
 * Bis hierher schrieben die Inbounds `start_datetime` neu und liessen
 * `reminders.remind_at` stehen. Die Zustellung haelt den absoluten Zeitpunkt
 * gegen die Uhr, also kam "1 Stunde vorher" nach einer Verschiebung in Google
 * zur alten Zeit - bei einem nach vorn gezogenen Termin erst nach seinem Beginn.
 *
 * DIE VERSCHIEBUNG IST DIESELBE WIE IN YUVOMI: `shiftOwnedReminders()`, also der
 * Abstand der beiden Anker auf der Zeitpunkt-Achse (#1300), fuer jede Zeile des
 * Termins - eigene und geerbte (#921). Ganztag rechnet ueber denselben Anker
 * (09:00 der Haushaltszone), eine Serie haengt ihre Erinnerungen am Master, und
 * ein eingelesenes Einzelvorkommen ist eine eigene Zeile mit eigener ID.
 *
 * DER ZUSTELLSTAND FOLGT DEM DIALOG, NICHT DER SERIEN-ROUTE. Ein eingelesener
 * Termin wird in Yuvomi ueber den Einzeltermin-Weg verschoben, und dort schreibt
 * der Dialog die Erinnerungen frisch (`PUT /reminders`), `fanOutEventReminders()`
 * behandelt eine andere Uhrzeit ebenso als neue Auskunft. Deshalb meldet sich
 * eine schon zugestellte oder weggeklickte Erinnerung wieder, wenn sie in die
 * Zukunft wandert. Landet sie in der Vergangenheit, bleibt ihr Stand: eine
 * zweite Meldung zu einem Zeitpunkt, der vorbei ist, waere keine Auskunft mehr.
 *
 * WIEDER SCHARF WIRD NUR, WAS SICH BEWEGT HAT - gemessen am Zeitpunkt der Zeile
 * vor und nach dem Verschieben, nicht am Start-String. Ein Anbieter darf
 * denselben Beginn anders schreiben (`10:00Z` als `12:00+02:00`, mit oder ohne
 * Sekunden); der Riegel oben laesst das durch, und ohne diesen Vergleich kam
 * eine schon zugestellte Erinnerung ein zweites Mal, obwohl nichts verschoben
 * wurde (Review-Befund nach #1386).
 *
 * Synchron und ohne eigene Transaktion: die Inbounds rufen es direkt nach ihrem
 * UPDATE, ohne Yield-Punkt dazwischen.
 *
 * @param {object} database
 * @param {number} eventId
 * @param {string} oldStart  start_datetime vor dem Inbound
 * @param {string} newStart  start_datetime, wie der Inbound ihn geschrieben hat
 * @param {{ tz?: string, nowMs?: number }} [options]
 */
export function followInboundStartChange(database, eventId, oldStart, newStart, {
  tz,
  nowMs = Date.now(),
} = {}) {
  if (String(oldStart ?? '') === String(newStart ?? '')) return;
  const settledRows = database.prepare(`
    SELECT id, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
      AND (pushed_at IS NOT NULL OR dismissed = 1)
  `);
  const before = new Map(settledRows.all(eventId)
    .map((row) => [row.id, remindAtInstantMs(row.remind_at)]));
  shiftOwnedReminders(database, eventId, oldStart, newStart, tz ?? householdTimeZone(database), nowMs);
  const rearm = database.prepare(
    'UPDATE reminders SET pushed_at = NULL, dismissed = 0 WHERE id = ?'
  );
  for (const row of settledRows.all(eventId)) {
    const instant = remindAtInstantMs(row.remind_at);
    if (instant !== before.get(row.id) && instant > nowMs) rearm.run(row.id);
  }
}
