/**
 * Modul: Einkaufslisten (Shopping)
 * Zweck: Multi-Listen-Tabs, Artikel mit Kategorie-Gruppierung, Quick-Add mit Autocomplete
 * Abhängigkeiten: /api.js
 */

import { t } from '/i18n.js';
import { renderKitchenTabsBar, setKitchenTabsTrailing } from '/utils/kitchen-tabs.js';
import { findPageFab } from '/utils/fab.js';
import { shopState, shopHooks, state } from './state.ts';
import { readOnly } from './access.ts';
import { renderTabs, wireTabBar } from './views/tabs.ts';
import { destroyItemSortables } from './views/reorder.ts';
import { resetPillMachine } from './bulk.ts';
import { syncQuickAddDisclosure } from './views/quick-add.ts';
import { renderListContent } from './views/list.ts';
import { resetPlacementHold, shown, refreshItemName, updateItemsList, revealHighlightedItem } from './views/placement.ts';
import { updateListCounter, switchList, loadPageData } from './data.ts';
import { acknowledgeOwnChange, wireLiveUpdates } from './live.ts';
import { openCategoryManager } from './dialogs/managers.ts';
import { reportError } from './errors.ts';
import { toggleShoppingItem, deleteItemUndoable } from './item-actions.ts';
import { wireListContentEvents } from './events.ts';
import { openPantryTransfer, pantryTransferOffered } from './dialogs/pantry-transfer.ts';

// --------------------------------------------------------
// Haupt-Render
// --------------------------------------------------------


