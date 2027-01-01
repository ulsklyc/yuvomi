/**
 * Calendar read orchestration.
 *
 * Recurrence expansion remains a dependency-free calendar primitive, while
 * linked occurrence resolution owns the merge model. This module composes the
 * two in one direction so neither foundational service imports the other.
 */

import { localCalendarColorSql, localCalendarIdSql } from './local-calendars.js';

import {
  ASSIGNED_USERS_SQL, eventWindowSql, expandRecurringEvents, loadEventExceptions, MAX_EXPANSION_ITERATIONS,
  SOURCE_CALENDAR_COLUMNS, SOURCE_CALENDAR_JOIN,
} from './calendar-events.js';
import { resolveEventRows } from './calendar-occurrence-overrides.js';
import {
  readerBinds,
  readerVisibleWhere,
} from '../authorize/index.ts';
import { peopleOfImportedBirthdays } from './birthday-people.ts';
import { birthdaysSwitchedOff, notBirthdayEventSql } from './household-modules.js';
import { calendarSelectionSql } from './calendar-selection.js';
import { notCancelledEventSql } from './reminder-deleted-occurrence.js';
import {
  householdTimeZone, localToUTC, shiftDateKey, storedToInstantMs, todayKey,
} from '../utils/timezone.js';
import { sqlInList } from '../utils/sql-in-list.ts';

// Explicit read projections keep legacy inline attachment bodies out of compact
// paths. The schema filter keeps focused test fixtures and older upgrade states
// readable without falling back to SELECT e.*.
export const RESOLVER_EVENT_COLUMNS = Object.freeze([
  'id', 'title', 'description', 'start_datetime', 'end_datetime', 'all_day',
  'location', 'color', 'icon', 'assigned_to', 'created_by', 'external_source',
  'recurrence_rule', 'visibility', 'countdown', 'is_marker', 'attachment_name',
  'attachment_mime', 'attachment_size', 'attachment_document_id', 'tzid',
  'recurrence_parent_id', 'recurrence_id', 'overridden_fields',
  // Die Absage des Anbieters (#2499): der Kalender zeigt den Termin
  // durchgestrichen, die Sammelflaechen lassen ihn per SQL aus.
  'provider_status',
  // Read-only Apple travel time in minutes (#2536).
  'travel_minutes',
]);

export const BODY_FREE_EVENT_COLUMNS = Object.freeze([
  ...RESOLVER_EVENT_COLUMNS,
  'external_calendar_id', 'subscription_id', 'user_modified', 'calendar_ref_id',
  'target_caldav_account_id', 'target_caldav_calendar_url', 'created_at',
  'updated_at', 'target_google_calendar_id', 'outbound_dirty',
  'outbound_attempts', 'outbound_move_to', 'external_object_url',
  'target_outlook_account_id', 'target_outlook_calendar_id', 'color_modified',
  'local_calendar_id',
  // Das CalDAV-Konto der Zeile (#1860), neben den uebrigen Sync-Spalten: wer
  // eine so gelesene Zeile an den Ausgang weitergibt, braucht es dort.
  'caldav_account_id',
  // Wer Start und Regel verfasst hat (#1935): der Feed und jeder andere
  // ausgehende Weg richten den Start nur aus, wenn die Zeile die Marke traegt.
  'series_authored',
]);

const eventColumnCache = new WeakMap();

export function eventProjectionSql(database, alias = 'e', columns = RESOLVER_EVENT_COLUMNS) {
  let available = eventColumnCache.get(database);
  if (!available) {
    available = new Set(database.prepare('PRAGMA table_info(calendar_events)').all()
      .map((column) => column.name));
    eventColumnCache.set(database, available);
  }
  const selected = columns.filter((column) => available.has(column));
  if (selected.length === 0) throw new Error('calendar_events has no readable projection columns');
  return selected.map((column) => `${alias}.${column}`).join(',\n           ');
}

function loadResolverMasters(database, parentIds) {
  if (parentIds.length === 0) return [];
  const parentIdList = sqlInList(parentIds);
  return database.prepare(`
    SELECT ${eventProjectionSql(database)},
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           ${ASSIGNED_USERS_SQL}
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    WHERE e.id IN (${parentIdList.sql})
  `).all(parentIdList.param);
}

