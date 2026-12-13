// --------------------------------------------------------
// Legacy-Heilung: alte Zeilen ohne Kalender-URL wieder einem Kalender des Kontos
// zuordnen und ihre Farben übernehmen.
// Überblick und Schichtung: server/services/caldav-sync.js.
// --------------------------------------------------------

import {
  legacyColorSnapshotKey, legacyColorChosenIds, legacyColorHealKey, legacyColorHealEnded,
  legacyColorCutoff,
} from '../legacy-color-snapshot.js';
import { supportsComponent } from '../../utils/caldav-client.js';
import { sqlLooksLikeOwnEventUid } from '../../utils/own-uid.js';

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
export function uploadedRowRule(t) {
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
export function legacyHealState(conn, accountId, { serverCalendars = [], cutoff = null, now = new Date() } = {}) {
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
export function decideLegacyHeal(conn, accountId) {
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
