/**
 * Module: Housekeeping - shared helpers
 * Purpose: helpers and constants that more than one part of the housekeeping routes uses.
 *          The routes are in workers, visits, decay-tasks and supplies; index.ts registers
 *          them on the one router.
 */

import * as db from '../../db.js';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { mayReadDocuments } from '../../services/document-links.js';
import { moduleAccessVerdict, MODULE_ACCESS_ALLOW, requestHasCapability, visibleWhere } from '../../authorize/index.ts';
import { tokenAllows } from '../../scopes.js';
import {
  configuredHouseholdTimeZone,
  householdTimeZone,
  isValidTimeZone,
  localToUTCPrecise,
  shiftDateKey,
  storedToInstantMs,
  todayKey,
  utcDateKey,
  utcToWall,
} from '../../utils/timezone.js';
import {
  byCheckInDesc,
  householdMonthOf as householdMonthOfIn,
  householdMonthWindow,
  latestVisit,
} from '../../services/housekeeping-month.js';

// Lese-Rueckfall fuer eine Zeile ohne Farbe - Bestand, deshalb unveraendert.
export const DEFAULT_CALENDAR_COLOR = '#7C3AED';

export function userId(req: any) {
  return req.authUserId || req.session.userId;
}

export function nowIso() {
  return new Date().toISOString();
}

/**
 * Der laufende Monat (YYYY-MM) des Haushalts. `nowIso().slice(0, 7)` war der
 * UTC-Monat: oestlich von UTC zeigte die Uebersicht am Ersten frueh noch den
 * Vormonat, westlich davon am Letzten abends schon den naechsten.
 */
export function currentMonth() {
  return todayKey(db.get()).slice(0, 7);
}

/**
 * Monat eines Besuchs in der Haushaltszone - die Regel steht
 * in services/housekeeping-month.js, weil die Uebersicht dieselbe Frage stellt
 * (#1451). Hier nur mit der Zone des Haushalts als Vorgabe.
 */
export function householdMonthOf(value: string, tz: string = householdTimeZone(db.get())) {
  return householdMonthOfIn(value, tz);
}

/**
 * Die Besuche EINES Haushaltsmonats lesen: `start`/`end` sind das SQL-Fenster
 * mit Rand, `keep` siebt danach auf den Monat aus. Die genauen Grenzen als
 * Textvergleich tragen nur die Instant-Form von `check_in` - eine zonenlose
 * Zeile stand in den Monatslisten im Nachbarmonat, waehrend Monatsgrafik und
 * Uebersicht sie richtig einordneten (services/housekeeping-month.js).
 */
export function monthVisits(monthValue: string, tz: string = householdTimeZone(db.get())) {
  return {
    ...householdMonthWindow(monthValue, tz),
    keep: (row: any) => householdMonthOfIn(row.check_in, tz) === monthValue,
    // Die Reihenfolge der Listen: nach Zeitpunkt, nicht nach Text.
    order: byCheckInDesc(tz),
  };
}

/**
 * Der heutige Tag der Haushaltshilfe und seine Grenzen (#1556).
 *
 * Welche Uhr gilt, der Reihe nach:
 *   1. die eingestellte Haushaltszone. Dann zaehlt nichts, was der Client
 *      schickt: eine Oberflaeche aus dem Cache des Service Workers schickt noch
 *      Tag und Offset ihres GERAETS, und ein Geraet auf Reisen legte den
 *      Check-in um 00:30 im Haushalt auf den Vortag.
 *   2. ohne Einstellung die Zone, in der die Oberflaeche anzeigt (`timezone`) -
 *      dann die des Browsers, wie ueberall in der Anzeige
 *      (public/shared/timezone.ts). `TZ` des Servers sagt nichts darueber, wo der
 *      Haushalt lebt, im Container ist es meist UTC.
 *   3. eine aeltere Oberflaeche ohne `timezone`: ihr `local_date` mit ihrem
 *      `timezone_offset_minutes`, wie bisher. Der Offset ist der von JETZT und
 *      verschiebt an Umstelltagen eine Grenze um eine Stunde - das endet mit
 *      dem naechsten Laden der Seite.
 *   4. sonst die Uhr des Servers (`householdTimeZone`); ein `local_date` eines
 *      API-Aufrufs bleibt dann der Tag.
 *
 * @param {object} [source]  req.query bzw. req.body
 * @param {Date} [now]
 * @returns {{localDate: string, timeZone?: string, timezoneOffsetMinutes?: number}}
 */
