/**
 * Module: Calendar - event CRUD (core)
 * Purpose: shared helpers of the event routes: path ids, refusals, attachment clone
 *          plans, assignment checks and the visibility load of one event.
 */

import { createLogger } from '../../../logger.js';
import { sqlInList } from '../../../utils/sql-in-list.ts';
import * as db from '../../../db.js';
import {
  StorageError,
  cleanupStagedUpload,
  readDocumentContent,
  stageDocumentUpload,
} from '../../../services/document-storage.js';
import { newNonMembers, nonMemberMessage } from '../../../services/household-members.js';
import { documentDeleteIsActive } from '../../../services/document-deletion-lock.js';
import {
  mayChangeRecord,
  mayWriteModule,
  requestAsOfNow,
  sendNotOwner,
  ATTACHMENT_NARROW_ONLY,
  documentClonePredicate,
  documentWidenPredicate,
  visibleWhere,
} from '../../../authorize/index.ts';
import {
  CalendarAttachmentCloneRequiredError,
  CalendarOccurrenceError,
  isEligibleLocalSeries,
} from '../../../services/calendar-occurrence-overrides.js';
import { isAdminRequest } from '../../../middleware/require-admin.js';
import {
  getUserId,
  sendAttachmentUploadRefused,
  storedAttachmentLocked,
  cloneAttachmentDocument,
  createAttachmentDocument,
  sendStorageError,
} from '../helpers.js';

export const log = createLogger('Calendar');

/**
 * Die Kennung im Pfad: das Schema laesst nur Dezimalziffern durch (#2810).
 */
export function pathId(req: any, name = 'id') {
  return Number(req.params[name]);
}

// #1909: die Faelle, die ein Nutzer beim Speichern, Zuruecksetzen oder Loeschen
// eines Termins erreicht, tragen einen `reason`; die App sagt dazu ihren Satz
// (utils/friendly-error.ts, pages/calendar.js). `error` bleibt englisch fuer
// API-Clients und Logs.
export function sendEventGone(res: any) {
  return res.status(404).json({ error: 'Event not found.', code: 404, reason: 'calendar_event_not_found' });
}

// Der im Dialog gewaehlte Kalender ist inzwischen geloescht (validateCalendarId):
// nur dieser Fall einer Pruefung traegt einen Grund, alles andere schickt nur
// ein Aufrufer an der Oberflaeche vorbei.
export function selectedCalendarGone(checks: any[]) {
  return checks.some((check) => check?.reason === 'calendar_selected_calendar_not_found');
}

/**
 * Was dieser Aufrufer mit Anhang-Dokumenten tun darf (#1358): die Sichtbarkeit
 * des Termins aufs Dokument uebertragen nur mit Dokumente-Schreibrecht, Sicht
 * UND Verwaltungsrecht (Erstellerin oder Admin); kopieren (Split, Abloesen) mit
 * Schreibrecht und Sicht auf die Quelle. Sonst bleiben die Rechte des Dokuments,
 * wie die Besitzerin sie gesetzt hat (#1443), und ein Nachfolger bekommt keine
 * Kopie - ohne 403, damit der Termin bearbeitbar bleibt; der Anhang bleibt an
 * der alten Serie.
 *
 * EIN OBJEKT JE REQUEST: `createAttachmentDocument` merkt sich, welches Dokument
 * dieses Schreiben selbst angelegt hat. Ein neuer Anhang entsteht als `family`
 * und gehoert der Terminerstellerin; laedt eine Zugewiesene ihn hoch, darf der
 * Abgleich ihn trotzdem auf den Termin verengen (`ATTACHMENT_NARROW_ONLY`) -
 * sonst saehe die ganze Familie den Anhang eines Termins fuer Zugewiesene.
 */