/**
 * Hydrates legacy inline attachment bodies only for an already limited result
 * set whose public response still promises them. Compact dashboard/MCP/search
 * readers never call this function.
 */
export function hydrateEventAttachmentBodies(database, rows) {
  const ownerIds = [...new Set(rows
    .filter((event) => !event.attachment_document_id)
    .map((event) => Number(event.attachment_owner_id ?? event.id))
    .filter((id) => Number.isInteger(id) && id > 0))];
  if (ownerIds.length === 0) return rows;

  const ownerIdList = sqlInList(ownerIds);
  const bodies = database.prepare(`
    SELECT id, attachment_data
    FROM calendar_events
    WHERE id IN (${ownerIdList.sql})
  `).all(ownerIdList.param);
  const bodyByOwner = new Map(bodies.map((row) => [Number(row.id), row.attachment_data]));
  return rows.map((event) => ({
    ...event,
    attachment_data: bodyByOwner.get(Number(event.attachment_owner_id ?? event.id)) ?? null,
  }));
}

/**
 * Applies authoritative linked resolution while retaining reader-specific
 * projection columns (creator/calendar labels, birthday metadata, and similar)
 * that are not part of the persisted occurrence merge model. Resolved model
 * fields always win over the raw row, so stale materialized values cannot leak.
 */
export function resolveProjectedEventRows(database, rows, { lightweight = false } = {}) {
  const sourceById = new Map(rows.map((row) => [Number(row.id), row]));
  const resolutionOptions = lightweight ? { loadMasters: loadResolverMasters } : {};
  return resolveEventRows(database, rows, resolutionOptions).map((resolved) => {
    if (!resolved.is_occurrence_override) return resolved;
    const source = sourceById.get(Number(resolved.id));
    return source ? {
      ...source, ...resolved,
      // Membership was resolved by the query; a raw master's NULL must not
      // overwrite its default calendar while merging a linked replacement.
      ...(Object.hasOwn(source, 'local_calendar_name') ? {
        local_calendar_id: source.local_calendar_id,
        local_calendar_name: source.local_calendar_name,
        local_calendar_color: source.local_calendar_color,
      } : {}),
    } : resolved;
  });
}

/**
 * Expands series rows once, suppresses their original EXDATE slots, and then
 * composes persisted linked replacements from the current master defaults.
 * Callers remain responsible for applying their own SQL visibility/source
 * filters before handing rows to this shared read contract.
 */
export function expandAndResolveEventRows(database, rows, from, to, options = {}) {
  const recurringIds = rows.filter((event) => event.recurrence_rule).map((event) => event.id);
  const exceptions = loadEventExceptions(database, recurringIds);
  const zone = householdTimeZone(database);
  const expanded = expandRecurringEvents(
    rows,
    from,
    to,
    exceptions,
    // Die Zone kommt von hier, die Expansion kennt keine Datenbank (#1993).
    // Dieselbe Zone fuer das Fenster: jeder Leser hier bildet [from, to] aus
    // Haushaltstagen (#1999).
    // Jeder Leser hier fragt ein Fenster: die Schleife setzt kurz davor ein
    // statt an DTSTART (#2341). Die Grenze bleibt die des Aufrufers - mit dem
    // Sprung haengt die Arbeit am Fenster, und GET /calendar nimmt from/to
    // ungeprueft, eine grosse Grenze wuerde dort jedes Fenster ausrollen.
    {
      householdZone: zone,
      windowZone: zone,
      resumeAtWindow: true,
      ...options.expansion,
      includeRecurrenceIdentity: true,
    },
  );
  return resolveProjectedEventRows(database, expanded, options)
    .sort((a, b) => String(a.start_datetime).localeCompare(String(b.start_datetime)));
}

