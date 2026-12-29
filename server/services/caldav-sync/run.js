// --------------------------------------------------------
// Sync-Läufe: der volle Abgleich (sync/runSync), das Ausliefern wartender
// Änderungen (flushOutbound) und der Status.
// Überblick und Schichtung: server/services/caldav-sync.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { upsertExternalCalendar } from '../external-calendars.js';
import { forgetLegacyColorSnapshot, legacyColorCutoff } from '../legacy-color-snapshot.js';
import {
  assignNewOverride, calendarDefaultAssignees, reassignDefaultOnCalendarMove,
} from '../sync-assignment.js';
import { pruneDeletedEvents } from '../calendar-prune.js';
import { assertUploadNotesReadable } from '../caldav-upload-attempts.js';
import * as outbound from '../calendar-outbound/index.js';
import {
  processPendingDeletions, processPendingUpdates, flushAccount, ObjectIndex,
} from '../caldav-outbound.js';
import { runSerializedDb } from '../../utils/sync-lock.js';
import {
  createCalDAVClient, supportsComponent, withAccountOrigin,
} from '../../utils/caldav-client.js';
import { authoredAfterInbound } from '../outbound-dtstart.js';
import { icsReading, isEcho } from '../outbound-echo.js';
import { followInboundStartChange } from '../calendar-occurrence-overrides.js';
import { startReread, storeImportedExceptions } from '../imported-occurrence-key.js';
import { parseICS, normalizeRecurrenceOverrides, providerStatusOf } from '../ics-parser.js';
import { uploadedRowRule, legacyHealState } from './legacy.js';
import {
  selectionOf, reportWaitingDeletions, localUploadsOf, rememberCalendarWritability,
  uploadWaitingEvents,
} from './uploads.js';
import { getAllAccounts } from './accounts.js';
import {
  NOTHING_LISTED, fetchFailureOf, outboundFailureOf, outcomeFields, recordOutcome, settleOutcome, syncFailureOf,
} from '../caldav-outcome.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('CalDAV');

/**
 * Die Adressen, an die dieses Konto gezielte Anfragen stellen darf: sein Server
 * und die Kalender seiner Auswahl (`withAccountOrigin`, #1860).
 * @param {Connection} conn
 */
function accountUrls(conn, account) {
  return [
    account.caldav_url,
    ...conn.prepare(
      'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ?'
    ).all(account.id).map((r) => r.calendar_url),
  ];
}

// --------------------------------------------------------
// Sync
// --------------------------------------------------------

// Beim Inbound-Sync werden Kalenderobjekte synchron geparst und in die (synchrone)
// node:sqlite-DB geschrieben. Damit ein großer Kalender den Event-Loop nicht für die
// gesamte Dauer blockiert (App friert beim Navigieren ein, #519), wird nach je
// YIELD_EVERY verarbeiteten Objekten kurz an den Event-Loop zurückgegeben.
const YIELD_EVERY = 50;

/** Echter tsdav-Client für einen Account; in Tests durch eine Factory ersetzbar. */
const defaultClientFactory = createCalDAVClient;

/**
 * Ein Sync-Lauf, serialisiert gegen den Sofortversuch und gegen sich selbst
 * (#593): beide führen dieselbe ausgehende Buchhaltung, und ein Tick, der in
 * einen laufenden Durchgang hineinliefe, läse deren Zwischenstand.
 */
export async function sync(opts = {}) {
  return runSerializedDb('caldav', 'sync', (conn) => runSync(conn, opts));
}

/** @param {Connection} conn */
async function runSync(conn, { createClient } = {}) {
  // Was keinem Konto gehört, wird nie gesendet (#1860), darf aber auch nicht
  // still liegen bleiben: ein Löschauftrag ohne Konto fällt, eine wartende
  // Bearbeitung ohne Konto zählt einen Versuch und wird am Ende aufgegeben.
  // Vor der Kontoschleife und auch ohne Konten: einmal je Lauf.
  outbound.dropDeletionsWithoutAccount(conn);
  outbound.ageUpdatesWithoutAccount(conn);

  const accounts = getAllAccounts(conn);

  if (accounts.length === 0) {
    log.debug('No CalDAV accounts configured.');
    return { success: true, syncedAccounts: 0, syncedEvents: 0, failedAccounts: [] };
  }

  // Without a selected calendar there is nothing to fail (#3530): an earlier failure goes,
  // and a refused sign-in of this run does not count.
  const unused = new Set();
  for (const account of accounts) {
    const enabled = conn.prepare(
      'SELECT 1 FROM caldav_calendar_selection WHERE account_id = ? AND enabled = 1 LIMIT 1'
    ).get(account.id);
    if (enabled) continue;
    unused.add(account.id);
    recordOutcome(conn, account.id, 'sync', null);
  }

  // Client-Factory injizierbar (Tests), Default = echter tsdav-Client.
  const makeClient = createClient || defaultClientFactory;

  let totalSyncedEvents = 0;
  // Getrennt von totalSyncedEvents: gesehen ist nicht geändert. Ein Kalender mit
  // 47 Terminen liefert bei jedem Lauf 47 gesehene Events, aber im Regelfall
  // null geänderte - und nur letzteres ist eine Meldung im Standard-Log wert.
  let totalChangedEvents = 0;
  let successfulAccounts = 0;
  /** @type {import('../caldav-outcome.js').FailedAccount[]} */
  const failedAccounts = [];

  const inbound = prepareInbound(conn);

  for (const account of accounts) {
    try {
      const counts = await syncAccount(account, makeClient, inbound);
      if (!counts) continue;
      settleOutcome(conn, account, 'sync', counts.failure, failedAccounts);
      if (counts.skipped) continue;

      totalSyncedEvents  += counts.eventCount;
      totalChangedEvents += counts.changedCount;
      successfulAccounts++;

      log.debug(
        `Account ${account.id} sync complete: ${counts.eventCount} events seen, ` +
        `${counts.changedCount} changed` +
        `${counts.deletedCount > 0 ? ` (${counts.deletedCount} deleted)` : ''}.`
      );
    } catch (/** @type {any} */ err) {
      log.error(`Sync failed for account ${account.id}:`, err.message);
      if (!unused.has(account.id)) settleOutcome(conn, account, 'sync', syncFailureOf(err), failedAccounts);
      // Continue with next account (don't abort entire sync)
    }
  }

  // Die Zusammenfassung gehört nur ins Standard-Log, wenn der Lauf den lokalen
  // Stand tatsächlich verändert hat. Ein Tick, der einen unveränderten Kalender
  // bloß erneut abruft, bleibt damit ebenso still wie einer ohne aktivierte
  // Kalender; Fehler melden sich ohnehin einzeln über log.error.
  const summary = `CalDAV sync complete: ${successfulAccounts}/${accounts.length} accounts, `
    + `${totalSyncedEvents} events seen, ${totalChangedEvents} changed.`;
  if (totalChangedEvents > 0) log.info(summary);
  else log.debug(summary);

  // `success` stays true for callers from before #3530; how each account went stands in `failedAccounts`.
  return {
    success: true,
    syncedAccounts: successfulAccounts,
    syncedEvents: totalSyncedEvents,
    failedAccounts,
  };
}

