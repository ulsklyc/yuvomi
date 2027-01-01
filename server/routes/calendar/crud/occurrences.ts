/**
 * Module: Calendar - event CRUD (occurrences)
 * Purpose: PUT and DELETE of one occurrence or of it and the following ones
 *          of a local series. registerOccurrenceRoutes is called by index.ts.
 */

import { validateRequest } from '../../../api/validate-request.ts';
import { MAX_REMINDER_OFFSETS } from '../../../services/calendar-fields.js';
import * as db from '../../../db.js';
import { str, color, datetime, rrule, MAX_TITLE, MAX_TEXT } from '../../../api/formats.ts';
import { householdTimeZone } from '../../../utils/timezone.js';
import {
  StorageError,
  cleanupStagedUpload,
  stageDocumentUpload,
} from '../../../services/document-storage.js';
import { documentViewer } from '../../../services/document-links.js';
import { sendNotOwner } from '../../../authorize/index.ts';
import { localCalendarProjection, validateCalendarId } from '../../../services/local-calendars.js';
import {
  assertSlotChildVisible,
  assertSuccessorHasOccurrence,
  baseOccurrenceFor,
  CalendarOccurrenceError,
  deleteOccurrence,
  isEligibleLocalSeries,
  linkedOccurrenceChild,
  parseOverrideFields,
  splitSeries,
  truncateSeries,
  upsertOccurrenceOverride,
} from '../../../services/calendar-occurrence-overrides.js';
import { isAdminRequest } from '../../../middleware/require-admin.js';
import { gateRefusalNow } from '../../../middleware/gate-now.js';
import {
  getUserId,
  eventIcon,
  parseAttachment,
  refuseUploadWithoutDocumentsWrite,
  storedAttachmentLocked,
  ATTACHMENT_CHANGE_REFUSAL,
  caldavTarget,
  caldavTargetOffered,
  googleTargetOffered,
  outlookTargetOffered,
  serializeEvent,
  sendStorageError,
} from '../helpers.js';
import {
  log,
  pathId,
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
  refuseForeignEvent,
  mayEditEventNow,
  runDeletion,
  attachmentLockedNow,
  sendCalendarOccurrenceError,
} from './core.ts';
import { deletePermittedRows, deleteWholeEvent, pushDeletion } from './series.ts';
import { excludeSyncedOccurrence } from '../../../services/caldav-occurrence-delete.js';
import { withTx } from '../../../db/tx.ts';

/**
 * Der gespeicherte Stand eines Vorkommens - nach derselben Regel wie
 * upsertOccurrenceOverride() und splitSeries(): besitzt ein bestehendes
 * Vorkommen seine Zuweisungen (`overridden_fields` enthaelt `assignments`),
 * gelten dessen, sonst die der Serie. Wer das Vorkommen schon entfernt hat,
 * steht damit nicht mehr auf der Bestandsliste.
 */
function storedOccurrenceAssignees(database: any, master: any, recurrenceId: any) {
  // In exakter oder alter Schluesselform gespeichert (#2034).
  const existing = linkedOccurrenceChild(database, master, recurrenceId, householdTimeZone(database));
  const ownsAssignments = existing && parseOverrideFields(existing.overridden_fields).includes('assignments');
  return storedEventAssignees(database, ownsAssignments ? existing.id : master.id);
}

/**
 * Sieht die Person dieses Vorkommen? Sonst 404. Der Service fragt beim Schreiben
 * selbst; hier steht die Frage davor, weil die Pruefungen der Route (Anhang,
 * Zuweisungen) schon den gespeicherten Stand des Vorkommens lesen.
 */
function assertOccurrenceVisible(database: any, master: any, recurrenceId: any, actorId: any) {
  assertSlotChildVisible(database, linkedOccurrenceChild(database, master, recurrenceId, householdTimeZone(database)), actorId);
}

/**
 * Das Anhang-Dokument, das an diesem Serientermin gerade gilt: das der
 * Ausnahme, wenn sie den Anhang selbst fuehrt, sonst das der Serie.
 */
function storedOccurrenceAttachmentDocument(database: any, master: any, recurrenceId: any) {
  const existing = linkedOccurrenceChild(database, master, recurrenceId, householdTimeZone(database));
  const ownsAttachment = existing && parseOverrideFields(existing.overridden_fields).includes('attachment');
  return ownsAttachment ? existing.attachment_document_id : master.attachment_document_id;
}