/**
 * „Nur meine" auf einer Rohzeile: zugewiesen, nicht „unzugewiesen zaehlt mit"
 * (#814, Begruendung an `matchesAssignment` in getUpcomingEvents). Eine
 * Funktion fuer beide Leser, damit Liste und Wochenstreifen der Uebersicht
 * denselben Satz gleich auslegen. Ohne Filter ist jede Zeile gemeint.
 * `birthdayPeople` (peopleOfImportedBirthdays): eine eingelesene Ausnahme eines
 * Geburtstags zaehlt fuer die Genannten, ohne ihnen zugewiesen zu sein (#4030).
 */
function isAssignedTo(event, assignedTo, /** @type {Map<number, number[]> | null} */ birthdayPeople) {
  if (!assignedTo) return true;
  const assigned = event.assigned_users_json
    ? JSON.parse(event.assigned_users_json)
    : [];
  return assigned.some((user) => Number(user.id) === Number(assignedTo))
    || Boolean(birthdayPeople?.get(Number(event.id))?.includes(Number(assignedTo)));
}

/**
 * Laufen die Geburtstage in dieser Liste mit? Zwei Gruende fuer NEIN, eine
 * Antwort: der Aufrufer hat sie abgewaehlt (#927), oder der Haushalt hat das
 * Modul abgeschaltet (#1660, docs/DECISIONS.md 11).
 *
 * DER SCHALTER STEHT HIER UND NICHT BEI DEN AUFRUFERN: die Uebersicht, die
 * Kalender-Route und das MCP-Werkzeug lesen alle ueber diese Datei, und ein
 * Aufrufer, der die Frage vergisst, lieferte die Geburtstage weiter aus - so
 * geschehen mit `list_upcoming_events` (Codex-Befund in #1664).
 *
 * UND ALS SQL, NICHT NUR AM `birthday_name`: der Join erkennt die Stammzeile.
 * Eine abgeloeste Einzelinstanz der Serie ist eine eigene Zeile, auf die
 * `birthdays` nicht zeigt; sie traegt keinen `birthday_name` und kam durch den
 * JS-Filter weiter unten. Das galt auch schon fuer das Abwaehlen aus #927.
 */
function birthdayFilter(d, wantsBirthdays) {
  const includeBirthdays = Boolean(wantsBirthdays) && !birthdaysSwitchedOff(d);
  return {
    includeBirthdays,
    birthdaySql: includeBirthdays ? '' : `
    AND ${notBirthdayEventSql('e')}`,
  };
}

/**
 * Wer liest: eine Person oder eine geteilte Flaeche (#1817).
 *
 * Ein Termin traegt ZWEI Sichtbarkeitsachsen, und beide gehoeren an jeden
 * Leser: die Stufe der Zeile (`visibility`: all | assignees | private, dazu
 * Urheber und Zugewiesene) und das ICS-Abo, aus dem er stammt (`shared`, sonst
 * nur fuer den, der es angelegt hat). CalDAV- und Google-Kalender haben keine
 * eigene Achse: ihre Termine tragen die Stufe der Zeile.
 *
 * Fuer eine Person gelten die Fragmente mit Betrachter. Fuer die Wand
 * (`household`) gilt, was jeder sehen darf - Stufe `all` und geteiltes Abo -,
 * ohne Betrachter: auch der Urheber eines privaten Termins sieht ihn dort
 * nicht, weil nicht er hinsieht, sondern die Kueche.
 *
 * Both answers come from the one reader in server/authorize (rows/reader.ts): a
 * paired display reads as the wall with or without `household`, so its personal
 * answer is the wall too. `reader` is the reader of the request; without it the
 * person rule for `userId` applies (or the wall with `household`), so callers
 * without a request keep their answer.
 *
 * @param {unknown} userId
 * @param {boolean} household
 * @param {import('../authorize/index.ts').RowReader | null | undefined} reader
 */
function eventAudience(userId, household, reader) {
  const r = reader ?? { userId, wall: household === true };
  const audience = household === true ? { ...r, wall: true } : r;
  return {
    where: `${readerVisibleWhere(audience, 'ics_subscriptions', 'e', '?')}\n    AND ${readerVisibleWhere(audience, 'events', 'e', '?')}`,
    params: [...readerBinds(audience, 'ics_subscriptions'), ...readerBinds(audience, 'events')],
  };
}