/**
 * @typedef {any} SyncAccountRow  Zeile aus caldav_accounts (getAllAccounts typt sie nicht)
 * @typedef {any} ServerCalendar  Kalender aus der Auflistung des Servers (tsdav)
 * @typedef {any} CalendarObject  Kalenderobjekt aus dem Abruf (tsdav: url, etag, data)
 * @typedef {any} InboundEvent  Termin aus parseICS/normalizeRecurrenceOverrides
 * @typedef {ReturnType<typeof prepareInbound>} InboundStatements
 */

/**
 * Was die Termine eines Kontos im Lauf zusammentragen.
 * @typedef {object} AccountState
 * @property {SyncAccountRow} account
 * @property {any} heal  legacyHealState(), null ohne Heilung
 * @property {Set<string>} coloredUids
 * @property {Set<number>} changedIds
 * @property {number} eventCount
 * @property {number} changedCount
 * @property {Set<string>} accountUids
 * @property {ObjectIndex} objectIndex
 * @property {ReturnType<typeof outbound.pendingDeletionGuard>} awaitsDeletion
 */

/**
 * Was ein Kalender beiträgt; Index und Heilung gelten erst, wenn er ganz gelesen ist.
 * @typedef {object} CalendarState
 * @property {any} selCal  Zeile aus caldav_calendar_selection
 * @property {number} calRefId
 * @property {number[]} calDefaultAssignees
 * @property {Set<string>} calendarUids
 * @property {Array<() => void>} indexHere
 * @property {Map<number, {uid: string, color: string}>} healHere
 */

/**
 * Hot-Path-Statements einmal vorbereiten statt pro Event neu (#519): das spart bei
 * großen Kalendern spürbar Zeit und verkürzt damit das synchrone Verarbeitungsfenster.
 * Gilt für alle Konten eines Laufs.
 * @param {Connection} conn
 */
