// --------------------------------------------------------
// Konten und Kalenderauswahl: anlegen, prüfen, ändern, löschen, Kalender laden
// und auswählen.
// Überblick und Schichtung: server/services/caldav-sync.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { withTx } from '../../db/tx.ts';
import { legacyColorSnapshotKey, legacyColorHealKey } from '../legacy-color-snapshot.js';
import { assigneeFields, readAllDefaultAssignees } from '../default-assignees.js';
import { parseRuleOffsets } from '../event-rule-reminders.js';
import {
  countMirroredEvents, deleteMirroredEvents, countAccountEvents as countEventsOfAccount,
  deleteAccountEvents,
} from '../calendar-prune.js';
import { outcomeFields, recordOutcome } from '../caldav-outcome.js';
import { dropUploadAttemptsOf } from '../caldav-upload-attempts.js';
import { detachAccountRows } from '../caldav-todo-outbound.js';
import { accountGoneError, sameConnection } from '../../utils/caldav-account-check.js';
import {
  createCalDAVClient, supportsComponent, writableColumn, writableFromColumn,
} from '../../utils/caldav-client.js';
import { sameCredentialOrigin } from '../../utils/credential-origin.js';
import { normalizeCalColor, calendarDisplayName } from '../../utils/calendar-meta.js';
import { decideLegacyHeal } from './legacy.js';
import { countWaitingUploads } from './uploads.js';
import { HttpError } from '../../utils/http-error.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('CalDAV');

/**
 * Zeigen zwei Konto-URLs auf dieselbe Adresse? Host klein, Standardport weg
 * (beides erledigt `URL`), Schraegstriche am Ende des Pfads weg. Gespeichert
 * wird die URL unveraendert; verglichen wird normalisiert (#1270).
 */
