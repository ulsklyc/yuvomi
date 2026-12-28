/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { closeModal, captureModalContext } from '/components/modal/index.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { shopState, state } from './state.ts';
import { refreshQuickAddChoices, refreshItemDialogChoices } from './choices.ts';
import { loadCategories, loadStores } from './data.ts';
import { refreshFromFeed } from './live.ts';

// --------------------------------------------------------
// Fehler melden - und nachladen, wenn das Ziel verschwunden ist (#1909)
// --------------------------------------------------------

/**
 * DER EINE WEG, AUF DEM DIESE SEITE EINEN FEHLER MELDET.
 *
 * Der Toast sagt den Satz der App (`errorSentence`). Nennt der Server als
 * Grund, dass es das Ziel der Handlung nicht mehr gibt (`isGone`: Liste,
 * Artikel, Laden, Kategorie), war der Stand der Seite veraltet - jemand anderes
 * im Haushalt hat es geloescht. Dann holt die Seite den frischen Stand selbst
 * (`reloadAfterGone`); der Satz raet nicht mehr zum Neuladen, weil es nichts
 * mehr zu tun gibt. Der Toast bleibt: er sagt, WARUM etwas verschwunden ist.
 *
 * Erkannt wird am `reason`, nie am Text und nie am blanken Status 404.
 *
 * EINE AUSNAHME, und sie kommt hier gar nicht an: wer einen Artikel oder eine
 * Liste LOESCHT, die es nicht mehr gibt, hat sein Ziel erreicht
 * (`isAlreadyDeleted` in `deleteItemUndoable` und im Zweig `delete-list`) -
 * kein Toast, nur das stille Nachladen. Laden und Kategorie loescht der
 * Verwalter; er wertet denselben Fall als Erfolg (`alreadyDeletedReason`).
 *
 * @param {unknown} err
 * @param {Element} container
 * @param {string} [fallbackKey] - der allgemeine Satz dieser Stelle
 * @param {Record<string, unknown>} [params] - Werte fuer diesen Satz
 */
export function reportError(err: unknown, container: Element | null, fallbackKey?: string, params?: Record<string, unknown>) {
  showToast(errorSentence(err, fallbackKey, params), 'danger');
  if (isGone(err)) reloadAfterGone(container as HTMLElement);
}
const NEVER_ABORTED = Object.freeze({ aborted: false });

/**
 * Listen, Laeden, Kategorien und die Artikel der aktiven Liste neu holen und
 * zeichnen, weil der Server gemeldet hat, dass etwas nicht mehr da ist.
 *
 * - EIN Lauf zur Zeit. Ein zweiter Fehler waehrenddessen bestellt genau einen
 *   weiteren Lauf danach (sein Ding kann nach dem Lesen des ersten verschwunden
 *   sein), nie einen parallelen.
 * - KEINE SCHLEIFE: das Nachladen meldet seine eigenen Fehler nirgends, also
 *   kann es sich nicht selbst wieder ausloesen. Scheitert es, bleibt der
 *   letzte Stand stehen - wie bei der Live-Auffrischung.
 * - Die eigene Bearbeitung ueberlebt: es ist derselbe Weg wie die
 *   Live-Auffrischung (`refreshFromFeed`), mit Ladeordnung, Absichten und
 *   schwebenden Loeschungen. Auch der Fall "die aktive Liste ist weg" wird
 *   dort entschieden: erste verbliebene Liste oder Leerzustand.
 */
export function reloadAfterGone(container: HTMLElement) {
  shopState._goneReloadWanted = true;
  if (shopState._goneReloadRunning) return shopState._goneReloadRunning;
  const run = (async () => {
    try {
      while (shopState._goneReloadWanted) {
        shopState._goneReloadWanted = false;
        await reloadAfterGoneOnce(container);
      }
    } catch (err) {
      console.warn('[Shopping] Nachladen nach "gibt es nicht mehr" fehlgeschlagen:', err);
    } finally {
      shopState._goneReloadRunning = null;
      shopState._goneReloadWanted = false;
    }
  })();
  shopState._goneReloadRunning = run;
  return run;
}

async function reloadAfterGoneOnce(container: HTMLElement) {
  const signal = shopState._liveController?.signal ?? NEVER_ABORTED;
  const listBefore = state.activeListId;
  // Der Dialog, der offen war, als das Nachladen begann: nur ihn darf es am
  // Ende schliessen, nicht einen, den der Nutzer waehrenddessen geoeffnet hat
  // (#1997).
  const modalContext = captureModalContext();
  await Promise.all([
    loadCategories({ keepOnError: true }),
    loadStores({ keepOnError: true }),
  ]);
  await refreshFromFeed(container, listBefore, signal);
  if (signal.aborted || container?.isConnected === false) return;
  // Was die Seite zur AUSWAHL anbietet, kommt aus demselben Stand: die
  // Kategorie im Eingabefeld und die Felder eines offenen Dialogs. Getipptes
  // bleibt stehen - nur die Auswahl wird ersetzt, nicht das Formular.
  refreshQuickAddChoices(container);
  // EIN DIALOG ZU ETWAS, DAS ES NICHT MEHR GIBT, GEHT ZU. Die aktive Liste ist
  // weg: jeder Dialog dieser Seite meinte sie. Oder der Artikel, den der
  // Bearbeiten-Dialog zeigt, ist weg: Speichern kann nie mehr gelingen, und der
  // Toast hat gesagt, warum. In jedem anderen Fall (Laden, Kategorie oder
  // Zielliste verschwunden) bleibt der Dialog mit den Eingaben offen und
  // bekommt die frische Auswahl.
  const dialog = shopState._itemDialog;
  const listGone = listBefore != null && state.activeListId !== listBefore;
  const itemGone = Boolean(dialog) && shopState._itemsListId === state.activeListId
    && !state.items.some((i) => i.id === dialog!.id);
  if (listGone || itemGone) {
    shopState._itemDialog = null;
    await closeModal({ force: true, context: itemGone ? dialog!.context : modalContext });
  } else if (dialog) {
    refreshItemDialogChoices(dialog.panel);
  }
}