/**
 * `storedToInstantMs` in one zone, converting each stored value once per read:
 * filtering and sorting ask for the same start many times over.
 * @param {string} tz  IANA zone of the household
 * @returns {(value: string) => number|null}
 */
function instantReader(tz) {
  const known = new Map();
  return (/** @type {string} */ value) => {
    let ms = known.get(value);
    if (ms === undefined) {
      ms = storedToInstantMs(value, tz);
      known.set(value, ms);
    }
    return ms;
  };
}

/**
 * Loads upcoming calendar rows for the dashboard, calendar route, and MCP.
 * windowDays defaults to the dashboard's 90 days; null keeps the future open.
 * Each series contributes at most limit eligible occurrences before merging.
 */
export function getUpcomingEvents(d, {
  userId = null, limit = 5, windowDays = 90, fromToday = false, assignedTo = null,
  includeBirthdays: wantsBirthdays = true, now = new Date(), keepEndedToday = 0, household = false,
  calendars = null, reader = /** @type {import('../authorize/index.ts').RowReader | null} */ (null),
} = {}) {
  const audience = eventAudience(userId, household, reader);
  const { includeBirthdays, birthdaySql } = birthdayFilter(d, wantsBirthdays);
  const birthdayPeople = assignedTo ? peopleOfImportedBirthdays(d) : null;
  // Die Kalender-Auswahl der Kachel (#2062) in SQL, also VOR Expansion und
  // Deckel - dieselbe Lehre wie bei „nur meine" und den Geburtstagen unten.
  const selection = calendarSelectionSql(calendars);
  const tz      = householdTimeZone(d);
  const nowDate = todayKey(d, now);
  const instantMs = instantReader(tz);
  // fromToday: ganztägige Sichtbarkeit heutiger Termine (Dashboard-Widget) -
  // gerechnet wird ab Mitternacht der Haushaltszone, nicht ab Mitternacht UTC.
  const filterFromMs = fromToday
    ? new Date(localToUTC(`${nowDate}T00:00:00`, tz)).getTime()
    : now.getTime();
  // Fenster: heute bis +windowDays voraus (für Wiederholungs-Expansion)
  const future = windowDays === null ? '9999-12-31' : shiftDateKey(nowDate, windowDays);
  // Untere SQL-Grenze einen Tag früher als das Ergebnisfenster (#824): `DATE()`
  // liest einen Instant als UTC-Kalendertag, und westlich von UTC liegt ein
  // Abendtermin von heute dort schon auf morgen - er fiele aus einer Grenze
  // heraus, die exakt auf `nowDate` sitzt. Geklammert wird danach exakt, über
  // den Instant-Vergleich unten, deshalb blendet der Rand nichts Zusätzliches ein.
  const sqlFrom = shiftDateKey(nowDate, -1);
  /* WAS GESTERN BEGANN UND HEUTE NOCH LAEUFT (#1457). Mit `fromToday` fragt die
   * Uebersicht „was ist heute", nicht „was beginnt ab heute": eine Reise von
   * gestern 18:00 bis morgen 12:00 laeuft heute, fiel aber durch, weil nur der
   * Beginn mit Mitternacht verglichen wurde. Einzeltermine kommen deshalb ueber
   * ihr ENDE herein (dieselbe Ueberlappung wie `getEventsOverlappingDays`),
   * und Serien werden eine Woche frueher expandiert, damit ein mehrtaegiges
   * Vorkommen, das vorher begann, noch hineinreicht. Ohne `fromToday`
   * (/calendar/upcoming, MCP) bleibt es bei „ab jetzt". */
  const singleWhere = fromToday
    ? 'DATE(e.start_datetime) <= ? AND DATE(COALESCE(e.end_datetime, e.start_datetime)) >= ?'
    : 'DATE(e.start_datetime) BETWEEN ? AND ?';
  const singleParams = fromToday ? [future, sqlFrom] : [sqlFrom, future];
  const expandFrom = fromToday ? shiftDateKey(nowDate, -7) : sqlFrom;
  const reachable = eventWindowSql(sqlFrom, future, { reach: fromToday ? 'end' : 'start' });

  const rawEvents = d.prepare(`
    SELECT ${eventProjectionSql(d, 'e', BODY_FREE_EVENT_COLUMNS)},
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           -- Zwei Toepfe fuer denselben Namen und dieselbe geerbte Farbe:
           -- CalDAV/Google ueber calendar_ref_id, ICS-Abos ueber
           -- subscription_id (#891). Der Name las erst nur ec.name und blieb
           -- am Abo-Termin NULL, obwohl dessen Farbe schon herauskam (#1064).
           COALESCE(ec.name, isub.name)   AS cal_name,
           COALESCE(ec.color, isub.color) AS cal_color,
           lc.id AS local_calendar_id,
           lc.name  AS local_calendar_name,
           ${localCalendarColorSql()} AS local_calendar_color,
           ${SOURCE_CALENDAR_COLUMNS},
           COALESCE(bd.name, nd.name) AS birthday_name,
           CASE WHEN bd.year_unknown = 1 THEN NULL ELSE bd.birth_date END AS birthday_date,
           nd.name_day   AS name_day,
           CASE WHEN nd.id IS NOT NULL THEN 'name_day'
                WHEN bd.id IS NOT NULL THEN bd.kind END AS birthday_event_kind,
           ${ASSIGNED_USERS_SQL}
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    LEFT JOIN external_calendars ec ON ec.id = e.calendar_ref_id
    LEFT JOIN local_calendars lc ON lc.id = ${localCalendarIdSql()}
    ${SOURCE_CALENDAR_JOIN}
    LEFT JOIN ics_subscriptions isub ON isub.id = e.subscription_id
    LEFT JOIN birthdays bd ON bd.calendar_event_id = e.id
    LEFT JOIN birthdays nd ON nd.name_day_calendar_event_id = e.id
    WHERE ${reachable.sql}
    AND (
      (e.recurrence_rule IS NULL AND ${singleWhere})
      OR
      (e.recurrence_rule IS NOT NULL AND DATE(e.start_datetime) <= ?)
    )
    AND ${audience.where}${birthdaySql}${selection.sql}
    -- Vom Anbieter abgesagt (#2499): steht nur im Kalender, durchgestrichen.
    AND ${notCancelledEventSql(d)}
    ORDER BY +e.start_datetime ASC, e.id
  `).all(...reachable.params, ...singleParams, future, ...audience.params, ...selection.params);

  const startInstant = (event) => instantMs(
    event.all_day ? event.start_datetime.slice(0, 10) : event.start_datetime,
  );
  // Bis wann ein Termin reicht, als Zeitpunkt: ganztaegig bis zur Mitternacht
  // NACH seinem letzten Tag (inklusives Ende, wie `getEventsOverlappingDays`),
  // sonst sein Ende - ohne Ende sein Beginn.
  const reachMs = (event) => {
    const start = String(event.start_datetime || '');
    if (event.all_day || !start.includes('T')) {
      const startKey = start.slice(0, 10);
      const endKey = event.end_datetime ? String(event.end_datetime).slice(0, 10) : startKey;
      return instantMs(shiftDateKey(endKey > startKey ? endKey : startKey, 1));
    }
    return instantMs(event.end_datetime || start);
  };
  const isUpcoming = (event) => {
    // Verglichen werden ZEITPUNKTE, nicht Strings. In start_datetime liegen
    // zwei Formen nebeneinander - zonenlose Wanduhrzeit (lokal angelegt) und
    // Instants mit Offset oder 'Z' (synchronisiert) -, und lexikografisch ist
    // '2026-08-21T21:00' kleiner als '2026-08-22T00:00:00.000Z', obwohl der
    // Termin noch eine Stunde vor uns liegt. Genau so verschwanden westlich
    // von UTC die Abendtermine aus dem Übersichts-Widget (#829).
    // Ganztägige Termine beginnen um Mitternacht der Haushaltszone.
    const startMs = startInstant(event);
    if (startMs === null) return false;
    if (startMs >= filterFromMs) return true;
    // Begann vorher: zaehlt mit `fromToday`, solange es ueber die Mitternacht
    // von heute hinausreicht (#1457). Ganztaegig endet inklusiv, wie im Kalender.
    if (!fromToday) return false;
    const endMs = reachMs(event);
    return endMs !== null && endMs > filterFromMs;
  };
  const matchesAssignment = (event) => {
    // „NUR MEINE" HEISST HIER DASSELBE WIE IM KALENDERMODUL (#814): zugewiesen,
    // nicht etwa „unzugewiesen zählt auch mit". Das Modul filtert clientseitig
    // über `assigned_users.some(u => u.id === me)` (public/pages/calendar.js,
    // `belongsToMe`), und zwei Auslegungen desselben Satzes an zwei Orten wären
    // schlimmer als der eine Fall, über den man streiten kann.
    //
    // VOR der Deckelung, nicht danach: gefiltert würde sonst innerhalb der
    // fünf, die ohnehin schon feststehen, und ein Widget mit „nur meine" zeigte
    // je nach Fremdterminen mal fünf und mal keinen (dieselbe Lehre wie #647).
    return isAssignedTo(event, assignedTo, birthdayPeople);
  };
  /* GEBURTSTAGE ABWAEHLEN (#927) - und zwar hier, VOR der Deckelung, aus
   * demselben Grund wie „nur meine" eine Zeile darueber: gefiltert wuerde
   * sonst innerhalb der fuenf, die ohnehin schon feststehen, und wer die
   * Geburtstage abwaehlt, saehe im August drei Termine statt fuenf.
   *
   * ERKANNT WIRD DER GEBURTSTAG AM JOIN, NICHT AM TITEL: `birthday_name`
   * kommt aus dem LEFT JOIN auf `birthdays` und ist genau dann gesetzt, wenn
   * der Termin aus dem Geburtstagsmodul stammt. Der Titel ist in der
   * Datensprache des Haushalts gespeichert (#524) - ein Vergleich auf
   * „Geburtstag: " haette in jedem anderssprachigen Haushalt nichts
   * gefunden. Dieselbe Bedingung wie `isVisibleLayer` im Kalendermodul. */
  const matchesBirthday = (event) => includeBirthdays || !event.birthday_name;
  // Series assignments and birthday metadata are stable across generated
  // slots. Linked children still need effective inheritance before filtering.
  const candidates = rawEvents.filter((event) => !event.recurrence_rule
    || (matchesAssignment(event) && matchesBirthday(event)));
  /* BEENDETES VON HEUTE ZAEHLT NICHT IN DEN DECKEL (#1449). Mit `fromToday`
   * beginnt die Liste um Mitternacht, damit der Morgentermin sichtbar bleibt
   * (#230) - aber gezaehlt wurde er mit: um 19:28 fuellten fuenf vorbeie
   * Termine das Limit, und der um 21:00 fiel heraus. Mit `keepEndedToday`
   * kommen die beendeten Termine von heute AUSSERHALB des Limits mit (die
   * juengsten, hoechstens so viele), und `limit` gilt nur dem, was noch kommt.
   *
   * „Beendet" heisst: das ENDE liegt hinter uns, als Zeitpunkt verglichen wie
   * der Start oben. Ein laufender Termin zaehlt also als kommend, und ein
   * ganztaegiger endet nie an seinem eigenen Tag. Ohne Ende gilt der Start als
   * Ende - ein Termin ohne Dauer ist vorbei, sobald er begonnen hat. */
  const keepEnded = fromToday ? Math.max(0, Number(keepEndedToday) || 0) : 0;
  const nowMs = now.getTime();
  const hasEnded = (event) => {
    if (!keepEnded || event.all_day) return false;
    const endMs = instantMs(event.end_datetime || event.start_datetime);
    return endMs !== null && endMs <= nowMs;
  };
  const sorted = expandAndResolveEventRows(d, candidates, expandFrom, future, {
    lightweight: true,
    expansion: {
      maxOccurrencesPerSeries: limit + keepEnded,
      occurrenceFilter: isUpcoming,
      maxIterations: MAX_EXPANSION_ITERATIONS,
    },
  })
    .filter(isUpcoming)
    .filter(matchesAssignment)
    .filter(matchesBirthday)
    // Offset-bearing and local timestamps must compete by effective instant,
    // including linked replacements moved before their original series slot.
    .sort((a, b) => startInstant(a) - startInstant(b));
  if (!keepEnded) return sorted.slice(0, limit);
  const ended = sorted.filter(hasEnded).slice(-keepEnded);
  const ahead = sorted.filter((event) => !hasEnded(event)).slice(0, limit);
  return [...ended, ...ahead].sort((a, b) => startInstant(a) - startInstant(b));
}