function prepareInbound(conn) {
  const selEventsWithUid = conn.prepare(`
    SELECT id, outbound_dirty, calendar_ref_id, start_datetime, end_datetime, all_day, color, color_modified,
           caldav_account_id, external_object_url, recurrence_rule, tzid, series_authored, outbound_snapshot
    FROM calendar_events
    WHERE external_calendar_id = ? AND external_source = 'caldav'
    ORDER BY id
  `);
  // Eine Zeile ohne Konto an dieses Konto binden. Die Bedingungen stehen im
  // UPDATE selbst, damit zwischen Prüfen und Schreiben nichts liegt:
  //   - nichts wartet an ihr (eine Bearbeitung oder ein Umzug ginge sonst an
  //     das Konto, das zufällig zuerst ihre UID liefert);
  //   - sie ist nicht für ein ANDERES Konto bestimmt. Ein Ziel, dessen Konto
  //     es nicht mehr gibt, bestimmt nichts: `target_caldav_account_id` trägt
  //     keinen Fremdschlüssel und überlebt sein Konto.
  const claimEvent = conn.prepare(`
    UPDATE calendar_events SET caldav_account_id = ?
    WHERE id = ? AND external_source = 'caldav' AND caldav_account_id IS NULL
      AND outbound_dirty = 0 AND outbound_move_to IS NULL
      AND (target_caldav_account_id IS NULL OR target_caldav_account_id = ?
           OR NOT EXISTS (SELECT 1 FROM caldav_accounts a WHERE a.id = calendar_events.target_caldav_account_id))
  `);
  /**
   * EINE ZEILE JE UID, DAS ERSTE KONTO BESITZT SIE (#1860). Welche Zeile gehört
   * zu dieser UID, wenn `accountId` sie liefert?
   *
   *   - die eigene: sie wird aktualisiert;
   *   - die eines ANDEREN Kontos: `false`. Dieses Konto legt keine zweite an,
   *     übernimmt, ändert und entfernt die bestehende nicht. Dieselbe UID ist
   *     fast immer derselbe Termin (ein geteilter Kalender, eine Einladung bei
   *     beiden Eltern), und der soll einmal im Kalender stehen. Fällt das
   *     besitzende Konto weg oder liefert es die UID nicht mehr, ist die Zeile
   *     beim nächsten Abruf frei bzw. fort;
   *   - eine ohne Konto: sie wird übernommen, wenn `claimEvent` es zulässt,
   *     sonst `false` - nicht übernommen und nicht verdoppelt;
   *   - keine: `null`, der Aufrufer legt sie an.
   *
   * Unter mehreren Zeilen zählt zuerst die mit genau dieser Objektadresse.
   */
  const rowForUid = (uid, objectUrl, accountId) => {
    const rows = selEventsWithUid.all(uid);
    if (rows.length === 0) return null;
    const addressFirst = (list) => [...list].sort(
      (a, b) => Number(b.external_object_url === objectUrl) - Number(a.external_object_url === objectUrl)
    );
    const own = rows.filter((row) => row.caldav_account_id === accountId);
    if (own.length) return addressFirst(own)[0];
    if (rows.some((row) => row.caldav_account_id != null)) return false;
    for (const row of addressFirst(rows)) {
      if (claimEvent.run(accountId, row.id, accountId).changes > 0) {
        log.info(`Event ${row.id} (${uid}) had no account and now belongs to account ${accountId}.`);
        return { ...row, caldav_account_id: accountId };
      }
    }
    return false;
  };
  // Der Vergleich in der WHERE-Klausel hält das Statement von Schreibvorgängen
  // ab, die nichts ändern: ohne ihn meldet SQLite auch bei identischen Werten
  // changes = 1, sodass sich ein Tick über einen unveränderten Kalender nicht
  // von einem mit echten Änderungen unterscheiden lässt. Nebeneffekt: der
  // Normalfall (nichts hat sich geändert) erzeugt keine WAL-Writes mehr.
  // `IS NOT` statt `<>`, weil der Vergleich NULL-sicher sein muss, und die
  // beiden abgeleiteten Spalten wiederholen ihren SET-Ausdruck, damit eine
  // lokale Umfärbung (color_modified) bzw. ein fehlendes obj.url nicht als
  // Unterschied zählt. Die Bindings der SET-Liste kommen dafür ein zweites Mal.
  //
  // Die Farbe gattert auf `color_modified`, NICHT auf `user_modified` (#899):
  // letzteres wird bei jeder Bearbeitung gesetzt, eine Titeländerung hätte die
  // Farbspalte also für immer eingefroren und eine Umfärbung auf dem Server
  // wäre nie mehr angekommen.
  const updEvent = conn.prepare(`
    UPDATE calendar_events
    SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
        all_day = ?, location = ?, recurrence_rule = ?, tzid = ?,
        color = CASE WHEN color_modified = 0 THEN ? ELSE color END,
        calendar_ref_id = ?,
        external_object_url = COALESCE(?, external_object_url),
        series_authored = ?
    WHERE id = ?
      AND (   title               IS NOT ?
           OR description         IS NOT ?
           OR start_datetime      IS NOT ?
           OR end_datetime        IS NOT ?
           OR all_day             IS NOT ?
           OR location            IS NOT ?
           OR recurrence_rule     IS NOT ?
           OR tzid                IS NOT ?
           OR color               IS NOT CASE WHEN color_modified = 0 THEN ? ELSE color END
           OR calendar_ref_id     IS NOT ?
           OR external_object_url IS NOT COALESCE(?, external_object_url)
           OR series_authored     IS NOT ?
          )
  `);
  // Eingebrannte Kalenderfarbe aus der Zeit vor #891 loesen (#1270). Bis
  // v2.48 schrieb der Import die Farbe des Kalenders in die Eigenfarb-Spalte,
  // und Migration 167 hat jede damals schon bearbeitete Zeile als "lokal
  // umgefaerbt" uebernommen (color_modified = user_modified). Seitdem gewinnt
  // diese geerbte Farbe dauerhaft gegen die der zugewiesenen Person - und nach
  // einem Umzug in einen anderen Kalender ist es sogar die Farbe des ALTEN.
  //
  // DAS KEHRT DIE ABWAEGUNG VON MIGRATION 167 UM, und zwar nur hier. Die
  // Migration hat alle bearbeiteten Zeilen geschuetzt, weil sie eine
  // eingebrannte Farbe von einer bewusst gewaehlten nicht trennen konnte: sie
  // sah nur die Zeile. Der Sync sieht mehr. Seit #897/#899 schreibt der
  // Ausgang eine in Yuvomi gewaehlte Farbe als COLOR-Zeile auf den Server, und
  // der Inbound liest sie als Eigenfarbe - eine Farbe, die dem Termin wirklich
  // gehoert, steht also am VEVENT. Fehlt dort die COLOR-Zeile und ist der
  // gespeicherte Wert genau die Farbe eines Kalenders DIESES Kontos, bleibt als
  // Herkunft praktisch nur der alte Import. Der Farbwaehler bietet nur die
  // feste Palette an; eine bewusste Wahl trifft einen Kalenderwert also nur
  // zufaellig.
  //
  // EINE FEST BEGRENZTE ZEIT JE KONTO (LEGACY_HEAL_DAYS ab seinem ersten Lauf
  // nach dem Update), nicht fuer immer: es ist eine Reparatur von Altlasten,
  // und jeder weitere Lauf truege nur das Fehlalarm-Risiko weiter. Geheilt
  // wird erst, wenn alle Kalender des Laufs gelesen sind: ein Termin, der beim
  // Umzug kurz in zwei Kalendern steht, gehoert sich selbst, sobald IRGENDEINE
  // Kopie eine COLOR-Zeile traegt - die Reihenfolge der Kalender darf das
  // Ergebnis nicht bestimmen.
  //
  // `user_modified = 1`: nur diese Zeilen hat Migration 167 als "umgefaerbt"
  // uebernommen. Ein alter lokaler Termin, der jetzt hochgeladen wird, bleibt
  // bei 0 und ist kein Kandidat. Bearbeitet ihn danach jemand, setzt die Route
  // user_modified = 1 (routes/calendar/crud/events.ts) - dann kann er geheilt werden,
  // sofern er vor dem Fix entstand und der Server ihn ohne COLOR-Zeile
  // zurueckgibt. Das ist hingenommen: die Bearbeitung schickt seine Farbe als
  // COLOR-Zeile hinaus, und behaelt der Server sie, gehoert sie dem Termin.
  // Geheilt wird zum Zustand "nie eine gelernt" (color_modified = 0), damit
  // der Ausgang auf dem Server nichts loescht.
  //
  // NUR ZEILEN, DIE AELTER SIND ALS DER FIX. Eingebrannt hat allein der Import
  // vor #891, und #891 kam mit Migration 166. Eine Zeile, die nach deren
  // `applied_at` angelegt wurde, hat nie eine geerbte Farbe bekommen - auch
  // nicht auf einem Konto, das zwischen v2.49 und diesem Update angelegt
  // wurde, und auch nicht nach einem Loeschen und Neuanlegen des Kontos. Ohne
  // `schema_migrations` (nur in gekuerzten Test-Fixtures, nie nach
  // `migrate()`) gilt keine Altersgrenze.
  //
  // `<=`, nicht `<`: beide Zeitstempel haben nur Sekunden. Eine Zeile aus der
  // Sekunde der Migration kann noch vom alten Import stammen. Eine Zeile NACH
  // dem Fix in derselben Sekunde muesste importiert UND von Hand bearbeitet
  // (user_modified = 1) UND auf eine Kalenderfarbe umgefaerbt sein - in einer
  // Sekunde, in der der Server gerade erst migriert hat.
  const legacyCutoff = legacyColorCutoff(conn);
  const healBurntInColor = conn.prepare(`
    UPDATE calendar_events SET color = NULL, color_modified = 0
    WHERE id = ? AND color_modified = 1 AND user_modified = 1
      AND outbound_dirty = 0 AND outbound_move_to IS NULL AND lower(color) = lower(?)
      AND ${uploadedRowRule('calendar_events.')}
      AND (? IS NULL OR datetime(created_at) <= datetime(?))
  `);
  const insEvent = conn.prepare(`
    INSERT INTO calendar_events
      (title, description, start_datetime, end_datetime, all_day,
       location, color, external_calendar_id, external_source, recurrence_rule, tzid, calendar_ref_id, created_by,
       external_object_url, caldav_account_id, provider_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'caldav', ?, ?, ?, ?, ?, ?, ?)
  `);
  // Die Absage des Anbieters (#2499), bei jedem Abruf, auch zurueck auf
  // CONFIRMED oder NULL - sonst bliebe ein wieder zugesagter Termin stumm.
  // Der Vergleich haelt unveraenderte Laeufe ohne Schreibvorgang.
  const updProviderStatus = conn.prepare(`
    UPDATE calendar_events SET provider_status = ?
    WHERE id = ? AND provider_status IS NOT ?
  `);
  // Die Serie einer neu angelegten Ausnahme (#2202), im selben Konto.
  const selSeriesRow = conn.prepare(`
    SELECT id FROM calendar_events
    WHERE external_calendar_id = ? AND external_source = 'caldav' AND caldav_account_id IS ?
    ORDER BY id LIMIT 1
  `);
  // Besitzer (created_by-Fallback) einmal auflösen — konstant über den ganzen Sync.
  const ownerRow = conn.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
  const createdBy = ownerRow ? ownerRow.id : 1;

  return {
    conn, rowForUid, updEvent, legacyCutoff, healBurntInColor, insEvent, updProviderStatus,
    selSeriesRow, createdBy,
  };
}

/**
 * Ein Konto in einem Lauf: Auflistung, Abruf der eingeschalteten Kalender,
 * Farb-Heilung, Löschphase, ausgehende Aufträge und Uploads. `null`, wenn der
 * Lauf das Konto auslässt; es zählt dann nicht als synchronisiert.
 *
 * @param {SyncAccountRow} account
 * @param {(account: SyncAccountRow) => any} makeClient
 * @param {InboundStatements} inbound
 * @returns {Promise<{eventCount: number, changedCount: number, deletedCount: number, failure: import('../caldav-outcome.js').SyncFailure|null, skipped?: boolean}|null>}  null: nothing to do
 */
