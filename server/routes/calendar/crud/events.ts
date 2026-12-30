/**
 * Module: Calendar - event CRUD (events)
 * Purpose: GET /:id, POST / and PUT /:id of one local event.
 *          registerEventRoutes is called by index.ts on the one router.
 */

import { validateRequest } from '../../../api/validate-request.ts';
import * as db from '../../../db.js';
import { withTx } from '../../../db/tx.ts';
import {
  str,
  color,
  datetime,
  rrule,
  textShape,
  collectErrors,
  MAX_TITLE,
  MAX_TEXT,
} from '../../../api/formats.ts';
import { hasAnyOccurrence, endsBeforeStart } from '../../../services/recurrence.js';
import { comparableEventTime, eventEndsBeforeStart } from '../../../services/event-interval.ts';
import { ruleForSeenDays, seriesDayStep } from '../../../services/series-day-step.ts';
import { startOrRuleChanged } from '../../../services/outbound-dtstart.js';
import { resolveProjectedEventRows } from '../../../services/calendar-event-reader.js';
import {
  hasExplicitZone,
  householdTimeZone,
  shiftDateKey,
  storedDayDiffersFromSeriesDay,
  storedToWall,
  utcToWall,
} from '../../../utils/timezone.js';
import {
  StorageError,
  cleanupStagedUpload,
  stageDocumentUpload,
} from '../../../services/document-storage.js';
import { markEventOutbound, deletionTakesSeries, flushOutbound, waitsForUpload } from '../../../services/calendar-outbound.js';
import { icloudRemovalRefusal, uploadsLocalEvents } from '../../../services/apple-calendar.js';
import { afterAppleEdit } from '../../../services/icloud-removal.js';
import { SOURCE_CALENDAR_COLUMNS, SOURCE_CALENDAR_JOIN } from '../../../services/calendar-events.js';
import { newNonMembers, nonMemberMessage } from '../../../services/household-members.js';
import { documentViewer } from '../../../services/document-links.js';
import {
  sendNotOwner,
  normalizeVisibility,
  readerBinds,
  readerVisibleWhere,
  rowReader,
} from '../../../authorize/index.ts';
import { recordLocalColorChoice } from '../../../services/legacy-color-snapshot.js';
import {
  localCalendarColorSql,
  localCalendarIdSql,
  resolveLocalCalendarId,
  validateCalendarId,
} from '../../../services/local-calendars.js';
import {
  CalendarOccurrenceError,
  isEligibleLocalSeries,
  rekeySeriesAfterUpdate,
  updateSeriesWithOverrides,
} from '../../../services/calendar-occurrence-overrides.js';
import { isAdminRequest } from '../../../middleware/require-admin.js';
import { gateRefusalNow } from '../../../middleware/gate-now.js';
import {
  ASSIGNED_USERS_SQL,
  getUserId,
  eventIcon,
  parseAttachment,
  refuseUploadWithoutDocumentsWrite,
  ATTACHMENT_CHANGE_REFUSAL,
  caldavTarget,
  caldavTargetOffered,
  googleTargetOffered,
  outlookTargetOffered,
  parseAssignedTo,
  setEventAssignments,
  serializeEvent,
  sendStorageError,
} from '../helpers.js';
import {
  log,
  pathId,
  sendEventGone,
  selectedCalendarGone,
  attachmentRights,
  runWithAttachmentClonePlan,
  cleanupCalendarUploads,
  validateOccurrenceAssignments,
  storedEventAssignees,
  NonMemberAssignmentError,
  assertNoNewNonMembers,
  sendNonMemberAssignment,
  RefusedAfterUploadError,
  sendRefusalAfterUpload,
  loadVisibleEvent,
  mayEditEventNow,
  attachmentLockedNow,
  sendCalendarOccurrenceError,
  linkedOccurrenceRefusal,
} from './core.ts';

function sendValidationErrors(res: any, checks: any) {
  return res.status(400).json({
    error: collectErrors(checks).join(' '),
    code: 400,
    ...(selectedCalendarGone(checks) ? { reason: 'calendar_selected_calendar_not_found' } : {}),
  });
}

// Eine Serie ohne ein einziges Vorkommen (#960) erreicht das Formular mit einer
// Regel wie "am Monatsletzten, bis zum 20." ab dem 15.
function sendSeriesWithoutOccurrence(res: any) {
  return res.status(400).json({
    error: 'recurrence_rule: the rule has no occurrence on or after the start date.',
    code: 400,
    reason: 'calendar_series_no_occurrence',
  });
}

/**
 * Der Ort, der nach einer Bearbeitung gilt (#2202).
 *
 * Ein ueber die Apple-Ortssuche gewaehlter Ort steht mehrzeilig in der Zeile
 * ("Name\nStrasse\nOrt"). Ein einzeiliges Eingabefeld - das Formular nimmt
 * <input type="text"> - entfernt beim Setzen des Werts jeden Zeilenumbruch,
 * und das Formular schickt `location` bei jedem Speichern mit. Eine reine
 * Zuweisung kam so als geaenderter Ort an, wurde als PUT zum Anbieter
 * vorgemerkt, und iOS verlor die Verknuepfung zum Ort.
 *
 * Unterscheidet sich der geschickte Wert vom gespeicherten nur um
 * Zeilenumbrueche und Raender, hat niemand den Ort angefasst: es gilt der
 * gespeicherte. Die Regel haengt bewusst nicht am Eingabefeld, sondern an dem,
 * was ankommt - jeder Client mit einzeiligem Feld macht dasselbe.
 */
function locationAfterEdit(sent: any, stored: any) {
  if (typeof sent !== 'string' || typeof stored !== 'string') return sent;
  const flat = (value: string) => value.replace(/[\r\n]/g, '').trim();
  return flat(sent) === flat(stored) ? stored : sent;
}

// --------------------------------------------------------
const SERIES_ENDS_BEFORE_START = 'recurrence_rule: the series ends before the start date.';
const END_BEFORE_START = 'end_datetime: the end cannot be before the start.';

function sendEndBeforeStart(res: any) {
  return res.status(400).json({ error: END_BEFORE_START, code: 400, reason: 'calendar_end_before_start' });
}

/**
 * Die beiden Absagen der Seriengrenzen im PUT (#960, #1607), aus einer Stelle,
 * damit die Absage nach dem Upload (#2940) dieselbe ist wie die davor.
 */
const SERIES_DAYS_WOULD_MOVE = 'start_datetime: this series is stored in UTC, and its recurrence rule cannot be kept on the days you see with a new time.';

function sendSeriesRefusal(res: any, refusal: string) {
  if (refusal === 'no_occurrence') return sendSeriesWithoutOccurrence(res);
  return res.status(400).json({ error: SERIES_ENDS_BEFORE_START, code: 400, reason: 'calendar_series_ends_before_start' });
}

export function registerEventRoutes(router: any) {
  registerEventReadRoute(router);
  registerEventCreateRoute(router);
  registerEventUpdateRoute(router);
}

function registerEventReadRoute(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/calendar/:id
  // Einzelnen Termin abrufen.
  // Response: { data: Event }
  // --------------------------------------------------------
  router.get('/:id', validateRequest(), (req: any, res: any) => {
    const id    = pathId(req);
    // A paired display reads under the wall rule (rowReader), people under the row rule.
    const reader = rowReader(req);
    const event = db.get().prepare(`
    SELECT e.*,
           u_assigned.display_name AS assigned_name,
           u_assigned.avatar_color AS assigned_color,
           u_created.display_name  AS creator_name,
           -- Derselbe Name und dieselbe geerbte Farbe wie im Lesepfad, damit
           -- jede Antwort dieses Moduls dasselbe Event-Objekt liefert:
           -- CalDAV/Google ueber calendar_ref_id, ICS-Abos ueber
           -- subscription_id (#891). Der Name fehlte hier ganz (#1064): die
           -- Zusage dieser Zeilen galt nur der Farbe, und ein frisch
           -- angelegter oder geaenderter Termin kam ohne ihn zurueck.
           COALESCE(ec.name, isub.name)   AS cal_name,
           COALESCE(ec.color, isub.color) AS cal_color,
           isub.shared AS subscription_shared,
           lc.id AS local_calendar_id,
           lc.name  AS local_calendar_name,
           ${localCalendarColorSql()} AS local_calendar_color,
           ${SOURCE_CALENDAR_COLUMNS},
           COALESCE(bd.name, nd.name) AS birthday_name,
           CASE WHEN bd.year_unknown = 1 THEN NULL ELSE bd.birth_date END AS birthday_date,
           nd.name_day   AS name_day,
           CASE WHEN nd.id IS NOT NULL THEN 'name_day'
                WHEN bd.id IS NOT NULL THEN bd.kind END AS birthday_event_kind,
           ${ASSIGNED_USERS_SQL},
           (SELECT hws.id FROM housekeeping_work_sessions hws WHERE hws.calendar_event_id = e.id LIMIT 1) AS housekeeping_visit_id
    FROM calendar_events e
    LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
    LEFT JOIN users u_created  ON u_created.id  = e.created_by
    LEFT JOIN external_calendars ec ON ec.id = e.calendar_ref_id
    LEFT JOIN local_calendars lc ON lc.id = ${localCalendarIdSql()}
    ${SOURCE_CALENDAR_JOIN}
    LEFT JOIN ics_subscriptions isub ON isub.id = e.subscription_id
    LEFT JOIN birthdays bd ON bd.calendar_event_id = e.id
    LEFT JOIN birthdays nd ON nd.name_day_calendar_event_id = e.id
    WHERE e.id = ?
      AND ${readerVisibleWhere(reader, 'ics_subscriptions', 'e', '?')}
      AND ${readerVisibleWhere(reader, 'events', 'e', '?')}
  `).get(id, ...readerBinds(reader, 'ics_subscriptions'), ...readerBinds(reader, 'events'));

    if (!event) return sendEventGone(res);
    const database = db.get();
    const resolved = resolveProjectedEventRows(database, [event])[0];
    res.json({ data: {
      ...serializeEvent(resolved, {
        viewer: documentViewer(req),
        database,
        actorId: getUserId(req),
        isAdmin: isAdminRequest(req),
      } as any),
      ...foreignOccurrenceFields(req, event),
    } });
  });
}

