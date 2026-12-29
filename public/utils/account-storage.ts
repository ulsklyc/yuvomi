/**
 * Modul: Was dieser Browser je Konto behaelt und was mit der Sitzung endet (#3588)
 * Zweck: Auf einem geteilten Geraet traegt eine persoenliche Wahl die Konto-ID
 *        im Schluessel - dieselbe Form wie bei den ausgeblendeten
 *        Kalenderquellen (#1064). Die Werte, die frueher ohne Konto lagen,
 *        gehen EINMAL an das Konto, das angemeldet ist, und die einmal
 *        wirkenden Merker der sessionStorage enden mit der Sitzung.
 * Abhaengigkeiten: keine
 */

/** Die Schluessel, die bis #3588 ohne Konto im localStorage lagen. */
const FORMERLY_DEVICE_KEYS = [
  'yuvomi:recentTaskFilters',
  'yuvomi:taskAssignedToMe',
  'yuvomi:calendar:people',
  'yuvomi:calendar:assignedToMe',
  'yuvomi:calendar:waste:visibleTypes',
  'yuvomi:schedule:overview:people',
];

// Die Merker der sessionStorage, die einmal etwas ausloesen. Wer einen setzt
// oder liest, nimmt den Namen von hier - so raeumt das Sitzungsende jeden auf.
/** Kontakte -> Geburtstage: den Import dort gleich oeffnen. */
export const BIRTHDAY_IMPORT_MARK = 'yuvomi:birthdays:autoImport';
/** Hilfe -> Uebersicht: den Rundgang noch einmal zeigen. */
export const REPLAY_TOUR_MARK = 'yuvomi-replay-tour';
/** Einstellungen -> Konto-Blatt: ein Hinweis, warum man dort gelandet ist. */
export const SETTINGS_NOTICE_MARK = 'yuvomi:settings:notice';
const SESSION_MARKS = [BIRTHDAY_IMPORT_MARK, REPLAY_TOUR_MARK, SETTINGS_NOTICE_MARK];

/** Der Speicherschluessel je Nutzer; ohne angemeldeten Nutzer wird nichts gemerkt. */
export function accountKey(base: string, userId: number | null | undefined): string | null {
  return userId == null ? null : `${base}:${userId}`;
}

/**
 * Die alten Werte an das angemeldete Konto uebergeben. Erst loeschen, dann
 * schreiben: das macht bei vollem Speicher Platz, und auch ein gescheitertes
 * Schreiben laesst nichts fuer das naechste Konto liegen.
 */
export function adoptDeviceChoices(userId: number | null | undefined): void {
  if (userId == null) return;
  for (const base of FORMERLY_DEVICE_KEYS) {
    try {
      const old = localStorage.getItem(base);
      if (old === null) continue;
      localStorage.removeItem(base);
      const key = `${base}:${userId}`;
      if (localStorage.getItem(key) === null) localStorage.setItem(key, old);
    } catch { /* gesperrt oder voll: dann beginnt die Wahl neu */ }
  }
}

/**
 * Niemand ist angemeldet: die alten Werte gehoeren keinem, der jetzt noch kommt.
 * Gerufen, wo eine neue Sitzung beginnt: beim Zeichnen der Anmeldeseite (SSO
 * ist dort nur ein Link, kein auth.login()) und der Kopplungsseite, dazu in
 * auth.login(), denn die Einrichtung meldet ohne diese Seiten an; ausserdem am
 * Sitzungsende. Wer angemeldet zuerst eine der beiden Seiten oeffnet, verliert
 * sie auch - hingenommen, es sind einmalig alte Filterwahlen.
 */
export function dropDeviceChoices(): void {
  try {
    for (const base of FORMERLY_DEVICE_KEYS) localStorage.removeItem(base);
  } catch { /* gesperrter Speicher haelt auch nichts */ }
}

/** Abmeldung oder 401: was nur fuer diese Sitzung galt, geht mit ihr. */
export function endSessionChoices(): void {
  dropDeviceChoices();
  try {
    for (const mark of SESSION_MARKS) sessionStorage.removeItem(mark);
  } catch { /* gesperrter Speicher haelt auch nichts */ }
}