/**
 * Die Termine, die eine Reihe von Haushaltstagen BERUEHREN - der Wochenstreifen
 * des Kalender-Widgets auf der Uebersicht.
 *
 * NICHT getUpcomingEvents mit groesserem Limit: jene Frage lautet „was beginnt
 * ab heute", diese „was findet an diesen Tagen statt". Eine Reise, die
 * vorgestern begann und morgen endet, fehlt in der ersten und gehoert in die
 * zweite - sie ist das Band ueber den ersten zwei Tagen des Streifens.
 *
 * Verglichen werden ZEITPUNKTE in der Haushaltszone, wie in getUpcomingEvents:
 * in start_datetime liegen zonenlose Wanduhrzeit und Instants nebeneinander.
 * Welcher TAG ein Termin im Streifen ist, entscheidet der Browser in seiner
 * Anzeigezone (public/utils/week-strip.ts); der Aufrufer gibt deshalb ein
 * Fenster mit einem Tag Rand je Seite an, damit ein Geraet ohne gesetzte
 * Haushaltszone an den Raendern nichts verliert. Geklammert wird dort.
 *
 * Filter wie in der Terminliste: Sichtbarkeit in SQL, „nur meine" und die
 * abgewaehlten Geburtstage vor dem Deckel.
 *
 * @param {object} d  better-sqlite3-Connection
 * @param {object} opts
 * @param {number} opts.userId
 * @param {string} opts.fromKey  erster Tag, 'YYYY-MM-DD' (Haushaltszone)
 * @param {number} opts.days     Anzahl Tage ab fromKey
 * @param {number|null} [opts.assignedTo]
 * @param {boolean} [opts.includeBirthdays=true]
 * @param {string[]|null} [opts.calendars]  Kalender-Auswahl der Kachel (#2062), siehe calendar-selection.js
 * @param {import('../authorize/index.ts').RowReader | null} [opts.reader]  the reader of the request
 *        (rowReader): a paired display reads under the wall rule; without it the person rule for userId
 * @param {number} [opts.limit=300]  Sicherung gegen einen entgleisten Import
 * @returns {object[]} aufgeloeste Zeilen, nach Beginn sortiert
 */
