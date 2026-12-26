/**
 * The data state of the inventory page (`state`, the name the tests reach), the module state that
 * more than one part reads or writes (`inventoryState`), the items in their undo window, and the
 * hooks through which a lower part calls a higher one.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import type { InventoryHooks, InventoryModuleState, InventoryPageState } from './types.ts';

export const state: InventoryPageState = {
  items: [],
  locations: [],
  categories: [],
  query: '',
  filterAttention: false,
  activeCategory: null,  // Kategorie-Chip; null = alle
};

/** Gegenstaende in der Ruecknahmefrist: lokal weg, am Server noch da (R23, D6). */
export const pendingItemDeletes = new Set<number>();

export const inventoryState: InventoryModuleState = {
  _container: null,
  _search: null,
  _householdCurrency: 'EUR',
  _budgetMonthStart: 1,
  /** Liste + Detail (utils/master-detail.ts); null vor dem ersten Laden. */
  _md: null,
  // Wer bin ich - fuer "eigen" (R23, D5). Kommt aus render({ user }).
  _userId: null,
};

/**
 * Functions of a higher part that a lower part calls; index.ts installs them when it loads,
 * before render() can run. Until then each one does nothing.
 */
export const inventoryHooks: InventoryHooks = {
  openItemDetail: () => {},
  openItemModal: () => {},
};