export function localDayContext(source: Record<string, any> = {}, now: Date = new Date()) {
  const database = db.get();
  const configured = configuredHouseholdTimeZone(database);
  const clientZone = isValidTimeZone(source.timezone) ? source.timezone : null;
  const clientDate = typeof source.local_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(source.local_date)
    ? source.local_date
    : null;
  const rawOffset = source.timezone_offset_minutes;
  const offset = rawOffset === undefined || rawOffset === null || rawOffset === '' ? NaN : Number(rawOffset);
  if (!configured && !clientZone && clientDate && Number.isFinite(offset)) {
    return { localDate: clientDate, timezoneOffsetMinutes: offset };
  }
  const timeZone = configured ?? clientZone ?? householdTimeZone(database);
  const today = utcToWall(now.toISOString(), timeZone)?.date ?? utcDateKey(now);
  return { localDate: configured || clientZone ? today : (clientDate ?? today), timeZone };
}

/**
 * A worker or a visit without billing (#1704). The serializers answer such a row
 * with no rate, no amount and no payment (`null`, never 0), and the write routes
 * take no amount for it. Its stored amounts are 0, so plain sums need no question.
 * The visit keeps its own `rate_type`: switching the worker changes no record.
 */
export function isUnbilled(row: any) {
  return row?.rate_type === 'none';
}

// `receipts` ist das Urteil aus `receiptAccess(req)`; ohne es bleibt der Beleg
// maskiert (#1358). Der Name steht nur in Liste und Bericht, die ID ueberall.
//
// Dasselbe Urteil traegt `amounts` (R20): ohne `housekeeping_view_amounts`
// sind Satz, Extras, Zahlungsstand und die Zahlungsaufgabe `null` - nicht 0,
// denn 0 waere eine falsche Auskunft ("unbezahlt, kostet nichts").
export function publicSession(row: any, receipts: Record<string, any> = MASKED_RECEIPTS) {
  if (!row) return null;
  const { receipt_document_id: receiptDocumentId, has_receipt: hasReceipt } = receipts.view(row);
  const amounts = receipts.amounts === true && !isUnbilled(row);
  return {
    id: row.id,
    worker_id: row.worker_id ?? null,
    calendar_event_id: row.calendar_event_id ?? null,
    payment_task_id: amounts ? (row.payment_task_id ?? null) : null,
    receipt_document_id: receiptDocumentId,
    has_receipt: hasReceipt,
    check_in: row.check_in,
    check_out: row.check_out,
    daily_rate: amounts ? Number(row.daily_rate || 0) : null,
    extras: amounts ? Number(row.extras || 0) : null,
    paid_at: amounts ? (row.paid_at ?? null) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    rate_type: row.rate_type || 'daily',
    hourly_rate: amounts ? Number(row.hourly_rate || 0) : null,
    minutes_worked: row.minutes_worked ?? null,
  };
}

/**
 * @param {object} row  housekeeping_decay_tasks-Zeile
 * @param {string} tz   IANA-Zone aus householdTimeZone(); der Aufrufer loest
 *        sie einmal je Anfrage auf, nicht je Zeile
 * @param {Date} [now]
 */