export function getEventsOverlappingDays(d, {
  userId = null, fromKey, days, assignedTo = null, includeBirthdays: wantsBirthdays = true, limit = 300, household = false,
  calendars = null, reader = null,
} = {}) {
  const audience = eventAudience(userId, household, reader);
  const { includeBirthdays, birthdaySql } = birthdayFilter(d, wantsBirthdays);
  const birthdayPeople = assignedTo ? peopleOfImportedBirthdays(/** @type {any} */ (d)) : null;
  const selection = calendarSelectionSql(calendars);
  const tz = householdTimeZone(d);
  const toKey = shiftDateKey(fromKey, days);          // exklusiv
  const instantMs = instantReader(tz);
  const windowStartMs = new Date(localToUTC(`${fromKey}T00:00:00`, tz)).getTime();
  const windowEndMs = new Date(localToUTC(`${toKey}T00:00:00`, tz)).getTime();
  // Ein Tag Rand gegen den UTC-Tag von `DATE()` (#824); die Serien werden eine
  // Woche frueher expandiert, damit ein mehrtaegiges Vorkommen, das vor dem
  // Fenster beginnt, noch hineinreicht.
  const sqlFrom = shiftDateKey(fromKey, -1);
  const sqlTo = toKey;
  const expandFrom = shiftDateKey(fromKey, -7);
  const reachable = eventWindowSql(sqlFrom, sqlTo);

  const rawEvents = d.prepare(`
    SELECT ${eventProjectionSql(d, 'e', BODY_FREE_EVENT_COLUMNS)},
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           COALESCE(ec.name, isub.name)   AS cal_name,
           COALESCE(ec.color, isub.color) AS cal_color,
           ${SOURCE_CALENDAR_COLUMNS},
           COALESCE(bd.name, nd.name) AS birthday_name,
           CASE WHEN bd.year_unknown = 1 THEN NULL ELSE bd.birth_date END AS birthday_date,
           nd.name_day   AS name_day,
           CASE WHEN nd.id IS NOT NULL THEN 'name_day'
                WHEN bd.id IS NOT NULL THEN bd.kind END AS birthday_event_kind,
           ${ASSIGNED_USERS_SQL}
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    LEFT JOIN external_calendars ec ON ec.id = e.calendar_ref_id
    ${SOURCE_CALENDAR_JOIN}
    LEFT JOIN ics_subscriptions isub ON isub.id = e.subscription_id
    LEFT JOIN birthdays bd ON bd.calendar_event_id = e.id
    LEFT JOIN birthdays nd ON nd.name_day_calendar_event_id = e.id
    WHERE ${reachable.sql}
    AND (
      (e.recurrence_rule IS NULL
        AND DATE(e.start_datetime) <= ?
        AND DATE(COALESCE(e.end_datetime, e.start_datetime)) >= ?)
      OR
      (e.recurrence_rule IS NOT NULL AND DATE(e.start_datetime) <= ?)
    )
    AND ${audience.where}${birthdaySql}${selection.sql}
    -- Vom Anbieter abgesagt (#2499): steht nur im Kalender, durchgestrichen.
    AND ${notCancelledEventSql(d)}
    ORDER BY +e.start_datetime ASC, e.id
  `).all(...reachable.params, sqlTo, sqlFrom, sqlTo, ...audience.params, ...selection.params);

  const isAllDay = (event) => Boolean(event.all_day) || !String(event.start_datetime).includes('T');
  const overlaps = (event) => {
    const allDay = isAllDay(event);
    const startKey = String(event.start_datetime).slice(0, 10);
    const startMs = instantMs(allDay ? startKey : event.start_datetime);
    if (startMs === null) return false;
    let endMs;
    if (allDay) {
      // Ganztaegig endet INKLUSIV (wie im Kalender): der Termin reicht bis zur
      // Mitternacht NACH seinem letzten Tag.
      const endKey = event.end_datetime ? String(event.end_datetime).slice(0, 10) : startKey;
      endMs = instantMs(shiftDateKey(endKey > startKey ? endKey : startKey, 1));
    } else {
      endMs = event.end_datetime ? instantMs(event.end_datetime) : null;
      if (endMs === null || endMs < startMs) endMs = startMs;
    }
    if (startMs >= windowEndMs) return false;
    // Ein Punkt-Termin ohne Dauer zaehlt, wenn er im Fenster beginnt; einer
    // mit Dauer, wenn er nach Fensterbeginn noch laeuft.
    return endMs === startMs ? startMs >= windowStartMs : endMs > windowStartMs;
  };
  const matchesBirthday = (event) => includeBirthdays || !event.birthday_name;

  const candidates = rawEvents.filter((event) => !event.recurrence_rule
    || (isAssignedTo(event, assignedTo, birthdayPeople) && matchesBirthday(event)));
  return expandAndResolveEventRows(d, candidates, expandFrom, sqlTo, {
    lightweight: true,
    expansion: { maxIterations: MAX_EXPANSION_ITERATIONS },
  })
    .filter(overlaps)
    .filter((event) => isAssignedTo(event, assignedTo, birthdayPeople))
    .filter(matchesBirthday)
    .sort((a, b) => (instantMs(isAllDay(a) ? String(a.start_datetime).slice(0, 10) : a.start_datetime) ?? 0)
      - (instantMs(isAllDay(b) ? String(b.start_datetime).slice(0, 10) : b.start_datetime) ?? 0))
    .slice(0, limit);
}
