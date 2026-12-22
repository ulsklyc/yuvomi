/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { setBulkPill, clearBulkPill, bulkPillLayer } from '/utils/bulk-pill.ts';
import { shopState, shopHooks, state } from './state.ts';
import { pendingRemovals, confirmRemovals, checkedOf } from './sync.ts';
import { readOnly, pantryTransferOffered } from './access.ts';
import { renderTabs } from './views/tabs.ts';

// --------------------------------------------------------
// Sammelaktions-Pille: Zustandsautomat (#1039)
//
// VORHER rief updateCheckedActions() bei JEDEM Aufruf setBulkPill() auf,
// solange irgendein Artikel abgehakt war - die Pille blieb dadurch dauerhaft
// stehen, sobald beim Laden schon etwas abgehakt war, und nahm der Liste einen
// Streifen Flaeche fuer eine Rueckmeldung, die zur einzelnen Abhak-Handlung
// gehoert, nicht zum Ladezustand.
//
// JETZT vier Zustaende:
//   idle       - nichts abgehakt (der naechste Treffer eroeffnet einen Batch)
//   visible    - Pille steht, Fuenf-Sekunden-Frist laeuft
//   deferred   - Frist abgelaufen, aber Zeiger/Tastatur stehen noch auf der
//                Pille; sie verschwindet erst, wenn die Interaktion endet
//   suppressed - Frist (oder deferred-Interaktion) ist zu Ende, der Batch
//                bleibt aber > 0: dieselbe Teilmenge zeigt die Pille nicht
//                erneut, bis sie auf 0 faellt
//
// GENERATION UND `container.isConnected` STATT EINES ROUTER-HOOKS: die Seite
// hat keinen Teardown-Callback - switchList()/render() ersetzen den Inhalt
// einfach. Ein gestellter Timer wuerde ohne Gegenmassnahme nach einem
// Listenwechsel oder einer Navigation noch feuern und setBulkPill()/
// clearBulkPill() auf der SHELL-Schicht ausloesen, die ueber die Seite hinaus
// lebt - sichtbar als eine fremde Pille (Pantry/Kontakte teilen dieselbe
// Schicht), die ploetzlich verschwindet. Jeder Timer traegt die Generation,
// unter der er entstand, und prueft sie plus die Verbindung seiner Wurzel zum
// Dokument, bevor er etwas anfasst.
// --------------------------------------------------------

const BULK_PILL_HOLD_MS = 5000;

function clearPillTimer() {
  if (shopState.pillTimer) { clearTimeout(shopState.pillTimer); shopState.pillTimer = null; }
}

function schedulePillHide(container: HTMLElement) {
  clearPillTimer();
  shopState.pillTimer = setTimeout(() => {
    shopState.pillTimer = null;
    // Verlassene Seite: die Wurzel haengt nicht mehr im Dokument (der Router
    // hat sie beim Navigieren ersetzt). `resetPillMachine()` raeumt jeden
    // Listenwechsel/Seitenaufbau selbst per `clearPillTimer()` auf, deshalb
    // genuegt hier die Verbindung zum Dokument als einzige Pruefung.
    if (!container.isConnected) return;
    if (shopState.pillInteracting) { shopState.pillPhase = 'deferred'; return; }
    shopState.pillPhase = 'suppressed';
    clearBulkPill();
  }, shopState.BULK_PILL_HOLD_MS_OVERRIDE ?? BULK_PILL_HOLD_MS);
}

/**
 * Haengt Hover/Fokus-Beobachtung einmalig an die geteilte Pillen-Schicht - sie
 * lebt app-weit, der Aufruf ist deshalb idempotent (dataset-Flag) statt an
 * einen bestimmten Seitenbesuch gebunden.
 */