async function syncAccount(account, makeClient, inbound) {
  const { conn } = inbound;
  log.debug(`Syncing CalDAV account ${account.id} ("${account.name}")...`);

  // Create tsdav client (oder injizierte Test-Factory). Gezielte Anfragen
  // stellt er nur an den Server dieses Kontos.
  const client = withAccountOrigin(await makeClient(account), accountUrls(conn, account));

  // Get enabled calendars for this account
  const enabledCalendars = conn.prepare(`
    SELECT calendar_url, calendar_name, calendar_color
    FROM caldav_calendar_selection
    WHERE account_id = ? AND enabled = 1
  `).all(account.id);

  // Ohne eingeschalteten Kalender gibt es nichts abzurufen. Wartet aber
  // ein Löschauftrag auf einen abgewählten (#1884), fragt der Lauf
  // trotzdem die Auflistung ab: nur sie sagt, ob es den Kalender noch
  // gibt, und ohne sie wartete der Auftrag in einem Konto ohne Auswahl
  // für immer.
  const hasPlacedDeletions = outbound.pendingDeletions(conn, 'caldav', { accountId: account.id })
    .some((row) => row.calendar_external_id);
  if (enabledCalendars.length === 0 && !hasPlacedDeletions) {
    log.debug(`Account ${account.id}: no enabled calendars, skipping.`);
    return null;
  }

  // Fetch all calendars from server
  const serverCalendars = await client.fetchCalendars();

  // Ohne Auswahl ging es nur um die wartenden Aufträge. Eine leere
  // Auflistung sagt auch hier nichts.
  if (enabledCalendars.length === 0) {
    settleDeletionsWithoutSelection(conn, account, serverCalendars);
    return null;
  }

  // Der Server nennt KEINEN Kalender, obwohl welche ausgewählt sind: das
  // ist eine unvollständige Antwort (ein Multistatus, der nur die
  // Home-Collection nennt oder jede Ressource mit 403 quittiert), kein
  // leeres Konto. Derselbe Leer-Guard wie beim Prune (#508) - sonst gälte
  // jeder Kalender als verschwunden und würde abgeschaltet.
  if (serverCalendars.length === 0) {
    log.warn(
      `Account ${account.id}: the server listed no calendars, but ${enabledCalendars.length} are selected. ` +
      `Skipping this run - assuming an incomplete answer rather than a deleted account.`
    );
    return { eventCount: 0, changedCount: 0, deletedCount: 0, failure: NOTHING_LISTED, skipped: true };
  }

  // Schreibrechte je Kalender für die Zielauswahl der Formulare (#1840).
  rememberCalendarWritability(conn, account.id, serverCalendars);

  // Löschaufträge für Kalender, die der Server nicht mehr nennt, haben ihr
  // Ziel erreicht (#1884). Dieselbe Auflistung schaltet unten einen
  // eingeschalteten Kalender ab, der in ihr fehlt.
  outbound.dropDeletionsOfMissingCalendars(conn, 'caldav', {
    accountId: account.id, listedUrls: serverCalendars.map((sc) => sc.url),
  });

  // Heilung eingebrannter Kalenderfarben (#1270), siehe oben. Nach dem
  // Abruf der Kalender, weil deren Faehigkeiten die Farbmenge begrenzen.
  const heal = legacyHealState(conn, account.id, { serverCalendars, cutoff: inbound.legacyCutoff });
  // Kandidaten erst sammeln, geheilt wird nach allen Kalendern: UIDs, die
  // in IRGENDEINER Kopie dieses Laufs eine COLOR-Zeile tragen, bleiben.
  const healCandidates = new Map();
  // Offene Löschungen DIESES Kontos, einmal je Konto statt je Termin. Die
  // Löschung in einem Konto verdeckt nicht den Termin, den ein anderes
  // unter derselben UID führt. Und je OBJEKT, nicht je UID (#1861): nach
  // einem Umzug, dessen Quelle ihr Objekt nicht hergibt, liegt dieselbe
  // UID in zwei Kalendern, und gemeint ist nur das Objekt in der Quelle.
  // Neu gelesen nach jedem await der Schleife (#2941): eine Löschung
  // während des Abrufs zählt mit, bis zum Schreiben liegt kein await.
  const readDeletionGuard = () => outbound.pendingDeletionGuard(conn, 'caldav', { accountId: account.id });
  // Vor dem ersten Import (#3181), wie der Wächter oben.
  assertUploadNotesReadable(conn);
  // Was die Termine dieses Kontos im Lauf zusammentragen (applyInboundEvent).
  /** @type {AccountState} */
  const acc = {
    account, heal,
    coloredUids: new Set(),
    changedIds: new Set(),

    eventCount: 0,
    changedCount: 0,

    accountUids: new Set(),
    // UID → das Kalenderobjekt, in dem sie steht (#593). Ausgehende Löschungen
    // brauchen dessen URL, Änderungen zusätzlich seinen Originalinhalt.
    objectIndex: new ObjectIndex(),
    awaitsDeletion: readDeletionGuard(),
  };
  let processedObjects = 0; // Zähler für den Event-Loop-Yield (#519)

  // Für die Löschphase: pro erfolgreich abgerufenem Kalender die gesehenen UIDs.
  // Kalender, deren Fetch fehlschlägt, landen hier nicht und werden nie geprunt.
  const fetchedCalendars = [];
  const calendarsByUrl = new Map();
  const ownCalendarUrls = new Set();
  // Wurde jeder eingeschaltete Kalender gelesen? Nur dann belegt ein
  // fehlendes Objekt, dass es auf dem Server fort ist.
  let fetchedEveryCalendar = true;
  // Only a failed fetch counts for the card (#3530), not a calendar switched off during the run.
  /** @type {unknown[]} */
  const fetchErrors = [];
  let fetchedCount = 0;
  // Ist der Kalender noch eingeschaltet (#2941)? Die Auswahl oben ist vor
  // dem Abruf gelesen; wer ihn währenddessen abwählt (womöglich samt
  // seiner Termine), bekommt sie nicht durch diesen Lauf zurück.
  const isStillSelected = conn.prepare(`
    SELECT 1 FROM caldav_calendar_selection WHERE account_id = ? AND calendar_url = ? AND enabled = 1
  `);

  // Inbound sync: CalDAV → Yuvomi
  for (const selCal of enabledCalendars) {
    // Find matching calendar from server
    const serverCal = serverCalendars.find(sc => sc.url === selCal.calendar_url);

    if (!serverCal) {
      log.warn(`Calendar ${selCal.calendar_url} not found on server, disabling.`);
      disableSelection(conn, account.id, selCal.calendar_url);
      continue;
    }

    // Konten, die vor dem Komponentenfilter angelegt wurden, tragen die
    // Aufgabenlisten weiter als aktivierte Kalender: das Filtern beim Anlegen
    // erreicht sie nicht mehr, und bis jemand von Hand aktualisiert bleibt eine
    // Aufgabenliste ein Ziel für Termine (#617). Der Lauf hat die Komponenten
    // ohnehin schon geladen, also wird die Auswahl hier nachgezogen. Vor dem
    // Vermerken in `fetchedCalendars`, damit der Prune die bereits gespiegelten
    // Termine dieses Kalenders in Ruhe lässt.
    if (!supportsComponent(serverCal, 'VEVENT')) {
      log.warn(`Calendar ${selCal.calendar_name} does not accept events, disabling.`);
      disableSelection(conn, account.id, selCal.calendar_url);
      continue;
    }

    // Als Umzugsziel zählt der Kalender, sobald die AUFLISTUNG ihn nennt -
    // vor dem Objektabruf. Ein Umzug schreibt in das Ziel, er liest es
    // nicht; scheitert nur dessen Abruf, gälte es sonst als verschwunden
    // und der wartende Umzug würde verworfen.
    calendarsByUrl.set(selCal.calendar_url, serverCal);

    // Fetch calendar objects
    let calObjects;
    try {
      calObjects = await client.fetchCalendarObjects({ calendar: serverCal });
    } catch (err) {
      log.error(`Failed to fetch calendar objects from ${selCal.calendar_name}:`, err.message);
      fetchedEveryCalendar = false;
      fetchErrors.push(err);
      continue;
    }
    fetchedCount++;
    // Während des Abrufs abgewählt: wie ein nicht gelesener Kalender.
    if (!isStillSelected.get(account.id, selCal.calendar_url)) {
      log.info(`Calendar ${selCal.calendar_name} was deselected during the sync, skipping it.`);
      fetchedEveryCalendar = false;
      continue;
    }
    acc.awaitsDeletion = readDeletionGuard();
    ownCalendarUrls.add(selCal.calendar_url);

    // Upsert external calendar metadata
    const calRefId = upsertExternalCalendar(conn, 'caldav', selCal.calendar_url, selCal.calendar_name, selCal.calendar_color);
    // Standard-Personen dieses Kalenders (#459, #1897) einmal auflösen, nicht pro Event.
    const calDefaultAssignees = calendarDefaultAssignees(conn, calRefId);

    // Parse and upsert events
    const calendarUids = new Set();
    fetchedCalendars.push({ calRefId, calendarName: selCal.calendar_name, calendarUids });
    // Was dieser Kalender dem Index der Objekte und der Farb-Heilung
    // beiträgt, gilt erst, wenn er ganz gelesen ist (#2941): wird er in
    // einer Atempause abgewählt, zählt er wie ein nicht gelesener.
    /** @type {CalendarState} */
    const cal = {
      selCal, calRefId, calDefaultAssignees, calendarUids,
      indexHere: [],
      healHere: new Map(),
    };
    let deselectedInPause = false;

    for (const obj of calObjects) {
      for (const ev of parseCalendarObject(obj)) applyInboundEvent(inbound, acc, cal, obj, ev);

      // Auch ein Objekt, aus dem sich kein Termin lesen liess, liegt an
      // seiner Adresse: eine wartende Löschung findet es darüber.
      if (obj.url) {
        const entry = { url: obj.url, etag: obj.etag, data: obj.data, calendarUrl: selCal.calendar_url };
        cal.indexHere.push(() => acc.objectIndex.noteObject(entry));
      }

      // Nach je YIELD_EVERY Objekten dem Event-Loop Luft geben, damit ein großer
      // Kalender die App während des Syncs nicht einfriert (#519).
      if (++processedObjects % YIELD_EVERY === 0) {
        await new Promise((resolve) => setImmediate(resolve));
        acc.awaitsDeletion = readDeletionGuard();
        // In der Atempause abgewählt (#2941): der Rest wird nicht mehr
        // gelesen. Was davor geschrieben wurde, hat die Abwahl schon
        // vorgefunden (und mit "Termine löschen" mitgenommen).
        if (!isStillSelected.get(account.id, selCal.calendar_url)) {
          log.info(`Calendar ${selCal.calendar_name} was deselected during the sync, skipping it.`);
          deselectedInPause = true;
          break;
        }
      }
    }

    // Halb gelesen zählt wie nicht gelesen: kein Prune mit der halben
    // UID-Liste, kein Aufräumen und kein Löschen in diesem Kalender, kein
    // Objekt aus ihm für die ausgehenden Änderungen, keine Heilung.
    if (deselectedInPause) {
      fetchedCalendars.pop();
      ownCalendarUrls.delete(selCal.calendar_url);
      fetchedEveryCalendar = false;
      continue;
    }
    for (const add of cal.indexHere) add();
    for (const [eventId, candidate] of cal.healHere) healCandidates.set(eventId, candidate);
  }

  // Farb-Heilung (#1270): erst jetzt, nachdem jede Kopie jeder UID gesehen
  // wurde. Eine reine Heilung zaehlt als Aenderung, aber nur einmal je Termin.
  // Zwischen dem Sammeln und hier liegen die awaits der uebrigen Kalender:
  // waehlt in der Zeit jemand eine Farbe, steht der Termin auf
  // outbound_dirty und traegt eine andere Farbe. Das UPDATE prueft beides
  // neu, sonst naehme es die gerade gewaehlte Farbe mit. Ein anstehender
  // Umzug (outbound_move_to) schuetzt ebenso: ein reiner Umzug setzt kein
  // outbound_dirty, und danach zeigt target_caldav_calendar_url schon auf
  // den neuen Kalender.
  healBurntInColors(inbound, acc, healCandidates);

  // Löschphase: erst nach allen Kalendern, damit `accountUids` vollständig ist
  // und ein zwischen Kalendern verschobener Termin nicht fälschlich verschwindet.
  const deletedCount = pruneFetchedCalendars(conn, account, fetchedCalendars, acc.accountUids);

  // Ein Stoppsignal für jede schreibende Phase dieses Kontos (#1863,
  // #2135): Aufräumen, Löschen, Ändern und Uploads. Nach der ersten
  // kontoweiten Absage geht in diesem Lauf nichts mehr an das Konto.
  const stop = outbound.createRefusalStop();

  // Ausgehende Löschungen und Änderungen (#593). Nach dem Inbound, weil der
  // Weg zum Objekt für Bestandstermine erst aus dessen Abruf bekannt wird;
  // der Inbound überspringt dafür alles, was hier noch aussteht.
  //
  // Eine Absage, die hier durchschlägt (nicht von handleDeletionError/
  // handleUpdateError selbst aufgefangen, etwa ein Fehler außerhalb einer
  // einzelnen Anfrage), zählt gegen das Konto wie jeder andere unerwartete
  // Fehler (#4080) - sonst bliebe sie, wie bisher, nur eine Logzeile.
  let outboundThrew = null;
  try {
    // Gemeldet wird, was der Server gelöscht hat - nicht, was ohne Anfrage fiel.
    const deletions = { sent: 0 };
    // Die Reste nie bestätigter Uploads entfernen (#1882), in den
    // Kalendern, die dieser Lauf abgerufen hat.
    await outbound.releaseLeftoverUploads(conn, client, {
      source: 'caldav', accountId: account.id, calendarUrls: ownCalendarUrls, stop,
    });
    await processPendingDeletions(conn, client, 'caldav', acc.objectIndex, ownCalendarUrls, {
      accountId: account.id, complete: fetchedEveryCalendar, outcome: deletions,
      isSelected: selectionOf(conn, account.id), stop,
    });
    if (deletions.sent) log.info(`${deletions.sent} pending deletion(s) applied on the server.`);
    reportWaitingDeletions(conn, account);
    const pushed = await processPendingUpdates(conn, client, 'caldav', acc.objectIndex, calendarsByUrl, {
      accountId: account.id, fullRun: true, stop,
    });
    if (pushed) log.info(`${pushed} local change(s) pushed to the server.`);
  } catch (err) {
    log.error(`Outbound changes failed for account ${account.id}:`, err.message);
    outboundThrew = err;
  }

  // Outbound sync: Yuvomi → CalDAV (events with target_caldav_account_id)
  const uploaded = await uploadWaitingEvents(conn, client, account, serverCalendars, { stop });
  acc.eventCount   += uploaded;
  acc.changedCount += uploaded;

  // Update last_sync for account
  conn.prepare(`
    UPDATE caldav_accounts SET last_sync = ? WHERE id = ?
  `).run(new Date().toISOString(), account.id);

  // Serverseitige Löschungen sind ebenfalls echte Änderungen am lokalen Stand.
  acc.changedCount += deletedCount;

  // Gelesen wurde (fetchFailureOf), aber vielleicht nicht gesendet (#4080):
  // ein Lesefehler geht vor, weil er die genauere Ursache nennt; ohne ihn zählt
  // eine kontoweite Absage beim Senden (`stop`, nach JEDER schreibenden Phase
  // dieses Kontos: Löschen, Ändern, Uploads) oder ein durchgeschlagener Fehler.
  const failure = fetchFailureOf(fetchErrors, fetchedCount)
    ?? (outboundThrew ? syncFailureOf(outboundThrew) : null)
    ?? outboundFailureOf(stop);

  return { eventCount: acc.eventCount, changedCount: acc.changedCount, deletedCount, failure };
}