/**
 * Die Sperrpruefung fuer einen Anhang (#1358), wiederholt DORT, wo geschrieben
 * wird. Die fruehe Pruefung vor dem Hochladen bleibt als billiger Abbruch; sie
 * allein genuegt nicht, denn zwischen ihr und dem Schreiben liegt das
 * Bereitstellen der neuen Datei (await), und in dieser Zeit kann die Besitzerin
 * das Dokument privat stellen oder die Freigabe entziehen. Deshalb synchron
 * nach dem letzten await, mit frisch gelesener `attachment_document_id`.
 */
class AttachmentLockedError extends Error {}

function assertAttachmentStillChangeable(
  req: any,
  database: any,
  storedDocumentId: any,
  { replacementRequested, removalRequested }: { replacementRequested: boolean; removalRequested: boolean },
) {
  if (!(replacementRequested || removalRequested)) return;
  if (attachmentLockedNow(req, database, storedDocumentId)) throw new AttachmentLockedError();
}

/**
 * Anhang inzwischen gesperrt: gestagte Uploads wegraeumen, dann dieselbe 403 wie die fruehe Pruefung.
 */
async function sendAttachmentLocked(database: any, res: any, staged: any[]) {
  if (staged.length > 0) {
    try {
      await cleanupCalendarUploads(database, staged);
    } catch (cleanupError) {
      return sendStorageError(res, cleanupError, 'Calendar attachment storage cleanup failed.');
    }
  }
  return res.status(403).json({ error: ATTACHMENT_CHANGE_REFUSAL, code: 403, reason: 'ATTACHMENT_CHANGE_REFUSED' });
}

function isPossibleCalendarDateTime(value: any) {
  const match = String(value).trim().match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))?)?$/
  );
  if (!match) return false;
  const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = match;
  const parsed = new Date(0);
  parsed.setUTCHours(0, 0, 0, 0);
  parsed.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  if (parsed.getUTCFullYear() !== Number(year)
      || parsed.getUTCMonth() !== Number(month) - 1
      || parsed.getUTCDate() !== Number(day)) return false;
  if (hour === undefined) return true;
  return Number(hour) <= 23
    && Number(minute) <= 59
    && (second === undefined || Number(second) <= 59)
    && (offsetHour === undefined || Number(offsetHour) <= 23)
    && (offsetMinute === undefined || Number(offsetMinute) <= 59);
}

function validateOccurrenceMutationBody(
  database: any,
  body: any,
  { following = false, master }: { following?: boolean; master?: any } = {},
) {
  const values: Record<string, any> = {};
  const errors = [];
  // Ein Offset wird in die Haushaltszone umgerechnet (#1364); ganztaegig zaehlt
  // nur das Datum. Schickt der Body `all_day` nicht mit, gilt der Wert der Serie.
  const zone = householdTimeZone(database);
  const allDay = typeof body.all_day === 'boolean' ? body.all_day : !!master?.all_day;
  const validateString = (field: string, label: string, options: any = {}) => {
    if (!Object.hasOwn(body, field)) return;
    const nullable = options.nullable === true;
    if (body[field] === null && nullable) {
      values[field] = null;
      return;
    }
    // Text (oder null, wo erlaubt) sagt das Schema davor (#2810).
    const result = str(body[field], label, {
      max: options.max,
      required: options.required !== false,
    });
    if (result.error) errors.push(`${label}: enter valid text of at most ${options.max} characters.`);
    else values[field] = result.value;
  };
  const validateDateTime = (field: string, label: string, { nullable = false }: { nullable?: boolean } = {}) => {
    if (!Object.hasOwn(body, field)) return;
    if (body[field] === null && nullable) {
      values[field] = null;
      return;
    }
    if (typeof body[field] !== 'string' || body[field].trim() === '') {
      errors.push(`${label}: enter a date with an optional time${nullable ? ', or null' : ''}.`);
      return;
    }
    const result = datetime(body[field], label, true, { to: 'wall', zone, allDay });
    if (result.error) errors.push(`${label}: enter a valid date with an optional time.`);
    else if (!isPossibleCalendarDateTime(body[field])) {
      errors.push(`${label}: enter a valid date with an optional time.`);
    } else values[field] = result.value;
  };

  validateString('title', 'title', { max: MAX_TITLE });
  validateString('description', 'description', { max: MAX_TEXT, required: false, nullable: true });
  validateDateTime('start_datetime', 'start_datetime');
  validateDateTime('end_datetime', 'end_datetime', { nullable: true });
  validateString('location', 'location', { max: MAX_TITLE, required: false, nullable: true });

  // Die Form der Felder - Text oder null, `all_day`/`countdown` als Boolean,
  // `visibility` aus EVENT_VISIBILITY - sagt das Schema beider Routen davor
  // (CalendarOccurrenceOnlyMutation, CalendarOccurrenceFollowingMutation,
  // #2810); hier bleibt der Inhalt.
  if (Object.hasOwn(body, 'color')) {
    const result = color(body.color, 'color');
    if (result.error) errors.push('color: choose a valid color in the format #RRGGBB.');
    else values.color = result.value;
  }
  if (following && Object.hasOwn(body, 'recurrence_rule')) {
    const result = rrule(body.recurrence_rule, 'recurrence_rule');
    if (result.error) errors.push('recurrence_rule is invalid.');
    else values.recurrence_rule = result.value;
  }
  for (const field of ['all_day', 'countdown', 'is_marker', 'visibility']) {
    if (Object.hasOwn(body, field)) values[field] = body[field];
  }
  const assignments = validateOccurrenceAssignments(database, body.assigned_to);
  if (assignments.error) errors.push(assignments.error);
  const localCalendar = validateCalendarId(database, body.local_calendar_id);
  if (localCalendar.error) errors.push(localCalendar.error);
  if (localCalendar.value !== undefined) values.local_calendar_id = localCalendar.value;

  return { values, assignments: assignments.value, errors, calendarGone: selectedCalendarGone([localCalendar]) };
}

