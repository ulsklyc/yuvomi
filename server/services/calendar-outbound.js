// --------------------------------------------------------
// Ausgehende Kalender-Operationen, providerunabhängig (#593).
//
// Löschen, Ändern und der Wechsel des Zielkalenders müssen beim Provider ankommen,
// aber der Aufruf dorthin ist async und darf weder die HTTP-Antwort verzögern noch
// bei einem Netzfehler die lokale Änderung scheitern lassen. Deshalb wird die
// Absicht erst vorgemerkt und dann vom Sync abgearbeitet (at-least-once):
//
//   Löschen → Zeile in calendar_pending_deletions (überlebt das gelöschte Event)
//   Ändern  → calendar_events.outbound_dirty
//   Umzug   → calendar_events.outbound_move_to
//
// Die Datei ist der Einstieg für Routen und Tests und hält den Sofortversuch
// nach einer Route (flushOutbound). Die Teile liegen unter calendar-outbound/:
//
//   policy.js  geteilte Semantik: gespiegelte Felder, Fehlereinordnung, Limits
//   queue.js   Vormerkung von Löschung, Änderung und Umzug, Fassade der Route
//   upload.js  erster Upload eines lokalen Termins und seine Übernahme
//   index.js   alle drei ohne den Sofortversuch, für die Provider-Services
//
// Die Ausführung selbst liegt beim jeweiligen Provider-Service, weil sich nur
// dort entscheidet, ob eine Änderung ein API-Call (Google) oder ein PUT auf
// eine Objekt-URL (CalDAV) ist.
//
// CalDAV führt mehrere Konten in denselben beiden Tabellen. Ein gespiegelter
// Termin und sein Löschauftrag tragen deshalb ihr Konto
// (`caldav_account_id`, Migration 238, #1860), und jede Abfrage für 'caldav'
// läuft je Konto: gesendet wird ein Termin nur über das Konto, dem er gehört.
// Google und Apple kennen je genau eine Verbindung und filtern wie bisher nur
// auf die Quelle; ihre Abfragen nennen die Spalte gar nicht erst.
//
// Bewusst ohne statische Provider-Importe: die Vormerkung läuft synchron im
// Route-Handler. Services unter server/services/ importieren die Teile
// (index.js, policy.js oder queue.js), nie diese Datei: der Sofortversuch hier
// lädt die Provider dynamisch, ein Import zurück wäre ein Zyklus. Diese Datei
// ist der Einstieg für Routen und Tests.
// --------------------------------------------------------

import { createLogger } from '../logger.js';
import { runDbJob } from '../utils/db-job.ts';
import { pendingDeletionCount, pendingUpdateCount } from './calendar-outbound/queue.js';

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

export * from './calendar-outbound/index.js';

const log = createLogger('CalendarOutbound');

/**
 * Gibt es für diesen Provider überhaupt einen Termin, der auf seinen Upload
 * wartet? Grob mit Absicht: die genaue Auswahl (eingeschalteter Kalender,
 * Zugangsdaten, Standardkalender bei iCloud) trifft der Provider selbst, und
 * hier entscheidet sich nur, ob er geladen und gefragt wird. Für Apple ist
 * das jeder lokale Termin ohne Provider-Kalender: die Einzelkonto-Verbindung
 * lädt alle hoch, sofern sie Zugangsdaten hat.
 * @param {Connection} conn
 */
function hasWaitingUploads(conn, source) {
  const where = {
    caldav: 'target_caldav_account_id IS NOT NULL',
    google: 'target_google_calendar_id IS NOT NULL',
    apple:  'external_calendar_id IS NULL',
  }[source];
  if (!where) return false;
  return !!conn.prepare(
    `SELECT 1 FROM calendar_events WHERE external_source = 'local' AND ${where} LIMIT 1`
  ).get();
}

/**
 * Sofortiger Best-Effort-Durchlauf direkt nach einer lokalen Änderung, Löschung
 * oder einem neu angelegten Termin mit Sync-Ziel (#2565), damit der Provider
 * nicht erst beim nächsten Sync-Intervall nachzieht.
 * Fehler sind unkritisch - die Vormerkung bleibt stehen und der Sync holt nach.
 *
 * Läuft über alle Provider, die gerade offene Arbeit haben. Jeder für sich in
 * try/catch: ein nicht erreichbarer Server darf die anderen nicht blockieren.
 * Die Provider-Module werden dynamisch geladen, damit diese Datei importfrei
 * bleibt und synchron aus dem Route-Handler heraus nutzbar ist.
 *
 * Als Job (#1532): der Sofortversuch laeuft nach der Antwort weiter und liest
 * zwischen den Anbietern die offene Arbeit - nach einem await, also womoeglich
 * mitten in einem Restore bei geschlossener Verbindung. Waehrend eines Restores
 * beginnt er deshalb nicht, und ein laufender wird abgewartet. Die Vormerkung
 * bleibt dabei stehen; der naechste Sync-Lauf holt sie nach, falls es sie im
 * eingespielten Stand gibt. Die Verbindung liest er einmal am Start
 * (runDbJob) und haelt sie ueber alle Anbieter; der Restore wartet ihn ab.
 */
export function flushOutbound() {
  return runDbJob((conn) => flushOutboundUntracked(conn));
}

/** @param {Connection} conn */
async function flushOutboundUntracked(conn) {
  const total = { deleted: 0, updated: 0 };

  const providers = [
    { source: 'google', load: () => import('./google-calendar.js') },
    { source: 'caldav', load: () => import('./caldav-sync.js') },
    { source: 'apple',  load: () => import('./apple-calendar.js') },
  ];

  for (const { source, load } of providers) {
    if (pendingDeletionCount(conn, source) === 0 && pendingUpdateCount(conn, source) === 0
      && !hasWaitingUploads(conn, source)) continue;
    try {
      const mod = await load();
      const res = await mod.flushOutbound();
      total.deleted += res?.deleted ?? 0;
      total.updated += res?.updated ?? 0;
    } catch (err) {
      log.warn(`[${source}] Immediate outbound attempt failed: ${err.message}`);
    }
  }
  return total;
}