/**
 * Ein Konto ohne eingeschalteten Kalender, an dem ein Löschauftrag wartet:
 * nur die Auflistung zählt. Eine leere Auflistung sagt auch hier nichts.
 *
 * @param {Connection} conn
 * @param {SyncAccountRow} account
 * @param {ServerCalendar[]} serverCalendars
 */
function settleDeletionsWithoutSelection(conn, account, serverCalendars) {
  if (serverCalendars.length > 0) {
    outbound.dropDeletionsOfMissingCalendars(conn, 'caldav', {
      accountId: account.id, listedUrls: serverCalendars.map((sc) => sc.url),
    });
  }
  reportWaitingDeletions(conn, account);
}

/**
 * Einen Kalender der Auswahl abschalten (fehlt auf dem Server, nimmt keine Termine).
 * @param {Connection} conn
 * @param {number} accountId
 * @param {string} calendarUrl
 */
function disableSelection(conn, accountId, calendarUrl) {
  conn.prepare(`
    UPDATE caldav_calendar_selection SET enabled = 0
    WHERE account_id = ? AND calendar_url = ?
  `).run(accountId, calendarUrl);
}

/**
 * Die Termine eines Kalenderobjekts, Overrides zusammengeführt.
 * @param {CalendarObject} obj
 * @returns {InboundEvent[]}
 */