/**
 * Modul-Gate und Bearbeitungsrecht am Schreiben (#2947): faellt eines weg,
 * dieselbe Absage wie am Eingang, als RefusedAfterUploadError - der catch der
 * Route raeumt Upload und Kopien weg.
 */
function assertCalendarRightsNow(req: any, event: any) {
  const gate = gateRefusalNow(db.get(), req);
  if (gate) throw new RefusedAfterUploadError(gate);
  if (!mayEditEventNow(req, event)) throw new RefusedAfterUploadError((r: any) => sendNotOwner(r));
}

/**
 * Die Serie, wie sie nach dem letzten await steht (#2956): geloescht oder fuer
 * die Person nicht mehr sichtbar ist dieselbe 404 wie vor dem Upload. Synchron
 * gelesen; den Upload raeumt der catch der Route weg.
 */
function seriesAfterUpload(seriesId: number, req: any) {
  const current = loadVisibleEvent(seriesId, req);
  if (!current) {
    throw new CalendarOccurrenceError('Calendar series not found.', {
      status: 404,
      code: 'calendar_series_not_found',
    });
  }
  // Ebenso Modul-Gate und Bearbeitungsrecht (#2947): die Route fragte sie am
  // Eingang, vor dem Upload.
  assertCalendarRightsNow(req, current);
  return current;
}

const LOCAL_NEXT_TO_TARGET = 'Choose either a sync target or a local calendar.';

/**
 * Die Folge-Route je Lauf (#2956): die Serie von jetzt, ob sie Ausnahmen
 * tragen kann und Sync-Ziel gegen lokalen Kalender - in der Reihenfolge der
 * Pruefung vor dem Upload. Gibt die Serie und die Aenderungen dieses Laufs
 * zurueck (`local_calendar_id` nach dem Ziel), ohne `baseChanges` anzufassen.
 * @returns {{ now: any, changes: Record<string, any> }}
 */
function followingSeriesNow({
  seriesId,
  req,
  actorId,
  baseChanges,
  syncTargetOf,
}: {
  seriesId: number;
  req: any;
  actorId: any;
  baseChanges: Record<string, any>;
  syncTargetOf: (row: any) => any;
}) {
  const now = seriesAfterUpload(seriesId, req);
  const eligibility = isEligibleLocalSeries(db.get(), now, actorId);
  if (!eligibility.eligible) {
    const unauthorized = eligibility.reason === 'not_authorized';
    throw new CalendarOccurrenceError(
      unauthorized ? 'Not authorized.' : 'This calendar series cannot use occurrence overrides.',
      { status: unauthorized ? 403 : 400, code: eligibility.reason },
    );
  }
  const syncTarget = syncTargetOf(now);
  const localAsked = Object.hasOwn(req.body, 'local_calendar_id');
  if (localAsked && syncTarget) {
    throw new RefusedAfterUploadError((r: any) => r.status(400).json({ error: LOCAL_NEXT_TO_TARGET, code: 400 }));
  }
  // Je Lauf eine eigene Kopie der Aenderungen: das Ziel dieses Laufs entscheidet
  // ueber den lokalen Kalender, nichts davon bleibt fuer den naechsten Lauf stehen.
  const runChanges = { ...baseChanges };
  if (syncTarget) runChanges.local_calendar_id = null;
  return { now, changes: runChanges };
}