export async function render(container: HTMLElement, { user, signal: routeSignal = null }: { user?: { id?: number | null } | null; signal?: AbortSignal | null } = {}) {
  state.currentUserId = user?.id ?? null;
  shopState._routeSignal = routeSignal;
  // Beim Verlassen gehen die Zieh-Instanzen mit (R20): SortableJS fuehrt sie in
  // einer eigenen Liste am Dokument und hielte die alte Liste sonst fest.
  routeSignal?.addEventListener('abort', destroyItemSortables, { once: true });
  // Ein Seitenaufbau ist immer ein neuer Batch fuer die Sammelaktions-Pille -
  // eine Frist der vorherigen Seite darf diese hier nicht treffen (#1039).
  resetPillMachine();
  // Ebenso die Pause der wartenden Zeilen (#1816): sie faellt mit dem Aufbau
  // und mit dem Verlassen der Seite.
  resetPlacementHold();
  routeSignal?.addEventListener?.('abort', resetPlacementHold, { once: true });
  // Jeder Seitenaufbau verteilt die Spalten neu (freezeLanes, R23 D13) und
  // beginnt ohne Sortiermodus.
  shopState.laneBreak = { listId: null, key: null };
  shopState.sortingMode = false;
  // VOR dem Laden: die erste Laufnummern-Abfrage laeuft neben dem Laden der
  // Seite. Die Reihenfolge der beiden Antworten ist damit NICHT entschieden -
  // und muss es nicht sein: die Artikel-Antwort traegt ihre Laufnummer, und
  // `loadItems` gibt sie dem Feed als den Stand, den die Seite haelt
  // (`hold`). Eine Aenderung zwischen den beiden Antworten faellt so nicht
  // durch, egal welche zuerst kam. Eine Meldung, die noch in den Aufbau
  // faellt, laedt hoechstens einmal umsonst; die Ladeordnung (`_loadSeq`)
  // haelt die Antworten auseinander.
  wireLiveUpdates(container, routeSignal);
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="shopping-page page-measure--narrow">
      <div class="list-tabs-bar" id="list-tabs-bar">
        <div class="skeleton skeleton-line skeleton-line--medium" style="height:36px;width:120px;border-radius:var(--radius-full)"></div>
        <div class="skeleton skeleton-line skeleton-line--short"  style="height:36px;width:80px; border-radius:var(--radius-full)"></div>
      </div>
      <div id="list-content" style="flex:1;display:flex;flex-direction:column">
        <div style="padding:var(--space-6)">
          ${[1,2,3].map(() => `
            <div class="skeleton skeleton-line skeleton-line--full" style="height:48px;margin-bottom:var(--space-2);border-radius:var(--radius-sm)"></div>
          `).join('')}
        </div>
      </div>
    </div>
  `);
  // Die Kuechen-Leiste gehoert in den SYNCHRONEN Teil des Aufbaus: das neue
  // Bild der View Transition wird direkt nach ihm aufgenommen (router.js,
  // swap). Kam sie erst nach den Daten, fehlte sie dort - die Leiste blendete
  // beim Wechsel Mahlzeiten -> Einkauf aus und sprang nach dem Laden zurueck,
  // statt zu stehen wie in den drei Geschwister-Tabs (Integration Runde 3).
  const kitchenBar = renderKitchenTabsBar(container, '/shopping');
  setKitchenTabsTrailing(null);
  await loadPageData();

  // Alles ausser der Leiste abraeumen: sie bleibt eingehaengt, damit ihre
  // Kapsel weitergleitet und der waagrechte Scrollstand nicht zurueckspringt.
  [...container.children].forEach((child) => { if (child !== kitchenBar) child.remove(); });
  container.insertAdjacentHTML('beforeend', `
    <div class="shopping-page page-measure--narrow">
      <h1 class="sr-only">${t('nav.shopping')}</h1>
      <!-- Die Listenwahl ist zugleich der Titel der Seite: der aktive Chip nennt
           die Liste, sein Nachbar am hinteren Ende traegt ihre Aktionen. Hier
           stand bis 2026-08-11 zusaetzlich ein page-toolbar-Kopf, der denselben
           Namen ein zweites Mal zeigte (Keine-sichtbare-Titelwiederholung-Regel,
           DESIGN.md) und mobil rund 64px kostete: /shopping lag bei 53 %
           Contentflaeche, waehrend /tasks und /budget nach ihrer Kopf-Diaet bei
           62-63 % standen.
           KEINE BACKTICKS IN DIESEM KOMMENTAR: er steht INNERHALB des
           Template-Literals, ein Backtick-Paar schliesst es und macht aus dem
           Rest ein Tagged Template ("TypeError: toolbar is not a function"). -->
      <!-- Seit der Kopfregel mobil (2026-09-26) wieder ein page-toolbar-Kopf,
           aber OHNE Titel: Zeile 2 des Kuechenkopfs. Kontext sind die
           Listen-Kapseln (sie nennen die Liste), am Ende das Werkzeugmenue
           der Liste; am Desktop dockt der Router davor den Primaerknopf an,
           wie in den drei Geschwister-Tabs. Kein --narrow (Re-Critique
           2026-09-27, D3): der Kopf endet an der Kuechen-Leiste, damit die
           Primaeraktion in allen vier Tabs an derselben Stelle steht. -->
      <div class="page-toolbar page-toolbar--in-group shopping-toolbar">
        <div class="page-toolbar__center">
          <div class="list-tabs-bar" id="list-tabs-bar" role="group" aria-label="${t('shopping.listsLabel')}"></div>
        </div>
        <div class="page-toolbar__actions">
          <div class="shopping-tools" id="shopping-tools"></div>
        </div>
      </div>
      <div id="list-content" style="flex:1;display:flex;flex-direction:column;overflow:hidden"></div>
      ${readOnly() ? '' : `<button class="page-fab" id="fab-new-item" aria-label="${t('shopping.addItemLabel')}" data-dock-label="${t('newLabel.shopping')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`}
    </div>
  `);

  renderTabs(container);
  wireTabBar(container);
  renderListContent(container);
  wireListContentEvents(container);

  findPageFab('fab-new-item')?.addEventListener('click', (e) => {
    if (readOnly()) return;
    const input = container.querySelector<HTMLElement>('#item-name-input');
    if (!input) {
      // Keine Liste aktiv → neue Liste erstellen
      container.querySelector<HTMLElement>('[data-action="new-list"]')?.click();
      return;
    }

    // Auf Touch ist das Quick-Add eingeklappt: der FAB schaltet es um, statt nur
    // ein sichtbares Feld zu fokussieren (siehe syncQuickAddDisclosure).
    if ((e.currentTarget as HTMLElement).getAttribute('aria-expanded') === 'true') {
      syncQuickAddDisclosure(container, false);
      return;
    }
    syncQuickAddDisclosure(container, true);

    // FAB = Erstell-Flow (wie Meals/Recipes): die Quick-Add-Fläche sichtbar
    // aktivieren — Scroll + Fokus + kurzer Puls als „hier entsteht das Neue".
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    input.classList.add('quick-add__input--flash');
    input.addEventListener('animationend', () => input.classList.remove('quick-add__input--flash'), { once: true });
  });

  // Deep-Link: ?highlight=<id> scrollt zum Artikel
  const highlightId = parseInt(new URLSearchParams(window.location.search).get('highlight')!, 10) || null;
  if (highlightId) revealHighlightedItem(container, highlightId);

  // Deep-Link: ?manage=categories öffnet den Kategorie-Manager sofort. Bei
  // `read` riegelt `openCategoryManager()` selbst ab - ein zweiter Riegel hier
  // waere von aussen nicht zu unterscheiden und damit von keinem Test belegt.
  if (new URLSearchParams(window.location.search).get('manage') === 'categories') {
    openCategoryManager(container, { fromDeepLink: true });
  }
}

export { __test } from './test-hooks.ts';

// The calls from a lower part up into a higher one (state.ts, shopHooks).
shopHooks.acknowledgeOwnChange = acknowledgeOwnChange;
shopHooks.deleteItemUndoable = deleteItemUndoable;
shopHooks.openPantryTransfer = openPantryTransfer;
shopHooks.pantryTransferOffered = pantryTransferOffered;
shopHooks.refreshItemName = refreshItemName;
shopHooks.render = render;
shopHooks.reportError = reportError;
shopHooks.shown = shown;
shopHooks.switchList = switchList;
shopHooks.toggleShoppingItem = toggleShoppingItem;
shopHooks.updateItemsList = updateItemsList;
shopHooks.updateListCounter = updateListCounter;
shopHooks.wireListContentEvents = wireListContentEvents;