function wirePillInteractionGuards() {
  const layer = bulkPillLayer();
  if (!layer || layer.dataset.shoppingPillWired) return;
  layer.dataset.shoppingPillWired = '1';

  layer.addEventListener('mouseenter', () => { shopState.pillInteracting = true; });
  layer.addEventListener('focusin', () => { shopState.pillInteracting = true; });

  const endInteraction = () => {
    shopState.pillInteracting = false;
    if (shopState.pillPhase !== 'deferred') return;
    shopState.pillPhase = 'suppressed';
    // Diese Schicht ist GETEILT (Pantry/Kontakte zeigen hier ihre eigene
    // Pille) und der Listener bleibt app-weit bestehen, auch nachdem der
    // Einkauf laengst verlassen wurde - ohne die Eigentuems-Pruefung wuerde
    // ein Maus-Verlassen auf einer FREMDEN, gerade sichtbaren Pille sie
    // versehentlich loeschen, nur weil `pillPhase` hier zufaellig noch
    // 'deferred' vom letzten Einkaufsbesuch war.
    if (shopState.pillOwnerContainer?.isConnected) clearBulkPill();
  };
  layer.addEventListener('mouseleave', endInteraction);
  layer.addEventListener('focusout', (e) => {
    if (layer.contains(e.relatedTarget as Node | null)) return; // Fokus bleibt innerhalb der Pille
    endInteraction();
  });
}

/** Setzt den Automaten zurueck - bei Listenwechsel und bei jedem Rendern der Seite. */
export function resetPillMachine() {
  clearPillTimer();
  shopState.pillPhase = 'idle';
  shopState.pillInteracting = false;
  shopState.pillOwnerContainer = null;
}

/**
 * Baut die Sammelaktions-Leiste neu auf, die an abgehakten Artikeln hängt.
 * Reihenfolge: erst „In den Vorrat", dann „Erledigte löschen" — ein erledigter
 * Einkauf endet im Regal, nicht im Papierkorb, und die Übernahme räumt die Liste
 * auf Wunsch gleich mit ab.
 *
 * Die Leiste trägt eine erklärende Zeile („3 Artikel abgehakt.") - genau der Teil,
 * der im Kopf fehlte: dort standen zwei Buttons, ohne dass irgendwo stand, auf
 * welche Teilmenge sie wirken. Der Vorrat hatte diese Zeile schon, und der
 * Critique nannte sie als das, was funktioniert.
 *
 * `hidden` statt eines leeren Containers: die Leiste hat eine Fläche, einen Rahmen
 * und Polsterung - leer wäre sie ein sichtbarer 42px-Streifen über der Liste. Die
 * [hidden]-Durchsetzung für `.list-bulkbar` steht in layout.css, weil
 * `display: flex` das UA-`[hidden]` sonst schlägt.
 *
 * ZEIGT SICH NUR NOCH ALS FUENF-SEKUNDEN-FENSTER EINES NEUEN BATCHES (#1039),
 * ueber `pillPhase` gesteuert: `userChecked` markiert den EINEN Aufruf, der
 * einen frischen Batch eroeffnen darf (den echten Nutzer-Abhak-Klick aus
 * `toggleShoppingItem`); jeder andere Aufruf (Laden, Listenwechsel,
 * Rueckgaengig) aktualisiert eine bereits sichtbare Pille hoechstens, zeigt
 * aber nie von sich aus eine neue.
 */