function sameAccountUrl(a, b) {
  const norm = (raw) => {
    try {
      const u = new URL(String(raw).trim());
      return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch { return String(raw).trim(); }
  };
  return norm(a) === norm(b);
}

// --------------------------------------------------------
// Credentials Helpers
// --------------------------------------------------------

/** @param {Connection} conn */
function getAccountById(conn, accountId) {
  return conn.prepare('SELECT * FROM caldav_accounts WHERE id = ?').get(accountId);
}

/** @param {Connection} conn */
export function getAllAccounts(conn) {
  return conn.prepare('SELECT * FROM caldav_accounts').all();
}

/**
 * Whether the account exists (#2810, group 10b): the routes with an account in
 * the path ask this before the service, so an unknown account is a 404 of its
 * own instead of the plain Error the service throws for it (500, or 502
 * `remote_failed` as if the server had refused).
 * @param {Connection} conn
 * @param {number} accountId
 * @returns {boolean}
 */
export function accountExists(conn, accountId) {
  return conn.prepare('SELECT 1 FROM caldav_accounts WHERE id = ?').get(accountId) !== undefined;
}

// --------------------------------------------------------
// Connection Testing
// --------------------------------------------------------

/**
 * Nur Collections, die Termine aufnehmen. `fetchCalendars()` liefert jede
 * Kalender-Collection des Kontos, also auch reine Aufgabenlisten - die landeten
 * ungefiltert in der Kalenderauswahl und wurden als Speicherziel für Termine
 * angeboten. Sabre/Nextcloud weist ein VEVENT darin mit 403 ab, Radicale nimmt es
 * an und verschmutzt damit die Aufgabenliste anderer Clients (#617).
 */
function eventCalendars(calendars) {
  return (calendars || []).filter(cal => supportsComponent(cal, 'VEVENT'));
}

/**
 * `createClient` wie bei sync(): injizierbare Factory für Tests, Vorgabe ist der
 * echte tsdav-Client. Ohne sie ließe sich der Auffrischungspfad der
 * Kalenderliste nur über die Schreibweise prüfen, nicht über sein Verhalten -
 * und genau dort saß der Fehler, der die Abwahl überschrieb (#732).
 */
async function testConnection(caldavUrl, username, password, { createClient } = {}) {
  try {
    const makeClient = createClient || createCalDAVClient;
    const client = await makeClient({ caldav_url: caldavUrl, username, password });

    const calendars = await client.fetchCalendars();
    if (!calendars.length) {
      const empty = new Error('Connected, but no calendars found.');
      empty.code = 'caldav_no_calendars';
      throw empty;
    }

    return { ok: true, calendars };
  } catch (err) {
    log.error('Connection test failed:', err.message);
    // Der eine Fall, den die App selbst kennt (#1909): der Server hat
    // geantwortet, das Konto hat nur keine Kalender. Als HttpError, damit
    // auch PUT /accounts/:id und GET /calendars?refresh=true 400 antworten
    // statt 502 remote_failed (#2891).
    if (err.code === 'caldav_no_calendars') {
      const failed = Object.assign(
        new HttpError(400, `CalDAV connection failed: ${err.message}`, { reason: 'caldav_no_calendars', cause: err }),
        { code: 'caldav_no_calendars' },
      );
      throw failed;
    }
    // `cause` keeps status and network code for the route's answer (Phase 0 H).
    const failed = new Error(`CalDAV connection failed: ${err.message}`, { cause: err });
    throw failed;
  }
}

// --------------------------------------------------------
// Account Management
// --------------------------------------------------------

/** One row per address and username. */
const accountExistsError = () => Object.assign(
  new Error('Account with this URL and username already exists.'), { code: 'caldav_account_exists' },
);

/**
 * @param {Connection} conn
 * @param {string} name
 * @param {string} caldavUrl
 * @param {string} username
 * @param {string} password
 * @param {{ createClient?: any, assertStillAllowed?: () => void }} [options]
 *   `assertStillAllowed` (#2947): the route's gates, asked after the connection test.
 */
export async function addAccount(conn, name, caldavUrl, username, password, { createClient, assertStillAllowed = () => {} } = {}) {
  // Validate inputs
  if (!name || !caldavUrl || !username || !password) {
    throw new Error('All fields required: name, caldavUrl, username, password');
  }

  // Test connection first (createClient injizierbar wie bei getCalendars/
  // updateAccount - ohne sie ginge dieser Pfad im Test ans echte Netz).
  const { calendars } = await testConnection(caldavUrl, username, password, { createClient });
  // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947); ab hier
  // kein await mehr bis zum Anlegen.
  assertStillAllowed();

  // Check for duplicate
  const existing = conn.prepare(
    'SELECT id FROM caldav_accounts WHERE caldav_url = ? AND username = ?'
  ).get(caldavUrl, username);

  if (existing) throw accountExistsError();

  // Warn if DB_ENCRYPTION_KEY not set
  if (!process.env.DB_ENCRYPTION_KEY) {
    log.warn('WARNING: DB_ENCRYPTION_KEY is not set - CalDAV credentials will be stored unencrypted.');
  }

  // Konto, Kalenderauswahl und die Entscheidung ueber die Farb-Heilung
  // (#1270) in EINEM Zug: ein Konto ohne diese Entscheidung heilte, obwohl es
  // nichts zu heilen gibt, und eine Entscheidung ohne Konto zeigte ins Leere.
  const { accountId, calendarData } = withTx(conn, () => {
    const result = conn.prepare(`
      INSERT INTO caldav_accounts (name, caldav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run(name, caldavUrl, username, password);
    const accountId = result.lastInsertRowid;

    // OPT-IN, NICHT OPT-OUT (#732): Ein neues Konto bringt seine Kalender
    // abgewaehlt mit. Vorher lief nach dem Verbinden sofort jeder gefundene
    // Kalender in den Haushalt - bei einem Konto mit Arbeits-, Geburtstags- und
    // Feiertagskalendern also drei Kalender, die niemand bestellt hat, und deren
    // Termine man einzeln wieder loswerden musste. Wer verbindet, waehlt danach
    // aus; das ist ein Klick mehr und eine Ueberraschung weniger.
    const calendarData = [];
    for (const cal of eventCalendars(calendars)) {
      const calColor = normalizeCalColor(cal.calendarColor) || '#4A90E2';
      const calName = calendarDisplayName(cal.displayName, 'Unnamed Calendar');

      conn.prepare(`
        INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled, writable)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(accountId, cal.url, calName, calColor, writableColumn(cal));

      calendarData.push({ url: cal.url, name: calName, color: calColor, enabled: false, writable: writableFromColumn(writableColumn(cal)) });
    }

    // Hat das neue Konto nichts zu heilen, laeuft die Heilung dort nie (#1270).
    // NACH der neuen Auswahl entschieden: eine hochgeladene Altzeile zaehlt nur
    // mit der Farbe ihres Zielkalenders, und die kann allein in dieser Auswahl
    // stehen. Die Auswahl des neuen Kontos selbst macht keine Zeile zu einer
    // mit lebendem Konto - die Abfrage sieht nur die ANDERER Konten.
    decideLegacyHeal(conn, accountId);
    return { accountId, calendarData };
  });

  log.info(`Added CalDAV account "${name}" with ${calendarData.length} calendars.`);

  return { accountId, calendars: calendarData };
}