export function registerOccurrenceRoutes(router: any) {
  registerOccurrenceUpdateRoute(router);
  registerFollowingUpdateRoute(router);
  registerOccurrenceDeleteRoutes(router);
}

/**
 * Die Serie hinter einer Vorkommens-Route: sichtbar, nicht fremd und fuer
 * Ausnahmen geeignet. Ist eine Absage schon gesendet, `null`.
 */
function loadEligibleSeries(req: any, res: any, database: any, seriesId: number, actorId: any) {
  const master = loadVisibleEvent(seriesId, req);
  if (!master) {
    sendCalendarOccurrenceError(res, new CalendarOccurrenceError(
      'Calendar series not found.',
      { status: 404, code: 'calendar_series_not_found' },
    ));
    return null;
  }
  if (refuseForeignEvent(req, res, master)) return null;
  const eligibility = isEligibleLocalSeries(database, master, actorId);
  if (!eligibility.eligible) {
    const unauthorized = eligibility.reason === 'not_authorized';
    sendCalendarOccurrenceError(res, new CalendarOccurrenceError(
      unauthorized ? 'Not authorized.' : 'This calendar series cannot use occurrence overrides.',
      { status: unauthorized ? 403 : 400, code: eligibility.reason },
    ));
    return null;
  }
  return master;
}

/** Icon und Erinnerungsabstaende; ist eine 400 schon gesendet, `null`. */
function occurrenceIconAndOffsets(req: any, res: any) {
  const vIcon = req.body.icon !== undefined ? eventIcon(req.body.icon) : undefined;
  if (req.body.icon !== undefined && !vIcon) {
    res.status(400).json({ error: 'icon: invalid calendar event icon.', code: 400 });
    return null;
  }
  if (req.body.reminder_offsets !== undefined
      && (!Array.isArray(req.body.reminder_offsets)
        || req.body.reminder_offsets.length > MAX_REMINDER_OFFSETS
        || new Set(req.body.reminder_offsets).size !== req.body.reminder_offsets.length
        || req.body.reminder_offsets.some((value: any) =>
          !Number.isInteger(value) || value < 0))) {
    res.status(400).json({
      error: 'reminder_offsets: at most five distinct lead times in whole minutes from 0.',
      code: 400,
    });
    return null;
  }
  return { vIcon };
}

/**
 * Was die Anfrage mit dem Anhang will, und ob sie es darf (widersprüchlich: 400,
 * gesperrt: 403). Ist eine Absage schon gesendet, `null`.
 */
function occurrenceAttachmentRequest(req: any, res: any, database: any, master: any) {
  const replacementRequested = typeof req.body.attachment_data === 'string'
    && req.body.attachment_data.trim() !== '';
  const removalRequested = req.body.remove_attachment === true
    || (Object.hasOwn(req.body, 'attachment_data') && req.body.attachment_data === null);
  if (replacementRequested && removalRequested) {
    res.status(400).json({
      error: 'attachment_data and remove_attachment contradict each other.',
      code: 400,
    });
    return null;
  }
  if ((replacementRequested || removalRequested)
      && storedAttachmentLocked(req, database, storedOccurrenceAttachmentDocument(database, master, req.params.recurrenceId))) {
    res.status(403).json({ error: ATTACHMENT_CHANGE_REFUSAL, code: 403, reason: 'ATTACHMENT_CHANGE_REFUSED' });
    return null;
  }
  return { replacementRequested, removalRequested };
}

/**
 * Ein neuer Anhang geht vor dem Schreiben in den Speicher; aufgeraeumt wird im
 * catch der Route. Nur mit Inhalt aufrufen: ohne Anhang gibt es kein `await`
 * und damit keinen Yield-Punkt zwischen Pruefen und Schreiben.
 */
function stageOccurrenceAttachment(database: any, parsedAttachment: any, body: any) {
  return stageDocumentUpload(database, {
    buffer: parsedAttachment.buffer,
    mime: parsedAttachment.mime,
    category: 'other',
    originalName: body.attachment_name || 'Attachment',
  });
}