export function updateCheckedActions(container: HTMLElement, { userChecked = false } = {}) {
  const checkedCount = state.items.filter((i) => checkedOf(i)).length;
  if (!checkedCount) {
    clearPillTimer();
    shopState.pillPhase = 'idle';
    shopState.pillInteracting = false;
    shopState.pillOwnerContainer = null;
    clearBulkPill();
    return;
  }

  // Weder ein frischer Nutzer-Treffer aus dem Ruhezustand noch eine schon
  // sichtbare Pille: verborgen bleiben (Ladezustand, Listenwechsel, oder ein
  // Batch, der schon einmal ausgeblendet wurde und noch nicht auf 0 fiel).
  if (!((userChecked && shopState.pillPhase === 'idle') || shopState.pillPhase === 'visible' || shopState.pillPhase === 'deferred')) {
    return;
  }

  const actions = [];
  // „In den Vorrat" schreibt in den VORRAT: abgeschaltet ODER ohne
  // Schreibrecht dort endete die Kapsel im Leeren bzw. im 403 (#1265).
  if (pantryTransferOffered()) {
    actions.push({
      label: t('shopping.toPantry'),
      onClick: () => shopHooks.openPantryTransfer!(container),
    });
  }
  // Nur das Verb, nicht „Abgehakt löschen": das Label links nennt den Bezug,
  // und der ganze Satz steht im aria-label. Das Löschen der GANZEN Liste sitzt
  // woanders (Überlaufmenü) und hat einen eigenen Bestätigungsdialog.
  if (!readOnly()) actions.push({
    label: t('common.delete'),
    ariaLabel: t('shopping.clearChecked', { count: checkedCount }),
    // Die Zahl als Marke - sie wird sichtbar, wo das Subjekt links wegfällt
    // (unter 21rem Pillenbreite). Von den beiden Kapseln trägt sie diese, weil
    // ein „Löschen" ohne genanntes Objekt über einer Liste mit 23 Artikeln
    // gelesen werden kann wie „die Liste löschen".
    count: checkedCount,
    // DIE RÜCKFRAGE, UND ZWAR TROTZ DES UNDO (Critique 2026-08-13, P0). Die
    // Rücknahme war hier als Begründung geführt, sie zu lassen - sie hält
    // fünf Sekunden, sieht aus wie die Kapsel, die gerade danebenlag, und
    // steht 8px darunter. Das ist der Rettungsweg für einen Irrtum, den man
    // BEMERKT; die Frage ist der für den, den man nicht bemerkt.
    danger: true,
    confirm: { question: t('shopping.clearCheckedConfirm', { count: checkedCount }) },
    onClick: () => clearCheckedUndoable(container),
  });
  // Ohne eine einzige Aktion ist die Pille ein Satz ohne Anschluss - sie
  // erscheint dann gar nicht erst. Bei `shopping: read` kommt es ohnehin nie
  // dazu: nur das eigene Abhaken eroeffnet einen Batch.
  if (!actions.length) return;

  // KEINE Icons mehr. Sie kosteten je 12px Breite plus Abstand auf einer
  // Fläche, die einzeilig bleiben muss, und benannten nichts, was das Wort
  // daneben nicht schon sagt - „In den Vorrat" mit Archiv-Kiste, „Löschen" mit
  // Papierkorb. Auf dem Shell-Material trägt die Kapsel den Rang, nicht das
  // Zeichen darin (dieselbe Form wie .toast__undo).
  setBulkPill({
    label: t('shopping.checkedHint', { count: checkedCount }),
    actions,
  });

  if (shopState.pillPhase === 'idle') {
    // Nur hier moeglich, wenn userChecked die Bedingung oben erfuellt hat: ein
    // frischer Batch beginnt jetzt, mit genau EINER Fuenf-Sekunden-Frist.
    shopState.pillPhase = 'visible';
    shopState.pillOwnerContainer = container;
    wirePillInteractionGuards();
    schedulePillHide(container);
  }
  // 'visible'/'deferred': Zahl und Aktionen sind frisch, die laufende Frist
  // bzw. die Interaktions-Verlaengerung bleibt unangetastet (Anforderung: kein
  // Aufschub durch weitere Treffer).
}

/**
 * Hoechstens so viele Ids je DELETE der abgehakten Artikel: `maxItems` von
 * `ShoppingCheckedDeleteInput.ids` (MAX_SHOPPING_ITEMS in
 * server/openapi/array-limits.js, #2810). 1000 Ids bleiben auch als groesste
 * JSON-sichere Zahlen bei rund 17 KB, unter den 64 KiB, die ein Browser
 * `keepalive`-Ruempfen zugesteht. `test:shopping-ux` haelt beide Zahlen gleich.
 */
export const CHECKED_DELETE_BATCH = 1000;

/**
 * Abgehakte löschen, mit Undo-Fenster. Stand bis Etappe 5 als Zweig im
 * delegierten Klick-Handler von `container`; die Pille lebt seitdem in der
 * Shell und ist von dort aus nicht mehr erreichbar - sie ruft direkt.
 */