function taskUrgency(row: any, tz: string, now: Date = new Date()) {
  const frequencyDays = Math.max(1, Number(row.frequency_days || 1));
  // `last_completed` fuehrt zwei Formen (#1364): Instants mit `Z` - von
  // `/complete` und aus umgerechneter Offset-Eingabe - und zonenlose Werte aus
  // der API, die Wanduhrzeit des Haushalts meinen. `new Date()` las die
  // zonenlosen in der Zone des SERVERS; `storedToInstantMs()` liest sie in der
  // des Haushalts und laesst Instants, was sie sind.
  const completedMs = row.last_completed ? storedToInstantMs(row.last_completed, tz) : null;
  const completed = completedMs === null ? null : new Date(completedMs);
  if (!completed || Number.isNaN(completed.getTime())) {
    return { urgency: Number.MAX_SAFE_INTEGER, status: 'overdue', due_date: null };
  }

  // Tage sind Tage des Haushalts. `setDate()`/`getDate()` rechneten in der
  // Zone des SERVERS: bei einem UTC-Container und einem Haushalt in Berlin
  // stand eine kurz nach Mitternacht erledigte Aufgabe einen Tag zu frueh auf
  // "heute" bzw. "ueberfaellig".
  const completedWall = utcToWall(completed.toISOString(), tz)!;
  const dueDay = shiftDateKey(completedWall.date, frequencyDays);
  const today = utcToWall(now.toISOString(), tz)!.date;
  const due = new Date(localToUTCPrecise(`${dueDay}T${completedWall.time}`, tz));
  const elapsedDays = Math.max(0, (now.getTime() - completed.getTime()) / 86_400_000);
  const urgency = elapsedDays / frequencyDays;

  let status = 'ok';
  if (today > dueDay) status = 'overdue';
  else if (today === dueDay) status = 'today';

  return { urgency, status, due_date: due.toISOString() };
}

