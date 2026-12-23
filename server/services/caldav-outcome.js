/**
 * Modul: CalDAV - das Ergebnis eines Kontos je Sync-Richtung
 * Zweck: Termin-Sync (caldav-sync/run.js) und Reminder-Sync
 *        (caldav-reminders-sync.js) schreiben beide auf dieselbe Kontozeile,
 *        aber seit Migration 297 in eigene Spalten (#3530): ein sauberer Lauf
 *        der einen Richtung darf den noch stehenden Fehler der anderen nicht
 *        loeschen - genau das tat die gemeinsame Spalte vorher.
 * Abhaengigkeiten: server/utils/http.js (remoteFailure)
 */
import { createLogger } from '../logger.js';
import { remoteFailure } from '../utils/http.js';

const log = createLogger('CalDAV');

/** Dieselbe Deckelung wie bei CardDAV (`last_error`). */
const MAX_SYNC_ERROR_LENGTH = 500;

/**
 * Eine Kalender- oder Listenantwort liess sich fuer dieses eine Objekt nicht
 * lesen, der Rest des Kontos aber schon (#3530): kein Verbindungsfehler im
 * Sinn von remoteFailure() (der Lauf selbst ist nicht gescheitert), sondern
 * genau dieser eine, fehlende Teil. Eigener Satz (friendly-error.ts), weil
 * "die Verbindung schlug fehl" hier falsch waere.
 */
export const CALDAV_CALENDAR_UNREADABLE = 'caldav_sync_calendar_unreadable';

/**
 * Der Fall eines gescheiterten Laufs (#1909): die Klasse der Verbindung
 * (remoteFailure(), server/utils/http.js) - oder, wenn die keine erkennt
 * (ein lokaler Fehler, die Datenbank statt des Servers), kein Fall: die Karte
 * sagt dann ihren allgemeinen Satz (errorSentence()-Vorgabe).
 * @param {unknown} err
 * @returns {{ reason: string, params?: { status: number } } | null}
 */
export function classifyCaldavFailure(err) {
  const failure = remoteFailure(err);
  if (!failure) return null;
  return { reason: failure.reason, ...(failure.params && { params: failure.params }) };
}

/** Spalten je Richtung - nie aus einer Variablen gebaut, damit jede Abfrage ein Literal bleibt. */
const STATEMENTS = {
  sync: `UPDATE caldav_accounts
         SET last_sync_error = ?, last_sync_error_reason = ?, last_sync_error_params = ?, last_sync_error_at = ?
         WHERE id = ?`,
  reminders: `UPDATE caldav_accounts
         SET last_reminders_error = ?, last_reminders_error_reason = ?, last_reminders_error_params = ?, last_reminders_error_at = ?
         WHERE id = ?`,
};

/**
 * Haelt fest, wie der letzte Lauf EINER Richtung fuer dieses Konto ausging
 * (#3530). NULL heisst "zuletzt lief alles durch" und muss deshalb aktiv
 * gesetzt werden, sonst bliebe ein behobener Fehler stehen.
 * @param {any} conn
 * @param {number} accountId
 * @param {'sync'|'reminders'} direction
 * @param {Error|string|null} error
 * @param {{ reason: string, params?: object } | null} [failure]
 */
export function recordCaldavOutcome(conn, accountId, direction, error, failure = null) {
  try {
    const message = error
      ? String(error instanceof Error ? error.message : error).slice(0, MAX_SYNC_ERROR_LENGTH)
      : null;
    conn.prepare(STATEMENTS[direction]).run(
      message, failure?.reason ?? null, failure?.params ? JSON.stringify(failure.params) : null,
      message ? new Date().toISOString() : null, accountId
    );
  } catch (err) {
    log.error(`Failed to record ${direction} outcome for account ${accountId}:`, /** @type {any} */ (err)?.message);
  }
}