function parseCalendarObject(obj) {
  // RECURRENCE-ID-Overrides zusammenführen, sonst überschreibt ein
  // geändertes Einzel-Vorkommen die Serie derselben UID (#549).
  // Was der Parser verwirft, wird benannt: ein still fehlender Termin
  // sah bisher aus wie einer, den der Server nie geliefert hat (#883).
  const parsed = normalizeRecurrenceOverrides(parseICS(obj.data || '', {
    onSkip: ({ uid, reason }) =>
      log.warn(`Skipped VEVENT (${reason}) uid=${uid ?? '(none)'} at ${obj.url ?? '(unknown URL)'}`),
  }));
  if (!parsed.length && !String(obj.data || '').includes('BEGIN:VEVENT')) {
    log.warn(`Calendar object without any VEVENT at ${obj.url ?? '(unknown URL)'}`);
  }
  return parsed;
}

/**
 * Einen gelesenen Termin in den lokalen Stand übernehmen: übergehen, übernehmen,
 * aktualisieren oder anlegen. Synchron, kein await zwischen Lesen und Schreiben.
 * @param {InboundStatements} inbound
 * @param {AccountState} acc
 * @param {CalendarState} cal
 * @param {CalendarObject} obj
 * @param {InboundEvent} ev
 */
function applyInboundEvent(inbound, acc, cal, obj, ev) {
  const { conn, rowForUid, updEvent, insEvent, updProviderStatus, selSeriesRow, createdBy } = inbound;
  const { account, heal } = acc;
  const { selCal, calRefId } = cal;
  // Vor dem catch (#3181): eine unlesbare Notiz beendet den Lauf des Kontos.
  const unbooked = outbound.isUnbookedOwnUpload(conn, { source: 'caldav', uid: ev.uid, calendarUrl: selCal.calendar_url });
  try {
    // Für den Leer-Guard des Prune zählt jedes gelieferte Objekt.
    // Ob die UID auch als "der Server führt diesen Termin noch"
    // zählt (`accountUids`), entscheidet sich weiter unten: der
    // Rest eines nie gebuchten Uploads tut es nicht (#1905).
    cal.calendarUids.add(ev.uid);
    // Objekt merken: ausgehende Löschungen brauchen die URL, Änderungen
    // zusätzlich den Originalinhalt zum Patchen (#593).
    if (obj.url) {
      const entry = { url: obj.url, etag: obj.etag, data: obj.data, calendarUrl: selCal.calendar_url };
      cal.indexHere.push(() => acc.objectIndex.set(ev.uid, entry));
    }
    // NUR die Eigenfarbe des Termins (RFC 7986 COLOR). Die Kalenderfarbe
    // gehoert NICHT hierher: sie ist geerbt, gilt fuer jeden Termin des
    // Kalenders und sagt ueber diesen einen nichts aus. Sie hier
    // einzusetzen hat sie ununterscheidbar von einer ausdruecklichen
    // Angabe gemacht und damit die Farbe der zugewiesenen Person
    // dauerhaft verdraengt (#891). Die Anzeige holt sie weiterhin - als
    // cal_color ueber calendar_ref_id, wo sie als geerbt erkennbar ist.
    const evColor = ev.color ?? null;

    // Vom Nutzer gelöscht und noch nicht auf dem Server: nicht wieder
    // anlegen, sonst kehrt der Termin bei jedem Sync zurück (#593).
    // Ein Auftrag aus einem abgelehnten Umzug verdeckt nur das Objekt
    // in dem Stand, für den er vorgemerkt wurde (#1883).
    // Mit der Serie gehen ihre geänderten Vorkommen aus demselben Objekt.
    const awaitsDeletion = (/** @type {string} */ uid) =>
      acc.awaitsDeletion(uid, selCal.calendar_url, obj.url ?? null, obj.etag ?? null);
    if (awaitsDeletion(ev.uid) || (ev.seriesUid && awaitsDeletion(ev.seriesUid))) {
      acc.accountUids.add(ev.uid);
      return;
    }

    // Der eigene Upload, dessen Antwort verloren ging. Übernommen
    // wird er nur für einen Termin, der auf den Upload in GENAU
    // diesen Kalender dieses Kontos wartet - die UID kommt vom
    // Server und weist nichts aus.
    const adoptOwn = () => !!obj.url && outbound.adoptOwnEventUpload(conn, {
      source: 'caldav', uid: ev.uid, objectUrl: obj.url, calRefId,
      calendarUrl: selCal.calendar_url, accountId: account.id,
      isWaitingHere: (eventId) => localUploadsOf(conn, account.id).some(
        (e) => e.id === eventId && e.target_caldav_calendar_url === selCal.calendar_url
      ),
    });

    // Für dieses Objekt steht die Notiz eines Uploads, der nie
    // gebucht wurde (#1882) - gleich über welches Konto er lief.
    // Dann ist es kein Eintrag wie jeder andere: wartet sein Termin
    // hier, wird es übernommen; sonst wird es weder importiert noch
    // einer Zeile zugeordnet (gelöscht, anderes Ziel, woanders
    // gespiegelt, oder er wartet über ein anderes Konto). Entfernt
    // wird es nach dem Abruf (`releaseLeftoverUploads`). Frisch
    // gefragt: der Termin kann gefallen sein, während dieser Lauf
    // noch liest.
    //
    // Ein übersprungener Rest zählt NICHT als gesehen (#1905): er
    // gehört zu keiner Zeile. Ist seine Zeile inzwischen in einem
    // anderen Kalender des Kontos Spiegel derselben UID und wurde
    // sie dort auf dem Server gelöscht, hielte der Rest sie sonst
    // fest - einen Lauf lang, und so lange der Server sein
    // Entfernen ablehnt, bis zum Ende der Frist der Notiz. Liegt
    // das Objekt am neuen Platz noch, nennt dessen Abruf die UID.
    if (unbooked && !adoptOwn()) return;
    acc.accountUids.add(ev.uid);

    let existing = rowForUid(ev.uid, obj.url ?? null, account.id);
    // Die Zeile gehört einem anderen Konto, oder sie hat keines und
    // ist nicht zu übernehmen: nicht anfassen, keine zweite anlegen.
    if (existing === false) return;

    // Der eigene Upload, dessen Antwort verloren ging: die Zeile ist
    // noch lokal, das Objekt liegt schon hier. In die bestehende
    // Zeile übernehmen statt eine zweite anzulegen; sie ist danach
    // als geändert vorgemerkt, der Zweig darunter lässt sie stehen
    // und der Outbound dieses Laufs trägt den lokalen Stand hinauf.
    if (!existing && adoptOwn()) {
      existing = rowForUid(ev.uid, obj.url ?? null, account.id);
      if (existing === false) return;
    }

    // Eine lokale Bearbeitung, die noch auf ihren Push wartet, darf der
    // Inbound nicht mit dem alten Serverstand überschreiben (#593).
    if (existing?.outbound_dirty) {
      acc.eventCount++;
      return;
    }

    let eventId;
    // Ob dieser Termin den lokalen Stand wirklich verändert hat. Nur
    // das zählt als Änderung, nicht das bloße Wiedersehen.
    let changed = false;
    if (existing) {
      // Update: color nur überschreiben, solange der Nutzer nicht lokal
      // umgefärbt hat (color_modified = 0); Titel/Zeit bleiben remote-geführt.
      // Dieselben Werte binden die SET-Liste und den Vergleich in der
      // WHERE-Klausel, weshalb sie zweimal übergeben werden.
      //
      // DIE MARKE `series_authored` (#1935) faellt, wenn hier ein
      // anderer Start oder eine andere Regel in die Zeile kommt, als
      // dort stand - auch der ausgerichtete Start, den Yuvomi selbst
      // hinaufgegeben hat (services/outbound-dtstart.js).
      //
      // AUSSER BEIM ECHO DES EIGENEN PUSHS (#1956,
      // services/outbound-echo.js): dann bleiben Start, Ende,
      // ganztaegig, Regel und Zone wie eingegeben, die Marke bleibt,
      // und die Erinnerungen wandern nicht (derselbe Start).
      const echo = isEcho(existing, icsReading(ev));
      const when = echo
        ? {
          dtstart: existing.start_datetime, dtend: existing.end_datetime, allDay: !!existing.all_day,
          rrule: existing.recurrence_rule, tzid: existing.tzid,
        }
        : ev;
      const values = [
        ev.summary, ev.description, when.dtstart, when.dtend,
        when.allDay ? 1 : 0, ev.location, when.rrule, when.tzid ?? null, evColor, calRefId,
        obj.url ?? null,
        echo
          ? existing.series_authored
          : authoredAfterInbound(existing, { start_datetime: ev.dtstart, recurrence_rule: ev.rrule }),
      ];
      // `hasColor`, nicht `evColor`: auch eine COLOR-Zeile mit einem
      // unlesbaren Wert (etwa #RRGGBBAA) sagt, dass der Server ueber
      // DIESEN Termin spricht.
      if (ev.hasColor) acc.coloredUids.add(ev.uid);
      else if (heal !== null
        && existing.color_modified === 1 && existing.color != null
        && heal.colors.has(String(existing.color).toLowerCase())
        && heal.snapshot.get(existing.id) === String(existing.color).toLowerCase()) {
        cal.healHere.set(existing.id, { uid: ev.uid, color: existing.color });
      }
      changed = updEvent.run(...values, existing.id, ...values).changes > 0;
      eventId = existing.id;
      // Auf dem Server verschoben (#1377): die Erinnerungen ziehen mit.
      if (changed) followInboundStartChange(conn, eventId, existing.start_datetime, when.dtstart);
      const providerStatus = providerStatusOf(ev);
      if (updProviderStatus.run(providerStatus, existing.id, providerStatus).changes > 0) changed = true;
      // Von einem Kalender in einen anderen verschoben (#1270): die
      // unangetastete Standard-Zuweisung zieht mit um.
      reassignDefaultOnCalendarMove(conn, eventId, {
        fromCalRefId: existing.calendar_ref_id,
        toCalRefId: calRefId,
        toDefaultUserIds: cal.calDefaultAssignees,
      });
    } else {
      // Insert
      const inserted = insEvent.run(
        ev.summary, ev.description, ev.dtstart, ev.dtend,
        ev.allDay ? 1 : 0, ev.location, evColor, ev.uid, ev.rrule, ev.tzid ?? null, calRefId, createdBy,
        obj.url ?? null, account.id, providerStatusOf(ev)
      );
      eventId = Number(inserted.lastInsertRowid);
      changed = true;
      // Standard-Zuweisung dieses Kalenders (#459) auf den neuen
      // Termin; eine Ausnahme einer Serie erbt deren Zuweisung (#2202).
      const seriesId = ev.seriesUid ? selSeriesRow.get(ev.seriesUid, account.id)?.id ?? null : null;
      assignNewOverride(conn, eventId, seriesId, cal.calDefaultAssignees);
    }

    // EXDATE + ersetzte Override-Termine als Instanz-Ausnahmen ablegen,
    // damit die Expansion diese Vorkommen überspringt (#489/#549).
    // INSERT OR IGNORE meldet changes = 0, wenn die Ausnahme schon
    // steht, sodass auch hier nur echter Zuwachs als Änderung zählt.
    // Schluessel in Format A, die alte Zeile desselben Rohwerts heilt
    // (#2000, #2034 Schritt 5).
    if (ev.rrule && Array.isArray(ev.exdates)) {
      if (storeImportedExceptions(conn, eventId, ev, { startReread: startReread(existing, ev) }) > 0) changed = true;
    }

    acc.eventCount++;
    if (changed) { acc.changedCount++; acc.changedIds.add(eventId); }
  } catch (err) {
    log.error(`Failed to upsert event UID ${ev.uid}:`, err.message);
  }
}