/** Die Ziele einer Folgeserie, nur wenn mitgeschickt. */
function followingTargets(body: any, master: any) {
  const caldavProvided = body.target_caldav_account_id !== undefined
    || body.target_caldav_calendar_url !== undefined;
  const googleProvided = body.target_google_calendar_id !== undefined;
  const outlookProvided = body.target_outlook_account_id !== undefined
    || body.target_outlook_calendar_id !== undefined;
  const vCaldav: any = caldavProvided ? caldavTarget(body) : null;
  const vGoogle: any = googleProvided ? googleTargetOffered(db.get(), body, master) : null;
  const vOutlook: any = outlookProvided ? outlookTargetOffered(db.get(), body, master) : null;
  return { caldavProvided, googleProvided, outlookProvided, vCaldav, vGoogle, vOutlook };
}

/** Die Aenderungen an der Folgeserie: jedes mitgeschickte Feld, die Ziele, das Icon. */
function followingChanges(body: any, validated: any, targets: ReturnType<typeof followingTargets>, vIcon: any) {
  const { caldavProvided, googleProvided, outlookProvided, vCaldav, vGoogle, vOutlook } = targets;
  const changes: Record<string, any> = {};
  for (const field of [
    'title', 'description', 'start_datetime', 'end_datetime', 'all_day',
    'location', 'color', 'visibility', 'countdown', 'is_marker', 'recurrence_rule',
    'local_calendar_id',
  ]) {
    if (Object.hasOwn(body, field)) {
      changes[field] = validated[field];
    }
  }
  if (caldavProvided) {
    changes.target_caldav_account_id = vCaldav.value.accountId;
    changes.target_caldav_calendar_url = vCaldav.value.calendarUrl;
  }
  if (googleProvided) changes.target_google_calendar_id = vGoogle.value;
  if (outlookProvided) {
    changes.target_outlook_account_id = vOutlook.value.accountId;
    changes.target_outlook_calendar_id = vOutlook.value.calendarId;
  }
  if (vIcon !== undefined) changes.icon = vIcon;
  return changes;
}