export function attachmentRights(req: any) {
  // DAS RECHT GILT AM SCHREIBEN, NICHT AM EINGANG (#2947). Jede Frage liest
  // Rolle und Modulrechte des Kontos neu (`requestAsOfNow`) - gestellt wird sie
  // im synchronen Teil des Schreibens, nach dem Upload und nach den Kopien. Wer
  // waehrenddessen Admin- oder Dokumente-Recht verlor, gleicht kein fremdes
  // Dokument mehr ab, kopiert keins und legt keinen Anhang mehr an. Das Recht
  // vom Eingang bleibt Bedingung: neu gelesen wird nur enger, nie weiter.
  const atEntry = { isAdmin: isAdminRequest(req), documentsWritable: mayWriteModule(req, 'documents') };
  const actorNow = () => {
    const now = requestAsOfNow(db.get(), req);
    return {
      actorId: getUserId(req),
      isAdmin: atEntry.isAdmin && Boolean(now) && isAdminRequest(now),
      documentsWritable: atEntry.documentsWritable && Boolean(now) && mayWriteModule(now, 'documents'),
    };
  };
  const createdHere = new Set();
  return {
    // Voll abgleichen: nur wer das Dokument auch verwalten darf; ein hier neu
    // angelegtes nur verengen; alles andere bleibt unangetastet.
    mayWidenAttachment: (documentId: any) => {
      if (documentWidenPredicate(db.get(), actorNow())(documentId)) return true;
      return createdHere.has(Number(documentId)) ? ATTACHMENT_NARROW_ONLY : false;
    },
    // Kopieren: wer es sieht und Dokumente schreiben darf.
    mayCloneAttachment: (documentId: any) => documentClonePredicate(db.get(), actorNow())(documentId),
    createAttachmentDocument: (
      database: any, attachment: any, staged: any,
      body: any, ownerId: number,
    ) => {
      // Ein hochgeladener Anhang braucht das Dokumente-Schreibrecht, das
      // `refuseUploadWithoutDocumentsWrite` am Eingang fragte: dieselbe Absage.
      // Dieselbe Bedingung wie in createAttachmentDocument(): nur wo ein
      // Dokument entstuende.
      const createsDocument = Boolean(attachment?.buffer && staged);
      if (createsDocument && !actorNow().documentsWritable) {
        throw new RefusedAfterUploadError((r: any) => sendAttachmentUploadRefused(r));
      }
      const documentId = createAttachmentDocument(database, attachment, staged, body, ownerId);
      if (documentId) createdHere.add(Number(documentId));
      return documentId;
    },
  };
}

/**
 * Der Plan der Kopien gilt nicht mehr (#2956): das zweite Speichern verlangt
 * eine Kopie, die vor dem await niemand verlangt hatte. Die Transaktion rollt
 * zurueck, und der Plan wird gegen die Zeile von jetzt neu gemacht.
 */
class ClonePlanChangedError extends Error {}

/** Wie oft der Plan neu gemacht wird, bevor die Anfrage aufgibt. */
const CLONE_PLAN_ROUNDS = 3;