/**
 * A changed occurrence of a series in a synced calendar cannot be deleted on
 * its own (queueEventDeletion refuses it). The app asks here before it offers
 * the series instead, and gets the series only if this person may delete it.
 */
function foreignOccurrenceFields(req: any, event: any) {
  const shared = getUserId(req) ? deletionTakesSeries(db.get(), event) : null;
  if (!shared) return {};
  const series = shared.seriesId === null ? null : loadVisibleEvent(shared.seriesId, req);
  return {
    foreign_series_occurrence: true,
    foreign_series_id: series && mayEditEventNow(req, series) ? shared.seriesId : null,
  };
}

function registerEventCreateRoute(router: any) {
  // POST /api/v1/calendar
  // Neuen Termin anlegen.
  // Body: { title, description?, start_datetime, end_datetime?,
  //         all_day?, location?, color?, icon?, assigned_to?,
  //         recurrence_rule?, countdown? }
  // Response: { data: Event }
  // --------------------------------------------------------
  router.post('/', refuseUploadWithoutDocumentsWrite, validateRequest(), async (req: any, res: any) => {
    let stagedUpload: any;
    const database = db.get();
    try {
      const userId = getUserId(req);
      if (!userId) {
        log.warn('Rejecting calendar create without resolved authenticated user id', {
          authMethod: req.authMethod || null,
          authUserId: req.authUserId || null,
          reqUserId: req.user?.id || null,
          sessionUserId: req.session?.userId || null,
        });
        return res.status(401).json({ error: 'Not authenticated.', code: 401 });
      }
      // Hochladen braucht das Dokumente-Schreibrecht (DECISIONS.md Eintrag 10):
      // `refuseUploadWithoutDocumentsWrite` steht vor der Pruefung der Anfrage.

      const vTitle = str(req.body.title, 'title', { max: MAX_TITLE });
      const vDesc  = str(req.body.description, 'description', { max: MAX_TEXT, required: false });
      // Ein Wert mit `Z` oder Offset wird in die Haushaltszone umgerechnet statt
      // abgeschnitten (#1364); ganztaegig zaehlt nur sein Datum.
      const zoneOpts = { to: 'wall' as const, zone: householdTimeZone(db.get()), allDay: !!req.body.all_day };
      const vStart = datetime(req.body.start_datetime, 'start_datetime', true, zoneOpts);
      const vEnd   = datetime(req.body.end_datetime, 'end_datetime', false, zoneOpts);
      // Kein Fallback auf eine Palettenfarbe: fehlt die Angabe, bekommt der Termin
      // KEINE eigene Farbe (NULL) und leiht sich die der zugewiesenen Person
      // (#891). `color()` liefert fuer undefined/null/'' bereits value: null.
      const vColor = color(req.body.color, 'color');
      const vIcon  = eventIcon(req.body.icon);
      const vLoc   = str(req.body.location, 'location', { max: MAX_TITLE, required: false });
      const vRrule = rrule(req.body.recurrence_rule, 'recurrence_rule');
      // Erst die Form, dann der Inhalt: ein Paar aus der eingeschalteten Auswahl (#1860).
      const vCaldavForm = caldavTarget(req.body);
      const vCaldav: any = vCaldavForm.error ? vCaldavForm : caldavTargetOffered(db.get(), vCaldavForm.value as any);
      const vGoogle = googleTargetOffered(db.get(), req.body);
      const vOutlook: any = outlookTargetOffered(db.get(), req.body);
      const vLocalCalendar = validateCalendarId(db.get(), req.body.local_calendar_id);
      // Eine Person ohne Konto lief bis in den Fremdschluessel von
      // `event_assignments` (500); dieselbe Pruefung wie an den Vorkommen (#2810).
      const vAssigned = validateOccurrenceAssignments(db.get(), req.body.assigned_to);
      // Ein Anhang, den die Route nicht nehmen kann, ist eine 400 vor jedem
      // Schreiben (#2810); bis dahin warf parseAttachment, und es wurde 500.
      const vAttachment = parseAttachment(req.body.attachment_data, req.body.attachment_name);
      // Die Form (Text, bei Beschreibung und Ort auch null) prueft das Schema
      // davor (CalendarEventCreateInput, #2810); `str()` prueft den Inhalt.
      const checks = [vTitle, vDesc, vStart, vEnd, vColor, vLoc, vRrule, vCaldav, vGoogle, vOutlook, vLocalCalendar, vAssigned, vAttachment];
      if (collectErrors(checks).length) return sendValidationErrors(res, checks);
      if (req.body.local_calendar_id !== undefined
          && ((req.body.external_source && req.body.external_source !== 'local')
            || vCaldav.value.accountId || vGoogle.value)) {
        return res.status(400).json({ error: 'Local calendars can only hold local events.', code: 400 });
      }
      if (!vIcon) return res.status(400).json({ error: 'icon: invalid calendar event icon.', code: 400 });
      // Teilnehmen lassen nur Haushaltsmitglieder (#1207).
      const strangers = newNonMembers(database, parseAssignedTo(req.body.assigned_to));
      if (strangers.length) return res.status(400).json({ error: nonMemberMessage(strangers), code: 400 });

      if (eventEndsBeforeStart(vStart.value, vEnd.value, zoneOpts.allDay, zoneOpts.zone)) {
        return sendEndBeforeStart(res);
      }
      // EINE SERIE OHNE EIN EINZIGES VORKOMMEN WIRD NICHT GESPEICHERT (#960).
      // `FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120` ab dem 15. Januar nimmt der
      // Validator an, und trotzdem liegt der erste Monatsletzte hinter dem UNTIL:
      // ein Termin, den niemand je zu sehen bekaeme, weder hier noch im Feed.
      //
      // DAS GESPEICHERTE DATUM BLEIBT DAGEGEN, WAS EINGEGEBEN WURDE. Der Server
      // zieht es NICHT auf das erste Vorkommen - er hat es einmal getan, und jede
      // Stelle, die `start_datetime` weiterverarbeitet, ohne davon zu wissen, hat
      // dabei etwas verschoben: die Erinnerung rechnete auf dem alten Tag, ein
      // Titel-Edit bewegte eine eingelesene Serie. Welcher Tag der erste ist,
      // beantwortet die Expansion (`expandRecurringEvents`); nach aussen bleibt
      // das DTSTART damit uneindeutig, das ist bekannt und ein eigener Vorgang.
      if (!hasAnyOccurrence(vStart.value, vRrule.value!)) {
        return sendSeriesWithoutOccurrence(res);
      }
      // EIN ENDE VOR DEM START IST EIN WIDERSPRUCH, KEINE SERIE (#1607). Der
      // Validator sieht nur die Form der Regel; gespeichert stand der Termin
      // danach als "taeglich, bis 30.09." an einem 2. Oktober.
      if (endsBeforeStart(vStart.value!, vRrule.value!)) {
        return res.status(400).json({ error: SERIES_ENDS_BEFORE_START, code: 400, reason: 'calendar_series_ends_before_start' });
      }

      const { all_day = 0 } = req.body;
      const userIds  = parseAssignedTo(req.body.assigned_to);
      const firstUid = userIds[0] ?? null;

      // Ein Befund ist oben schon eine 400 geworden.
      const attachment: any = vAttachment.value;
      if (attachment.buffer) {
        stagedUpload = await stageDocumentUpload(database, {
          buffer: attachment.buffer,
          mime: attachment.mime,
          category: 'other',
          originalName: req.body.attachment_name || 'Attachment',
        });
      }

      // Was an der Datenbank haengt, gilt nach dem Upload wieder (#2956): der
      // Kalender, das angebotene CalDAV-Ziel und die Personen koennen sich in
      // der Zwischenzeit geaendert haben. Dieselbe Absage wie ohne Upload.
      const checksNow = [
        validateCalendarId(db.get(), vLocalCalendar.value),
        ...(vCaldavForm.error ? [] : [caldavTargetOffered(db.get(), vCaldavForm.value as any)]),
        validateOccurrenceAssignments(db.get(), req.body.assigned_to),
      ];
      const checkErrorsNow = collectErrors(checksNow).length > 0;
      const strangersNow = checkErrorsNow ? [] : newNonMembers(database, parseAssignedTo(req.body.assigned_to));
      if (checkErrorsNow || strangersNow.length) {
        if (stagedUpload) await cleanupStagedUpload(database, stagedUpload);
        if (strangersNow.length) return res.status(400).json({ error: nonMemberMessage(strangersNow), code: 400 });
        return sendValidationErrors(res, checksNow);
      }
      // Das Modul-Gate gilt am Schreiben (#2947): dieselbe Absage wie am Eingang.
      const gateNow = gateRefusalNow(database, req);
      if (gateNow) {
        if (stagedUpload) await cleanupStagedUpload(database, stagedUpload);
        return gateNow(res);
      }
      const rights = attachmentRights(req);
      const eventId = withTx(db.get(), () => {
        const documentId = rights.createAttachmentDocument(
          db.get(),
          attachment,
          stagedUpload,
          req.body,
          userId
        );
        const result = db.get().prepare(`
        INSERT INTO calendar_events
          (title, description, start_datetime, end_datetime, all_day,
           location, color, icon, assigned_to, created_by, recurrence_rule,
           attachment_name, attachment_mime, attachment_size, attachment_data, attachment_document_id,
           target_caldav_account_id, target_caldav_calendar_url, target_google_calendar_id,
           target_outlook_account_id, target_outlook_calendar_id, visibility,
           countdown, is_marker, local_calendar_id, series_authored)
        -- series_authored = 1: Start und Regel stammen aus Yuvomi und bleiben
        -- es, auch wenn der Upload die Zeile zum Spiegel macht (#1935).
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
          vTitle.value, vDesc.value,
          vStart.value, vEnd.value,
          all_day ? 1 : 0, vLoc.value,
          vColor.value, vIcon, firstUid,
          userId, vRrule.value,
          req.body.attachment_name || null,
          attachment.mime,
          attachment.size,
          null,
          documentId,
          vCaldav.value.accountId,
          vCaldav.value.calendarUrl,
          vGoogle.value,
          vOutlook.value.accountId,
          vOutlook.value.calendarId,
          normalizeVisibility(req.body.visibility),
          req.body.countdown ? 1 : 0,
          req.body.is_marker ? 1 : 0,
          vLocalCalendar.value
        );
        setEventAssignments(db.get(), result.lastInsertRowid, userIds, {
          mayWidenAttachment: rights.mayWidenAttachment,
          previous: null, // neuer Termin: das Dokument bekommt seine Rechte hier
        });
        return result.lastInsertRowid;
      });

      const event = db.get().prepare(`
      SELECT e.*,
             u_assigned.display_name AS assigned_name,
             u_assigned.avatar_color AS assigned_color,
             u_created.display_name  AS creator_name,
             -- Derselbe Name und dieselbe geerbte Farbe wie im Lesepfad, damit
             -- jede Antwort dieses Moduls dasselbe Event-Objekt liefert:
             -- CalDAV/Google ueber calendar_ref_id, ICS-Abos ueber
             -- subscription_id (#891). Der Name fehlte hier ganz (#1064): die
             -- Zusage dieser Zeilen galt nur der Farbe, und ein frisch
             -- angelegter oder geaenderter Termin kam ohne ihn zurueck.
             COALESCE(ec.name, isub.name)   AS cal_name,
             COALESCE(ec.color, isub.color) AS cal_color,
             isub.shared AS subscription_shared,
             lc.id AS local_calendar_id,
             lc.name  AS local_calendar_name,
             ${localCalendarColorSql()} AS local_calendar_color,
             ${SOURCE_CALENDAR_COLUMNS},
             ${ASSIGNED_USERS_SQL}
      FROM calendar_events e
      LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
      LEFT JOIN users u_created  ON u_created.id  = e.created_by
      LEFT JOIN external_calendars ec ON ec.id = e.calendar_ref_id
      LEFT JOIN local_calendars lc ON lc.id = ${localCalendarIdSql()}
      ${SOURCE_CALENDAR_JOIN}
      LEFT JOIN ics_subscriptions isub ON isub.id = e.subscription_id
      WHERE e.id = ?
    `).get(eventId);

      res.status(201).json({ data: serializeEvent(event, {
        viewer: documentViewer(req),
        database: db.get(),
        actorId: getUserId(req),
        isAdmin: isAdminRequest(req),
        master: event,
      } as any) });

      // Ein neuer Termin mit Sync-Ziel geht sofort hinauf (#2565), nicht erst mit
      // dem nächsten Lauf - wie eine Änderung: antworten, danach best effort.
      // Scheitert der Versuch, wartet der Termin weiter auf den Lauf. Die
      // iCloud-Einzelkonto-Verbindung lädt jeden lokalen Termin hoch, daher die
      // zweite Bedingung.
      if (waitsForUpload(event) || uploadsLocalEvents(db.get())) {
        flushOutbound()
          .catch((e) => log.warn('Neuer Termin angelegt, Sofortversuch fehlgeschlagen:', e.message));
      }
    } catch (err) {
      if (err instanceof StorageError && !stagedUpload) {
        log.error('POST / storage error:', err);
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      // Das Dokumente-Recht ging waehrend des Uploads verloren (#2947).
      if (err instanceof RefusedAfterUploadError) {
        return sendRefusalAfterUpload(database, res, (err as any).respond, [stagedUpload].filter(Boolean));
      }
      // Ein unerwarteter Fehler geht an den zentralen Handler (#2810) - aber
      // erst, wenn der bereitgestellte Anhang wieder weg ist.
      if (stagedUpload) {
        try {
          await cleanupStagedUpload(database, stagedUpload);
        } catch (cleanupError) {
          log.error('POST / cleanup error after database failure:', cleanupError);
          return sendStorageError(
            res,
            cleanupError,
            'Calendar attachment storage cleanup failed.'
          );
        }
      }
      // A storage refusal after the upload (#2946: the settings changed meanwhile).
      if (err instanceof StorageError) {
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      throw err;
    }
  });
}

/**
 * Die Eingabe eines PUT /:id, einmal je Anfrage gelesen. Alles, was an der
 * Zeile haengt, prueft `evaluateEventUpdate()` - vor dem Upload gegen den
 * geladenen Termin, danach gegen die Zeile, die das Schreiben vorfindet.
 */
type EventUpdateInput = {
  req: any;
  database: any;
  id: number;
  rights: any;
  title: any;
  description: any;
  all_day: any;
  colorVal: any;
  recurrence_rule: any;
  replacementRequested: boolean;
  removalRequested: boolean;
  vAttachment: any;
};

function eventUpdateInput(req: any, database: any): EventUpdateInput {
  // Das Dokumente-Schreibrecht fragt `refuseUploadWithoutDocumentsWrite` vor
  // der Suche: die Absage verraet nicht, ob es den Termin gibt.
  const id    = pathId(req);
  const rights = attachmentRights(req);
  const {
    title, description,
    all_day, color: colorVal, recurrence_rule,
  } = req.body;
  const attachmentDataProvided = Object.hasOwn(req.body, 'attachment_data');
  const replacementRequested = typeof req.body.attachment_data === 'string'
    && req.body.attachment_data.trim() !== '';
  const removalRequested = req.body.remove_attachment === true
    || (attachmentDataProvided && req.body.attachment_data === null);
  const vAttachment = parseAttachment(req.body.attachment_data, req.body.attachment_name);
  return {
    req, database, id, rights, title, description, all_day, colorVal, recurrence_rule,
    replacementRequested, removalRequested, vAttachment,
  };
}

// EINE PRUEFUNG, ZWEI STAENDE (#2940). Jede Pruefung und jeder Wert, der an
// der Zeile haengt, steht in `evaluateEventUpdate(input, row)`: einmal gegen den
// geladenen Termin fuer die schnelle Absage vor dem Upload, einmal im synchronen
// Teil des Schreibens gegen die Zeile, die es vorfindet - waehrend des Uploads
// (await) kann eine zweite Anfrage sie geaendert oder geloescht haben. Eine
// Absage ist eine Antwortfunktion: davor wird sie gesendet, danach als
// `RefusedAfterUploadError` geworfen, der catch raeumt den Upload weg und
// sendet dieselbe Antwort.
const refuse = (respond: (r: any) => any) => ({ refuse: respond });

/** Zeile weg, Modul-Gate, Bearbeitungsrecht, verknuepftes Vorkommen. */
function eventEditRefusal(database: any, req: any, row: any) {
  if (!row) return refuse((r) => sendEventGone(r));
  // Modul-Gate und Bearbeitungsrecht, wie sie JETZT stehen (#2947): beim
  // zweiten Lauf nach dem Upload sonst noch der Stand vom Eingang.
  const gate = gateRefusalNow(database, req);
  if (gate) return refuse(gate);
  if (!mayEditEventNow(req, row)) {
    return refuse((r) => sendNotOwner(r));
  }
  // Ein verknuepftes Vorkommen hat seinen eigenen Weg; die Absage (404, 403
  // oder 400) liest die Serie hier, nicht erst beim Senden: nach dem Upload
  // liegt davor noch das Aufraeumen (await, #2956).
  if (row.recurrence_parent_id != null) {
    const answer = linkedOccurrenceRefusal(row, req);
    return refuse((r) => sendCalendarOccurrenceError(r, answer));
  }
  return null;
}

/**
 * Die Feldpruefungen gegen die Zeile. Liefert die geprueften Werte oder eine
 * Absage (lokaler Kalender an einem nicht lokalen Termin, Sammelfehler,
 * ungueltiges Icon).
 */
function eventUpdateFields(req: any, row: any, vAttachment: any) {
  const checks: any[] = [];
  // GESPEICHERT WIRD DER GEPRUEFTE WERT, NICHT DER ROHE (#1364). Bis hierher
  // pruefte PUT mit `datetime()` und schrieb dann `req.body.start_datetime`:
  // dieselbe Eingabe landete per POST gekuerzt und per PUT roh in der Zeile,
  // und eine Serie mit rohem `Z`-Start wiederholte ihren UTC-Suffix und
  // rutschte ueber die Zeitumstellung um eine Stunde. Ganztaegig ist, was der
  // Body sagt, sonst was schon gespeichert ist.
  //
  // DER START IST PFLICHT, AUCH HIER. Mitgeschickt als '' oder `null` ist er
  // ein 400 mit derselben Meldung wie bei POST: '' landete bis v2.68.0 roh in
  // der Zeile, und mit dem geprueften Wert haette es den Start still stehen
  // lassen - eine Anfrage, die leeren will, bekaeme 200, und nichts geschaehe.
  // Das Ende ist optional und darf geleert werden (ein Termin ohne Ende ist
  // gueltig, das Formular schickt dann `null`).
  const zoneOpts = {
    to: 'wall' as const,
    zone: householdTimeZone(db.get()),
    allDay: req.body.all_day !== undefined ? !!req.body.all_day : !!row.all_day,
  };
  const vStart = req.body.start_datetime !== undefined
    ? datetime(req.body.start_datetime, 'start_datetime', true, zoneOpts) : null;
  const vEnd = req.body.end_datetime !== undefined
    ? datetime(req.body.end_datetime, 'end_datetime', false, zoneOpts) : null;
  // Ein mitgeschickter Titel muss Text sein und darf nicht leer sein: eine Zahl
  // lief in `.trim()` auf einen 500, '' wurde gespeichert, und `null` blieb
  // still ohne Wirkung. Fehlt er, bleibt der alte (Kuerzen einer Serie).
  // Die Form von Beschreibung und Ort prueft das Schema davor (#2810); die
  // des Titels bleibt, weil das Update unten `title.trim()` auf dem Rohwert
  // ruft (Senke, nicht Route).
  checks.push(textShape(req.body.title, 'title'));
  if (req.body.title          !== undefined) checks.push(str(req.body.title, 'title', { max: MAX_TITLE, required: typeof req.body.title === 'string' }));
  if (req.body.description    !== undefined) checks.push(str(req.body.description, 'description', { max: MAX_TEXT, required: false }));
  if (vStart) checks.push(vStart);
  if (vEnd)   checks.push(vEnd);
  if (req.body.color          !== undefined) checks.push(color(req.body.color, 'color'));
  if (req.body.location       !== undefined) checks.push(str(req.body.location, 'location', { max: MAX_TITLE, required: false }));
  // Der unveränderte Bestandswert kommt ohne Prüfung durch: Die Regel steht
  // bereits so in der Datenbank, und der Validator kennt nur das Vokabular der
  // eigenen Oberfläche (FREQ/INTERVAL/BYDAY/UNTIL/COUNT, ohne „RRULE:"-Präfix).
  // Eine aus CalDAV eingelesene Serie trägt regelmäßig mehr als das - Präfix,
  // WKST, BYMONTHDAY. Ohne diese Ausnahme scheiterte jede Änderung an einem
  // anderen Feld (Zuweisung, Titel) an der Wiederholung, die der Nutzer gar
  // nicht angefasst hat (#756). Geändert wird weiterhin nur, was der Validator
  // zulässt.
  if (req.body.recurrence_rule !== undefined
      && req.body.recurrence_rule !== row.recurrence_rule) {
    checks.push(rrule(req.body.recurrence_rule, 'recurrence_rule'));
  }
  // CalDAV-Ziel nur prüfen, wenn der Client es mitschickt; sonst bestehenden Wert behalten.
  const caldavProvided = req.body.target_caldav_account_id !== undefined
    || req.body.target_caldav_calendar_url !== undefined;
  const vCaldav: any = caldavProvided ? caldavTarget(req.body) : null;
  if (vCaldav) checks.push(vCaldav);
  // Ein NEUES Ziel muss angeboten sein; das unveränderte kommt durch (#1860).
  if (vCaldav && !vCaldav.error) checks.push(caldavTargetOffered(db.get(), vCaldav.value, row));
  // Google-Ziel nur prüfen, wenn der Client es mitschickt; sonst bestehenden Wert behalten.
  const googleProvided = req.body.target_google_calendar_id !== undefined;
  const vGoogle = googleProvided ? googleTargetOffered(db.get(), req.body, row) : null;
  if (vGoogle) checks.push(vGoogle);
  // Outlook-Ziel nur prüfen, wenn der Client es mitschickt; sonst bestehenden Wert behalten.
  const outlookProvided = req.body.target_outlook_account_id !== undefined
    || req.body.target_outlook_calendar_id !== undefined;
  const vOutlook: any = outlookProvided ? outlookTargetOffered(db.get(), req.body, row) : null;
  if (vOutlook) checks.push(vOutlook);
  const localCalendarProvided = req.body.local_calendar_id !== undefined;
  if (localCalendarProvided && resolveLocalCalendarId(db.get(), row.id) === null) {
    return refuse((r) => r.status(400).json({ error: 'Local calendars can only hold local events.', code: 400 }));
  }
  const vLocalCalendar = localCalendarProvided
    ? validateCalendarId(db.get(), req.body.local_calendar_id, { required: true })
    : null;
  if (vLocalCalendar) checks.push(vLocalCalendar);
  // Eine Person ohne Konto und ein unlesbarer Anhang endeten als 500 (#2810).
  if (req.body.assigned_to !== undefined) checks.push(validateOccurrenceAssignments(db.get(), req.body.assigned_to));
  checks.push(vAttachment);
  if (collectErrors(checks).length) return refuse((r) => sendValidationErrors(r, checks));
  const vIcon = req.body.icon !== undefined ? eventIcon(req.body.icon) : row.icon;
  if (!vIcon) return refuse((r) => r.status(400).json({ error: 'icon: invalid calendar event icon.', code: 400 }));
  // `undefined` = nicht mitgeschickt. Ein Start ist danach nie leer (siehe
  // oben), ein Ende mit '' oder `null` kommt als null an und leert es.
  const start_datetime = vStart ? vStart.value : undefined;
  const end_datetime   = vEnd ? vEnd.value : undefined;
  return {
    zoneOpts, vIcon, start_datetime, end_datetime,
    vCaldav, vGoogle, vOutlook, vLocalCalendar,
    caldavProvided, googleProvided, outlookProvided, localCalendarProvided,
  };
}

// AUCH BEIM BEARBEITEN DARF KEINE LEERE SERIE ENTSTEHEN (#960) - aber nur
// dann abweisen, wenn DIESE Anfrage sie leer macht.
//
// NICHT DIE ANWESENHEIT DER FELDER PRUEFEN, SONDERN IHRE WERTE. Beide
// Formulare schicken bei jedem Speichern das ganze Objekt mit
// (`public/pages/calendar.js`, `public/pages/tasks.js`); "hat der Aufrufer
// das Feld geschickt?" ist deshalb immer wahr und taugt nicht als Frage.
// Wer nur den Titel aendert, wuerde sonst an einer eingelesenen Serie
// scheitern, die schon vorher kein Vorkommen hatte - ein Datensatz, den
// niemand mehr bearbeiten koennte.
//
// Ein leerer Start kommt hier nicht mehr an, er ist oben schon ein 400
// (#1364); fehlt das Feld, gilt der gespeicherte. Der Tagesvergleich
// reicht, weil `hasAnyOccurrence` ohnehin nur den Tag liest.
// DIESELBE FORMEL WIE DAS UPDATE UNTEN, sonst prueft der Guard einen
// Zustand, den es nie geben wird. `recurrence_rule` steht NICHT unter
// COALESCE: `null` loescht die Regel, statt sie stehen zu lassen. Wer die
// Wiederholung abschaltet und dabei das Startdatum aendert, wurde sonst
// gegen die ALTE Regel geprueft und mit 400 abgewiesen - fuer eine Serie,
// die es nach dem Speichern gar nicht mehr gibt.
// SERIENGRENZEN gegen eine Zeile (#2940): vor dem Upload gegen den geladenen
// Termin, in applyEventUpdate noch einmal gegen die Zeile, die das Schreiben
// vorfindet - waehrend des Uploads kann eine zweite Anfrage Regel oder
// Start geaendert haben.
function seriesBoundsCheck(row: any, recurrence_rule: any, start_datetime: any, zone: any) {
  const regelDanach = recurrence_rule !== undefined
    ? (recurrence_rule || null)
    : row.recurrence_rule;
  const startDanach = start_datetime !== undefined && start_datetime !== null
    ? start_datetime
    : row.start_datetime;
  const serieBeruehrt = regelDanach !== row.recurrence_rule
    || String(startDanach ?? '').slice(0, 10) !== String(row.start_datetime ?? '').slice(0, 10);
  // DER GUARD MUSS DENSELBEN KALENDERTAG MEINEN WIE DIE EXPANSION. Ein
  // eingelesener Termin kann eine eigene Zone tragen: 31. Januar 20:00 in New
  // York steht als 1. Februar 01:00 UTC in der Zeile. Fuer "am letzten Tag des
  // Monats" zaehlt der Ortstag, also der 31. - ohne den Hinweis sah der Guard
  // den Ersten, hielt die Serie fuer leer und wies eine gueltige Bearbeitung
  // mit 400 ab. `expandRecurringEvents` nimmt die Pruefung im selben Fall
  // zurueck (`zonenUnsicher`); nur `tzid` kann diesen Zustand erzeugen, die
  // Route selbst nimmt das Feld nicht entgegen.
  // Zonenlose Ziffern sind Wanduhr des Haushalts, nie der Prozesszone (#1993).
  const wandUhr = row.tzid ? storedToWall(String(startDanach ?? ''), row.tzid, zone) : null;
  const zonenUnsicher = storedDayDiffersFromSeriesDay(String(startDanach ?? ''), row.tzid, zone);
  if (serieBeruehrt
    && !hasAnyOccurrence(startDanach, regelDanach, { utcDiffersFromLocal: zonenUnsicher })) {
    return { regelDanach, startDanach, refusal: 'no_occurrence' };
  }
  // EIN ENDE VOR DEM START (#1607): nur wenn DIESE Anfrage Regel oder
  // Starttag aendert. Eine eingelesene Serie, die schon so in der Zeile
  // steht, bleibt bearbeitbar.
  //
  // "STARTTAG GEAENDERT" WIRD IN EINER DARSTELLUNG VERGLICHEN, anders als
  // `serieBeruehrt` oben. Das Formular schickt die Wanduhrzeit des Haushalts;
  // ein synchronisierter Termin liegt als Instant in der Zeile, und dessen
  // UTC-Tag kann der Nachbartag sein. Am rohen Text verglichen waere ein
  // reiner Titel-Edit dort eine Startaenderung. Fuer die Pruefung darueber
  // ist das unschaedlich (sie wird dadurch nur OEFTER gefragt und nimmt sich
  // im Zweifel selbst zurueck), hier wuerde es eine Bearbeitung abweisen.
  const gespeicherterStart = String(row.start_datetime ?? '');
  const gespeicherterTag = hasExplicitZone(gespeicherterStart)
    ? (utcToWall(gespeicherterStart, zone)?.date ?? gespeicherterStart.slice(0, 10))
    : gespeicherterStart.slice(0, 10);
  const startTag = String(startDanach ?? '').slice(0, 10);
  const regelGeaendert = regelDanach !== row.recurrence_rule;
  const startTagGeaendert = start_datetime !== undefined && start_datetime !== null
    && startTag !== gespeicherterTag;
  // WO DER STARTTAG VON DER LESART ABHAENGT, WIRD NICHT GERATEN - ABER AUCH
  // NICHT WEGGESEHEN. Ein Termin mit eigener Zone hat zwei Kandidaten (der
  // UTC-Tag der Zeile und der Ortstag); ohne aufloesbare Zone liegt der Ortstag
  // hoechstens einen Tag daneben. Abgewiesen wird dort nur ein Ende, das vor
  // JEDEM Kandidaten liegt, und nur bei geaenderter REGEL: die ist in jeder
  // Darstellung dieselbe Zeichenkette.
  const startKandidaten = zonenUnsicher
    ? [startTag, wandUhr?.date ?? shiftDateKey(startTag, -1)]
    : [startTag];
  const endeGefragt = zonenUnsicher ? regelGeaendert : (regelGeaendert || startTagGeaendert);
  if (endeGefragt && startKandidaten.every((tag) => endsBeforeStart(tag, regelDanach))) {
    return { regelDanach, startDanach, refusal: 'ends_before_start' };
  }
  return { regelDanach, startDanach, refusal: null };
}

/** NICHT MITGESCHICKT HEISST: WIE DIE ZEILE (#2940). */
function eventUpdateTargets(row: any, { vCaldav, vGoogle, vOutlook, vLocalCalendar }: any) {
  const caldavAccountId = vCaldav ? vCaldav.value.accountId : row.target_caldav_account_id;
  const googleTargetId = vGoogle ? vGoogle.value : row.target_google_calendar_id;
  return {
    caldavAccountId,
    caldavCalendarUrl: vCaldav ? vCaldav.value.calendarUrl : row.target_caldav_calendar_url,
    googleTargetId,
    outlookAccountId: vOutlook ? vOutlook.value.accountId : row.target_outlook_account_id,
    outlookCalendarId: vOutlook ? vOutlook.value.calendarId : row.target_outlook_calendar_id,
    localCalendarId: (caldavAccountId || googleTargetId) ? null
      : vLocalCalendar ? vLocalCalendar.value : row.local_calendar_id,
  };
}

/** Soll dieses Schreiben den Termin aus iCloud nehmen? Ein schon lokaler ist es bereits. */
const leavesIcloud = (req: any, row: any) => req.body.remove_from_icloud === true && row.external_source === 'apple';

/** `remove_from_icloud` gegen eine Zeile: eine Absage, oder null. */
function icloudRemovalCheck(req: any, database: any, row: any) {
  if (!leavesIcloud(req, row)) return null;
  if (normalizeVisibility(req.body.visibility, row.visibility) === 'all') {
    return refuse((r) => r.status(400).json({
      error: 'remove_from_icloud: an event everyone sees would be uploaded again.', code: 400, reason: 'calendar_icloud_removal_needs_visibility',
    }));
  }
  const refusal = icloudRemovalRefusal(database, row);
  if (!refusal) return null;
  return refuse((r) => r.status(409).json(refusal === 'part-of-series' ? {
    error: 'This occurrence shares its iCloud entry with its series and cannot be removed alone.', code: 409, reason: 'calendar_icloud_part_of_series',
  } : {
    error: 'There is no way to this event in iCloud: no connection is set up, or its entry is not known.', code: 409, reason: 'calendar_icloud_not_connected',
  }));
}

/** Die ganze Pruefung gegen eine Zeile: die Werte fuer das Schreiben oder eine Absage. */
function evaluateEventUpdate(input: EventUpdateInput, row: any): any {
  const { req, database, all_day, replacementRequested, removalRequested } = input;
  let { recurrence_rule } = input;
  const refusal = eventEditRefusal(database, req, row);
  if (refusal) return refusal;
  const fields: any = eventUpdateFields(req, row, input.vAttachment);
  if ('refuse' in fields) return fields;
  const { zoneOpts, vIcon } = fields;
  let { start_datetime, end_datetime } = fields;
  const effectiveStart = start_datetime !== undefined ? start_datetime : row.start_datetime;
  const effectiveEnd = end_datetime !== undefined ? (end_datetime || null) : row.end_datetime;
  // Compared by value, not by what was sent: a client that sends the whole event back must still
  // be able to rename one that was stored with its end before its start.
  const moment = (value: string | null | undefined, allDay: boolean) => comparableEventTime(value, allDay, zoneOpts.zone);
  const rangeChanged = zoneOpts.allDay !== Boolean(row.all_day)
    || moment(effectiveStart, zoneOpts.allDay) !== moment(row.start_datetime, zoneOpts.allDay)
    || moment(effectiveEnd, zoneOpts.allDay) !== moment(row.end_datetime, zoneOpts.allDay);
  if (rangeChanged && eventEndsBeforeStart(effectiveStart, effectiveEnd, zoneOpts.allDay, zoneOpts.zone)) {
    return refuse(sendEndBeforeStart);
  }
  // The new start counts the rule on the household's days. A rule the caller did not change means the
  // days it has now, so it takes the step along; one the caller did change is meant as it was sent.
  const dayStep = start_datetime === undefined ? 0 : seriesDayStep(row, {
    start_datetime, all_day: zoneOpts.allDay, tzid: row.tzid,
  }, zoneOpts.zone);
  if (dayStep !== 0 && (recurrence_rule === undefined || recurrence_rule === row.recurrence_rule)) {
    // Sent back as they are, the times stay as they are stored, whatever the rule.
    if (!rangeChanged) {
      start_datetime = undefined;
      end_datetime = undefined;
    } else {
      recurrence_rule = ruleForSeenDays(row, { all_day: zoneOpts.allDay }, dayStep, zoneOpts.zone);
      if (!recurrence_rule) {
        return refuse((r) => r.status(400).json({ error: SERIES_DAYS_WOULD_MOVE, code: 400, reason: 'calendar_series_days_would_move' }));
      }
    }
  }
  const { regelDanach, startDanach, refusal: seriesRefusal } = seriesBoundsCheck(
    row, recurrence_rule, start_datetime, zoneOpts.zone,
  );
  if (seriesRefusal) return refuse((r) => sendSeriesRefusal(r, seriesRefusal));

  if (replacementRequested && removalRequested) {
    return refuse((r) => r.status(400).json({
      error: 'attachment_data and remove_attachment contradict each other.',
      code: 400,
    }));
  }
  if ((replacementRequested || removalRequested)
      && attachmentLockedNow(req, db.get(), row.attachment_document_id)) {
    return refuse((r) => r.status(403).json({ error: ATTACHMENT_CHANGE_REFUSAL, code: 403, reason: 'ATTACHMENT_CHANGE_REFUSED' }));
  }

  // WER START ODER REGEL IN YUVOMI AENDERT, HAT SIE VERFASST (#1935) - auch
  // an einer eingelesenen Serie. Die Marke entscheidet, ob der ausgehende
  // Weg den Start auf die eigene Regel ausrichtet (services/outbound-dtstart.js).
  // Verglichen wird der BEGINN, nicht der Text: das Formular schickt die
  // Wanduhrzeit des Haushalts, ein eingelesener Termin liegt als Zeitpunkt in
  // der Zeile. Am Text gemessen setzte jede Titelaenderung die Marke, und die
  // eingelesene Serie ginge danach mit einem anderen DTSTART zurueck (#756).
  const seriesAuthoredHere = startOrRuleChanged(row, {
    start_datetime: startDanach,
    all_day: all_day !== undefined ? all_day : row.all_day,
    recurrence_rule: regelDanach,
  }, zoneOpts.zone);

  const removalRefusal = icloudRemovalCheck(req, database, row);
  if (removalRefusal) return removalRefusal;
  // Aus iCloud entfernt, wird die Zeile lokal, und ein Ziel gaelte wieder. Nur
  // eines, das diese Anfrage nennt - kein altes, das an ihr bisher ruhte.
  const targets = eventUpdateTargets(leavesIcloud(req, row) ? {
    local_calendar_id: row.local_calendar_id,
  } : row, fields);
  if (fields.localCalendarProvided && (targets.caldavAccountId || targets.googleTargetId)) {
    return refuse((r) => r.status(400).json({ error: 'Choose either a sync target or a local calendar.', code: 400 }));
  }

  return {
    row, vIcon, start_datetime, end_datetime, recurrence_rule, regelDanach, startDanach, rangeChanged,
    seriesAuthoredHere, targets,
    caldavProvided: fields.caldavProvided,
    googleProvided: fields.googleProvided,
    outlookProvided: fields.outlookProvided,
    localCalendarProvided: fields.localCalendarProvided,
    locationNow: locationAfterEdit(req.body.location, row.location),
  };
}

/**
 * Zuweisung und Farbe: was die Anfrage anfasst. Die Entscheidung gegen eine
 * Zeile (`firstUidOf`, `colorChangedFrom`) faellt erst beim Schreiben.
 */
function eventUpdatePlan(req: any, colorVal: any) {
  // `color` ueberhaupt mitgeschickt? Nur dann wird die Spalte angefasst - der
  // Wert selbst darf dann auch null sein und heisst "keine eigene Farbe" (#891).
  const colorTouched = Object.hasOwn(req.body, 'color');

  const assignedTouched = req.body.assigned_to !== undefined;
  // Nicht mitgeschickt: die Zuweisungen liest applyEventUpdate aus der Zeile,
  // die es vorfindet (#2940).
  const userIds = assignedTouched ? parseAssignedTo(req.body.assigned_to) : undefined;

  // `assigned_to` ist die PRIMAERE Zuweisung, nicht bloss die erste Zeile: das
  // Formular schickt seine Reihenfolge mit, und `userIds[0]` traegt sie. Beim
  // Nachladen oben gibt es diese Reihenfolge aber nicht - die Abfrage hat kein
  // `ORDER BY`, ihre Reihenfolge ist die der `event_assignments`-Zeilen. Ein
  // PUT, das `assigned_to` gar nicht mitschickt (der Serien-Split etwa sendet
  // nur `recurrence_rule`), wuerde die primaere Zuweisung sonst auf gut Glueck
  // neu bestimmen und dabei still auf ein anderes Mitglied umlegen.
  //
  // Seit #891 ist das sichtbar: `resolveEventColor()` nimmt die Farbe der in
  // `assigned_to` genannten Person, ein Termin ohne eigene Farbe wechselt also
  // die Farbe, ohne dass jemand die Zuweisung angefasst hat. Dieselbe Regel wie
  // bei `color`: nicht mitgeschickt heisst nicht angefasst.
  const firstUidOf = (row: any, ids: number[]) => (assignedTouched
    ? (ids[0] ?? null)
    : (ids.includes(row.assigned_to) ? row.assigned_to : (ids[0] ?? null)));

  // Die Farbe führt ihren eigenen Zustand (#899). `user_modified` bedeutet
  // "an diesem Termin wurde etwas bearbeitet" und wird oben bei JEDEM Feld
  // gesetzt; der Inbound der Anbieter las es trotzdem als "die Farbe wird ab
  // jetzt lokal geführt". Eine Titeländerung fror damit die Farbspalte
  // dauerhaft ein - eine Umfärbung auf dem Server kam nie mehr an.
  //
  // Gesetzt wird deshalb nur bei einer ECHTEN Umfärbung: `color` mitgeschickt
  // UND ein anderer Wert als bisher. Ein Formular, das die unveränderte Farbe
  // brav mitschickt, ist keine. Einmal gesetzt bleibt das Flag stehen, auch
  // wenn die Farbe später wieder geleert wird - genau dieser Zustand
  // (`color IS NULL AND color_modified = 1`) ist das ausdrückliche Leeren, das
  // der Ausgang spiegeln darf.
  //
  // Verglichen wird ohne Rücksicht auf die Schreibweise: `#ff6347` und
  // `#FF6347` sind dieselbe Farbe, und die beiden treffen wirklich
  // aufeinander - der Sync legt seinen Hex in Großbuchstaben ab
  // (`utils/ical-color.js`). Der Farbwähler im Client vergleicht aus
  // demselben Grund über `sameColor()`.
  const asColorKey = (c: any) => (c == null ? null : String(c).toLowerCase());
  const colorChangedFrom = (row: any) => colorTouched && asColorKey(colorVal) !== asColorKey(row.color);
  return { colorTouched, assignedTouched, userIds, firstUidOf, colorChangedFrom };
}

/** Die Anhangsspalten nach dem Schreiben: neu, entfernt oder wie gespeichert. */
function attachmentColumnsAfterEdit(input: EventUpdateInput, attachment: any, stagedUpload: any, stored: any) {
  const { req, rights, replacementRequested, removalRequested } = input;
  const documentId = replacementRequested
    ? rights.createAttachmentDocument(
        db.get(),
        attachment,
        stagedUpload,
        req.body,
        stored.created_by
      )
    : removalRequested
      ? null
      : stored.attachment_document_id;
  const attachmentName = replacementRequested
    ? (req.body.attachment_name || 'Attachment')
    : removalRequested
      ? null
      : stored.attachment_name;
  const attachmentMime = replacementRequested
    ? attachment.mime
    : removalRequested
      ? null
      : stored.attachment_mime;
  const attachmentSize = replacementRequested
    ? attachment.size
    : removalRequested
      ? null
      : stored.attachment_size;
  const attachmentData = replacementRequested || removalRequested
    ? null
    : stored.attachment_data;
  return { documentId, attachmentName, attachmentMime, attachmentSize, attachmentData };
}

/**
 * Does this request change more than the fields only Yuvomi keeps (#4098)? The
 * marker and the countdown are no edit of a mirrored event: counted as one, they
 * would cut a subscribed event off from its feed. Compared by value, because the
 * form sends the whole event back; its text field loses the feed's outer spaces
 * and its kind of line break.
 */
function editsMirroredEvent(input: EventUpdateInput, fresh: any, assignees: number[], colorChanged: boolean): boolean {
  const { req, title, description, replacementRequested, removalRequested } = input;
  const { row, targets } = fresh;
  const text = (value: any) => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const people = (ids: any[]) => ids.map(Number).sort((a, b) => a - b).join();
  return fresh.rangeChanged || fresh.seriesAuthoredHere || colorChanged
    || replacementRequested || removalRequested || req.body.remove_from_icloud === true
    || (title !== undefined && title !== null && text(title) !== text(row.title))
    || (description !== undefined && text(description) !== text(row.description))
    || (fresh.locationNow !== undefined && text(fresh.locationNow) !== text(row.location))
    || (req.body.icon !== undefined && fresh.vIcon !== row.icon)
    || (req.body.visibility !== undefined && normalizeVisibility(req.body.visibility, row.visibility) !== row.visibility)
    || people(assignees) !== people(storedEventAssignees(db.get(), row.id))
    || targets.caldavAccountId !== row.target_caldav_account_id
    || targets.caldavCalendarUrl !== row.target_caldav_calendar_url
    || targets.googleTargetId !== row.target_google_calendar_id
    || targets.outlookAccountId !== row.target_outlook_account_id
    || targets.outlookCalendarId !== row.target_outlook_calendar_id
    || targets.localCalendarId !== row.local_calendar_id;
}

/**
 * Das einfache Schreiben (und der Master-Teil des Serienwegs). Der Anhang
 * gegen den Stand, den dieses Schreiben vorfindet (#1358) - und die
 * Sichtbarkeit davor, gegen die setEventAssignments() prueft, ob sich das
 * Publikum des Anhangs aendert (#1443).
 * Und jedes Feld, das diese Anfrage nicht mitschickt (#2940): es gilt, wie es
 * JETZT in der Zeile steht. Der Termin wurde vor dem Upload geladen; ein PUT, das
 * in der Zwischenzeit Beschreibung oder Ort aenderte, ginge sonst still
 * verloren. Ist der Termin inzwischen geloescht, antwortet die Route 404 und
 * schreibt nichts nach.
 */
function applyEventUpdate(
  input: EventUpdateInput,
  plan: ReturnType<typeof eventUpdatePlan>,
  attachment: any,
  stagedUpload: any,
  onStored: (stored: any) => void,
) {
  const { req, id, rights, title, description, all_day, colorVal, replacementRequested } = input;
  const { colorTouched, assignedTouched, userIds, firstUidOf, colorChangedFrom } = plan;
  // Dieselbe Pruefung wie vor dem Upload, gegen die Zeile von jetzt.
  const fresh = evaluateEventUpdate(input, loadVisibleEvent(id, req));
  if ('refuse' in fresh) throw new RefusedAfterUploadError(fresh.refuse);
  const stored = fresh.row;
  onStored(stored);
  const storedAssignees = storedEventAssignees(db.get(), id);
  // Neu nur Haushaltsmitglieder (#1207), gegen den Stand, den dieses Schreiben vorfindet.
  if (assignedTouched) assertNoNewNonMembers(db.get(), userIds, storedAssignees);
  const assignees = assignedTouched ? userIds : storedAssignees;
  const firstUid = firstUidOf(stored, assignees);
  const colorChanged = colorChangedFrom(stored);
  if (stored.external_source !== 'local' && !editsMirroredEvent(input, fresh, assignees!, colorChanged)) {
    // The row stays as the provider wrote it, down to the form of its times. Which
    // of the same people comes first is kept, but is no edit either.
    const flag = (sent: any, kept: any) => (sent !== undefined ? (sent ? 1 : 0) : kept);
    db.get().prepare('UPDATE calendar_events SET countdown = ?, is_marker = ?, assigned_to = ? WHERE id = ?')
      .run(flag(req.body.countdown, stored.countdown), flag(req.body.is_marker, stored.is_marker), firstUid, id);
    afterAppleEdit(db.get(), stored, { remove: req.body.remove_from_icloud, mayWidenAttachment: rights.mayWidenAttachment });
    return stored;
  }
  const { targets, locationNow, recurrence_rule } = fresh;
  const {
    documentId, attachmentName, attachmentMime, attachmentSize, attachmentData,
  } = attachmentColumnsAfterEdit(input, attachment, stagedUpload, stored);
  db.get().prepare(`
        UPDATE calendar_events
        SET title           = COALESCE(?, title),
            description     = ?,
            start_datetime  = COALESCE(?, start_datetime),
            end_datetime    = ?,
            all_day         = COALESCE(?, all_day),
            location        = ?,
            -- Nicht COALESCE: der Wert NULL ist hier eine AUSSAGE ("dieser Termin
            -- hat keine eigene Farbe", #891) und kein fehlender Parameter.
            -- COALESCE kann beides nicht auseinanderhalten und wuerde die
            -- Loeschung schlucken. Der Schalter traegt die Unterscheidung, die
            -- der Body macht: color fehlt = nicht angefasst, color: null =
            -- ausdruecklich geleert. Damit bleibt die Regel der Nachbarfelder
            -- erhalten - das PUT eines Clients, der das Feld nicht kennt, darf
            -- eine gesetzte Farbe nicht stillschweigend loeschen.
            color           = CASE WHEN ? THEN ? ELSE color END,
            icon            = COALESCE(?, icon),
            assigned_to     = ?,
            recurrence_rule = ?,
            attachment_name = ?,
            attachment_mime  = ?,
            attachment_size  = ?,
            attachment_data  = ?,
            attachment_document_id = ?,
            target_caldav_account_id   = ?,
            target_caldav_calendar_url = ?,
            target_google_calendar_id  = ?,
            target_outlook_account_id  = ?,
            target_outlook_calendar_id = ?,
            local_calendar_id = ?,
            visibility      = ?,
            -- Anzeigeeinstellung, kein gespiegeltes Feld (#647): sie steht nicht
            -- in MIRRORED_FIELDS und löst deshalb keinen Push aus. Wie bei den
            -- Nachbarfeldern gilt „nicht mitgeschickt" als „nicht angefasst" -
            -- das PUT eines Clients, der das Feld nicht kennt (Modul, ältere
            -- App), darf eine gesetzte Markierung nicht stillschweigend löschen.
            countdown       = ?,
            is_marker       = ?,
            user_modified   = ?,
            color_modified  = ?,
            -- Wer Start oder Regel hier aendert, hat sie ab jetzt verfasst
            -- (#1935); jede andere Bearbeitung laesst die Marke, wie sie ist.
            series_authored = CASE WHEN ? THEN 1 ELSE series_authored END
        WHERE id = ?
      `).run(
    title?.trim()  ?? null,
    description !== undefined ? (description || null) : stored.description,
    fresh.start_datetime ?? null,
    fresh.end_datetime !== undefined ? (fresh.end_datetime || null) : stored.end_datetime,
    all_day !== undefined ? (all_day ? 1 : 0) : null,
    locationNow !== undefined ? (locationNow || null) : stored.location,
    colorTouched ? 1 : 0, colorVal ?? null,
    req.body.icon !== undefined ? fresh.vIcon : null,
    firstUid,
    recurrence_rule !== undefined ? (recurrence_rule || null) : stored.recurrence_rule,
    attachmentName,
    attachmentMime,
    attachmentSize,
    attachmentData,
    documentId,
    targets.caldavAccountId,
    targets.caldavCalendarUrl,
    targets.googleTargetId,
    targets.outlookAccountId,
    targets.outlookCalendarId,
    targets.localCalendarId,
    req.body.visibility !== undefined
      ? normalizeVisibility(req.body.visibility, stored.visibility)
      : stored.visibility,
    req.body.countdown !== undefined ? (req.body.countdown ? 1 : 0) : stored.countdown,
    req.body.is_marker !== undefined ? (req.body.is_marker ? 1 : 0) : stored.is_marker,
    stored.external_source !== 'local' ? 1 : stored.user_modified,
    colorChanged ? 1 : stored.color_modified,
    fresh.seriesAuthoredHere ? 1 : 0,
    id
  );
  // Eine lokale Farbwahl macht einen gespiegelten Termin dauerhaft zu
  // keiner Altlast der Farb-Heilung mehr (#1270), auch wenn er spaeter
  // wieder die alte Farbe bekommt oder die Wahl den Server nie erreicht.
  if (colorChanged && stored.external_source === 'caldav') recordLocalColorChoice(db.get(), [id]);
  setEventAssignments(db.get(), id, assignees, {
    mayWidenAttachment: rights.mayWidenAttachment,
    previous: { visibility: stored.visibility },
    attachmentSet: replacementRequested,
  });
  afterAppleEdit(db.get(), stored, { remove: req.body.remove_from_icloud, mayWidenAttachment: rights.mayWidenAttachment });
  return stored;
}

/**
 * Der Weg (Serie mit Ausnahmen oder einfaches Update) nach der Zeile von
 * jetzt, nicht der von vor dem Upload - und nicht der von vor den Kopien:
 * braucht eine Ausnahme eine eigene Kopie des Anhangs, speichert
 * runWithAttachmentClonePlan nach deren Upload (await) ein zweites Mal,
 * und dieses Speichern waehlt den Weg wieder selbst (#2956).
 */
function usesSeriesPath(req: any, id: number, current: any) {
  const linkedOverrideCount = db.get().prepare(`
        SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?
      `).get(id).count;
  const occurrenceBoundaryTouched = Boolean(current.recurrence_rule) && [
    'start_datetime',
    'recurrence_rule',
    'target_google_calendar_id',
    'target_caldav_account_id',
    'target_caldav_calendar_url',
    'target_outlook_account_id',
    'target_outlook_calendar_id',
  ].some((field) => Object.hasOwn(req.body, field));
  const canUseOccurrenceTransaction = occurrenceBoundaryTouched
    && isEligibleLocalSeries(
      db.get(),
      current,
      getUserId(req),
    ).eligible;
  return linkedOverrideCount > 0
    || Boolean(current.recurrence_rule && Object.hasOwn(req.body, 'confirmed_orphan_count'))
    || canUseOccurrenceTransaction;
}

/**
 * WAS AN DIE AUSNAHMEN GEHT, KOMMT AUS DER ZEILE BEIM SCHREIBEN (#2940),
 * wie beim Master in applyEventUpdate: Kalender, Ort und Sichtbarkeit haengen
 * an ihr, und waehrend des Uploads kann eine zweite Anfrage die Serie in
 * einen anderen Kalender gelegt haben. Geprueft und gelesen wird im Aufruf,
 * nach dem letzten await und vor der Transaktion, ohne await dazwischen.
 */
function seriesChangesFor(input: EventUpdateInput, colorTouched: boolean, v: any) {
  const { req, title, description, all_day, colorVal } = input;
  const { targets, locationNow, row, start_datetime, end_datetime, recurrence_rule, vIcon } = v;
  const { caldavProvided, googleProvided, outlookProvided, localCalendarProvided } = v;
  const seriesChanges: Record<string, any> = {};
  if (title !== undefined) seriesChanges.title = title?.trim() || null;
  if (description !== undefined) seriesChanges.description = description || null;
  if (start_datetime !== undefined) seriesChanges.start_datetime = start_datetime;
  if (end_datetime !== undefined) seriesChanges.end_datetime = end_datetime || null;
  if (all_day !== undefined) seriesChanges.all_day = all_day ? 1 : 0;
  if (locationNow !== undefined) seriesChanges.location = locationNow || null;
  if (colorTouched) seriesChanges.color = colorVal ?? null;
  if (req.body.icon !== undefined) seriesChanges.icon = vIcon;
  if (recurrence_rule !== undefined) seriesChanges.recurrence_rule = recurrence_rule || null;
  if (caldavProvided) {
    seriesChanges.target_caldav_account_id = targets.caldavAccountId;
    seriesChanges.target_caldav_calendar_url = targets.caldavCalendarUrl;
  }
  if (googleProvided) seriesChanges.target_google_calendar_id = targets.googleTargetId;
  if (outlookProvided) {
    seriesChanges.target_outlook_account_id = targets.outlookAccountId;
    seriesChanges.target_outlook_calendar_id = targets.outlookCalendarId;
  }
  if (localCalendarProvided || caldavProvided || googleProvided) seriesChanges.local_calendar_id = targets.localCalendarId;
  if (req.body.visibility !== undefined) {
    seriesChanges.visibility = normalizeVisibility(req.body.visibility, row.visibility);
  }
  if (req.body.countdown !== undefined) seriesChanges.countdown = req.body.countdown ? 1 : 0;
  if (req.body.is_marker !== undefined) seriesChanges.is_marker = req.body.is_marker ? 1 : 0;
  return seriesChanges;
}

/** Die Antwortzeile: dasselbe Event-Objekt wie im Lesepfad. */
function loadUpdatedEvent(id: number) {
  return db.get().prepare(`
      SELECT e.*,
             u_assigned.display_name AS assigned_name,
             u_assigned.avatar_color AS assigned_color,
             u_created.display_name  AS creator_name,
             -- Derselbe Name und dieselbe geerbte Farbe wie im Lesepfad, damit
             -- jede Antwort dieses Moduls dasselbe Event-Objekt liefert:
             -- CalDAV/Google ueber calendar_ref_id, ICS-Abos ueber
             -- subscription_id (#891). Der Name fehlte hier ganz (#1064): die
             -- Zusage dieser Zeilen galt nur der Farbe, und ein frisch
             -- angelegter oder geaenderter Termin kam ohne ihn zurueck.
             COALESCE(ec.name, isub.name)   AS cal_name,
             COALESCE(ec.color, isub.color) AS cal_color,
             isub.shared AS subscription_shared,
             lc.id AS local_calendar_id,
             lc.name  AS local_calendar_name,
             ${localCalendarColorSql()} AS local_calendar_color,
             ${SOURCE_CALENDAR_COLUMNS},
             ${ASSIGNED_USERS_SQL}
      FROM calendar_events e
      LEFT JOIN users u_assigned ON u_assigned.id = e.assigned_to
      LEFT JOIN users u_created  ON u_created.id  = e.created_by
      LEFT JOIN external_calendars ec ON ec.id = e.calendar_ref_id
      LEFT JOIN local_calendars lc ON lc.id = ${localCalendarIdSql()}
      ${SOURCE_CALENDAR_JOIN}
      LEFT JOIN ics_subscriptions isub ON isub.id = e.subscription_id
      WHERE e.id = ?
    `).get(id);
}

function registerEventUpdateRoute(router: any) {
  // --------------------------------------------------------
  // PUT /api/v1/calendar/:id
  // Termin vollständig aktualisieren.
  // Body: alle Felder optional außer title + start_datetime
  // Response: { data: Event }
  // --------------------------------------------------------
  router.put('/:id', refuseUploadWithoutDocumentsWrite, validateRequest(), async (req: any, res: any) => {
    let stagedUpload: any;
    const stagedClones: any[] = [];
    const database = db.get();
    try {
      const input = eventUpdateInput(req, database);
      const { id, rights, replacementRequested } = input;
      const checked = evaluateEventUpdate(input, loadVisibleEvent(id, req));
      if ('refuse' in checked) return checked.refuse(res);
      const event = checked.row;

      // JEDE ABWEISUNG GEHOERT VOR DAS STAGING. Ab hier laedt
      // `stageDocumentUpload` den Anhang in den Speicher (lokaler Ordner, WebDAV
      // oder Cloud); aufgeraeumt wird er nur im catch-Block ganz unten. Ein
      // fruehes `return` dazwischen laesst die hochgeladene Datei als Waise
      // liegen - sichtbar wird das nie, weil der Aufrufer seine 400 bekommt.
      // Der Serien-Guard oben stand genau deshalb schon einmal falsch herum.
      // Ein Befund ist oben schon eine 400 geworden.
      const attachment: any = replacementRequested
        ? input.vAttachment.value
        : null;
      if (attachment?.buffer) {
        stagedUpload = await stageDocumentUpload(database, {
          buffer: attachment.buffer,
          mime: attachment.mime,
          category: 'other',
          originalName: req.body.attachment_name || 'Attachment',
        });
      }

      const plan = eventUpdatePlan(req, input.colorVal);
      let rowBeforeWrite: any = null;
      const applyUpdate = () => applyEventUpdate(input, plan, attachment, stagedUpload, (stored: any) => {
        rowBeforeWrite = stored;
      });

      // Der einfache Weg braucht keine Kopie und laeuft im ersten Aufruf, ohne
      // await davor; der Serienweg kann einen zweiten Aufruf nach den Kopien
      // brauchen. Beide fragen Pruefung und Weg gegen die Zeile von jetzt.
      await runWithAttachmentClonePlan(
        db.get(),
        stagedClones,
        (cloneOptions: any) => {
          const now = evaluateEventUpdate(input, loadVisibleEvent(id, req));
          if ('refuse' in now) throw new RefusedAfterUploadError(now.refuse);
          if (!usesSeriesPath(req, id, now.row)) {
            withTx(db.get(), () => {
              const before = applyUpdate();
              // Ausnahmen tragen den Originalstart (#2034, Format A): aendert sich
              // die Uhr der Serie, wandern sie in derselben Transaktion mit.
              if (before.recurrence_rule) {
                const after = db.get().prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
                rekeySeriesAfterUpdate(db.get(), before, after, householdTimeZone(db.get()));
              }
            });
            return undefined;
          }
          return updateSeriesWithOverrides(db.get(), {
            mayWidenAttachment: rights.mayWidenAttachment,
            seriesId: id,
            actorId: getUserId(req),
            isAdmin: isAdminRequest(req),
            changes: seriesChangesFor(input, plan.colorTouched, now),
            assignments: plan.assignedTouched ? plan.userIds : undefined,
            confirmedOrphanCount: req.body.confirmed_orphan_count,
            applyUpdate,
            authorizeActor: false,
            ...cloneOptions,
          });
        },
        { mayClone: rights.mayCloneAttachment } as any,
      );
      stagedUpload = null;

      // Änderung an einem synchronisierten Termin beim Provider nachziehen (#593):
      // geänderte Felder als Patch, ein gewechselter Zielkalender als Umzug.
      // Wie beim Löschen: vormerken, antworten, danach best effort ausführen.
      // Vorgemerkt wird VOR dem Lesen der Antwort: deren Quelle folgt einem
      // anstehenden Umzug, und ohne ihn filterte die Seite den Termin bis zum
      // nächsten Laden weiter als Teil des alten Kalenders (#1064).
      const pending = markEventOutbound(
        db.get(),
        rowBeforeWrite ?? event,
        db.get().prepare('SELECT * FROM calendar_events WHERE id = ?').get(id),
      );

      const updated = loadUpdatedEvent(id);

      res.json({ data: serializeEvent(updated, {
        viewer: documentViewer(req),
        database: db.get(),
        actorId: getUserId(req),
        isAdmin: isAdminRequest(req),
        master: updated,
      } as any) });

      // Ein lokaler Termin, der erst jetzt ein Sync-Ziel bekam oder noch auf
      // seinen Upload wartet, geht ebenfalls sofort hinauf (#2565).
      const leaving = leavesIcloud(req, rowBeforeWrite ?? event);
      if (pending || waitsForUpload(updated) || leaving || req.body.remove_from_icloud === false) {
        flushOutbound()
          // Erst wenn iCloud ihn hergegeben hat, wartet er auf den Upload zu
          // einem Ziel, das diese Anfrage nennt.
          .then(() => (leaving && waitsForUpload(loadUpdatedEvent(id)) ? flushOutbound() : null))
          .catch((e) => log.warn('Änderung vorgemerkt, Sofortversuch fehlgeschlagen:', e.message));
      }
    } catch (err) {
      const staged = [stagedUpload, ...stagedClones].filter(Boolean);
      if (err instanceof CalendarOccurrenceError && staged.length === 0) {
        return sendCalendarOccurrenceError(res, err);
      }
      if (err instanceof NonMemberAssignmentError) return sendNonMemberAssignment(database, res, err, staged);
      if (err instanceof RefusedAfterUploadError) return sendRefusalAfterUpload(database, res, (err as any).respond, staged);
      if (err instanceof StorageError && staged.length === 0) {
        log.error('PUT /:id storage error:', err);
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      // Ein unerwarteter Fehler geht an den zentralen Handler (#2810) - aber
      // erst, wenn Anhang und Kopien wieder weg sind.
      if (staged.length > 0) {
        try {
          await cleanupCalendarUploads(database, staged);
        } catch (cleanupError) {
          log.error('PUT /:id cleanup error after database failure:', cleanupError);
          return sendStorageError(
            res,
            cleanupError,
            'Calendar attachment storage cleanup failed.'
          );
        }
      }
      if (err instanceof StorageError) {
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      if (err instanceof CalendarOccurrenceError) return sendCalendarOccurrenceError(res, err);
      throw err;
    }
  });
}
