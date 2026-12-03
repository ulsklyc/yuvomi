/**
 * Modul: Generic CalDAV Sync
 * Zweck: Multi-Account CalDAV synchronization with calendar selection
 * Abhängigkeiten: tsdav, server/db.js, server/services/ics-parser.js
 */

import { createLogger } from '../logger.js';
const log = createLogger('CalDAV');

import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { upsertExternalCalendar } from './external-calendars.js';
import {
  legacyColorSnapshotKey, forgetLegacyColorSnapshot, legacyColorChosenIds,
  legacyColorHealKey, legacyColorHealEnded, legacyColorCutoff,
} from './legacy-color-snapshot.js';
import { assignNewOverride, calendarDefaultAssignees, reassignDefaultOnCalendarMove } from './sync-assignment.js';
import { assigneeFields, readAllDefaultAssignees } from './default-assignees.js';
import {
  pruneDeletedEvents, countMirroredEvents, deleteMirroredEvents,
  countAccountEvents as countEventsOfAccount, deleteAccountEvents,
} from './calendar-prune.js';
import * as outbound from './calendar-outbound/index.js';
import { dropUploadAttemptsOf } from './caldav-upload-attempts.js';
import { processPendingDeletions, processPendingUpdates, flushAccount, ObjectIndex } from './caldav-outbound.js';
import { detachAccountRows } from './caldav-todo-outbound.js';
import { accountGoneError, sameConnection } from '../utils/caldav-account-check.js';
import { runSerialized } from '../utils/sync-lock.js';
import { toICSDatetime, escapeICSText } from '../utils/ics-format.js';
import { eventDateTimeFields, rruleForDtstart } from '../utils/ics-datetime.js';
import { vtimezoneFor } from '../utils/vtimezone.js';
import { householdTimeZone } from '../utils/timezone.js';
import {
  createCalDAVClient, supportsComponent, createUploadGate, withAccountOrigin,
  writableColumn, writableFromColumn, acceptsNewEntries,
} from '../utils/caldav-client.js';
import { sqlLooksLikeOwnEventUid } from '../utils/own-uid.js';
import { sameCredentialOrigin } from '../utils/credential-origin.js';
import { rruleLine } from './recurrence.js';
import { nearestIcalColorName } from '../utils/ical-color.js';
import { normalizeCalColor, calendarDisplayName } from '../utils/calendar-meta.js';
import { authoredAfterInbound, outboundEvent, outboundRecurrenceRule } from './outbound-dtstart.js';
import { icsReading, icsSnapshot, isEcho } from './outbound-echo.js';
import { followInboundStartChange } from './calendar-occurrence-overrides.js';
import { storeImportedExceptions } from './imported-occurrence-key.js';

// Reused functions from apple-calendar.js
import {
  parseICS,
  formatICSDate,
  tzLocalToUTC,
  applyDuration,
  normalizeRecurrenceOverrides,
  providerStatusOf
} from './ics-parser.js';

// Historisch hier beheimatet, inzwischen in utils/ics-format.js - der Re-Export
// hält die bestehenden Importpfade (Tests, ics-Export) gültig.
export { toICSDatetime };

function buildCalDAVICS(event, householdZone = null) {
  const uid  = outbound.eventUidFor(event.id);
  const now  = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // Die Zeiten und ihre Zone bestimmt eventDateTimeFields; bis #938 stand hier
  // ein blankes `DTSTART:20260830T100000`, das keinen Zeitpunkt bezeichnet,
  // sondern eine Uhrzeit ohne Uhr.
  // Start/Ende mit der eigenen Wiederholungsregel in Einklang (#986); ein
  // importiertes DTSTART bleibt unberuehrt (#756).
  const when = eventDateTimeFields(outboundEvent(event, { householdZone }), householdZone);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Yuvomi//CalDAV Sync//EN',
  ];
  // RFC 5545: ein TZID-Parameter braucht sein VTIMEZONE im selben VCALENDAR,
  // und zwar bevor es benutzt wird.
  if (when.tzid) lines.push(...vtimezoneFor(when.tzid, Number(String(event.start_datetime).slice(0, 4))));
  lines.push(
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    `SUMMARY:${escapeICSText(event.title)}`,
    `DTSTART${when.dtstart.params}:${when.dtstart.value}`,
    `DTEND${when.dtend.params}:${when.dtend.value}`,
  );

  if (event.description)     lines.push(`DESCRIPTION:${escapeICSText(event.description)}`);
  if (event.location)        lines.push(`LOCATION:${escapeICSText(event.location)}`);
  // Eigenfarbe als CSS3-Name (RFC 7986, #897). Ein Termin ohne eigene Farbe
  // bekommt keine Zeile und erbt beim Anbieter die des Kalenders.
  const colorName = nearestIcalColorName(event.color);
  if (colorName) lines.push(`COLOR:${colorName}`);

  // Ein reines Datum als UNTIL wird neben einem getimten DTSTART zum Ende des
  // Ortstags in UTC (#1974, utils/rrule-until.js); ein UNTIL aus dem alten
  // Formular an einer eigenen Serie ohne Zone zuvor zum Datum (#1992).
  if (event.recurrence_rule) {
    lines.push(rruleLine(rruleForDtstart(outboundRecurrenceRule(event), when)));
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

// --------------------------------------------------------
// Helper Functions
// --------------------------------------------------------

/**
 * SQL-Bedingung der Farb-Heilung (#1270) fuer selbst hochgeladene Zeilen, mit
 * dem Tabellenpraefix `t` (leer oder `e.`).
 *
 * Eine solche Zeile kann eine eingebrannte Farbe tragen: vor v2.49 angelegt,
 * ohne COLOR hochgeladen (vor #897), und der naechste Inbound schrieb die
 * Farbe des Kalenders hinein, in dem sie lag - ihres Zielkalenders. Wurde sie
 * spaeter bearbeitet, fror Migration 167 diese Farbe ein. Das ist die
 * haeufigste Gruppe von #1270, pauschal ausnehmen darf man sie nicht.
 *
 * Sie ist aber auch der Weg fuer Zeilen, die NIE eingebrannt wurden - etwa ein
 * von `retireLegacyInstances()` (google-calendar/sync.js) abgeloestes
 * Google-Vorkommen mit user_modified = 1, altem created_at und bewusst
 * gewaehlter Farbe. Deshalb gilt fuer sie die engere Frage: ist ihre Farbe
 * genau die ihres EIGENEN Zielkalenders, also die, die damals eingebrannt
 * wurde? Die Farbe eines anderen Kalenders des Kontos spricht fuer eine Wahl.
 * Das Ziel hat der Upload seit jeher stehen lassen; eine Zeile ohne Ziel ist
 * kein Kandidat (der Vergleich mit einem Ziel NULL findet keine Farbe).
 */
function uploadedRowRule(t) {
  // Selbst hochgeladen: beide UID-Muster, aus der einen Quelle (own-uid.js).
  return `(NOT ${sqlLooksLikeOwnEventUid(`${t}external_calendar_id`)}
       OR (lower(${t}color) IN (
             SELECT lower(calendar_color) FROM caldav_calendar_selection
              WHERE calendar_url = ${t}target_caldav_calendar_url AND calendar_color IS NOT NULL
             UNION
             SELECT lower(color) FROM external_calendars
              WHERE source = 'caldav' AND external_id = ${t}target_caldav_calendar_url AND color IS NOT NULL)))`;
}

/**
 * Das Kalender-Home einer Sammlungs-URL fuer die Zurechnung verwaister
 * Kalender (#1270): Origin plus Pfad ohne letztes Segment, oder null, wenn es
 * keinen Besitzer erkennen laesst - Query-adressiert oder direkt an der Wurzel.
 */
function calendarHome(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return null; }
  if (parsed.search) return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  return `${parsed.origin}/${segments.slice(0, -1).join('/')}/`;
}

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