export async function runWithAttachmentClonePlan(database: ReturnType<typeof db.get>, stagedClones: any[], operation: any, { mayClone = () => false }: { mayClone?: (documentId: any) => boolean } = {}) {
  let requests;
  try {
    return operation({});
  } catch (error) {
    if (!(error instanceof CalendarAttachmentCloneRequiredError)) throw error;
    requests = error.requests;
  }

  // LESEN, AWAIT, SCHREIBEN (#2956). Zwischen dem Plan (welche Ausnahme
  // braucht welche Kopie) und dem zweiten Speichern liegen Lesen und Hochladen
  // der Kopien (await); eine zweite Anfrage kann in dieser Zeit die Ausnahmen
  // der Serie austauschen. Das zweite Speichern fragt deshalb wieder die Zeile
  // von jetzt; verlangt es eine Kopie, die nicht bereitliegt, wird neu geplant.
  // Bereitgestellte Dateien derselben Quelle werden dabei wiederverwendet.
  // Puffer und Dateien gelten ueber alle Runden: den Inhalt einer Dokument-ID
  // (storage_key, storage_backend, storage_provider, content_data, mime_type,
  // file_size) schreibt nach dem Anlegen
  // niemand mehr um - die Dokument-Route aendert nur Metadaten, und die nimmt
  // `consume` aus der frisch gelesenen Zeile. Erzwungen von der harten
  // Lint-Regel DOC-CONTENT (scripts/generate-oxlint-overrides.mjs): ein UPDATE
  // auf eine Inhaltsspalte von family_documents unter server/ ist rot, die
  // Migrationen ausgenommen. Eine geloeschte ID kommt nicht
  // wieder: family_documents zaehlt mit AUTOINCREMENT (baseline.sql).
  const contents = new Map();
  /** @type {{ sourceDocumentId: number, staged: any, written?: boolean }[]} */
  const files = [];
  for (let round = 1; ; round += 1) {
    const prepared: any[] = [];
    const reserved = new Set();
    for (const request of requests) {
      const sourceId = Number(request.sourceDocumentId);
      // Keine Kopie ohne Recht und keine ohne Quelle: weder gelesen noch
      // gestaged, `consume` liefert `null`. Die Zeile wird nach den awaits der
      // Anfragen davor gelesen; ein inzwischen geloeschtes Dokument ist wie
      // eine verweigerte Kopie, nicht ein Serverfehler (wie `fresh` in `consume`).
      // Ebenso eines, dessen Loeschung laeuft: DELETE /documents/:id sperrt es,
      // loescht erst die Datei (await) und dann die Zeile.
      const sourceGone = () => !database.prepare('SELECT 1 FROM family_documents WHERE id = ?').get(sourceId)
        || !mayClone(request.sourceDocumentId)
        || documentDeleteIsActive(sourceId);
      const sourceDocument = database.prepare('SELECT * FROM family_documents WHERE id = ?')
        .get(request.sourceDocumentId) as any;
      if (!sourceDocument || sourceGone()) {
        prepared.push({ request, refused: true, used: false });
        continue;
      }
      let file: any = files.find((entry) => entry.sourceDocumentId === sourceId && !reserved.has(entry));
      if (!file) {
        // Kategorie und Name bestimmen hier nur den Speicherpfad der Datei;
        // was die Kopie zeigt (Name, Kategorie, Dateiname, Typ, Groesse),
        // nimmt cloneAttachmentDocument aus der frisch gelesenen Zeile.
        let staged;
        try {
          if (!contents.has(sourceId)) {
            contents.set(sourceId, await readDocumentContent(database, sourceDocument));
          }
          const content = contents.get(sourceId);
          staged = await stageDocumentUpload(database, {
            buffer: content.buffer,
            mime: content.mime,
            category: sourceDocument.category,
            originalName: sourceDocument.original_name,
          });
        } catch (error) {
          // Ist die Quelle waehrend des Lesens oder Bereitstellens verschwunden
          // (oder in Loeschung), ist das dieselbe verweigerte Kopie wie davor;
          // gefragt synchron nach dem await. Sonst bleibt es der Speicherfehler.
          if (!sourceGone()) throw error;
          prepared.push({ request, refused: true, used: false });
          continue;
        }
        stagedClones.push(staged);
        file = { sourceDocumentId: sourceId, staged };
        files.push(file);
      }
      reserved.add(file);
      prepared.push({ request, file, staged: file.staged, used: false });
    }

    const consume = (owner: any, childId: any, sourceDocumentId: any) => {
      const clone = prepared.find((entry) => !entry.used
        && entry.request.owner === owner
        && (owner !== 'detached' || Number(entry.request.childId) === Number(childId))
        && Number(entry.request.sourceDocumentId) === Number(sourceDocumentId));
      if (!clone) throw new ClonePlanChangedError('No staged attachment clone matches the owner.');
      clone.used = true;
      if (clone.refused) return null;
      // KEIN AWAIT ZWISCHEN LESEN UND SCHREIBEN (CLAUDE.md, #1358). Die Quelle
      // und das Recht wurden VOR dem Lesen und Bereitstellen der Datei geprueft;
      // dazwischen lag ein await, in dem die Besitzerin das Dokument privat
      // stellen oder die Freigabe entziehen konnte. Deshalb hier, synchron und
      // in der Transaktion, die Zeile frisch lesen und das Recht neu fragen.
      // Faellt eines weg, entsteht keine Kopie - die bereitgestellte Datei
      // raeumt die Schleife unten weg (`written` bleibt false).
      const fresh = database.prepare('SELECT * FROM family_documents WHERE id = ?').get(sourceDocumentId);
      if (!fresh || !mayClone(sourceDocumentId)) return null;
      clone.written = true;
      return {
        ...clone.request.attachment,
        attachment_document_id: cloneAttachmentDocument(
          database,
          fresh,
          clone.staged,
        ),
      };
    };

    let written: Set<any>;
    let result;
    try {
      result = operation({
        cloneAttachment: (sourceDocumentId: any) =>
          consume('successor', null, sourceDocumentId),
        cloneDetachedAttachment: (childId: any, sourceDocumentId: any) =>
          consume('detached', childId, sourceDocumentId),
      });
      written = new Set(prepared.filter((clone) => clone.written).map((clone) => clone.file));
    } catch (error) {
      if (!(error instanceof ClonePlanChangedError)) throw error;
      // Nach der letzten Runde ist es ein Konflikt mit dem Stand der Serie,
      // kein Serverfehler: 409, gespeichert ist nichts (die Transaktion ist
      // zurueckgerollt), die Kopien raeumt der catch der Route weg, und die
      // Anfrage darf wiederholt werden.
      if (round >= CLONE_PLAN_ROUNDS) {
        throw new CalendarOccurrenceError('The series changed while attachment copies were uploaded.', {
          status: 409,
          code: 'calendar_series_changed',
        });
      }
      // Neu planen gegen die Zeile von jetzt, synchron: braucht sie gar keine
      // Kopie mehr, ist dieser Aufruf schon das Speichern.
      try {
        result = operation({});
        written = new Set();
      } catch (replan) {
        if (!(replan instanceof CalendarAttachmentCloneRequiredError)) throw replan;
        requests = replan.requests;
        continue;
      }
    }
    for (const file of files) {
      const index = stagedClones.indexOf(file.staged);
      if (index >= 0) stagedClones.splice(index, 1);
      if (!written.has(file)) {
        try {
          await cleanupStagedUpload(database, file.staged);
        } catch (cleanupError) {
          log.warn('Unused attachment clone cleanup failed after calendar commit:', cleanupError);
        }
      }
    }
    return result;
  }
}

