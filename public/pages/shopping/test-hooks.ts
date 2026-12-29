/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { shopState, shopHooks, state } from './state.ts';
import { intents, pendingRemovals, settledAt, _appliedLoad, _loadsInFlight, clearItems, checkedOf, heldRows } from './sync.ts';
import { listSections, listShopSections, filterItemsByShop, plannedStoreIdOf, plannedStoreGroupKey, placementOf } from './model.ts';
import { itemPriceCents } from './prices.ts';
import { pantryUnitWords, parseShoppingQuantity, pantryTransferPreset } from './quantity.ts';
import { tickedOpenStorageKey, loadTickedOpen, saveTickedOpen, collapsedCategoriesStorageKey, categoryStorageKey, loadCollapsedCategories, saveCollapsedCategories, pruneCollapsedCategories, shopFilterStorageKey, loadShopFilter, saveShopFilter, sanitizeShopFilter, groupModeStorageKey, loadGroupMode, saveGroupMode } from './storage.ts';
import { READ_SAFE_ACTIONS, shouldIgnoreShoppingRowToggle } from './access.ts';
import { renderShoppingSummaryShell, renderShoppingSummary } from './views/summary.ts';
import { renderItem, renderItemDetailsMeta, plannedStoreName } from './views/item-row.ts';
import { listToolsItems, renderTabs, wireTabBar } from './views/tabs.ts';
import { persistItemOrder } from './views/reorder.ts';
import { resetPillMachine, updateCheckedActions, CHECKED_DELETE_BATCH, clearCheckedUndoable } from './bulk.ts';
import { tickedItemNamed, reviveTickedItem, applyAutocompleteSuggestion, wireAutocomplete, resetQuickAddCategory, wireQuickAdd, plannedStoreForNewItem } from './views/quick-add.ts';
import { toggleCategoryCollapse, toggleShopGroupCollapse, toggleTickedSection, renderShopControls, renderListContent, mountItems, renderItems } from './views/list.ts';
import { settlePauseMs, holdPlacement, placeOrHold, resetPlacementHold, settleItemPlacements, updateItemRow, ICON_ROWS_NOW, drawItemIcons, updateItemsList, revealHighlightedItem } from './views/placement.ts';
import { itemMovedAway, loadLists, firstListStorageKey, loadItems, switchList, loadPageData } from './data.ts';
import { openMealPlanImport } from './dialogs/meal-import.ts';
import { itemReadMarkup, linkReadRow, listFormRow, openItemDetails } from './dialogs/item-details.ts';
import { openDuplicateListDialog } from './dialogs/duplicate.ts';
import { acknowledgeOwnChange, liveRefreshPlan, refreshFromFeed, wireLiveUpdates } from './live.ts';
import { openStoreManager, openCategoryManager } from './dialogs/managers.ts';
import { reloadAfterGone } from './errors.ts';
import { openSendListDialog } from './dialogs/send.ts';
import { toggleShoppingItem, deleteItemUndoable } from './item-actions.ts';
import { wireListContentEvents } from './events.ts';
import { openPantryTransfer } from './dialogs/pantry-transfer.ts';