/**
 * Laeuft die Farb-Heilung fuer dieses Konto, und mit welchen Farben? null,
 * wenn nicht. Beim ersten Lauf nach dem Update startet sie die Frist und legt
 * den Schnappschuss an.
 *
 * DER SCHNAPPSCHUSS haelt fest, welche Farbe eine Altzeile bei Fristbeginn
 * trug. Geheilt wird nur, solange sie genau diese Farbe traegt: waehlt jemand
 * innerhalb der Frist eine Farbe - auch eine Kalenderfarbe, und auch an einer
 * schon geheilten Zeile -, ist das eine Wahl nach Fristbeginn, und die bleibt,
 * selbst wenn der Server die COLOR-Zeile verwirft. Ein Zeitstempel, den nur
 * eine lokale Bearbeitung setzt, gibt es nicht (`updated_at` setzt ein Trigger
 * bei jedem UPDATE, auch beim Sync); die Farbe selbst ist der Vergleich.
 *
 * EINE FRIST STATT EINES FERTIG-MERKERS. Wann ein Konto "fertig" ist, laesst
 * sich nicht sicher sagen: eine leere Antwort, ein abgewaehlter oder kurz
 * fehlender Kalender, ein verworfener VEVENT - jede Regel dafuer liess die
 * Heilung entweder zu frueh enden oder nie. Eine feste Zeit endet sicher und
 * gibt jedem Termin, den ein Lauf in dieser Zeit sieht, seine Heilung.
 */
function legacyHealState(conn, accountId, { serverCalendars = [], cutoff = null, now = new Date() } = {}) {
  const key = legacyColorHealKey(accountId);
  const snapshotKey = legacyColorSnapshotKey(accountId);
  const value = conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value;
  if (value == null) {
    // Fristbeginn: Frist und Schnappschuss in EINER Anweisung, damit es keinen
    // Stand mit dem einen und ohne das andere gibt.
    const colors = legacyCalendarColors(conn, accountId, serverCalendars);
    // Schon lokal umgefaerbt, bevor dieser Schnappschuss entsteht: keine
    // Altlast. Ist die Vormerkliste unlesbar, nimmt er nichts auf.
    const chosen = legacyColorChosenIds(conn);
    const snapshot = new Map();
    for (const row of chosen === null ? [] : legacyCandidateRows(conn, cutoff)) {
      const color = String(row.color).toLowerCase();
      if (colors.has(color) && !chosen.has(row.id)) snapshot.set(row.id, color);
    }
    conn.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?), (?, ?)').run(
      key, now.toISOString(), snapshotKey, JSON.stringify(Object.fromEntries(snapshot))
    );
    return { colors, snapshot };
  }
  // `never` (und jeder andere Wert, der kein Datum ist) schaltet die Heilung
  // aus. Ein Beginn in der Zukunft - die Uhr ging beim Start vor - verlaengert
  // sie nicht.
  //
  // Bekannte Grenze: die Frist beginnt mit dem ersten Lauf, bei einem Konto,
  // das lange nicht synchronisiert, also spaet. Das ist dasselbe Risiko wie
  // ein frueher Beginn; eine gerade gewaehlte Farbe schuetzt der Schnappschuss
  // (und fuer den laufenden Sync die Neupruefung im UPDATE).
  //
  // Ist die Frist vorbei, faellt der Schnappschuss (#1442): aus ihm heilt
  // nichts mehr. Der Fristbeginn bleibt, sonst finge sie neu an.
  if (legacyColorHealEnded(value, now)) {
    conn.prepare('DELETE FROM sync_config WHERE key = ?').run(snapshotKey);
    return null;
  }
  if (now.getTime() < Date.parse(value)) return null;
  // Fehlt der Schnappschuss oder ist er unlesbar, heilt nichts (fail closed).
  let parsed;
  try { parsed = JSON.parse(conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(snapshotKey)?.value ?? ''); }
  catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const snapshot = new Map(Object.entries(parsed).map(([id, color]) => [Number(id), String(color).toLowerCase()]));
  return { colors: legacyCalendarColors(conn, accountId, serverCalendars), snapshot };
}

/**
 * Die Altzeilen, die die Heilung ueberhaupt fassen darf, ohne die Frage nach
 * der Farbe des Kontos: CalDAV, color_modified = 1, user_modified = 1, mit
 * Farbe, vor dem Fix entstanden, und hochgeladene nur mit ihrer Zielfarbe.
 */
function legacyCandidateRows(conn, cutoff) {
  return conn.prepare(`
    SELECT id, color FROM calendar_events
    WHERE external_source = 'caldav'
      AND color_modified = 1 AND user_modified = 1 AND color IS NOT NULL
      AND ${uploadedRowRule('calendar_events.')}
      AND (? IS NULL OR datetime(created_at) <= datetime(?))
  `).all(cutoff, cutoff);
}

/**
 * Gibt es Altzeilen, die an keinem Kalender eines ANDEREN Kontos haengen und
 * die dieses Konto damit per UID uebernehmen koennte? Nur dann heilt ein neu
 * angelegtes oder umgehaengtes Konto (#1270).
 *
 * Ein wirklich neues Konto hat keine Termine aus der Zeit vor v2.50. Ein WIEDER
 * angelegtes schon: `deleteAccount` laesst die Termine standardmaessig stehen,
 * und der Inbound uebernimmt sie per UID - samt eingebrannter Farbe. Loeschen
 * und neu Anlegen ist genau das, was jemand mit falschen Farben versucht.
 * Abgegrenzt wird ueber die Zeilen selbst, nicht ueber die URLs des Kontos:
 * die Zeile kann noch auf einen Kalender zeigen, der auf dem Server laengst
 * geloescht ist, waehrend ihr Termin in einem anderen liegt.
 */
function hasOrphanedLegacyRows(conn, accountId) {
  const cutoff = legacyColorCutoff(conn);
  return !!conn.prepare(`
    SELECT 1 FROM calendar_events e
    LEFT JOIN external_calendars x ON x.id = e.calendar_ref_id
    WHERE e.external_source = 'caldav'
      AND e.color_modified = 1 AND e.user_modified = 1 AND e.color IS NOT NULL
      AND ${uploadedRowRule('e.')}
      AND (? IS NULL OR datetime(e.created_at) <= datetime(?))
      AND (x.external_id IS NULL
           OR x.external_id NOT IN (SELECT calendar_url FROM caldav_calendar_selection WHERE account_id <> ?))
    LIMIT 1
  `).get(cutoff, cutoff, accountId);
}

/** Heilung fuer dieses Konto neu entscheiden: Frist verwerfen, ggf. ganz aus. */
function decideLegacyHeal(conn, accountId) {
  const key = legacyColorHealKey(accountId);
  conn.prepare('DELETE FROM sync_config WHERE key IN (?, ?)').run(key, legacyColorSnapshotKey(accountId));
  if (!hasOrphanedLegacyRows(conn, accountId)) {
    conn.prepare("INSERT INTO sync_config (key, value) VALUES (?, 'never')").run(key);
  }
}

/**
 * Die Kalenderfarben, die der alte Import (bis v2.48) in Termine DIESES Kontos
 * eingebrannt haben kann (#1270), kleingeschrieben.
 *
 * Nur Sammlungen, die Termine fuehren: eine reine Aufgabenliste (VTODO) hat
 * nie eine Farbe in einen VEVENT eingebrannt. Konten von vor dem
 * Komponentenfilter tragen solche Listen noch in der Auswahl (#617). Soweit
 * `serverCalendars` die Faehigkeiten einer Sammlung kennt, zaehlt ihre Farbe
 * deshalb nur mit VEVENT; eine Sammlung, die der Server nicht (mehr) meldet,
 * zaehlt wie bisher.
 *
 * Zwei Quellen. Die Auswahl des Kontos traegt jeden Kalender, den der Server
 * noch meldet, auch abgewaehlte. Ein inzwischen auf dem Server GELOESCHTER
 * Kalender faellt beim Aktualisieren aus der Auswahl, seine Farbe steht dann
 * nur noch in `external_calendars` - und genau das ist der Fall, in dem jemand
 * Termine aus einem alten Kalender umzieht und ihn danach aufgibt. Diese
 * Tabelle kennt aber kein Konto. Einem Konto zugerechnet wird ein Eintrag dort
 * deshalb nur, wenn er in keiner fremden Auswahl steht UND im selben
 * Kalender-Home liegt wie ein Kalender dieses Kontos (die URL ohne ihr letztes
 * Segment: `/calendars/<nutzer>/` bei Nextcloud und Radicale, `/<dsid>/calendars/`
 * bei iCloud). Sonst heilte die Farbe eines fremden Kontos eine hier bewusst
 * gewaehlte.
 *
 * Das Home ist eine Schaetzung, und im Zweifel wird NICHT zugerechnet: bei
 * einer Sammlung, die per Query adressiert wird (`urlParts()` in
 * utils/caldav-client.js haelt den Query bewusst als Teil der Identitaet),
 * sagt der Pfad nichts ueber den Besitzer; ein Home direkt an der Wurzel
 * teilen sich alle Konten eines Servers; und ein Home, in dem auch ein anderes
 * Konto Kalender fuehrt, gehoert keinem allein. Die Auswahl des Kontos selbst
 * ist davon nicht betroffen - sie ist gespeicherter Besitz, keine Schaetzung.
 *
 * Bekannte Grenze: manche Server legen alle Konten unter ein gemeinsames erstes
 * Segment ohne Nutzersegment (OX/mailbox.org: `/caldav/<base64-id>/`). Deren
 * Home ist `/caldav/` fuer jeden. `foreignHomes` erkennt das nur, solange das
 * andere Konto lebt und eine Auswahl hat - der Kalender eines GELOESCHTEN
 * OX-Kontos kann dem verbliebenen zugerechnet werden. Ein Schaden entsteht dann
 * nur bei einer exakt gleichen, bewusst gewaehlten Farbe. Von Radicale
 * (`/<nutzer>/<kalender>/`, Home ebenfalls ein Segment tief) ist das am Pfad
 * nicht zu unterscheiden, deshalb bleibt es bei diesem Hinweis.
 */