export async function cleanupCalendarUploads(database: ReturnType<typeof db.get>, uploads: any[]) {
  let firstError = null;
  for (const staged of [...new Set(uploads.filter(Boolean))]) {
    try {
      await cleanupStagedUpload(database, staged);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError) throw firstError;
}

/**
 * A deletion that may need copies: an occurrence that stays behind takes its own
 * copy of the attachment of the series along. The copy belongs to the owner of the
 * source and is for who sees the occurrence, not for who deletes, so the document
 * rights of the request do not matter here. `operation` runs again after the copy
 * and asks for its row and rights itself.
 */
export async function runDeletion(res: any, operation: (cloneOptions: any) => any, answer: (result: any) => void) {
  const staged: any[] = [];
  let result;
  try {
    result = await runWithAttachmentClonePlan(db.get(), staged, operation, { mayClone: () => true });
  } catch (err) {
    if (staged.length > 0) await cleanupCalendarUploads(db.get(), staged);
    if (err instanceof RefusedAfterUploadError) return err.respond(res);
    if (err instanceof CalendarOccurrenceError) return sendCalendarOccurrenceError(res, err);
    if (err instanceof StorageError) return sendStorageError(res, err, 'Calendar attachment storage copy failed.');
    throw err;
  }
  answer(result);
}

export function validateOccurrenceAssignments(database: ReturnType<typeof db.get>, value: any) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null) return { value: [], error: null };
  const ids = Array.isArray(value) ? value : [value];
  if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
    return { value: null, error: 'Assignment: choose people by valid positive user IDs.' };
  }
  if (new Set(ids).size !== ids.length) {
    return { value: null, error: 'Assignment: choose each person at most once.' };
  }
  if (ids.length > 0) {
    const idList = sqlInList(ids);
    const found = (database.prepare(`
      SELECT COUNT(*) AS count FROM users WHERE id IN (${idList.sql})
    `).get(idList.param) as any).count;
    if (Number(found) !== ids.length) {
      return { value: null, error: 'An assigned person no longer exists.' };
    }
  }
  return { value: ids, error: null };
}

/** Wer am Termin steht, so wie es der Schreibvorgang gerade vorfindet. */
export function storedEventAssignees(database: ReturnType<typeof db.get>, eventId: number) {
  return database.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?')
    .all(eventId).map((row: any) => row.user_id);
}

/**
 * Eine Personenwahl, die erst unmittelbar vor dem Schreiben abgelehnt wird
 * (#1207). Eigene Klasse, damit die Catch-Bloecke gestagte Uploads wegraeumen
 * und dann mit ihrer Meldung 400 antworten.
 */
export class NonMemberAssignmentError extends Error {}

/**
 * Neu nur Haushaltsmitglieder, gegen den gespeicherten Stand - gefragt dort,
 * wo geschrieben wird, synchron nach dem letzten await des Handlers.
 */
export function assertNoNewNonMembers(database: ReturnType<typeof db.get>, userIds: any, stored: any) {
  if (userIds === undefined) return;
  const strangers = newNonMembers(database, userIds, { stored });
  if (strangers.length) throw new NonMemberAssignmentError(nonMemberMessage(strangers));
}