/**
 * Farb-Heilung (#1270) eines Kontos, nach allen Kalendern des Laufs.
 * @param {InboundStatements} inbound
 * @param {AccountState} acc
 * @param {Map<number, {uid: string, color: string}>} healCandidates
 */
function healBurntInColors({ conn, healBurntInColor, legacyCutoff }, acc, healCandidates) {
  const healedIds = [];
  for (const [eventId, { uid, color }] of healCandidates) {
    if (acc.coloredUids.has(uid)) continue;
    if (healBurntInColor.run(eventId, color, legacyCutoff, legacyCutoff).changes > 0) {
      healedIds.push(eventId);
      if (!acc.changedIds.has(eventId)) acc.changedCount++;
    }
  }
  // Geheilt faellt die Zeile aus dem Schnappschuss: eine spaetere Wahl
  // derselben Farbe ist dann eine Wahl, keine Altlast. Gelesen wird der
  // gespeicherte Stand, nicht der dieses Laufs - eine Umfaerbung ueber die
  // Route waehrend des Laufs hat ihn womoeglich schon verkleinert.
  forgetLegacyColorSnapshot(conn, healedIds);
}

/**
 * Löschphase eines Kontos; liefert die Zahl der entfernten Termine.
 * @param {Connection} conn
 * @param {SyncAccountRow} account
 * @param {Array<{calRefId: number, calendarName: string, calendarUids: Set<string>}>} fetchedCalendars
 * @param {Set<string>} accountUids
 */