function legacyCalendarColors(conn, accountId, serverCalendars = []) {
  const byUrl = new Map(serverCalendars.map((sc) => [sc.url, sc]));
  // Meldet der Server die Sammlung, entscheiden ihre Faehigkeiten. Meldet er
  // sie nicht mehr, weiss niemand, was sie war: die Auswahl speichert weder
  // Komponenten noch den Grund einer Abschaltung. Eine ABGESCHALTETE Auswahl,
  // die der Server nicht mehr listet, zaehlt deshalb nicht mit - sie kann eine
  // frueher automatisch abgeschaltete Aufgabenliste sein. Ein auf dem Server
  // geloeschter Kalender, der Termine fuehrte, zaehlt weiter ueber
  // `external_calendars`: dort landen nur Sammlungen, die als Terminkalender
  // gelesen wurden.
  const holdsEvents = (url, enabled = true) => (byUrl.has(url)
    ? supportsComponent(byUrl.get(url), 'VEVENT')
    : enabled);
  const colors = new Set();
  const homes = new Set();
  const own = conn.prepare(
    'SELECT calendar_url, calendar_color, enabled FROM caldav_calendar_selection WHERE account_id = ?'
  ).all(accountId);
  for (const row of own) {
    const h = calendarHome(row.calendar_url);
    if (h) homes.add(h);
    if (row.calendar_color && holdsEvents(row.calendar_url, row.enabled === 1)) {
      colors.add(String(row.calendar_color).toLowerCase());
    }
  }
  const foreignRows = conn.prepare(
    'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id <> ?'
  ).all(accountId);
  const foreign = new Set(foreignRows.map((row) => row.calendar_url));
  // Ein Home, in dem auch ein anderes Konto Kalender fuehrt, ist nicht
  // eindeutig: ein verwaister Kalender darin koennte jedem der beiden gehoeren.
  const foreignHomes = new Set(foreignRows.map((row) => calendarHome(row.calendar_url)).filter(Boolean));
  const known = conn.prepare(
    "SELECT external_id, color FROM external_calendars WHERE source = 'caldav' AND color IS NOT NULL"
  ).all();
  for (const row of known) {
    if (foreign.has(row.external_id)) continue;
    const h = calendarHome(row.external_id);
    if (!h || !homes.has(h) || foreignHomes.has(h) || !holdsEvents(row.external_id)) continue;
    colors.add(String(row.color).toLowerCase());
  }
  return colors;
}

// --------------------------------------------------------
// Credentials Helpers
// --------------------------------------------------------

function getAccountById(accountId) {
  return db.get().prepare('SELECT * FROM caldav_accounts WHERE id = ?').get(accountId);
}

function getAllAccounts() {
  return db.get().prepare('SELECT * FROM caldav_accounts').all();
}

/**
 * Whether the account exists (#2810, group 10b): the routes with an account in
 * the path ask this before the service, so an unknown account is a 404 of its
 * own instead of the plain Error the service throws for it (500, or 502
 * `remote_failed` as if the server had refused).
 * @param {number} accountId
 * @returns {boolean}
 */
function accountExists(accountId) {
  return db.get().prepare('SELECT 1 FROM caldav_accounts WHERE id = ?').get(accountId) !== undefined;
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
    // `cause` keeps status and network code for the route's answer (Phase 0 H).
    const failed = new Error(`CalDAV connection failed: ${err.message}`, { cause: err });
    // Der eine Fall, den die App selbst kennt (#1909): der Server hat
    // geantwortet, das Konto hat nur keine Kalender. Alles andere ist die
    // Angabe des fremden Servers und bleibt ohne Code.
    if (err.code === 'caldav_no_calendars') failed.code = err.code;
    throw failed;
  }
}

// --------------------------------------------------------
// Account Management
// --------------------------------------------------------

/**
 * @param {string} name
 * @param {string} caldavUrl
 * @param {string} username
 * @param {string} password
 * @param {{ createClient?: any, assertStillAllowed?: () => void }} [options]
 *   `assertStillAllowed` (#2947): the route's gates, asked after the connection test.
 */