export function clearCheckedUndoable(container: HTMLElement, { message = null, onUndo = null }: { message?: string | null; onUndo?: (() => unknown) | null } = {}) {
  if (readOnly()) return;
  const checked = state.items.filter((i) => checkedOf(i));
  const count   = checked.length;
  if (!count) return;

  const snapshot = checked.map((i) => ({ ...i }));
  // DIESELBE REGEL WIE BEIM EINZELNEN ARTIKEL, hier mit schwererem Preis:
  // `commit` schlug die Liste bisher ERST beim Ausfuehren nach. Ein
  // Listenwechsel im Undo-Fenster schickte das DELETE damit an die gerade
  // geoeffnete Liste und raeumte deren abgehakte Artikel ab - waehrend der
  // Snapshot zur alten gehoerte und sie also nicht zurueckholen konnte.
  const listId = state.activeListId;

  // Optimistisch entfernen - und als schwebend vermerken, damit eine
  // Live-Auffrischung im Undo-Fenster die Zeilen nicht zurueckbringt.
  for (const item of checked) pendingRemovals.set(item.id, { listId, checked: true, removedAt: null });
  state.items = state.items.filter((i) => !checkedOf(i));
  shopHooks.updateItemsList!(container);
  shopHooks.updateListCounter!(listId, -count, -count);
  renderTabs(container);

  scheduleUndoableDelete({
    // Die Uebernahme in den Vorrat raeumt ueber denselben Weg ab und bringt
    // ihren eigenen Satz und ihre eigene Ruecknahme mit (R23, D3): EIN Toast,
    // EIN Rueckgaengig fuer Liste und Vorrat.
    message: message ?? t('shopping.itemsRemovedToast', { count }),
    commit: async ({ keepalive }) => {
      let responses;
      try {
        // GENAU DIE ARTIKEL, DIE DIE SEITE ENTFERNT HAT - nicht, was beim
        // Eintreffen abgehakt ist. Hat jemand anderes im Undo-Fenster einen
        // weiteren Artikel abgehakt (und eine Auffrischung ihn hergebracht),
        // naehme die Route ohne Liste ihn mit, und das Zuruecknehmen braechte
        // nur den eigenen Schnappschuss zurueck.
        //
        // In Happen zu CHECKED_DELETE_BATCH (die Grenze des Schemas, #2810),
        // alle im selben Takt abgeschickt: beim Verlassen der Seite
        // (`keepalive`) laeuft nach dem ersten `await` nichts mehr, ein
        // zweiter Happen danach ginge nie raus.
        const ids = checked.map((item) => item.id);
        const batches = [];
        for (let start = 0; start < ids.length; start += CHECKED_DELETE_BATCH) {
          batches.push(ids.slice(start, start + CHECKED_DELETE_BATCH));
        }
        responses = await Promise.all(batches.map((batch) => api.delete(`/shopping/${listId}/items/checked`, {
          keepalive,
          body: JSON.stringify({ ids: batch }),
        })));
      } catch (err) {
        // Sofort raeumen: `restore` bringt die Zeilen zurueck, und jede Antwort
        // darf sie wieder tragen.
        for (const item of checked) pendingRemovals.delete(item.id);
        throw err;
      }
      // Weniger als erbeten heisst: jemand hat einen der unseren im Fenster
      // zurueckgeholt, und der Server hat ihn behalten. Dann meint die Quittung
      // WENIGER als die eigene Anzeige, und rueckte sie die Marke vor, lade
      // keine Abfrage nach - die Zeile fehlte, bis die Liste sich das naechste
      // Mal bewegt. Also gilt sie nur, wenn der Server genau so viele entfernt
      // hat, wie die Seite entfernt hat - sonst sieht die naechste Abfrage die
      // Bewegung und holt die Zeile her. Bei mehreren Happen zaehlt die Summe;
      // quittiert wird dann jeder, in der Reihenfolge seiner Laufnummer, damit
      // jede Quittung an die vorige anschliesst.
      const deleted = responses.reduce((sum, response) => sum + (response?.deleted ?? 0), 0);
      if (deleted === count) {
        [...responses]
          .sort((a, b) => (a?.list_change?.before ?? 0) - (b?.list_change?.before ?? 0))
          .forEach(shopHooks.acknowledgeOwnChange!);
      }
      confirmRemovals(checked.map((item) => item.id));
    },
    restore: (err) => {
      for (const item of checked) pendingRemovals.delete(item.id);
      if (state.activeListId === listId) {
        // Nur, was nicht schon wieder da ist - sonst stuende es zweimal.
        const vorhanden = new Set(state.items.map((i) => i.id));
        snapshot.forEach((item) => { if (!vorhanden.has(item.id)) state.items.push(item); });
        state.items.sort((a, b) => a.id - b.id);
        shopHooks.updateItemsList!(container);
      }
      shopHooks.updateListCounter!(listId, count, count);
      renderTabs(container);
      if (err) shopHooks.reportError!(err, container);
      // Nur das Rueckgaengig nimmt auch den Vorrat zurueck - ein gescheitertes
      // Abraeumen laesst die gelungene Uebernahme stehen.
      else onUndo?.();
    },
  });
}
