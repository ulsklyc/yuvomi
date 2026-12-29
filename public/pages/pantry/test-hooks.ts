/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { pantryMod, state, intents, unknownStock, expandedProducts, pendingDeletes, pendingProductDeletes, settledAt } from './state.ts';
import { quantityOf, withIntent } from './format.ts';
import { visibleItems, flatItems, productSections, lowProducts, mergeTargets } from './products.ts';
import { READ_SAFE_ACTIONS } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters, placeChips, filterCounts } from './views/filters.ts';
import { sendToShopping } from './to-shopping.ts';
import { elementsOf } from '/utils/lit-draw.ts';
import { rowOptions, rowEl } from './views/row.ts';
import { productMarkup, emptyProductMarkup, shoppingEntry, toggleProduct, refreshProductTotals, refreshRowQuantity } from './views/product.ts';
import { adjustQuantity } from './quantity.ts';
import { dropLateLooks, replayParkedSteps } from './stock.ts';
import { stockAfterBooking, PAGE_INSTANCE } from './outbox.ts';
import { removeItem, removeProduct, deleteProduct } from './delete.ts';
import { openProductModal, saveProduct, mergeProducts, openMergeModal } from './dialogs/product.ts';
import { switchToTake, openTakeModal, submitTake } from './dialogs/take.ts';
import { itemReadMarkup, openItemModal, saveItem } from './dialogs/item.ts';
import { openLocationManager } from './dialogs/locations.ts';
import { wirePantrySwipe, onListClick } from './events.ts';
import { renderList, noResultsEl, emptyStateEl } from './views/list.ts';
import type { PantryProductEntry } from './types.ts';

// Testfläche: die Mengen-Entprellung ist nur verhaltensgetrieben pruefbar - der
// Fehler steckt in der REIHENFOLGE von Schritt und Auffrischung, nicht im
// Vorhandensein einer Wache. `state` bleibt ERREICHBAR, nicht ERSETZBAR
// (dasselbe Muster wie in shopping.js).
const testDoor = {
  state,
  adjustQuantity,
  // Kopfregel mobil: die Chipreihe ist das erste Kind des Ports und muss den
  // Neuaufbau der Liste ueberleben (test-pantry-ux.js).
  renderList,
  loadPantry,
  intents,
  quantityOf,
  withIntent,
  setContainerForTest: (el: HTMLElement | null) => { pantryMod._container = el; },
  setUserForTest: (id: number | null) => { pantryMod._userId = id; },
  replayParkedSteps,
  pageInstance: PAGE_INSTANCE,
  stockAfterBooking,
  // Eine echte, aber knapp bemessene Frist statt eines Uhr-Objekts - wie beim
  // Sammelaktions-Automaten des Einkaufs.
  setQuantityDebounceMsForTest: (ms: number | null) => { pantryMod.QUANTITY_DEBOUNCE_MS_OVERRIDE = ms; },
  // Aufraeumen am ANFANG: `_pantryLoadSeq` waechst global weiter, und eine
  // Bestaetigung aus einem frueheren Fall schuetzt sonst den Artikel des
  // naechsten vor seiner eigenen Auffrischung.
  resetLoadOrderForTest: () => { pantryMod._pantryAppliedLoad = 0; settledAt.clear(); unknownStock.clear(); dropLateLooks(); },
  // #1265 P4: der Warenkorb der Zeile und sein Handler schreiben in den
  // Einkauf - gemessen am echten Knoten und als Programm
  // (test-shopping-readonly-ui.js).
  rowEl,
  sendToShopping,
  // #1448 step 2: products in sections by category, the product row and the
  // product without batches (test-pantry-ux.js).
  productSections,
  productEl: (product: PantryProductEntry) => elementsOf(productMarkup(product))[0],
  rowOptions,
  // #1448 step 3: the minimum on the product, low and out over its total.
  lowProducts,
  shoppingEntry,
  filterCounts,
  saveItem,
  toggleProduct,
  expandedProducts,
  pendingDeletes,
  refreshProductTotals,
  // Review of #2085: the product without batches can be deleted, a step
  // refreshes the product total, and one chip per place.
  removeProduct,
  pendingProductDeletes,
  emptyProductEl: (product: PantryProductEntry) => elementsOf(emptyProductMarkup(product))[0],
  renderFilters,
  visibleItems,
  flatItems,
  placeChips,
  noResultsEl,
  refreshRowQuantity,
  // Der Weg in den Bearbeiten-Dialog (test-pantry-ux.js).
  onListClick,
  // R16 2b: der Lösch-Wisch der Vorratszeile (test-pantry-ux.js).
  wirePantrySwipe,
  removeItem,
  // Nur-lesen im Vorrat: Leseansicht, Anlegen, Leerzustand und
  // Lagerort-Verwaltung (test-shopping-readonly-ui.js).
  READ_SAFE_ACTIONS,
  openItemModal,
  // #1891: take an amount, from the item dialog (test-pantry-ux.js, and the
  // read-only lines in test-shopping-readonly-ui.js).
  switchToTake,
  openTakeModal,
  submitTake,
  itemReadMarkup,
  emptyStateEl,
  openLocationManager,
  // #1448 step 5: a product edited, merged and deleted with its batches.
  deleteProduct,
  openProductModal,
  saveProduct,
  mergeProducts,
  openMergeModal,
  mergeTargets,
};

/**
 * The suites hand the door stand-ins - fake containers, half rows - as they did
 * while the page was untyped. So the door takes any arguments but keeps what a
 * function returns, and the fields of `state` stay open. Swipe options, row
 * options and the shopping entry come back open too: the suites read them half.
 */
type LooseState<T> = { [K in keyof T]: T[K] extends readonly unknown[] ? any[] : any };
type LooseDoor<T> = {
  [K in keyof T]: K extends 'state' ? LooseState<T[K]>
    : K extends 'wirePantrySwipe' | 'rowOptions' | 'shoppingEntry' ? (...args: any[]) => any
    : T[K] extends (...args: any[]) => infer R ? (...args: any[]) => R
    : T[K] extends string | number | boolean ? T[K] : any;
};

export const __test: LooseDoor<typeof testDoor> = testDoor;