async function addAccount(name, caldavUrl, username, password, { createClient, assertStillAllowed = () => {} } = {}) {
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
  const existing = db.get().prepare(
    'SELECT id FROM caldav_accounts WHERE caldav_url = ? AND username = ?'
  ).get(caldavUrl, username);

  if (existing) {
    const duplicate = new Error('Account with this URL and username already exists.');
    duplicate.code = 'caldav_account_exists';
    throw duplicate;
  }

  // Warn if DB_ENCRYPTION_KEY not set
  if (!process.env.DB_ENCRYPTION_KEY) {
    log.warn('WARNING: DB_ENCRYPTION_KEY is not set - CalDAV credentials will be stored unencrypted.');
  }

  // Konto, Kalenderauswahl und die Entscheidung ueber die Farb-Heilung
  // (#1270) in EINEM Zug: ein Konto ohne diese Entscheidung heilte, obwohl es
  // nichts zu heilen gibt, und eine Entscheidung ohne Konto zeigte ins Leere.
  const { accountId, calendarData } = withTx(db.get(), () => {
    const result = db.get().prepare(`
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

      db.get().prepare(`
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
    decideLegacyHeal(db.get(), accountId);
    return { accountId, calendarData };
  });

  log.info(`Added CalDAV account "${name}" with ${calendarData.length} calendars.`);

  return { accountId, calendars: calendarData };
}

function listAccounts() {
  const accounts = db.get().prepare(`
    SELECT id, name, caldav_url, username, created_at, last_sync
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
    // Für die Rückfrage vor dem Löschen des Kontos (#732) - dieselbe Zahl, die
    // der Nutzer danach vermissen würde.
    eventCount: countAccountEvents(acc.id),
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
 * @param {any} accountId
 * @param {{ name?: string, caldavUrl?: string, username?: string, password?: string,
 *   createClient?: any, assertStillAllowed?: () => void }} fields
 *   `assertStillAllowed` (#2947): the route's gates, asked in the write after the test.
 */
async function updateAccount(accountId, { name, caldavUrl, username, password, createClient, assertStillAllowed = () => {} }) {
  let account = getAccountById(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found.`);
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

    const current = getAccountById(accountId);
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
    throw new Error('No fields to update.');
  }

  values.push(accountId);

  // Neue Adresse oder neuer Benutzer heisst: ein anderes Konto unter derselben
  // ID. Nur bei einer ECHTEN Aenderung: ein Schraegstrich am Ende, ein
  // grossgeschriebener Host oder der Standardport sind dieselbe Adresse. Ein
  // neues Passwort aendert daran nichts.
  const rehomed = (caldavUrl && !sameAccountUrl(caldavUrl, account.caldav_url))
    || (username && username !== account.username);

  withTx(db.get(), () => {
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
    assertStillAllowed();
    // If credentials changed, refresh calendar list
    if (calendars) {
      // Wie in getCalendars({ refresh: true }): neue Zugangsdaten heißen neue
      // Kalenderliste, nicht neue Auswahl. Ein geändertes Passwort darf einen
      // abgewählten Kalender nicht wieder in den Sync holen (#732).
      const previous = new Map(
        db.get().prepare('SELECT calendar_url, enabled FROM caldav_calendar_selection WHERE account_id = ?')
          .all(accountId).map((row) => [row.calendar_url, row.enabled === 1])
      );

      // Delete old selections
      db.get().prepare('DELETE FROM caldav_calendar_selection WHERE account_id = ?').run(accountId);

      // Insert new selections
      for (const cal of eventCalendars(calendars)) {
        const calColor = normalizeCalColor(cal.calendarColor) || '#4A90E2';
        const calName = calendarDisplayName(cal.displayName, 'Unnamed Calendar');

        db.get().prepare(`
          INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled, writable)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(accountId, cal.url, calName, calColor, (previous.get(cal.url) ?? false) ? 1 : 0, writableColumn(cal));
      }
    }

    db.get().prepare(`
      UPDATE caldav_accounts SET ${updates.join(', ')} WHERE id = ?
    `).run(...values);

    if (rehomed) {
      // Die Termine bleiben am Konto: liefert der neue Server ihre UIDs,
      // findet der naechste Abruf dieselben Zeilen wieder (#1860). Die
      // wartenden Loeschauftraege dagegen meinen Objekte des alten Servers und
      // fallen im selben Zug - am neuen gibt es fuer sie nichts zu loeschen.
      const dropped = Number(db.get().prepare(
        "DELETE FROM calendar_pending_deletions WHERE source = 'caldav' AND caldav_account_id = ?"
      ).run(accountId).changes) || 0;
      // Ebenso die Notizen nie gebuchter Uploads (#1882): ihre Adressen
      // meinen den alten Server, und eine Aufgabe hielte sonst für immer an
      // einer Liste des alten Kontos fest.
      dropUploadAttemptsOf({ source: 'caldav', accountId });
      if (dropped) {
        log.warn(`Account ${accountId} points to a new server or user: dropped ${dropped} pending deletion(s) meant for the old one.`);
      }
      // Die Frist der Farb-Heilung (#1270) gilt dem alten Konto und wird neu
      // entschieden.
      decideLegacyHeal(db.get(), accountId);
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
 */
function deleteAccount(accountId, { deleteEvents = false } = {}) {
  const account = getAccountById(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found.`);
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
  const { detached, removed } = withTx(db.get(), () => {
    // Ohne deleteEvents bleiben die Termine sichtbar stehen, verlieren aber ihre
    // Kalenderzuordnung - das war bis #732 der einzige Ausgang und ist jetzt der
    // ausdruecklich gewaehlte.
    const cleared = deleteEvents ? deleteAccountEvents(db.get(), accountId) : 0;
    // Termine und Loeschauftraege loest der Fremdschluessel vom Konto (SET
    // NULL bzw. CASCADE). Hier steht es noch einmal ausdruecklich, damit es
    // nicht davon abhaengt, dass er auf dieser Datei durchgesetzt wird.
    db.get().prepare(`
      UPDATE calendar_events
      SET caldav_account_id = NULL, outbound_dirty = 0, outbound_move_to = NULL, outbound_attempts = 0
      WHERE caldav_account_id = ?
    `).run(accountId);
    db.get().prepare(
      "DELETE FROM calendar_pending_deletions WHERE source = 'caldav' AND caldav_account_id = ?"
    ).run(accountId);
    // Das Upload-Ziel (`target_caldav_account_id`) trägt keinen Fremdschlüssel
    // und zeigte sonst ins Leere (#1885). Ein lokaler Termin ohne Ziel bleibt
    // lokal, wird nie gesendet und steht wieder im lokalen Standardkalender -
    // mit Ziel stand er in keinem.
    db.get().prepare(`
      UPDATE calendar_events
      SET target_caldav_account_id = NULL, target_caldav_calendar_url = NULL
      WHERE target_caldav_account_id = ?
    `).run(accountId);
    // Ebenso die Notizen nie gebuchter Uploads (#1882).
    dropUploadAttemptsOf({ source: 'caldav', accountId });
    const rows = detachAccountRows(accountId);
    db.get().prepare('DELETE FROM caldav_accounts WHERE id = ?').run(accountId);
    // Die Frist der Farb-Heilung (#1270) haengt an keinem Fremdschluessel.
    db.get().prepare('DELETE FROM sync_config WHERE key IN (?, ?)')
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
 * @param {number} accountId
 * @param {{ refresh?: boolean, createClient?: any, assertStillAllowed?: () => void }} [options]
 *   `assertStillAllowed` (#2947): the route's gates, asked in the write after the query.
 */
async function getCalendars(accountId, { refresh = false, createClient, assertStillAllowed = () => {} } = {}) {
  const account = getAccountById(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found.`);
  }

  if (!refresh) return storedCalendars(accountId);

  // Refresh from server
  const { calendars } = await testConnection(
    account.caldav_url, account.username, account.password, { createClient }
  );

  // NACH DEM AWAIT NOCH EINMAL (#2947): waehrend der Abfrage kann das Konto
  // geloescht oder auf einen anderen Server umgestellt worden sein. Geloescht:
  // dieselbe 404 wie vor der Abfrage. Umgestellt: die Liste stammt vom alten
  // Server und wird nicht gespeichert; es bleibt, was gespeichert ist.
  const database = db.get();
  const result = withTx(database, () => {
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
    assertStillAllowed();
    const current = getAccountById(accountId);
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
      database.prepare('SELECT calendar_url, enabled FROM caldav_calendar_selection WHERE account_id = ?')
        .all(accountId).map((row) => [row.calendar_url, row.enabled === 1])
    );

    database.prepare('DELETE FROM caldav_calendar_selection WHERE account_id = ?').run(accountId);

    const stored = [];
    for (const cal of eventCalendars(calendars)) {
      const calColor = normalizeCalColor(cal.calendarColor) || '#4A90E2';
      const calName = calendarDisplayName(cal.displayName, 'Unnamed Calendar');
      // Bekannter Kalender behaelt seinen Stand, ein neu gemeldeter kommt
      // abgewaehlt - dieselbe Opt-in-Regel wie beim Anlegen des Kontos (#732).
      const enabled = previous.get(cal.url) ?? false;

      database.prepare(`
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
  if (!result) return storedCalendars(accountId);

  log.info(`Refreshed calendars for account ${accountId}.`);

  return result;
}

/**
 * Die gespeicherte Kalenderauswahl eines Kontos, ohne den Server zu fragen.
 * @param {number} accountId
 */
function storedCalendars(accountId) {
  // Return from DB
  const calendars = db.get().prepare(`
    SELECT calendar_url, calendar_name, calendar_color, enabled, writable
    FROM caldav_calendar_selection
    WHERE account_id = ?
    ORDER BY calendar_name
  `).all(accountId);

  // Standard-Personen je Kalender (#459, #1897) aus der geteilten
  // external_calendars-Tabelle und ihrer Join-Tabelle.
  const sets = readAllDefaultAssignees(db.get(), 'calendar');
  const assigneeMap = new Map(
    db.get().prepare(`SELECT id, external_id FROM external_calendars WHERE source = 'caldav'`)
      .all().map((r) => [r.external_id, sets.get(Number(r.id)) ?? []])
  );

  return calendars.map(cal => ({
    calendarUrl: cal.calendar_url,
    calendarName: cal.calendar_name,
    calendarColor: cal.calendar_color,
    enabled: cal.enabled === 1,
    // Nimmt der Kalender neue Termine an (#1840)? null: der Server sagt es
    // nicht. Dazu, wie viele Termine auf ihren Upload hierher warten - bei
    // einem nur lesbaren Kalender sind das die, die nie ankommen.
    writable: writableFromColumn(cal.writable),
    waitingUploads: countWaitingUploads(accountId, cal.calendar_url),
    ...assigneeFields(assigneeMap.get(cal.calendar_url) ?? []),
    synced: assigneeMap.has(cal.calendar_url),
    // Die Zahl reist mit der Liste, damit die Rückfrage beim Abwählen sie
    // sofort nennen kann (#732). Ein eigener Endpunkt dafür wäre ein zweiter
    // Roundtrip genau in dem Moment, in dem der Nutzer auf eine Antwort wartet.
    eventCount: countMirroredEvents(db.get(), [cal.calendar_url], { accountId }),
  }));
}

/**
 * `deleteEvents` räumt beim ABWÄHLEN zusätzlich die bereits gespiegelten Termine
 * weg (#732). Nur beim Abwählen: beim Einschalten gibt es nichts aufzuräumen,
 * und ein Flag, das in beide Richtungen etwas täte, wäre eine Falle für jeden
 * künftigen Aufrufer.
 */
function updateCalendarSelection(accountId, calendarUrl, enabled, { deleteEvents = false } = {}) {
  const account = getAccountById(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found.`);
  }

  const enabledValue = enabled ? 1 : 0;

  const result = db.get().prepare(`
    UPDATE caldav_calendar_selection
    SET enabled = ?
    WHERE account_id = ? AND calendar_url = ?
  `).run(enabledValue, accountId, calendarUrl);

  if (result.changes === 0) {
    throw new Error(`Calendar not found for account ${accountId}.`);
  }

  const removed = (!enabled && deleteEvents)
    ? deleteMirroredEvents(db.get(), [calendarUrl], { accountId })
    : 0;

  log.info(`Calendar selection updated: account ${accountId}, calendar ${calendarUrl}, enabled=${enabled}`
    + (removed ? `, ${removed} mirrored event(s) removed` : ''));

  return { success: true, removed };
}

/**
 * Die Adressen, an die dieses Konto gezielte Anfragen stellen darf: sein Server
 * und die Kalender seiner Auswahl (`withAccountOrigin`, #1860).
 */
function accountUrls(account) {
  return [
    account.caldav_url,
    ...db.get().prepare(
      'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ?'
    ).all(account.id).map((r) => r.calendar_url),
  ];
}

/**
 * Ist dieser Kalender für das Konto JETZT eingeschaltet (#1884)? Gelesen bei
 * jedem Aufruf: gefragt wird unmittelbar vor einem DELETE, und zwischen zwei
 * Aufträgen liegt ein await, in dem die Auswahl sich ändern kann. Ohne
 * Rücksicht auf den Schlussstrich, wie überall, wo zwei Kalender-URLs
 * verglichen werden.
 */
function selectionOf(accountId) {
  const enabled = db.get().prepare(
    'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ? AND enabled = 1'
  );
  return (calendarUrl) => enabled.all(accountId).some((row) => outbound.sameCalendarUrl(row.calendar_url, calendarUrl));
}

// Konto → Zahl der wartenden Aufträge, die zuletzt gemeldet wurde. Der Zustand
// kann Monate dauern; im Standard-Log steht er einmal, wenn er sich ändert,
// nicht bei jedem Lauf.
const reportedWaiting = new Map();

/**
 * Meldet, wie viele Löschaufträge dieses Kontos auf einen abgewählten Kalender
 * warten (#1884). Vorher blieben sie ohne jede Zeile liegen.
 */
function reportWaitingDeletions(account) {
  const waiting = outbound.deletionsWaitingForSelection('caldav', {
    accountId: account.id, isSelected: selectionOf(account.id),
  });
  const before = reportedWaiting.get(account.id) || 0;
  reportedWaiting.set(account.id, waiting);
  if (!waiting) return;
  const line = `Account ${account.id} ("${account.name}"): ${waiting} pending deletion(s) wait for a calendar that is not selected. `
    + 'Nothing is deleted there while it is switched off; they are carried out once it is selected again and dropped if it no longer exists on the server.';
  if (waiting !== before) log.info(line);
  else log.debug(line);
}

/**
 * Wie viele gespiegelte Termine gehören diesem Konto? Für die Rückfrage vor dem
 * Löschen - dieselbe Zahl, die `deleteEvents` danach entfernt.
 */
function countAccountEvents(accountId) {
  return countEventsOfAccount(db.get(), accountId);
}

// --------------------------------------------------------
// Sync
// --------------------------------------------------------

// Beim Inbound-Sync werden Kalenderobjekte synchron geparst und in die (synchrone)
// node:sqlite-DB geschrieben. Damit ein großer Kalender den Event-Loop nicht für die
// gesamte Dauer blockiert (App friert beim Navigieren ein, #519), wird nach je
// YIELD_EVERY verarbeiteten Objekten kurz an den Event-Loop zurückgegeben.
const YIELD_EVERY = 50;

/**
 * Lokale Termine, die auf ihren Upload in dieses Konto warten. EINE Auswahl für
 * zwei Fragesteller: der Upload nimmt seine Termine daraus, und der Abruf
 * übernimmt ein schon oben liegendes eigenes Objekt nur für einen Termin, der
 * hier steht (adoptOwnEventUpload).
 *
 * Ein Ziel ist ein PAAR aus Konto und Kalender, und es zählt nur, solange
 * dieser Kalender in der Auswahl dieses Kontos eingeschaltet ist (#1860) -
 * dieselbe Menge, die das Formular anbietet und die die Route annimmt
 * (`caldavTargetOffered`). Ein gespeichertes Ziel ausserhalb davon bleibt
 * stehen und wartet: wird der Kalender wieder eingeschaltet, geht der Termin
 * hinaus.
 */
function localUploadsOf(accountId, id = null) {
  // Mit `id` dieselbe Frage für EINEN Termin: die Upload-Schleife liest ihn
  // frisch, wenn er an der Reihe ist (#1862) - durch dieselbe Auswahl.
  return db.get().prepare(`
    SELECT e.* FROM calendar_events e
    WHERE e.external_source = 'local' AND e.target_caldav_account_id = ?
      AND EXISTS (
        SELECT 1 FROM caldav_calendar_selection s
        WHERE s.account_id = e.target_caldav_account_id
          AND s.calendar_url = e.target_caldav_calendar_url
          AND s.enabled = 1
      )
      AND (? IS NULL OR e.id = ?)
  `).all(accountId, id, id);
}

/**
 * Wie viele lokale Termine haben diesen Kalender als Ziel und warten noch
 * auf ihren Upload (#1840)? Die Kontoeinstellungen nennen die Zahl neben
 * einem Kalender, der keine neuen Termine annimmt: ein schon gewähltes Ziel,
 * das sich als nur lesbar herausstellt, wird nicht still geleert.
 */
function countWaitingUploads(accountId, calendarUrl) {
  return db.get().prepare(`
    SELECT COUNT(*) AS n FROM calendar_events
    WHERE external_source = 'local' AND target_caldav_account_id = ?
      AND target_caldav_calendar_url = ?
  `).get(accountId, calendarUrl).n;
}

/**
 * Die Schreibrechte aus einer Auflistung in die Auswahl übernehmen (#1840):
 * jeder Lauf liest sie mit, und ein Kalender, der inzwischen nur lesbar
 * geteilt ist (oder wieder beschreibbar), steht so in der Auswahl, die die
 * Formulare anbieten. Ein Kalender, den die Auflistung nicht nennt, bleibt,
 * wie er war.
 */
function rememberCalendarWritability(accountId, serverCalendars) {
  const update = db.get().prepare(`
    UPDATE caldav_calendar_selection SET writable = ?
    WHERE account_id = ? AND calendar_url = ?
  `);
  for (const cal of serverCalendars || []) {
    if (!cal?.url) continue;
    update.run(writableColumn(cal), accountId, cal.url);
  }
}

/**
 * Lädt die lokalen Termine hoch, die auf ihren Upload in dieses Konto warten
 * (`localUploadsOf`). EINE Schleife für den Sync-Lauf und den Sofortversuch
 * (#2565): vorher lief sie nur im Lauf, und ein neu angelegter Termin kam erst
 * mit dem nächsten Intervall an, obwohl die Doku den Versuch beim Speichern
 * zusagt. `serverCalendars` ist die Auflistung des Kontos, aus der Ziel und
 * Schreibrechte gelesen werden.
 * @returns {Promise<number>} hochgeladene und gebuchte Termine
 */
async function uploadWaitingEvents(client, account, serverCalendars, { stop = null } = {}) {
  const localEvents = localUploadsOf(account.id);
  if (!localEvents.length) return 0;

  // Einmal je Lauf: die Zone, an der naive Zeiten haengen (#938).
  const householdZone = householdTimeZone(db.get());

  let uploaded = 0;
  const uploadGate = createUploadGate(stop);
  const readOnlyWaiting = new Map();
  for (const listed of localEvents) {
    // Frisch lesen (#1862): die Liste stammt von vor der Schleife, und
    // jeder Upload davor war ein await. Wer inzwischen bearbeitet wurde,
    // geht mit dem Stand von jetzt hinauf; wer gelöscht wurde oder nicht
    // mehr auf den Upload in dieses Konto wartet, gar nicht.
    const [event] = localUploadsOf(account.id, listed.id);
    if (!event) continue;
    try {
      // Find target calendar
      const targetCal = serverCalendars.find(sc => sc.url === event.target_caldav_calendar_url);

      if (!targetCal) {
        log.warn(`Target calendar ${event.target_caldav_calendar_url} not found, skipping event ${event.id}.`);
        continue;
      }

      // Der Kalender hat in diesem Lauf schon abgelehnt: nicht für jeden
      // wartenden Termin dieselbe Absage abholen.
      if (uploadGate.isClosed(targetCal.url)) continue;

      // Nimmt der Kalender laut seinen Rechten keine neuen Termine an
      // (#1840), geht keine Anfrage hinaus: die Absage wäre sicher. Der
      // Termin bleibt lokal und wartet, die Kontoeinstellungen nennen ihn.
      if (!acceptsNewEntries(targetCal)) {
        readOnlyWaiting.set(targetCal.url, (readOnlyWaiting.get(targetCal.url) || 0) + 1);
        continue;
      }

      const uid     = outbound.eventUidFor(event.id);
      const icsData = buildCalDAVICS(event, householdZone);

      // Upload to CalDAV. Ein 412 auf den eigenen Namen ist der eigene
      // frühere Upload und wird übernommen (uploadNewEvent).
      const { objectUrl, adopted } = await outbound.uploadNewEvent(client, targetCal, uid, icsData, {
        source: 'caldav', eventId: event.id, accountId: account.id,
      });

      const calRefId  = upsertExternalCalendar(
        'caldav', event.target_caldav_calendar_url,
        calendarDisplayName(targetCal.displayName, event.target_caldav_calendar_url), null
      );
      // Gebucht wird gegen den Stand NACH dem await (bookEventUpload).
      const booked = outbound.bookEventUpload(event, {
        source: 'caldav', uid, objectUrl, calRefId, adopted, accountId: account.id,
        calendarUrl: event.target_caldav_calendar_url,
        snapshot: icsSnapshot(event, icsData, uid, householdZone),
      });
      if (booked !== 'mirrored') continue;

      uploaded++;
    } catch (err) {
      const calendarUrl = event.target_caldav_calendar_url;
      if (!uploadGate.refused(calendarUrl, err)) {
        log.error(`Failed to upload event ${event.id} to CalDAV:`, err.message);
      }
    }
  }
  for (const [calendarUrl, waiting] of readOnlyWaiting) {
    log.warn(`Calendar ${calendarUrl} is read-only for this account; `
      + `${waiting} event(s) stay local until it accepts new events or they get another calendar.`);
  }
  // EINE Zeile je Kalender, der in diesem Lauf abgelehnt hat.
  uploadGate.report((calendarUrl, err, waiting) => log.error(
    `Calendar ${calendarUrl} is not accepting uploads (${err.message}); `
    + `${waiting} event(s) stay local and are tried again on the next run.`
  ));
  return uploaded;
}

/** Echter tsdav-Client für einen Account; in Tests durch eine Factory ersetzbar. */
const defaultClientFactory = createCalDAVClient;

/**
 * Ein Sync-Lauf, serialisiert gegen den Sofortversuch und gegen sich selbst
 * (#593): beide führen dieselbe ausgehende Buchhaltung, und ein Tick, der in
 * einen laufenden Durchgang hineinliefe, läse deren Zwischenstand.
 */
async function sync(opts = {}) {
  return runSerialized('caldav', 'sync', () => runSync(opts));
}

async function runSync({ createClient } = {}) {
  // Was keinem Konto gehört, wird nie gesendet (#1860), darf aber auch nicht
  // still liegen bleiben: ein Löschauftrag ohne Konto fällt, eine wartende
  // Bearbeitung ohne Konto zählt einen Versuch und wird am Ende aufgegeben.
  // Vor der Kontoschleife und auch ohne Konten: einmal je Lauf.
  outbound.dropDeletionsWithoutAccount();
  outbound.ageUpdatesWithoutAccount();

  const accounts = getAllAccounts();

  if (accounts.length === 0) {
    log.debug('No CalDAV accounts configured.');
    return { success: true, syncedAccounts: 0, syncedEvents: 0 };
  }

  // Client-Factory injizierbar (Tests), Default = echter tsdav-Client.
  const makeClient = createClient || defaultClientFactory;

  let totalSyncedEvents = 0;
  // Getrennt von totalSyncedEvents: gesehen ist nicht geändert. Ein Kalender mit
  // 47 Terminen liefert bei jedem Lauf 47 gesehene Events, aber im Regelfall
  // null geänderte - und nur letzteres ist eine Meldung im Standard-Log wert.
  let totalChangedEvents = 0;
  let successfulAccounts = 0;

  // Hot-Path-Statements einmal vorbereiten statt pro Event neu (#519): das spart bei
  // großen Kalendern spürbar Zeit und verkürzt damit das synchrone Verarbeitungsfenster.
  const conn = db.get();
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

  for (const account of accounts) {
    try {
      log.debug(`Syncing CalDAV account ${account.id} ("${account.name}")...`);

      // Create tsdav client (oder injizierte Test-Factory). Gezielte Anfragen
      // stellt er nur an den Server dieses Kontos.
      const client = withAccountOrigin(await makeClient(account), accountUrls(account));

      // Get enabled calendars for this account
      const enabledCalendars = db.get().prepare(`
        SELECT calendar_url, calendar_name, calendar_color
        FROM caldav_calendar_selection
        WHERE account_id = ? AND enabled = 1
      `).all(account.id);

      // Ohne eingeschalteten Kalender gibt es nichts abzurufen. Wartet aber
      // ein Löschauftrag auf einen abgewählten (#1884), fragt der Lauf
      // trotzdem die Auflistung ab: nur sie sagt, ob es den Kalender noch
      // gibt, und ohne sie wartete der Auftrag in einem Konto ohne Auswahl
      // für immer.
      const hasPlacedDeletions = outbound.pendingDeletions('caldav', { accountId: account.id })
        .some((row) => row.calendar_external_id);
      if (enabledCalendars.length === 0 && !hasPlacedDeletions) {
        log.debug(`Account ${account.id}: no enabled calendars, skipping.`);
        continue;
      }

      // Fetch all calendars from server
      const serverCalendars = await client.fetchCalendars();

      // Ohne Auswahl ging es nur um die wartenden Aufträge. Eine leere
      // Auflistung sagt auch hier nichts.
      if (enabledCalendars.length === 0) {
        if (serverCalendars.length > 0) {
          outbound.dropDeletionsOfMissingCalendars('caldav', {
            accountId: account.id, listedUrls: serverCalendars.map((sc) => sc.url),
          });
        }
        reportWaitingDeletions(account);
        continue;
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
        continue;
      }

      // Schreibrechte je Kalender für die Zielauswahl der Formulare (#1840).
      rememberCalendarWritability(account.id, serverCalendars);

      // Löschaufträge für Kalender, die der Server nicht mehr nennt, haben ihr
      // Ziel erreicht (#1884). Dieselbe Auflistung schaltet unten einen
      // eingeschalteten Kalender ab, der in ihr fehlt.
      outbound.dropDeletionsOfMissingCalendars('caldav', {
        accountId: account.id, listedUrls: serverCalendars.map((sc) => sc.url),
      });

      // Heilung eingebrannter Kalenderfarben (#1270), siehe oben. Nach dem
      // Abruf der Kalender, weil deren Faehigkeiten die Farbmenge begrenzen.
      const heal = legacyHealState(conn, account.id, { serverCalendars, cutoff: legacyCutoff });
      // Kandidaten erst sammeln, geheilt wird nach allen Kalendern: UIDs, die
      // in IRGENDEINER Kopie dieses Laufs eine COLOR-Zeile tragen, bleiben.
      const healCandidates = new Map();
      const coloredUids = new Set();
      const changedIds = new Set();

      // Inbound sync: CalDAV → Yuvomi
      let accountEventCount = 0;
      let accountChangedCount = 0;
      let processedObjects = 0; // Zähler für den Event-Loop-Yield (#519)

      // Für die Löschphase: pro erfolgreich abgerufenem Kalender die gesehenen UIDs.
      // Kalender, deren Fetch fehlschlägt, landen hier nicht und werden nie geprunt.
      const fetchedCalendars = [];
      const accountUids = new Set();
      // UID → das Kalenderobjekt, in dem sie steht (#593). Ausgehende Löschungen
      // brauchen dessen URL, Änderungen zusätzlich seinen Originalinhalt.
      const objectIndex   = new ObjectIndex();
      const calendarsByUrl = new Map();
      const ownCalendarUrls = new Set();
      // Wurde jeder eingeschaltete Kalender gelesen? Nur dann belegt ein
      // fehlendes Objekt, dass es auf dem Server fort ist.
      let fetchedEveryCalendar = true;
      // Offene Löschungen DIESES Kontos, einmal je Konto statt je Termin. Die
      // Löschung in einem Konto verdeckt nicht den Termin, den ein anderes
      // unter derselben UID führt. Und je OBJEKT, nicht je UID (#1861): nach
      // einem Umzug, dessen Quelle ihr Objekt nicht hergibt, liegt dieselbe
      // UID in zwei Kalendern, und gemeint ist nur das Objekt in der Quelle.
      // Neu gelesen nach jedem await der Schleife (#2941): eine Löschung
      // während des Abrufs zählt mit, bis zum Schreiben liegt kein await.
      const readDeletionGuard = () => outbound.pendingDeletionGuard('caldav', { accountId: account.id });
      let awaitsDeletion = readDeletionGuard();
      // Ist der Kalender noch eingeschaltet (#2941)? Die Auswahl oben ist vor
      // dem Abruf gelesen; wer ihn währenddessen abwählt (womöglich samt
      // seiner Termine), bekommt sie nicht durch diesen Lauf zurück.
      const isStillSelected = conn.prepare(`
        SELECT 1 FROM caldav_calendar_selection WHERE account_id = ? AND calendar_url = ? AND enabled = 1
      `);

      for (const selCal of enabledCalendars) {
        // Find matching calendar from server
        const serverCal = serverCalendars.find(sc => sc.url === selCal.calendar_url);

        if (!serverCal) {
          log.warn(`Calendar ${selCal.calendar_url} not found on server, disabling.`);
          db.get().prepare(`
            UPDATE caldav_calendar_selection SET enabled = 0
            WHERE account_id = ? AND calendar_url = ?
          `).run(account.id, selCal.calendar_url);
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
          db.get().prepare(`
            UPDATE caldav_calendar_selection SET enabled = 0
            WHERE account_id = ? AND calendar_url = ?
          `).run(account.id, selCal.calendar_url);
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
          continue;
        }
        // Während des Abrufs abgewählt: wie ein nicht gelesener Kalender.
        if (!isStillSelected.get(account.id, selCal.calendar_url)) {
          log.info(`Calendar ${selCal.calendar_name} was deselected during the sync, skipping it.`);
          fetchedEveryCalendar = false;
          continue;
        }
        awaitsDeletion = readDeletionGuard();
        ownCalendarUrls.add(selCal.calendar_url);

        // Upsert external calendar metadata
        const calRefId = upsertExternalCalendar('caldav', selCal.calendar_url, selCal.calendar_name, selCal.calendar_color);
        // Standard-Personen dieses Kalenders (#459, #1897) einmal auflösen, nicht pro Event.
        const calDefaultAssignees = calendarDefaultAssignees(db.get(), calRefId);

        // Parse and upsert events
        const calendarUids = new Set();
        fetchedCalendars.push({ calRefId, calendarName: selCal.calendar_name, calendarUids });
        // Was dieser Kalender dem Index der Objekte und der Farb-Heilung
        // beiträgt, gilt erst, wenn er ganz gelesen ist (#2941): wird er in
        // einer Atempause abgewählt, zählt er wie ein nicht gelesener.
        const indexHere = [];
        const healHere = new Map();
        let deselectedInPause = false;

        for (const obj of calObjects) {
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

          for (const ev of parsed) {
            try {
              // Für den Leer-Guard des Prune zählt jedes gelieferte Objekt.
              // Ob die UID auch als "der Server führt diesen Termin noch"
              // zählt (`accountUids`), entscheidet sich weiter unten: der
              // Rest eines nie gebuchten Uploads tut es nicht (#1905).
              calendarUids.add(ev.uid);
              // Objekt merken: ausgehende Löschungen brauchen die URL, Änderungen
              // zusätzlich den Originalinhalt zum Patchen (#593).
              if (obj.url) {
                const entry = { url: obj.url, etag: obj.etag, data: obj.data, calendarUrl: selCal.calendar_url };
                indexHere.push(() => objectIndex.set(ev.uid, entry));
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
              if (awaitsDeletion(ev.uid, selCal.calendar_url, obj.url ?? null, obj.etag ?? null)) {
                accountUids.add(ev.uid);
                continue;
              }

              // Der eigene Upload, dessen Antwort verloren ging. Übernommen
              // wird er nur für einen Termin, der auf den Upload in GENAU
              // diesen Kalender dieses Kontos wartet - die UID kommt vom
              // Server und weist nichts aus.
              const adoptOwn = () => !!obj.url && outbound.adoptOwnEventUpload({
                source: 'caldav', uid: ev.uid, objectUrl: obj.url, calRefId,
                calendarUrl: selCal.calendar_url, accountId: account.id,
                isWaitingHere: (eventId) => localUploadsOf(account.id).some(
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
              if (outbound.isUnbookedOwnUpload({ source: 'caldav', uid: ev.uid, calendarUrl: selCal.calendar_url })
                  && !adoptOwn()) continue;
              accountUids.add(ev.uid);

              let existing = rowForUid(ev.uid, obj.url ?? null, account.id);
              // Die Zeile gehört einem anderen Konto, oder sie hat keines und
              // ist nicht zu übernehmen: nicht anfassen, keine zweite anlegen.
              if (existing === false) continue;

              // Der eigene Upload, dessen Antwort verloren ging: die Zeile ist
              // noch lokal, das Objekt liegt schon hier. In die bestehende
              // Zeile übernehmen statt eine zweite anzulegen; sie ist danach
              // als geändert vorgemerkt, der Zweig darunter lässt sie stehen
              // und der Outbound dieses Laufs trägt den lokalen Stand hinauf.
              if (!existing && adoptOwn()) {
                existing = rowForUid(ev.uid, obj.url ?? null, account.id);
                if (existing === false) continue;
              }

              // Eine lokale Bearbeitung, die noch auf ihren Push wartet, darf der
              // Inbound nicht mit dem alten Serverstand überschreiben (#593).
              if (existing?.outbound_dirty) {
                accountEventCount++;
                continue;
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
                if (ev.hasColor) coloredUids.add(ev.uid);
                else if (heal !== null
                  && existing.color_modified === 1 && existing.color != null
                  && heal.colors.has(String(existing.color).toLowerCase())
                  && heal.snapshot.get(existing.id) === String(existing.color).toLowerCase()) {
                  healHere.set(existing.id, { uid: ev.uid, color: existing.color });
                }
                changed = updEvent.run(...values, existing.id, ...values).changes > 0;
                eventId = existing.id;
                // Auf dem Server verschoben (#1377): die Erinnerungen ziehen mit.
                if (changed) followInboundStartChange(conn, eventId, existing.start_datetime, when.dtstart);
                const providerStatus = providerStatusOf(ev);
                if (updProviderStatus.run(providerStatus, existing.id, providerStatus).changes > 0) changed = true;
                // Von einem Kalender in einen anderen verschoben (#1270): die
                // unangetastete Standard-Zuweisung zieht mit um.
                reassignDefaultOnCalendarMove(db.get(), eventId, {
                  fromCalRefId: existing.calendar_ref_id,
                  toCalRefId: calRefId,
                  toDefaultUserIds: calDefaultAssignees,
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
                assignNewOverride(db.get(), eventId, seriesId, calDefaultAssignees);
              }

              // EXDATE + ersetzte Override-Termine als Instanz-Ausnahmen ablegen,
              // damit die Expansion diese Vorkommen überspringt (#489/#549).
              // INSERT OR IGNORE meldet changes = 0, wenn die Ausnahme schon
              // steht, sodass auch hier nur echter Zuwachs als Änderung zählt.
              // Schluessel in Format A, die alte Zeile desselben Rohwerts heilt
              // (#2000, #2034 Schritt 5).
              if (ev.rrule && Array.isArray(ev.exdates)) {
                if (storeImportedExceptions(conn, eventId, ev) > 0) changed = true;
              }

              accountEventCount++;
              if (changed) { accountChangedCount++; changedIds.add(eventId); }
            } catch (err) {
              log.error(`Failed to upsert event UID ${ev.uid}:`, err.message);
            }
          }

          // Auch ein Objekt, aus dem sich kein Termin lesen liess, liegt an
          // seiner Adresse: eine wartende Löschung findet es darüber.
          if (obj.url) {
            const entry = { url: obj.url, etag: obj.etag, data: obj.data, calendarUrl: selCal.calendar_url };
            indexHere.push(() => objectIndex.noteObject(entry));
          }

          // Nach je YIELD_EVERY Objekten dem Event-Loop Luft geben, damit ein großer
          // Kalender die App während des Syncs nicht einfriert (#519).
          if (++processedObjects % YIELD_EVERY === 0) {
            await new Promise((resolve) => setImmediate(resolve));
            awaitsDeletion = readDeletionGuard();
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
        for (const add of indexHere) add();
        for (const [eventId, candidate] of healHere) healCandidates.set(eventId, candidate);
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
      const healedIds = [];
      for (const [eventId, { uid, color }] of healCandidates) {
        if (coloredUids.has(uid)) continue;
        if (healBurntInColor.run(eventId, color, legacyCutoff, legacyCutoff).changes > 0) {
          healedIds.push(eventId);
          if (!changedIds.has(eventId)) accountChangedCount++;
        }
      }
      // Geheilt faellt die Zeile aus dem Schnappschuss: eine spaetere Wahl
      // derselben Farbe ist dann eine Wahl, keine Altlast. Gelesen wird der
      // gespeicherte Stand, nicht der dieses Laufs - eine Umfaerbung ueber die
      // Route waehrend des Laufs hat ihn womoeglich schon verkleinert.
      forgetLegacyColorSnapshot(conn, healedIds);

      // Löschphase: erst nach allen Kalendern, damit `accountUids` vollständig ist
      // und ein zwischen Kalendern verschobener Termin nicht fälschlich verschwindet.
      let deletedCount = 0;
      for (const { calRefId, calendarName, calendarUids } of fetchedCalendars) {
        try {
          const removed = pruneDeletedEvents(db.get(), {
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

      // Ein Stoppsignal für jede schreibende Phase dieses Kontos (#1863,
      // #2135): Aufräumen, Löschen, Ändern und Uploads. Nach der ersten
      // kontoweiten Absage geht in diesem Lauf nichts mehr an das Konto.
      const stop = outbound.createRefusalStop();

      // Ausgehende Löschungen und Änderungen (#593). Nach dem Inbound, weil der
      // Weg zum Objekt für Bestandstermine erst aus dessen Abruf bekannt wird;
      // der Inbound überspringt dafür alles, was hier noch aussteht.
      try {
        // Gemeldet wird, was der Server gelöscht hat - nicht, was ohne Anfrage fiel.
        const deletions = { sent: 0 };
        // Die Reste nie bestätigter Uploads entfernen (#1882), in den
        // Kalendern, die dieser Lauf abgerufen hat.
        await outbound.releaseLeftoverUploads(client, {
          source: 'caldav', accountId: account.id, calendarUrls: ownCalendarUrls, stop,
        });
        await processPendingDeletions(client, 'caldav', objectIndex, ownCalendarUrls, {
          accountId: account.id, complete: fetchedEveryCalendar, outcome: deletions,
          isSelected: selectionOf(account.id), stop,
        });
        if (deletions.sent) log.info(`${deletions.sent} pending deletion(s) applied on the server.`);
        reportWaitingDeletions(account);
        const pushed = await processPendingUpdates(client, 'caldav', objectIndex, calendarsByUrl, {
          accountId: account.id, fullRun: true, stop,
        });
        if (pushed) log.info(`${pushed} local change(s) pushed to the server.`);
      } catch (err) {
        log.error(`Outbound changes failed for account ${account.id}:`, err.message);
      }

      // Outbound sync: Yuvomi → CalDAV (events with target_caldav_account_id)
      const uploaded = await uploadWaitingEvents(client, account, serverCalendars, { stop });
      accountEventCount   += uploaded;
      accountChangedCount += uploaded;

      // Update last_sync for account
      db.get().prepare(`
        UPDATE caldav_accounts SET last_sync = ? WHERE id = ?
      `).run(new Date().toISOString(), account.id);

      // Serverseitige Löschungen sind ebenfalls echte Änderungen am lokalen Stand.
      accountChangedCount += deletedCount;

      totalSyncedEvents  += accountEventCount;
      totalChangedEvents += accountChangedCount;
      successfulAccounts++;

      log.debug(
        `Account ${account.id} sync complete: ${accountEventCount} events seen, ` +
        `${accountChangedCount} changed` +
        `${deletedCount > 0 ? ` (${deletedCount} deleted)` : ''}.`
      );

    } catch (err) {
      log.error(`Sync failed for account ${account.id}:`, err.message);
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

  return { success: true, syncedAccounts: successfulAccounts, syncedEvents: totalSyncedEvents };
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
async function flushOutbound(opts = {}) {
  return runSerialized('caldav', 'flush', () => runFlushOutbound(opts));
}

async function runFlushOutbound({ createClient } = {}) {
  const calendarForRef = db.get().prepare(
    `SELECT external_id FROM external_calendars WHERE id = ? AND source = 'caldav'`
  );

  // Je Konto die Arbeit, die IHM gehört (#1860): das Konto steht an der Zeile
  // und am Löschauftrag. Vorher wurde es über die Kalender-URL gesucht, und
  // führten zwei Konten denselben Kalender, gewann das erste.
  const makeClient = createClient || defaultClientFactory;
  const total = { deleted: 0, updated: 0 };
  for (const account of getAllAccounts()) {
    // Was in einem Kalender ausserhalb der Auswahl dieses Kontos liegt, fasst
    // der Sofortversuch nicht an.
    const calendarUrls = new Set(accountUrls(account).slice(1));
    // Gelöscht wird nur in einem EINGESCHALTETEN Kalender (#1884). Vorher
    // genügte, dass die Auswahl ihn kannte: das DELETE ging auch in einen
    // abgewählten, und jede Absage dort zählte gegen den Auftrag.
    const isSelected = selectionOf(account.id);
    // Ohne URL hilft nur der volle Abruf des Syncs.
    const deletions = outbound.pendingDeletions('caldav', { accountId: account.id })
      .filter((row) => row.object_url && (!row.calendar_external_id || isSelected(row.calendar_external_id)));
    const updates = [];
    let needsCalendars = false;
    for (const event of outbound.pendingUpdates('caldav', { accountId: account.id })) {
      const calendarUrl = (event.calendar_ref_id ? calendarForRef.get(event.calendar_ref_id)?.external_id : null)
        || event.target_caldav_calendar_url || null;
      if (!calendarUrl || !event.external_object_url || !calendarUrls.has(calendarUrl)) continue;
      updates.push({ ...event, __calendarUrl: calendarUrl });
      if (event.outbound_move_to) needsCalendars = true;
    }
    // Neu angelegte Termine (#2565): ihr Upload braucht die Auflistung des
    // Kontos (Ziel und Schreibrechte), sonst nichts aus einem vollen Abruf.
    const waitingUploads = localUploadsOf(account.id).length > 0;
    if (!deletions.length && !updates.length && !waitingUploads) continue;

    try {
      const client = withAccountOrigin(await makeClient(account), accountUrls(account));
      // EIN Stoppsignal für alle Phasen dieses Versuchs (#1863, #2565): nach
      // einer kontoweiten Absage (429, 5xx, 401) geht nichts mehr an das
      // Konto, auch kein Upload; die Arbeit wartet auf den nächsten Lauf.
      const stop = outbound.createRefusalStop();
      if (deletions.length || updates.length) {
        const res = await flushAccount(client, 'caldav', {
          deletions, updates, needsCalendars, accountId: account.id, isSelected, stop,
        });
        total.deleted += res.deleted;
        total.updated += res.updated;
      }
      if (waitingUploads) await flushUploads(client, account, stop);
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
 */
async function flushUploads(client, account, stop) {
  // Hat eine frühere Phase das Konto gesperrt, fragt auch die Auflistung nicht.
  if (stop.blocks()) return 0;
  const serverCalendars = await client.fetchCalendars();
  if (!serverCalendars?.length) return 0;
  return uploadWaitingEvents(client, account, serverCalendars, { stop });
}

function getStatus() {
  const accounts = getAllAccounts();

  const accountStatus = accounts.map(acc => {
    const calendarCount = db.get().prepare(
      'SELECT COUNT(*) as count FROM caldav_calendar_selection WHERE account_id = ? AND enabled = 1'
    ).get(acc.id).count;

    return {
      id: acc.id,
      name: acc.name,
      caldavUrl: acc.caldav_url,
      username: acc.username,
      lastSync: acc.last_sync,
      enabledCalendars: calendarCount,
    };
  });

  const totalCalendars = db.get().prepare(
    'SELECT COUNT(*) as count FROM caldav_calendar_selection WHERE enabled = 1'
  ).get().count;

  return {
    accounts: accountStatus,
    totalAccounts: accounts.length,
    totalEnabledCalendars: totalCalendars,
  };
}

// --------------------------------------------------------
// Exports
// --------------------------------------------------------

export {
  accountExists,
  addAccount,
  listAccounts,
  updateAccount,
  deleteAccount,
  getCalendars,
  updateCalendarSelection,
  countAccountEvents,
  sync,
  flushOutbound,
  getStatus
};

// Nur fuer Tests: der ICS-Builder ist der einzige Weg, auf dem ein rein lokaler
// Termin zum Anbieter kommt, und der Sync-Pfad drumherum ist zu gross, um ihn
// dafuer nachzustellen.
export const __test = { buildCalDAVICS };