/** @param {Connection} conn */
export function listAccounts(conn) {
  const accounts = conn.prepare(`
    SELECT id, name, caldav_url, username, created_at, last_sync,
           last_sync_error_reason, last_sync_error_params, last_sync_error_at
    FROM caldav_accounts
    ORDER BY created_at DESC
  `).all();

  // Do NOT return password (security)
  return accounts.map(acc => ({
    id: acc.id,
    name: acc.name,
    caldavUrl: acc.caldav_url,
    username: acc.username,
    createdAt: acc.created_at,
    lastSync: acc.last_sync,
    ...outcomeFields(acc, 'sync'),
    // Für die Rückfrage vor dem Löschen des Kontos (#732) - dieselbe Zahl, die
    // der Nutzer danach vermissen würde.
    eventCount: countAccountEvents(conn, acc.id),
  }));
}

/** Wie oft `updateAccount` gegen eine geaenderte Zeile neu entscheidet, bevor es aufgibt (#2947). */
const CALDAV_UPDATE_ROUNDS = 3;

/**
 * Zugangsdaten eines Kontos aendern; ein leeres Feld laesst den gespeicherten
 * Wert stehen.
 *
 * DAS GESPEICHERTE PASSWORT GEHOERT ZU EINEM SERVER UND EINEM BENUTZER, wie bei
 * CardDAV (server/utils/credential-origin.js). Wer den Server (Schema, Host,
 * Port) oder den Benutzernamen wechselt, muss es neu eingeben; sonst wirft die
 * Funktion mit `code = 'password_required'`, bevor irgendetwas gesendet oder
 * geschrieben ist. Ohne diese Regel testete der Verbindungstest unten die neue
 * Adresse mit dem gespeicherten Passwort - ein PUT mit fremder Adresse schickte
 * die Zugangsdaten des Haushalts sofort per Basic Auth dorthin. Ein anderer Pfad
 * auf demselben Server bleibt ohne Passwort moeglich.
 * @param {Connection} conn
 * @param {any} accountId
 * @param {{ name?: string, caldavUrl?: string, username?: string, password?: string,
 *   createClient?: any, assertStillAllowed?: () => void }} fields
 *   `assertStillAllowed` (#2947): the route's gates, asked in the write after the test.
 */