/**
 * Eine abgelehnte Personenwahl: gestagte Uploads wegraeumen, dann 400 mit ihrer Meldung.
 */
export async function sendNonMemberAssignment(database: ReturnType<typeof db.get>, res: any, err: any, staged: any[]) {
  if (staged.length > 0) {
    try {
      await cleanupCalendarUploads(database, staged);
    } catch (cleanupError) {
      return sendStorageError(res, cleanupError, 'Calendar attachment storage cleanup failed.');
    }
  }
  return res.status(400).json({ error: err.message, code: 400 });
}

/**
 * Eine Absage, die erst gegen die Zeile beim Schreiben faellt (#2940): der
 * Termin ist weg, nicht mehr sichtbar oder aenderbar, oder eine Pruefung des
 * PUT faellt gegen den neuen Stand anders aus. Eigene Klasse wie die beiden
 * darueber: gestagte Uploads wegraeumen, dann dieselbe Antwort wie vor dem
 * Upload (`respond` ist die Antwortfunktion der Pruefung).
 */
export class RefusedAfterUploadError extends Error {
  respond!: (res: any) => any;

  constructor(respond: (res: any) => any) {
    super('Refused against the row the write found.');
    this.respond = respond;
  }
}

export async function sendRefusalAfterUpload(database: ReturnType<typeof db.get>, res: any, respond: (res: any) => any, staged: any[]) {
  if (staged.length > 0) {
    try {
      await cleanupCalendarUploads(database, staged);
    } catch (cleanupError) {
      return sendStorageError(res, cleanupError, 'Calendar attachment storage cleanup failed.');
    }
  }
  return respond(res);
}

// Ein Termin, den die aufrufende Person nicht sehen darf, existiert fuer sie
// auch zum Aendern und Loeschen nicht (GHSA-fmrw-mmjw-5v9c). PUT und DELETE
// luden den Termin bisher nur per ID: jedes Mitglied konnte einen fremden
// privaten Termin umschreiben, per `visibility: 'all'` sichtbar machen (die
// Antwort des PUT trug schon Titel und Beschreibung) oder loeschen, waehrend
// GET /:id ihn korrekt verbarg. Dieselbe Klausel wie dort, derselbe 404 wie bei
// den Aufgaben - ein 403 verriete, dass es den Termin gibt. Kein Admin-Bypass,
// wie bei jeder Sichtbarkeitsregel (#474).
export function loadVisibleEvent(id: number, req: any): any {
  const me = getUserId(req);
  return db.get().prepare(`
    SELECT e.* FROM calendar_events e
    WHERE e.id = ?
      AND ${visibleWhere('ics_subscriptions', 'e', '?')}
      AND ${visibleWhere('events', 'e', '?')}
  `).get(id, me, me, me);
}

// FREMDE TERMINE NUR LESEN (R23, D5). Ohne `calendar_edit_others` aendert und
// loescht ein Konto nur Termine, die es angelegt hat oder denen es zugewiesen
// ist (Einzelzuweisung `assigned_to` oder `event_assignments`). Gilt fuer jeden
// Schreibweg auf einen bestehenden Termin - auch Einzelausnahmen und Kuerzen
// einer Serie, gemessen an der Serie. Nach `loadVisibleEvent()`: wer den
// Termin nicht sieht, bekommt weiter 404, nie diese 403.
function ownsEvent(event: any, req: any) {
  const me = getUserId(req);
  if (me == null || !event) return false;
  if (Number(event.created_by) === Number(me) || Number(event.assigned_to) === Number(me)) return true;
  // Being named in a birthday is mirrored here so the person filter finds it (#2233). It is no
  // right to change it: the rule is that of the birthday (refuseForeignBirthday, birthdays.js).
  return !!db.get().prepare(`
    SELECT 1 FROM event_assignments ea WHERE ea.event_id = ? AND ea.user_id = ? AND NOT EXISTS (
      SELECT 1 FROM birthdays b JOIN birthday_people p ON p.birthday_id = b.id AND p.user_id = ea.user_id
      WHERE ea.event_id IN (b.calendar_event_id, b.name_day_calendar_event_id) AND b.family_user_id IS NOT ea.user_id
    )
  `).get(event.id, me);
}