const testDoor = {
  itemPriceCents,
  renderItemDetailsMeta,
  renderShoppingSummary,
  renderShoppingSummaryShell,
  revealHighlightedItem,
  shouldIgnoreShoppingRowToggle,
  // Mengen-Zerlegung fuer den Vorrats-Uebertrag: haengt an der Format-Locale,
  // ist also nur verhaltensgetrieben pruefbar (siehe test-shopping-ux.js).
  parseShoppingQuantity,
  pantryUnitWords,
  pantryTransferPreset,
  // Kategorie-Einklappen (#1039): reine Schluessel-/Speicherfunktionen, ohne
  // DOM. `state` bleibt bewusst ERREICHBAR, nicht ERSETZBAR - Tests lesen und
  // schreiben ihre Felder direkt, wie beim Muster in test-health-meds.js.
  state,
  categoryStorageKey,
  collapsedCategoriesStorageKey,
  loadCollapsedCategories,
  saveCollapsedCategories,
  pruneCollapsedCategories,
  toggleCategoryCollapse,
  // Sammelaktions-Automat (#1039): eine echte, aber knapp bemessene Frist statt
  // eines Uhr-Objekts - dasselbe Muster wie beim Undo-Fenster in
  // test-ux-utils.js (dort ein `duration`-Parameter), hier als Setter, weil
  // die Frist an keiner Aufrufstelle durchgereicht wird.
  updateCheckedActions,
  resetPillMachine,
  getPillPhaseForTest: () => shopState.pillPhase,
  setPillInteractingForTest: (value: boolean) => { shopState.pillInteracting = value; },
  setBulkPillHoldMsForTest: (ms: number | null) => { shopState.BULK_PILL_HOLD_MS_OVERRIDE = ms; },
  // Abhaken gegen ueberholende Auffrischung: nur als Verhaltenstest pruefbar,
  // weil der Fehler in der REIHENFOLGE zweier Rundlaeufe steckt und nicht im
  // Vorhandensein einer Wache. Beide Wege gehoeren dazu - der Merker wird beim
  // Abhaken gesetzt und beim Laden gelesen.
  toggleShoppingItem,
  listToolsItems,
  loadItems,
  // R22 (D22): die Anfragen des Seitenaufbaus - Waehrung neben den Laeden,
  // Artikel mit der schon bekannten Listen-Id neben den Listen - und die
  // Zeichen der Liste in Sicht-Reihenfolge.
  loadPageData, firstListStorageKey, drawItemIcons, ICON_ROWS_NOW,
  deleteItemUndoable,
  clearCheckedUndoable,
  CHECKED_DELETE_BATCH,
  // Der Dialog rendert ueber den Modal-Stub des Loaders; die Tests greifen
  // sein onSave ab und loesen das Speichern nach einer Auffrischung aus.
  openItemDetails,
  itemMovedAway,
  loadLists,
  // Die schwebenden Loeschungen: geprueft wird, dass eine Auffrischung im
  // Undo-Fenster sie nicht zurueckbringt und das Fenster sie wieder raeumt.
  pendingRemovals,
  // GET /shopping/suggestions liefert seit #1103 Objekte ({name, category,
  // quantity}), keine blossen Namen - ein Nutzer meldete "[object Object]" im
  // Namensfeld, weil diese Uebernahme nie eine eigene Pruefung hatte (nur die
  // Server-Seite der Route war getestet).
  applyAutocompleteSuggestion,
  // #1816: der Abschnitt „Abgehakt" und der Rueckweg ueber den Vorschlag. Die
  // Aufteilung und das Ziel einer Zeile sind reine Logik; den Umzug selbst
  // (ein Knoten wechselt den Traeger) faehrt der Browser, nicht dieser Loader.
  listSections,
  listShopSections,
  filterItemsByShop,
  plannedStoreIdOf,
  plannedStoreGroupKey,
  plannedStoreName,
  placementOf,
  renderItems,
  renderShopControls,
  plannedStoreForNewItem,
  toggleShopGroupCollapse,
  shopFilterStorageKey,
  loadShopFilter,
  saveShopFilter,
  sanitizeShopFilter,
  groupModeStorageKey,
  loadGroupMode,
  saveGroupMode,
  loadTickedOpen,
  saveTickedOpen,
  tickedOpenStorageKey,
  toggleTickedSection,
  tickedItemNamed,
  reviveTickedItem,
  holdPlacement,
  placeOrHold,
  heldRows,
  resetPlacementHold,
  settleItemPlacements,
  switchList,
  setItemsListForTest: (listId: number) => { shopState._itemsListId = listId; },
  wireQuickAdd,
  wireAutocomplete,
  persistItemOrder,
  setSettlePauseMsForTest: (ms: number | null) => { shopState.SETTLE_PAUSE_MS_OVERRIDE = ms; },
  settlePauseMs,
  // Quick-Add-Kategorie-Rueckfall (#548, Review #1165): als eigene Funktion
  // exportiert, damit der Test das VERHALTEN treibt statt den Quelltext zu
  // durchsuchen - die Textprobe blieb auch gruen, wenn der Zweig tot war.
  resetQuickAddCategory,
  // Die Absichten-Karte und ihre Lesefunktion: die Tests pruefen an ihnen die
  // Trennung selbst - dass `state.items` den Serverstand behaelt und die Zeile
  // die Ueberlagerung zeigt.
  intents,
  checkedOf,
  // Die Ladeordnung ueberlebt sonst von Test zu Test: `_loadSeq` waechst
  // global, und eine Wasserstandsmarke aus einem frueheren Fall verwirft die
  // Auffrischung des naechsten. Aufraeumen gehoert an den ANFANG jedes Falls.
  clearItems,
  loadsInFlightForTest: () => _loadsInFlight.size,
  resetLoadOrderForTest: () => { _appliedLoad.clear(); settledAt.clear(); _loadsInFlight.clear(); shopState._itemsListId = null; shopState._appliedListsLoad = 0; },
  // Live-Aktualisierung: der Plan ist reine Logik (Serverstand vorher/nachher),
  // das Nachladen und die Verdrahtung laufen ueber den api-Stub.
  liveRefreshPlan,
  refreshFromFeed,
  wireLiveUpdates,
  acknowledgeOwnChange,
  getLiveFeedForTest: () => shopState._liveFeed,
  setLiveFeedForTest: (feed: any) => { shopState._liveFeed = feed; },
  abortLiveUpdatesForTest: () => { shopState._liveController?.abort(); shopState._liveController = null; shopState._liveFeed = null; },
  // #1290: die Uebernahme aus dem Essensplan braucht auch `meals: write` -
  // Menue und Einstieg werden als Programm gefahren (test-kitchen-transfer-ui.js).
  renderTabs,
  openMealPlanImport,
  // #1265 P4: Nur-lesen - Zeile, Leerzustaende, Leseansicht und Riegel werden
  // am echten Markup bzw. als Programm gefahren (test-shopping-readonly-ui.js).
  renderItem,
  renderListContent,
  mountItems,
  updateItemRow,
  updateItemsList,
  itemReadMarkup,
  linkReadRow,
  listFormRow,
  wireListContentEvents,
  wireTabBar,
  openPantryTransfer,
  openSendListDialog,
  openDuplicateListDialog,
  openCategoryManager,
  openStoreManager,
  // #1909: das Nachladen nach "gibt es nicht mehr". Die Tests fahren die
  // echten Aufrufer und warten hier auf den Lauf, den deren catch anstoesst.
  reloadAfterGone,
  goneReloadForTest: () => shopState._goneReloadRunning,
  resetGoneReloadForTest: () => { shopState._goneReloadRunning = null; shopState._goneReloadWanted = false; shopState._itemDialog = null; },
  READ_SAFE_ACTIONS,
  get render() { return shopHooks.render!; },
};

/**
 * The suites hand the door stand-ins - fake containers, half items - as they
 * did while the page was untyped. So the door takes any arguments but keeps
 * what a function returns, and the fields of `state` stay open.
 */
type LooseState<T> = { [K in keyof T]: T[K] extends readonly unknown[] ? any[] : any };
type LooseDoor<T> = {
  [K in keyof T]: K extends 'state' ? LooseState<T[K]>
    : T[K] extends (...args: any[]) => infer R ? (...args: any[]) => R : any;
};

export const __test: LooseDoor<typeof testDoor> = testDoor;
