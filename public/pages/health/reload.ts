/**
 * Error reports and reloads after a write failed or a row is gone.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { loadCareGrants } from './access.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909).
 *
 * Der Toast sagt den Satz der App (`errorSentence`): den des Falls, den der
 * Server mit `reason` nennt, sonst den allgemeinen der Stelle. Der Text des
 * Servers kommt hier nie an. Sagt der Grund, dass es das Ziel der Handlung
 * nicht mehr gibt (ein anderes Haushaltsmitglied hat den Eintrag geloescht,
 * oder die Betreuung wurde entzogen), ist der Stand der Seite veraltet: ein
 * offener Dialog geht zu, und `reload` holt den Bereich selbst neu, statt dazu
 * zu raten.
 *
 * @param {unknown} err
 * @param {string} fallbackKey - der allgemeine Satz der Stelle
 * @param {() => Promise<void>} reload - laedt den betroffenen Bereich neu
 */
export function reportError(err: unknown, fallbackKey: string, reload: (() => Promise<void>) | null, { fromDialog = true }: { fromDialog?: boolean } = {}) {
  showToast(errorSentence(err, fallbackKey), 'danger');
  if (!isGone(err)) return;
  // Eine Handlung ohne Dialog (Dosis abhaken, Periode heute) laesst die Seite
  // bedienbar: ein Dialog, der offen ist, wenn ihre Antwort kommt, gehoert zu
  // einer spaeteren Handlung und bleibt (Codex an #1971).
  if (fromDialog) reloadAfterGone(reload);
  else refreshAfterGone(reload);
}

/**
 * Nachladen nach "gibt es nicht mehr". Die reload-Wege melden ihre eigenen
 * Fehler im Bereich (Ladefehler-Zustand), nie ueber reportError - ein
 * scheiterndes Nachladen kann also kein weiteres ausloesen.
 */
async function reloadAfterGone(reload: (() => Promise<void>) | null) {
  await closeModal({ force: true });
  await loadCareGrants();
  await reload!();
  refocusAfterRender();
}

/**
 * Der frische Stand nach "gibt es nicht mehr", ohne einen Dialog anzufassen
 * (derselbe Weg wie in reloadAfterGone, dort ausgeschrieben fuer den Fokus-Guard).
 * Die Betreuungen kommen mit (Codex an #1971): die 404 kann auch heissen,
 * dass die Betreuung fuer diese Person entzogen wurde, und `careFor` stammt
 * sonst vom ersten Aufbau der Seite - die Knoepfe boten das Schreiben weiter an.
 * `loadCareGrants` meldet nichts und faellt im Zweifel auf "keine Betreuung".
 */
async function refreshAfterGone(reload: (() => Promise<void>) | null) {
  await loadCareGrants();
  await reload!();
}

/**
 * LOESCHEN AUF ETWAS, DAS "NICHT GEFUNDEN" WIRD, IST HIER KEIN ERFOLG (#1909).
 * Anders als in Einkauf und Abfuhr sagt die 404 der Gesundheit zweierlei:
 * geloescht, ODER die Betreuung fuer diese Person wurde entzogen und die Zeile
 * steht noch. Ein "geloescht" waere im zweiten Fall falsch. Deshalb laeuft ein
 * Loeschen mit diesem Grund wie jede andere Handlung durch reportError: der
 * Satz, und der Bereich kommt frisch vom Server, der zeigt, was wirklich steht.
 *
 * Fuer die Loeschwege mit Ruecknahme-Toast (Messwert, Vorsorge, Naehrwerte):
 * scheitert das Loeschen nach Ablauf der Frist an "gibt es nicht mehr", wird
 * nicht die alte Zeile zurueckgestellt, sondern nachgeladen.
 */
export function restoreOrReload(err: unknown, fallbackKey: string, reload: (() => Promise<void>) | null, restore: () => void) {
  if (err && isGone(err)) {
    // Das Loeschen laeuft erst nach der Ruecknahmefrist; ein Dialog, der jetzt
    // offen ist, gehoert zu einer spaeteren Handlung und bleibt (Codex an #1971).
    showToast(errorSentence(err, fallbackKey), 'danger');
    refreshAfterGone(reload);
    return;
  }
  restore();
}