function registerOccurrenceUpdateRoute(router: any) {
  // --------------------------------------------------------
  // PUT /api/v1/calendar/:seriesId/occurrences/:recurrenceId
  // Creates or updates one linked local recurrence replacement atomically.
  // --------------------------------------------------------
  router.put('/:seriesId/occurrences/:recurrenceId', refuseUploadWithoutDocumentsWrite, validateRequest(), async (req: any, res: any) => {
    if (Object.hasOwn(req.body, 'local_calendar_id')) {
      return res.status(400).json({ error: 'Calendar membership applies to the whole series.', code: 400 });
    }
    let stagedUpload: any;
    const database = db.get();
    try {
      const seriesId = pathId(req, 'seriesId');
      const actorId = getUserId(req);
      const isAdmin = isAdminRequest(req);
      const master = loadEligibleSeries(req, res, db.get(), seriesId, actorId);
      if (!master) return;
      // Beide Schluesselformen (#2034); trifft die alte zwei Vorkommen, 409.
      assertOccurrenceVisible(db.get(), master, req.params.recurrenceId, actorId);

      const mutation = validateOccurrenceMutationBody(db.get(), req.body, { master });
      const { values: validated } = mutation;
      // Ein Anhang, den die Route nicht nehmen kann, ist eine 400 vor jedem
      // Hochladen und Schreiben (#2810); bis dahin warf parseAttachment (500).
      const vAttachment = parseAttachment(req.body.attachment_data, req.body.attachment_name);
      const errors = vAttachment.error ? [...mutation.errors, vAttachment.error] : mutation.errors;
      if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

      const shape = occurrenceIconAndOffsets(req, res);
      if (!shape) return;
      const { vIcon } = shape;

      const wanted = occurrenceAttachmentRequest(req, res, db.get(), master);
      if (!wanted) return;
      const { replacementRequested, removalRequested } = wanted;
      // Ein Befund ist oben schon eine 400 geworden.
      const parsedAttachment = replacementRequested
        ? (vAttachment.value as import('../helpers.js').Attachment)
        : null;
      if (parsedAttachment?.buffer) {
        stagedUpload = await stageOccurrenceAttachment(database, parsedAttachment, req.body);
      }

      const changes: Record<string, any> = {};
      for (const field of [
        'title', 'description', 'start_datetime', 'end_datetime', 'all_day',
        'location', 'color', 'visibility', 'countdown', 'is_marker',
      ]) {
        if (Object.hasOwn(req.body, field)) {
          changes[field] = validated[field];
        }
      }
      if (vIcon !== undefined) changes.icon = vIcon;

      // Synchron nach dem letzten await: die Serie, Bestandsliste und Anhang,
      // wie sie JETZT stehen (#1358, #2956) - nicht die Zeile von vor dem Upload.
      const current = seriesAfterUpload(seriesId, req);
      assertOccurrenceVisible(db.get(), current, req.params.recurrenceId, actorId);
      assertNoNewNonMembers(db.get(), mutation.assignments, storedOccurrenceAssignees(db.get(), current, req.params.recurrenceId));
      assertAttachmentStillChangeable(req, db.get(),
        storedOccurrenceAttachmentDocument(db.get(), current, req.params.recurrenceId),
        { replacementRequested, removalRequested });
      const rights = attachmentRights(req);
      const result = upsertOccurrenceOverride(db.get(), {
        mayWidenAttachment: rights.mayWidenAttachment as any,
        seriesId,
        recurrenceId: req.params.recurrenceId,
        actorId,
        isAdmin,
        changes,
        assignments: mutation.assignments,
        attachment: removalRequested ? null : undefined,
        createAttachment: replacementRequested
          ? () => ({
              attachment_name: req.body.attachment_name || 'Attachment',
              attachment_mime: parsedAttachment!.mime,
              attachment_size: parsedAttachment!.size,
              attachment_data: null,
              attachment_document_id: rights.createAttachmentDocument(
                db.get(),
                parsedAttachment,
                stagedUpload,
                req.body,
                current.created_by,
              ),
            })
          : undefined,
        reminderOffsets: req.body.reminder_offsets === undefined
          ? undefined
          : [...new Set(req.body.reminder_offsets)],
      });

      res.json({
        data: serializeEvent({ ...result.event, ...localCalendarProjection(db.get(), result.event.id) }, {
          viewer: documentViewer(req),
          database: db.get(),
          actorId,
          isAdmin,
          master: current,
        } as any),
      });
    } catch (err) {
      if (err instanceof CalendarOccurrenceError && !stagedUpload) {
        return sendCalendarOccurrenceError(res, err);
      }
      if (err instanceof StorageError && !stagedUpload) {
        log.error('PUT occurrence storage error:', err);
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      if (err instanceof NonMemberAssignmentError) return sendNonMemberAssignment(database, res, err, [stagedUpload].filter(Boolean));
      if (err instanceof AttachmentLockedError) return sendAttachmentLocked(database, res, [stagedUpload].filter(Boolean));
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
          log.error('PUT occurrence cleanup error after database failure:', cleanupError);
          return sendStorageError(
            res,
            cleanupError,
            'Calendar attachment storage cleanup failed.',
          );
        }
      }
      // A storage refusal after the upload (#2946: the settings changed meanwhile).
      if (err instanceof StorageError) {
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      if (err instanceof CalendarOccurrenceError) return sendCalendarOccurrenceError(res, err);
      throw err;
    }
  });
}