export async function updateAccount(conn, accountId, { name, caldavUrl, username, password, createClient, assertStillAllowed = () => {} }) {
  let account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  /** @type {any[] | null} */
  let calendars = null;
  // NACH DEM AWAIT NOCH EINMAL (#2947): "Passwort noetig", "anderer Server"
  // und der Verbindungstest beruhen auf der gelesenen Zeile. Hat ein anderes
  // Aendern sie waehrend des Tests umgestellt, faellt alles noch einmal gegen
  // die Zeile von jetzt - sonst ginge ein Passwort, das fuer den anderen
  // Server gespeichert wurde, mit dieser Adresse an den alten. Eine Runde mehr
  // gibt es nur, wenn dazwischen wirklich ein anderes Schreiben lag - und
  // hoechstens CALDAV_UPDATE_ROUNDS: aendert sich das Konto in jedem Test,
  // ist es ein Konflikt (409 `caldav_account_changed`), nichts ist gespeichert.
  for (let round = 1; ; round += 1) {
    if (!password
        && ((caldavUrl && !sameCredentialOrigin(caldavUrl, account.caldav_url))
          || (username && username !== account.username))) {
      const err = new Error('A new server or username needs the password again.');
      err.code = 'password_required';
      throw err;
    }

    // If credentials changed, test connection
    const credentialsChanged =
      (caldavUrl && caldavUrl !== account.caldav_url) ||
      (username && username !== account.username) ||
      (password && password !== account.password);
    if (!credentialsChanged) break;

    const testUrl = caldavUrl || account.caldav_url;
    const testUser = username || account.username;
    const testPwd = password || account.password;
    ({ calendars } = await testConnection(testUrl, testUser, testPwd, { createClient }));

    const current = getAccountById(conn, accountId);
    if (!current) throw accountGoneError(accountId);
    if (sameConnection(current, account)) break;
    if (round >= CALDAV_UPDATE_ROUNDS) {
      const err = /** @type {Error & { code?: string }} */ (new Error('The account changed while its connection was tested.'));
      err.code = 'caldav_account_changed';
      throw err;
    }
    account = current;
    calendars = null;
  }

  // Update account
  const updates = [];
  const values = [];

  if (name) { updates.push('name = ?'); values.push(name); }
  if (caldavUrl) { updates.push('caldav_url = ?'); values.push(caldavUrl); }
  if (username) { updates.push('username = ?'); values.push(username); }
  if (password) { updates.push('password = ?'); values.push(password); }

  if (updates.length === 0) {
    throw new HttpError(400, 'No fields to update.', { reason: 'caldav_no_fields_to_update' });
  }

  values.push(accountId);

  // Neue Adresse oder neuer Benutzer heisst: ein anderes Konto unter derselben
  // ID. Nur bei einer ECHTEN Aenderung: ein Schraegstrich am Ende, ein
  // grossgeschriebener Host oder der Standardport sind dieselbe Adresse. Ein
  // neues Passwort aendert daran nichts.
  const rehomed = (caldavUrl && !sameAccountUrl(caldavUrl, account.caldav_url))
    || (username && username !== account.username);

  withTx(conn, () => {
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
    assertStillAllowed();
    // Another account already has this address and username: the unique index
    // would refuse the UPDATE below, and the route could only answer 500 (#3531).
    if (conn.prepare('SELECT 1 FROM caldav_accounts WHERE caldav_url = ? AND username = ? AND id <> ?')
      .get(caldavUrl || account.caldav_url, username || account.username, accountId)) throw accountExistsError();
    // If credentials changed, refresh calendar list
    if (calendars) {
      // Wie in getCalendars({ refresh: true }): neue Zugangsdaten heißen neue
      // Kalenderliste, nicht neue Auswahl. Ein geändertes Passwort darf einen
      // abgewählten Kalender nicht wieder in den Sync holen (#732).
      const previous = new Map(
        conn.prepare('SELECT calendar_url, enabled FROM caldav_calendar_selection WHERE account_id = ?')
          .all(accountId).map((row) => [row.calendar_url, row.enabled === 1])
      );

      // Delete old selections
      conn.prepare('DELETE FROM caldav_calendar_selection WHERE account_id = ?').run(accountId);

      // Insert new selections
      for (const cal of eventCalendars(calendars)) {
        const calColor = normalizeCalColor(cal.calendarColor) || '#4A90E2';
        const calName = calendarDisplayName(cal.displayName, 'Unnamed Calendar');

        conn.prepare(`
          INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled, writable)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(accountId, cal.url, calName, calColor, (previous.get(cal.url) ?? false) ? 1 : 0, writableColumn(cal));
      }
    }

    conn.prepare(`
      UPDATE caldav_accounts SET ${updates.join(', ')} WHERE id = ?
    `).run(...values);

    // The new sign-in was just accepted: what the old one failed with is over (#3530).
    if (calendars) {
      recordOutcome(conn, accountId, 'sync', null);
      recordOutcome(conn, accountId, 'reminders', null);
    }

    if (rehomed) {
      // Die Termine bleiben am Konto: liefert der neue Server ihre UIDs,
      // findet der naechste Abruf dieselben Zeilen wieder (#1860). Die
      // wartenden Loeschauftraege dagegen meinen Objekte des alten Servers und
      // fallen im selben Zug - am neuen gibt es fuer sie nichts zu loeschen.
      const dropped = Number(conn.prepare(
        "DELETE FROM calendar_pending_deletions WHERE source = 'caldav' AND caldav_account_id = ?"
      ).run(accountId).changes) || 0;
      // Ebenso die Notizen nie gebuchter Uploads (#1882): ihre Adressen
      // meinen den alten Server, und eine Aufgabe hielte sonst für immer an
      // einer Liste des alten Kontos fest.
      dropUploadAttemptsOf(conn, { source: 'caldav', accountId });
      if (dropped) {
        log.warn(`Account ${accountId} points to a new server or user: dropped ${dropped} pending deletion(s) meant for the old one.`);
      }
      // Die Frist der Farb-Heilung (#1270) gilt dem alten Konto und wird neu
      // entschieden.
      decideLegacyHeal(conn, accountId);
    }
  });

  log.info(`Updated CalDAV account ${accountId}.`);

  return { success: true };
}

/**
 * `deleteEvents` nimmt die gespiegelten Termine mit (#732). Ohne die Option war
 * das Loeschen eines Kontos der einzige Weg, bei dem Termine sichtbar liegen
 * blieben, aber ihre Kalenderzuordnung verloren (`calendar_ref_id ON DELETE SET
 * NULL`) - Waisen, denen niemand mehr ansieht, woher sie kamen.
 *
 * Geloescht wird ueber das Konto der Zeile (`caldav_account_id`, #1860), nicht
 * ueber die Kalender der Auswahl: dieselbe Kalender-URL kann in zwei Konten
 * stehen, und die Termine des anderen bleiben.
 *
 * OHNE `deleteEvents` bleiben die Termine als Zeilen ohne Konto stehen. Das
 * naechste Konto, das ihre UID liefert, uebernimmt sie. Was an ihnen noch auf
 * den Versand wartete, faellt mit dem Konto: es gibt keinen Server mehr, an
 * den es gehen koennte, und eine wartende Bearbeitung hielte die Zeile sonst
 * von jeder Uebernahme fern.
 * @param {Connection} conn
 */
export function deleteAccount(conn, accountId, { deleteEvents = false } = {}) {
  const account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  // CASCADE räumt nur, was dem Konto selbst gehört: Kalender- und
  // Listenauswahl und die offenen VTODO-Löschungen. Die gespiegelten Aufgaben
  // und Einkaufsposten sind Nutzerdaten und bleiben - aber ihre
  // external_account_id trägt keinen Fremdschlüssel und zeigte danach ins Leere
  // (#617). Beim nächsten Löschen so einer Zeile scheiterte der Tombstone am
  // Fremdschlüssel von caldav_todo_pending_deletions: die Aufgabe ließe sich
  // lokal nicht mehr löschen, während die entfernte Kopie ohne Konto ohnehin
  // unerreichbar ist. Also entkoppeln, bevor das Konto verschwindet - beides in
  // einem Zug, damit keine Hälfte allein stehen bleibt.
  const { detached, removed } = withTx(conn, () => {
    // Ohne deleteEvents bleiben die Termine sichtbar stehen, verlieren aber ihre
    // Kalenderzuordnung - das war bis #732 der einzige Ausgang und ist jetzt der
    // ausdruecklich gewaehlte.
    const cleared = deleteEvents ? deleteAccountEvents(conn, accountId) : 0;
    // Termine und Loeschauftraege loest der Fremdschluessel vom Konto (SET
    // NULL bzw. CASCADE). Hier steht es noch einmal ausdruecklich, damit es
    // nicht davon abhaengt, dass er auf dieser Datei durchgesetzt wird.
    conn.prepare(`
      UPDATE calendar_events
      SET caldav_account_id = NULL, outbound_dirty = 0, outbound_move_to = NULL, outbound_attempts = 0
      WHERE caldav_account_id = ?
    `).run(accountId);
    conn.prepare(
      "DELETE FROM calendar_pending_deletions WHERE source = 'caldav' AND caldav_account_id = ?"
    ).run(accountId);
    // Das Upload-Ziel (`target_caldav_account_id`) trägt keinen Fremdschlüssel
    // und zeigte sonst ins Leere (#1885). Ein lokaler Termin ohne Ziel bleibt
    // lokal, wird nie gesendet und steht wieder im lokalen Standardkalender -
    // mit Ziel stand er in keinem.
    conn.prepare(`
      UPDATE calendar_events
      SET target_caldav_account_id = NULL, target_caldav_calendar_url = NULL
      WHERE target_caldav_account_id = ?
    `).run(accountId);
    // Ebenso die Notizen nie gebuchter Uploads (#1882).
    dropUploadAttemptsOf(conn, { source: 'caldav', accountId });
    const rows = detachAccountRows(conn, accountId);
    conn.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(accountId);
    // Die Frist der Farb-Heilung (#1270) haengt an keinem Fremdschluessel.
    conn.prepare('DELETE FROM sync_config WHERE key IN (?, ?)')
      .run(legacyColorHealKey(accountId), legacyColorSnapshotKey(accountId));
    return { detached: rows, removed: cleared };
  });

  log.info(
    `Deleted CalDAV account ${accountId} ("${account.name}"), detached ${detached} mirrored row(s).`
    + (removed ? `, ${removed} mirrored event(s) removed` : '')
  );

  return { success: true, removed };
}

// --------------------------------------------------------
// Calendar Selection
// --------------------------------------------------------

/**
 * @param {Connection} conn
 * @param {number} accountId
 * @param {{ refresh?: boolean, createClient?: any, assertStillAllowed?: () => void }} [options]
 *   `assertStillAllowed` (#2947): the route's gates, asked in the write after the query.
 */
export async function getCalendars(conn, accountId, { refresh = false, createClient, assertStillAllowed = () => {} } = {}) {
  const account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  if (!refresh) return storedCalendars(conn, accountId);

  // Refresh from server
  const { calendars } = await testConnection(
    account.caldav_url, account.username, account.password, { createClient }
  );

  // NACH DEM AWAIT NOCH EINMAL (#2947): waehrend der Abfrage kann das Konto
  // geloescht oder auf einen anderen Server umgestellt worden sein. Geloescht:
  // dieselbe 404 wie vor der Abfrage. Umgestellt: die Liste stammt vom alten
  // Server und wird nicht gespeichert; es bleibt, was gespeichert ist.
  const result = withTx(conn, () => {
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
    assertStillAllowed();
    const current = getAccountById(conn, accountId);
    if (!current) throw accountGoneError(accountId);
    if (!sameConnection(current, account)) {
      log.info(`Account ${accountId} changed during the refresh - the calendars of the old server are not stored.`);
      return null;
    }

    // DIE ABWAHL ÜBERLEBT DIE AKTUALISIERUNG: „Kalender aktualisieren" holt die
    // Liste vom Server, es ist keine Zurücksetzung. Vorher lief hier ein DELETE
    // mit anschließendem INSERT auf enabled=1, und jeder bewusst abgewählte
    // Kalender kam ungefragt zurück in den Sync - beim nächsten Lauf mitsamt
    // seinen Terminen (#732). Deshalb den Stand je calendar_url vorher sichern
    // und nur für NEUE Kalender die Vorgabe „an" setzen.
    const previous = new Map(
      conn.prepare('SELECT calendar_url, enabled FROM caldav_calendar_selection WHERE account_id = ?')
        .all(accountId).map((row) => [row.calendar_url, row.enabled === 1])
    );

    conn.prepare('DELETE FROM caldav_calendar_selection WHERE account_id = ?').run(accountId);

    const stored = [];
    for (const cal of eventCalendars(calendars)) {
      const calColor = normalizeCalColor(cal.calendarColor) || '#4A90E2';
      const calName = calendarDisplayName(cal.displayName, 'Unnamed Calendar');
      // Bekannter Kalender behaelt seinen Stand, ein neu gemeldeter kommt
      // abgewaehlt - dieselbe Opt-in-Regel wie beim Anlegen des Kontos (#732).
      const enabled = previous.get(cal.url) ?? false;

      conn.prepare(`
        INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled, writable)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(accountId, cal.url, calName, calColor, enabled ? 1 : 0, writableColumn(cal));

      stored.push({
        calendarUrl: cal.url,
        calendarName: calName,
        calendarColor: calColor,
        enabled,
        writable: writableFromColumn(writableColumn(cal)),
      });
    }
    return stored;
  });
  if (!result) return storedCalendars(conn, accountId);

  log.info(`Refreshed calendars for account ${accountId}.`);

  return result;
}

/**
 * Die gespeicherte Kalenderauswahl eines Kontos, ohne den Server zu fragen.
 * @param {Connection} conn
 * @param {number} accountId
 */
function storedCalendars(conn, accountId) {
  // Return from DB
  const calendars = conn.prepare(`
    SELECT calendar_url, calendar_name, calendar_color, enabled, writable
    FROM caldav_calendar_selection
    WHERE account_id = ?
    ORDER BY calendar_name
  `).all(accountId);

  // Standard-Personen je Kalender (#459, #1897) aus der geteilten
  // external_calendars-Tabelle und ihrer Join-Tabelle.
  const sets = readAllDefaultAssignees(conn, 'calendar');
  const extRows = conn.prepare(`SELECT id, external_id, reminder_offsets FROM external_calendars WHERE source = 'caldav'`).all();
  const assigneeMap = new Map(extRows.map((/** @type {any} */ r) => [r.external_id, sets.get(Number(r.id)) ?? []]));
  const reminderMap = new Map(extRows.map((/** @type {any} */ r) => [r.external_id, parseRuleOffsets(r.reminder_offsets)]));

  return calendars.map(cal => ({
    calendarUrl: cal.calendar_url,
    calendarName: cal.calendar_name,
    calendarColor: cal.calendar_color,
    enabled: cal.enabled === 1,
    // Nimmt der Kalender neue Termine an (#1840)? null: der Server sagt es
    // nicht. Dazu, wie viele Termine auf ihren Upload hierher warten - bei
    // einem nur lesbaren Kalender sind das die, die nie ankommen.
    writable: writableFromColumn(cal.writable),
    waitingUploads: countWaitingUploads(conn, accountId, cal.calendar_url),
    ...assigneeFields(assigneeMap.get(cal.calendar_url) ?? []),
    reminder_offsets: reminderMap.get(cal.calendar_url) ?? [],
    synced: assigneeMap.has(cal.calendar_url),
    // Die Zahl reist mit der Liste, damit die Rückfrage beim Abwählen sie
    // sofort nennen kann (#732). Ein eigener Endpunkt dafür wäre ein zweiter
    // Roundtrip genau in dem Moment, in dem der Nutzer auf eine Antwort wartet.
    eventCount: countMirroredEvents(conn, [cal.calendar_url], { accountId }),
  }));
}

/**
 * `deleteEvents` räumt beim ABWÄHLEN zusätzlich die bereits gespiegelten Termine
 * weg (#732). Nur beim Abwählen: beim Einschalten gibt es nichts aufzuräumen,
 * und ein Flag, das in beide Richtungen etwas täte, wäre eine Falle für jeden
 * künftigen Aufrufer.
 * @param {Connection} conn
 */
export function updateCalendarSelection(conn, accountId, calendarUrl, enabled, { deleteEvents = false } = {}) {
  const account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  const enabledValue = enabled ? 1 : 0;

  const result = conn.prepare(`
    UPDATE caldav_calendar_selection
    SET enabled = ?
    WHERE account_id = ? AND calendar_url = ?
  `).run(enabledValue, accountId, calendarUrl);

  if (result.changes === 0) {
    throw new HttpError(404, 'Calendar not found for this account.', { reason: 'caldav_calendar_not_found' });
  }

  const removed = (!enabled && deleteEvents)
    ? deleteMirroredEvents(conn, [calendarUrl], { accountId })
    : 0;

  log.info(`Calendar selection updated: account ${accountId}, calendar ${calendarUrl}, enabled=${enabled}`
    + (removed ? `, ${removed} mirrored event(s) removed` : ''));

  return { success: true, removed };
}

/**
 * Wie viele gespiegelte Termine gehören diesem Konto? Für die Rückfrage vor dem
 * Löschen - dieselbe Zahl, die `deleteEvents` danach entfernt.
 * @param {Connection} conn
 */
export function countAccountEvents(conn, accountId) {
  return countEventsOfAccount(conn, accountId);
}