function pruneFetchedCalendars(conn, account, fetchedCalendars, accountUids) {
  let deletedCount = 0;
  for (const { calRefId, calendarName, calendarUids } of fetchedCalendars) {
    try {
      const removed = pruneDeletedEvents(conn, {
        calRefId, calendarUids, accountUids, source: 'caldav', calendarName,
        accountId: account.id,
      });
      if (removed > 0) {
        log.info(`Calendar "${calendarName}": removed ${removed} event(s) deleted on the server.`);
        deletedCount += removed;
      }
    } catch (err) {
      log.error(`Failed to prune deleted events for calendar "${calendarName}":`, err.message);
    }
  }
  return deletedCount;
}

/**
 * Sofortversuch direkt nach einer lokalen Änderung oder Löschung (#593), damit ein
 * Termin nicht erst beim nächsten Sync-Intervall auf dem Server nachzieht.
 *
 * Anders als der Sync-Lauf holt er keine Kalender ab, sondern nur die betroffenen
 * Objekte: eine Löschung ist ein DELETE auf die gespeicherte URL, eine Änderung
 * ein gezielter GET plus PUT. Termine ohne bekannte Objekt-URL (synchronisiert vor
 * Migration v106) bleiben vorgemerkt und laufen im nächsten Sync mit. Wartet ein
 * neu angelegter Termin auf seinen Upload (#2565), kommt die Auflistung des
 * Kontos dazu, aber kein Abruf der Kalenderinhalte.
 * @returns {Promise<{deleted:number,updated:number}>}
 */
export async function flushOutbound(opts = {}) {
  return runSerializedDb('caldav', 'flush', (conn) => runFlushOutbound(conn, opts));
}

/**
 * Die Verbindung liest runSerializedDb einmal je Durchgang (Strang 4S): der
 * Lauf ist ein Job, der Restore wartet ihn ab.
 * @param {Connection} conn
 */
async function runFlushOutbound(conn, { createClient } = {}) {
  const calendarForRef = conn.prepare(
    `SELECT external_id FROM external_calendars WHERE id = ? AND source = 'caldav'`
  );

  // Je Konto die Arbeit, die IHM gehört (#1860): das Konto steht an der Zeile
  // und am Löschauftrag. Vorher wurde es über die Kalender-URL gesucht, und
  // führten zwei Konten denselben Kalender, gewann das erste.
  const makeClient = createClient || defaultClientFactory;
  const total = { deleted: 0, updated: 0 };
  for (const account of getAllAccounts(conn)) {
    // Was in einem Kalender ausserhalb der Auswahl dieses Kontos liegt, fasst
    // der Sofortversuch nicht an.
    const calendarUrls = new Set(accountUrls(conn, account).slice(1));
    // Gelöscht wird nur in einem EINGESCHALTETEN Kalender (#1884). Vorher
    // genügte, dass die Auswahl ihn kannte: das DELETE ging auch in einen
    // abgewählten, und jede Absage dort zählte gegen den Auftrag.
    const isSelected = selectionOf(conn, account.id);
    // Ohne URL hilft nur der volle Abruf des Syncs.
    const deletions = outbound.pendingDeletions(conn, 'caldav', { accountId: account.id })
      .filter((row) => row.object_url && (!row.calendar_external_id || isSelected(row.calendar_external_id)));
    const updates = [];
    let needsCalendars = false;
    for (const event of outbound.pendingUpdates(conn, 'caldav', { accountId: account.id })) {
      const calendarUrl = (event.calendar_ref_id ? calendarForRef.get(event.calendar_ref_id)?.external_id : null)
        || event.target_caldav_calendar_url || null;
      if (!calendarUrl || !event.external_object_url || !calendarUrls.has(calendarUrl)) continue;
      updates.push({ ...event, __calendarUrl: calendarUrl });
      if (event.outbound_move_to) needsCalendars = true;
    }
    // Neu angelegte Termine (#2565): ihr Upload braucht die Auflistung des
    // Kontos (Ziel und Schreibrechte), sonst nichts aus einem vollen Abruf.
    const waitingUploads = localUploadsOf(conn, account.id).length > 0;
    if (!deletions.length && !updates.length && !waitingUploads) continue;

    try {
      const client = withAccountOrigin(await makeClient(account), accountUrls(conn, account));
      // EIN Stoppsignal für alle Phasen dieses Versuchs (#1863, #2565): nach
      // einer kontoweiten Absage (429, 5xx, 401) geht nichts mehr an das
      // Konto, auch kein Upload; die Arbeit wartet auf den nächsten Lauf.
      const stop = outbound.createRefusalStop();
      if (deletions.length || updates.length) {
        const res = await flushAccount(conn, client, 'caldav', {
          deletions, updates, needsCalendars, accountId: account.id, isSelected, stop,
        });
        total.deleted += res.deleted;
        total.updated += res.updated;
      }
      if (waitingUploads) await flushUploads(conn, client, account, stop);
    } catch (err) {
      // Unkritisch: alles bleibt vorgemerkt, der nächste Sync-Lauf zieht nach.
      log.warn(`Immediate outbound attempt failed for account ${account.id}: ${err.message}`);
    }
  }
  return total;
}

/**
 * Der Upload-Teil des Sofortversuchs für ein Konto (#2565): dieselbe Schleife
 * wie im Lauf, mit der Auflistung, die der Lauf auch nimmt. Nennt der Server
 * keinen Kalender, ist das eine unvollständige Antwort (siehe runSync), und
 * es geht nichts hinaus; die Termine warten auf den nächsten Lauf.
 * @param {Connection} conn
 */
async function flushUploads(conn, client, account, stop) {
  // Hat eine frühere Phase das Konto gesperrt, fragt auch die Auflistung nicht.
  if (stop.blocks()) return 0;
  const serverCalendars = await client.fetchCalendars();
  if (!serverCalendars?.length) return 0;
  return uploadWaitingEvents(conn, client, account, serverCalendars, { stop });
}

/** @param {Connection} conn */
export function getStatus(conn) {
  const accounts = getAllAccounts(conn);

  const accountStatus = accounts.map(acc => {
    const calendarCount = conn.prepare(
      'SELECT COUNT(*) as count FROM caldav_calendar_selection WHERE account_id = ? AND enabled = 1'
    ).get(acc.id).count;

    return {
      id: acc.id,
      name: acc.name,
      caldavUrl: acc.caldav_url,
      username: acc.username,
      lastSync: acc.last_sync,
      ...outcomeFields(acc, 'sync'),
      enabledCalendars: calendarCount,
    };
  });

  const totalCalendars = conn.prepare(
    'SELECT COUNT(*) as count FROM caldav_calendar_selection WHERE enabled = 1'
  ).get().count;

  return {
    accounts: accountStatus,
    totalAccounts: accounts.length,
    totalEnabledCalendars: totalCalendars,
  };
}