function registerFollowingUpdateRoute(router: any) {
  router.put('/:seriesId/occurrences/:recurrenceId/following', refuseUploadWithoutDocumentsWrite, validateRequest(), async (req: any, res: any) => {
    let stagedUpload: any;
    const stagedClones: any[] = [];
    const database = db.get();
    try {
      const seriesId = pathId(req, 'seriesId');
      const actorId = getUserId(req);
      const isAdmin = isAdminRequest(req);
      const master = loadEligibleSeries(req, res, database, seriesId, actorId);
      if (!master) return;
      const seriesZone = householdTimeZone(database);
      const selectedBase: any = baseOccurrenceFor(master, req.params.recurrenceId, seriesZone as any, { ambiguous: 'reject' });
      assertOccurrenceVisible(database, master, req.params.recurrenceId, actorId);

      const mutation = validateOccurrenceMutationBody(database, req.body, { following: true, master });
      const { values: validated } = mutation;
      const targets = followingTargets(req.body, master);
      const { caldavProvided, googleProvided, vCaldav, vGoogle, vOutlook } = targets;
      // Ein Anhang, den die Route nicht nehmen kann, ist eine 400 vor jedem
      // Hochladen und Schreiben (#2810); bis dahin warf parseAttachment (500).
      const vAttachment = parseAttachment(req.body.attachment_data, req.body.attachment_name);
      const errors = [
        ...mutation.errors,
        ...[vCaldav, vGoogle, vOutlook, vAttachment].filter(Boolean),
        // Ein NEUES Ziel muss angeboten sein; das der Serie kommt durch (#1860).
        ...(vCaldav && !vCaldav.error ? [caldavTargetOffered(database, vCaldav.value, master)] : []),
      ].flatMap((result: any) => typeof result === 'string' ? [result] : (result.error ? [result.error] : []));
      if (errors.length) {
        return res.status(400).json({
          error: errors.join(' '),
          code: 400,
          ...(mutation.calendarGone ? { reason: 'calendar_selected_calendar_not_found' } : {}),
        });
      }
      const shape = occurrenceIconAndOffsets(req, res);
      if (!shape) return;
      const { vIcon } = shape;

      assertSuccessorHasOccurrence({
        ...master,
        start_datetime: validated.start_datetime ?? selectedBase.start_datetime,
        recurrence_rule: Object.hasOwn(req.body, 'recurrence_rule')
          ? validated.recurrence_rule
          : master.recurrence_rule,
      }, seriesZone);

      const wanted = occurrenceAttachmentRequest(req, res, database, master);
      if (!wanted) return;
      const { replacementRequested, removalRequested } = wanted;
      // Ziel oder lokaler Kalender: hier gegen die geladene Zeile, je Lauf gegen die von jetzt (#2956).
      const syncTargetOf = (row: any) => (caldavProvided ? vCaldav.value.accountId : row.target_caldav_account_id)
        || (googleProvided ? vGoogle.value : row.target_google_calendar_id);
      if (Object.hasOwn(req.body, 'local_calendar_id') && syncTargetOf(master)) return res.status(400).json({ error: LOCAL_NEXT_TO_TARGET, code: 400 });
      // Ein Befund ist oben schon eine 400 geworden.
      const parsedAttachment = replacementRequested
        ? (vAttachment.value as import('../helpers.js').Attachment)
        : null;
      if (parsedAttachment?.buffer) {
        stagedUpload = await stageOccurrenceAttachment(database, parsedAttachment, req.body);
      }

      const changes = followingChanges(req.body, validated, targets, vIcon);
      const rights = attachmentRights(req);
      let seriesNow = /** @type {any} */ (master);
      const commonOptions = {
        mayWidenAttachment: rights.mayWidenAttachment,
        seriesId,
        recurrenceId: req.params.recurrenceId,
        actorId,
        isAdmin,
        changes,
        assignments: mutation.assignments,
        attachment: removalRequested ? null : undefined,
        createAttachment: replacementRequested
          ? () => ({
              attachment_name: req.body.attachment_name || 'Attachment',
              attachment_mime: parsedAttachment!.mime,
              attachment_size: parsedAttachment!.size,
              attachment_data: null,
              attachment_document_id: rights.createAttachmentDocument(
                database,
                parsedAttachment,
                stagedUpload,
                req.body,
                seriesNow.created_by,
              ),
            })
          : undefined,
        reminderOffsets: req.body.reminder_offsets === undefined
          ? undefined
          : [...new Set(req.body.reminder_offsets)],
        confirmedOrphanCount: req.body.confirmed_orphan_count,
      };
      const result = await runWithAttachmentClonePlan(
        database, stagedClones,
        (cloneOptions: any) => {
          // Je Lauf, synchron nach dem letzten await: alles, wie es JETZT steht (#1358, #2956).
          const run = followingSeriesNow({ seriesId, req, actorId, baseChanges: changes, syncTargetOf }); seriesNow = run.now;
          assertOccurrenceVisible(database, seriesNow, req.params.recurrenceId, actorId);
          assertNoNewNonMembers(database, mutation.assignments, storedOccurrenceAssignees(database, seriesNow, req.params.recurrenceId));
          assertAttachmentStillChangeable(req, database,
            storedOccurrenceAttachmentDocument(database, seriesNow, req.params.recurrenceId),
            { replacementRequested, removalRequested });
          return splitSeries(database, { ...commonOptions, changes: run.changes, ...cloneOptions });
        },
        { mayClone: rights.mayCloneAttachment as any },
      );
      stagedUpload = null;
      res.status(result.wholeSeries ? 200 : 201).json({
        data: serializeEvent({ ...result.series, ...localCalendarProjection(database, result.series.id) }, {
          viewer: documentViewer(req),
          database: database,
          actorId,
          isAdmin,
        } as any),
      });
    } catch (err) {
      const staged = [stagedUpload, ...stagedClones].filter(Boolean);
      if (err instanceof CalendarOccurrenceError && staged.length === 0) {
        return sendCalendarOccurrenceError(res, err);
      }
      if (err instanceof StorageError && staged.length === 0) {
        return sendStorageError(res, err, 'Calendar attachment storage upload failed.');
      }
      if (err instanceof NonMemberAssignmentError) return sendNonMemberAssignment(database, res, err, staged);
      if (err instanceof AttachmentLockedError) return sendAttachmentLocked(database, res, staged);
      if (err instanceof RefusedAfterUploadError) return sendRefusalAfterUpload(database, res, (err as any).respond, staged);
      // Ein unerwarteter Fehler geht an den zentralen Handler (#2810) - aber
      // erst, wenn Anhang und Kopien wieder weg sind.
      if (staged.length > 0) {
        try {
          await cleanupCalendarUploads(database, staged);
        } catch (cleanupError) {
          return sendStorageError(
            res,
            cleanupError,
            'Calendar attachment storage cleanup failed.',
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

/**
 * The delete routes on a series in a CalDAV calendar (#1711): the same rights as
 * deleting the series, and what is taken out is written into its object.
 * @returns whether something now waits for the server
 */
function deleteSyncedOccurrence(req: any, master: any, scope: 'this' | 'following', cloneOptions: any) {
  if (!mayEditEventNow(req, master)) throw new RefusedAfterUploadError(sendNotOwner);
  return withTx(db.get(), () => {
    const result = excludeSyncedOccurrence(db.get(), master, { recurrenceId: req.params.recurrenceId, scope });
    if (result.wholeSeries) return deleteWholeEvent(req, master, cloneOptions);
    // "This occurrence" must not remove a row the person cannot see.
    if (scope === 'this' && result.removedRows.some((id: number) => !loadVisibleEvent(id, req))) {
      throw new CalendarOccurrenceError('Calendar series not found.', { status: 404, code: 'calendar_series_not_found' });
    }
    deletePermittedRows(result.removedRows, req, cloneOptions);
    return true;
  });
}

function registerOccurrenceDeleteRoutes(router: any) {
  router.delete('/:seriesId/occurrences/:recurrenceId', validateRequest(), (req: any, res: any) => {
    try {
      const seriesId = pathId(req, 'seriesId');
      const master = loadVisibleEvent(seriesId, req);
      if (!master) {
        return sendCalendarOccurrenceError(res, new CalendarOccurrenceError(
          'Calendar series not found.',
          { status: 404, code: 'calendar_series_not_found' },
        ));
      }
      if (refuseForeignEvent(req, res, master)) return;
      if (master.external_source === 'caldav') {
        return runDeletion(res, (cloneOptions) => deleteSyncedOccurrence(req, master, 'this', cloneOptions), (queued) => {
          res.status(204).end();
          if (queued) pushDeletion();
        });
      }
      deleteOccurrence(db.get(), {
        seriesId,
        recurrenceId: req.params.recurrenceId,
        actorId: getUserId(req),
        isAdmin: isAdminRequest(req),
      });
      res.status(204).end();
    } catch (err) {
      if (err instanceof CalendarOccurrenceError) return sendCalendarOccurrenceError(res, err);
      throw err;
    }
  });

  router.delete('/:seriesId/occurrences/:recurrenceId/following', validateRequest(), (req: any, res: any) => {
    const seriesId = pathId(req, 'seriesId');
    return runDeletion(res, (cloneOptions) => {
      const master = loadVisibleEvent(seriesId, req);
      if (!master) {
        throw new CalendarOccurrenceError(
          'Calendar series not found.',
          { status: 404, code: 'calendar_series_not_found' },
        );
      }
      if (!mayEditEventNow(req, master)) throw new RefusedAfterUploadError(sendNotOwner);
      if (master.external_source === 'caldav') return deleteSyncedOccurrence(req, master, 'following', cloneOptions);
      truncateSeries(db.get(), {
        seriesId,
        recurrenceId: req.params.recurrenceId,
        actorId: getUserId(req),
        isAdmin: isAdminRequest(req),
        ...cloneOptions,
      });
      return false;
    }, (queued) => {
      res.status(204).end();
      if (queued) pushDeletion();
    });
  });
}
