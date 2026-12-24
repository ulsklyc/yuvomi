/**
 * Modul: one-time sessionStorage marks ("tell the next page load to do X once")
 * Zweck: eine Seite hinterlaesst eine Notiz fuer eine andere, die genau einmal
 *   gilt und sich beim Lesen selbst entfernt - der Rundgang-Wiederholwunsch, der
 *   Zugriffs-Hinweis der Kontoseite, der Angebot-Import der Geburtstage. Ohne
 *   eigene Lebenszeit ueberleben sie das Abmelden: `sessionStorage` kennt kein
 *   Konto, nur den Tab. Wer die Notiz setzt und sich abmeldet, bevor die
 *   Zielseite sie liest, hinterlaesst sie dem naechsten, der sich auf diesem
 *   Geraet anmeldet (#3588). `forgetSessionMarks()` raeumt sie deshalb beim
 *   Abmelden (router.ts, forgetSessionState()) VOR der naechsten Anmeldung weg.
 * Abhaengigkeiten: keine Importe.
 */

export const REPLAY_TOUR_KEY = 'yuvomi-replay-tour';
export const SETTINGS_ACCESS_NOTICE_KEY = 'yuvomi:settings:notice';
export const BIRTHDAYS_AUTO_IMPORT_KEY = 'yuvomi:birthdays:autoImport';

const ONE_TIME_MARK_KEYS = [REPLAY_TOUR_KEY, SETTINGS_ACCESS_NOTICE_KEY, BIRTHDAYS_AUTO_IMPORT_KEY];

export function forgetSessionMarks(): void {
  try {
    for (const key of ONE_TIME_MARK_KEYS) sessionStorage.removeItem(key);
  } catch { /* ohne Speicher gibt es nichts zu raeumen */ }
}