export function refuseForeignEvent(req: any, res: any, event: any) {
  if (mayChangeRecord(db.get(), req, 'calendar_edit_others', ownsEvent(event, req))) return false;
  sendNotOwner(res);
  return true;
}

/**
 * DAS RECHT GILT AM SCHREIBEN (#2947). Darf die Anfrage den Termin aendern -
 * mit dem Recht vom Eingang UND mit Rolle und Rechten des Kontos von jetzt
 * (`requestAsOfNow`)? Gefragt nach dem letzten await (Upload, Kopien), im
 * selben synchronen Schritt wie das Schreiben; neu gelesen wird nur enger.
 */
export function mayEditEventNow(req: any, event: any) {
  if (!mayChangeRecord(db.get(), req, 'calendar_edit_others', ownsEvent(event, req))) return false;
  const now = requestAsOfNow(db.get(), req);
  return Boolean(now) && mayChangeRecord(db.get(), now, 'calendar_edit_others', ownsEvent(event, now));
}

/**
 * Der gespeicherte Anhang ist fuer die Anfrage gesperrt - am Eingang ODER jetzt
 * (#2947): das Dokumente-Leserecht gilt am Schreiben wie das Bearbeitungsrecht.
 */
export function attachmentLockedNow(req: any, database: ReturnType<typeof db.get>, storedDocumentId: number | null | undefined) {
  if (storedAttachmentLocked(req, database, storedDocumentId)) return true;
  const now = requestAsOfNow(database, req);
  return !now || storedAttachmentLocked(now, database, storedDocumentId);
}

const CALENDAR_OCCURRENCE_ERRORS: Record<string, string> = {
  calendar_series_not_found: 'Calendar series not found.',
  not_authorized: 'Not authorized to change this calendar series.',
  ineligible_series: 'Occurrence overrides are only available for local series without an active external sync. A local series that already has linked overrides needs its Outlook target calendar switched off first.',
  invalid_recurrence_id: 'The selected occurrence does not belong to this series.',
  malformed_recurrence_id: 'The occurrence key is malformed.',
  ambiguous_recurrence_id: 'Two occurrences of the series fall on this day (clock change); send the exact recurrence_id.',
  invalid_override_fields: 'The occurrence override fields are invalid.',
  invalid_occurrence_interval: 'The end of the occurrence must not lie before its start.',
  calendar_override_orphans: 'This change needs a current confirmation of the affected occurrence overrides (confirmed_orphan_count).',
  calendar_occurrence_route_required: 'Use the occurrence endpoint to change a linked recurring occurrence.',
  empty_successor_series: 'The successor series has no occurrence on or after its start date.',
  invalid_successor_override: 'An occurrence override does not fit the successor series.',
  calendar_series_changed: 'The series changed while attachment copies were uploaded. Nothing was saved; send the request again.',
};

export function sendCalendarOccurrenceError(res: any, error: any) {
  return res.status(error.status).json({
    error: CALENDAR_OCCURRENCE_ERRORS[error.code] || 'The occurrence could not be changed.',
    code: error.status,
    ...(error.conflict ? { conflict: error.conflict } : { reason: error.code }),
    ...(error.orphanedOverrideCount !== undefined
      ? { orphaned_override_count: error.orphanedOverrideCount }
      : {}),
  });
}

/**
 * Die Absage fuer ein verknuepftes Vorkommen (404, 403 oder 400), gebaut aus
 * der Serie, wie sie JETZT steht. Synchron gelesen, damit eine Absage nach
 * einem await beschreibt, was die Pruefung sah (#2956).
 */
export function linkedOccurrenceRefusal(event: any, req: any) {
  const parent = loadVisibleEvent(Number(event.recurrence_parent_id), req);
  if (!parent) {
    return new CalendarOccurrenceError(
      'Calendar series not found.',
      { status: 404, code: 'calendar_series_not_found' },
    );
  }
  const eligibility = isEligibleLocalSeries(
    db.get(),
    parent,
    getUserId(req),
  );
  if (!eligibility.eligible) {
    const unauthorized = eligibility.reason === 'not_authorized';
    return new CalendarOccurrenceError(
      unauthorized ? 'Not authorized.' : 'This calendar series cannot use occurrence overrides.',
      { status: unauthorized ? 403 : 400, code: eligibility.reason },
    );
  }
  return new CalendarOccurrenceError(
    'Use the occurrence endpoint to modify a linked recurring occurrence.',
    { status: 400, code: 'calendar_occurrence_route_required' },
  );
}