export function publicDecayTask(row: any, tz: string) {
  const computed = taskUrgency(row, tz);
  return {
    id: row.id,
    name: row.name,
    area: row.area,
    frequency_days: row.frequency_days,
    last_completed: row.last_completed,
    urgency: computed.urgency === Number.MAX_SAFE_INTEGER ? null : Number(computed.urgency.toFixed(3)),
    urgency_status: computed.status,
    due_date: computed.due_date,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// "Die spaeteste" ist ueberall der spaeteste ZEITPUNKT (`latestVisit`), nicht
// der groesste Text: in `check_in` stehen Schreibweisen nebeneinander, die als
// Text anders sortieren als auf der Uhr (services/housekeeping-month.js).
export function loadOpenSession(workerId: number | null = null) {
  const tz = householdTimeZone(db.get());
  if (workerId) return latestVisit(db.get(), tz, 'check_out IS NULL AND worker_id = ?', [workerId]);
  return latestVisit(db.get(), tz, 'check_out IS NULL');
}

export function loadWorker() {
  return loadWorkers()[0] ?? null;
}

export function loadWorkers() {
  return db.get().prepare(`
    SELECT hw.*,
           u.username,
           u.display_name,
           u.avatar_color,
           u.avatar_data,
           c.phone,
           c.email,
           b.birth_date,
           b.year_unknown AS birth_year_unknown
    FROM housekeeping_workers hw
    JOIN users u ON u.id = hw.user_id
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    ORDER BY u.display_name COLLATE NOCASE ASC
  `).all();
}

export function reconcilePaymentTasks(database: ReturnType<typeof db.get> = db.get()) {
  database.prepare(`
    UPDATE housekeeping_work_sessions
    SET paid_at = COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    WHERE payment_task_id IS NOT NULL
      AND paid_at IS NULL
      AND EXISTS (
        SELECT 1 FROM tasks
        WHERE tasks.id = housekeeping_work_sessions.payment_task_id
          AND tasks.status = 'done'
      )
  `).run();
}

export function loadWorkerById(workerId: number | null) {
  return db.get().prepare(`
    SELECT hw.*,
           u.username,
           u.display_name,
           u.avatar_color,
           u.avatar_data,
           c.phone,
           c.email,
           b.birth_date,
           b.year_unknown AS birth_year_unknown
    FROM housekeeping_workers hw
    JOIN users u ON u.id = hw.user_id
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    WHERE hw.id = ?
  `).get(workerId);
}

// `viewer` ist das Urteil aus `receiptAccess(req)`. Ohne `amounts` bleibt die
// Zahl der Besuche - sie ist keine Geldangabe -, die Summen werden `null`.
export function monthlySummary(monthValue: string = currentMonth(), viewer: Record<string, any> = MASKED_RECEIPTS) {
  const { start, end, keep } = monthVisits(monthValue);
  const rows = db.get().prepare(`
    SELECT check_in, daily_rate, extras
    FROM housekeeping_work_sessions
    WHERE check_in >= ? AND check_in < ?
  `).all(start, end).filter(keep);
  const dailyTotal = rows.reduce((sum: any, row: any) => sum + Number(row.daily_rate || 0), 0);
  const extrasTotal = rows.reduce((sum: any, row: any) => sum + Number(row.extras || 0), 0);

  const amounts = viewer?.amounts === true;
  return {
    month: monthValue,
    session_count: rows.length,
    daily_total: amounts ? dailyTotal : null,
    extras_total: amounts ? extrasTotal : null,
    total_amount: amounts ? dailyTotal + extrasTotal : null,
  };
}

// Praesentationsfelder je Besuch (#1136, #1135): die Seite zeigt Bearbeiten,
// Loeschen und "Zahlung zuruecknehmen" nur, wenn der Server es anbietet, statt
// die Admin-Regel selbst nachzubauen. `can_edit`/`can_delete` lesen DIESELBE
// Funktion wie assertMayTouchSettled - aendert sich die Regel, wandern Sperre
// und Anzeige zusammen. Die Routen pruefen beim Schreiben trotzdem selbst: die
// Felder sind ein Hinweis fuer die Oberflaeche, keine Berechtigung.
//
// Dazu die beiden Schreibgrenzen VOR den Routen, beide aus server/index.js und
// mit derselben Pruefung, kein Nachbau: die Modulrechte eines Mitglieds
// (moduleAccessVerdict; Housekeeping nur zum Lesen) und die Scopes eines
// API-Tokens (tokenAllows; ein housekeeping:read-Token darf nicht schreiben,
// auch wenn sein Nutzer es duerfte). Wer an GET /visits herankommt, aber an
// einer der beiden scheitert, bekommt keine Aktion angeboten - auch nicht das
// Bezahlen (`can_mark_paid`).
export function mayWriteHousekeeping(req: any) {
  if (moduleAccessVerdict(req.sessionModuleAccess, 'housekeeping', 'write') !== MODULE_ACCESS_ALLOW) return false;
  if (req.authMethod === 'api_token' && req.authScopes != null) {
    return tokenAllows(req.authScopes, 'housekeeping', 'write');
  }
  return true;
}

// LOEHNE, ZAHLUNGEN UND BETRAEGE SIND EINE EIGENE FRAGE (R20). Das Modulrecht
// sagt, ob jemand die Haushaltshilfe sieht und bedient; die Capability
// `housekeeping_view_amounts` sagt, ob er dabei Geld sieht. Neue Kinderkonten
// starten ohne sie (CHILD_START_PERMISSIONS in server/authorize/catalog.ts).
// Das Urteil reist im selben Objekt wie das zum Beleg (`receiptAccess`), weil
// es an genau denselben Serialisierern haengt - und ein Serialisierer, der es
// nicht bekommt, gibt wie beim Beleg nichts heraus (MASKED_RECEIPTS).
function mayViewAmounts(req: any) {
  return requestHasCapability(db.get(), req, 'housekeeping_view_amounts');
}

// DER BELEG GEHOERT DEM DOKUMENTE-MODUL, NICHT DEM BESUCH (#1358).
//
// Der Besuch bleibt beim Quellmodul housekeeping (docs/DECISIONS.md: automatische
// Folgeeintraege folgen dem Quellmodul), sein Beleg ist aber eine Zeile aus
// family_documents. Der Pfad-Guard in server/index.js urteilt am ersten
// Segment und fragt hier deshalb nie nach `documents`. Vorher gingen Name und
// ID an jeden Leser von housekeeping - bei `documents: none`, mit einem Token
// ohne documents-Scope oder bei einem fremden privaten Dokument. Dass die Seite
// den Namen bei `none` nicht zeichnet, ist eine Darstellungsentscheidung, die
// API beantwortet die Frage am Browser vorbei.
//
// EIN Urteil fuer Name UND ID, aus den geteilten Stellen und ohne Nachbau: die
// Modulachse (`mayReadDocuments` aus services/document-links.js: Mitgliedsrecht
// UND Token-Scope, dieselbe Frage wie bei Budget, Ausgaben und Inventar) und die
// Sichtbarkeit des einzelnen Dokuments (`documentVisibleSql`, dieselbe Regel
// wie im Dokumente-Modul). Wer durchfaellt, bekommt `null` fuer beide - auch die
// ID verraet sonst, dass es ein Dokument dieser Nummer gibt (authorize/rows/documents.ts).
// Uebrig bleibt `has_receipt`, eine Aussage ueber den Besuch - aber nur fuer
// wer Dokumente lesen darf. Ohne dieses Recht ist es `null` wie `attachments`
// bei Budget, Ausgaben und Inventar und `document_count` bei Aufgaben: kein
// Beleg und kein Hinweis darauf (#1358, einheitlich seit dem 22.09.).
//
// Das Urteil entsteht einmal je Anfrage und geht an `publicSession()`; wer es
// nicht mitgibt, bekommt die maskierte Form. Ein kuenftiger Serialisierer, der
// es vergisst, leakt deshalb nichts.
export function receiptAccess(req: any) {
  const hidden = !mayReadDocuments(req);
  const viewer = userId(req);
  const names = new Map();
  const load = (ids: any) => {
    const wanted = [...new Set(ids.filter((id: any) => Number.isInteger(id) && id > 0 && !names.has(id)))];
    // Die Modulachse steht nur hier: ohne Dokumentenzugriff wird nichts
    // geladen, und ein nicht geladenes Dokument ist fuer `visible()` unsichtbar.
    if (hidden || !wanted.length) return;
    for (const id of wanted) names.set(id, undefined);
    const idList = sqlInList(wanted as number[]);
    const rows = db.get().prepare(`
      SELECT d.id, d.name FROM family_documents d
      WHERE d.id IN (${idList.sql}) AND ${visibleWhere('documents', 'd', '@userId')}
    `).all(idList.param, { userId: viewer });
    for (const row of rows) names.set(row.id, row.name);
  };
  const visible = (id: any) => {
    if (id == null) return false;
    load([id]);
    return names.get(id) !== undefined;
  };
  return {
    /** Darf diese Anfrage Loehne, Zahlungen und Betraege sehen (R20)? */
    amounts: mayViewAmounts(req),
    /** Laedt die Belege einer Liste in einer Abfrage statt je Zeile. */
    preload(rows: any) {
      load(rows.filter(Boolean).map((row: any) => row.receipt_document_id));
      return this;
    },
    /** Darf diese Anfrage auf das Dokument als Beleg zugreifen? */
    visible,
    view(row: any) {
      const id = row.receipt_document_id ?? null;
      const seen = visible(id);
      return {
        receipt_document_id: seen ? id : null,
        receipt_document_name: seen ? names.get(id) : null,
        has_receipt: hidden ? null : id != null,
      };
    },
  };
}

// Die Form ohne Urteil: nichts vom Dokument, auch nicht, ob es einen Beleg gibt.
export const MASKED_RECEIPTS = Object.freeze({
  amounts: false,
  view: () => ({
    receipt_document_id: null,
    receipt_document_name: null,
    has_receipt: null,
  }),
});
