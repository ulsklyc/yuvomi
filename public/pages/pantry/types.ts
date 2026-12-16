/**
 * Types of the pantry page: the rows GET /api/v1/pantry answers with and the page state.
 * Rows follow the measured answer (test/page-golden/pantry.js, `batch()` and `product()`;
 * the route has no 200 schema yet, #3346); the fields the page reads are named, the rest
 * stays open.
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import type { renderList } from './views/list.ts';

/** A batch (`pantry_items`), with the product's minimum and its place's name and icon. */
export interface PantryItem {
  id: number;
  name: string;
  quantity: number | string;
  unit: string;
  location_id: number | null;
  location_name?: string | null;
  location_icon?: string | null;
  category: string;
  expires_on: string | null;
  min_quantity: number | null;
  notes?: string | null;
  product_id: number | null;
  [key: string]: any;
}

/** A product of the household (#1448), also one without batches. */
export interface PantryProduct {
  id: number;
  name: string;
  unit: string;
  category: string;
  min_quantity: number | null;
  batch_count?: number;
  total_quantity?: number;
  [key: string]: any;
}

/** A storage place. */
export interface PantryLocation {
  id: number;
  name: string;
  icon?: string | null;
  sort_order?: number;
  [key: string]: any;
}

/** A shopping category, as the pantry reads them for its sections. */
export interface PantryCategory {
  id: number;
  name: string;
  icon?: string | null;
  [key: string]: any;
}

/** A shopping list, loaded on the first "to the shopping list". */
export interface PantryShoppingList {
  id: number;
  name: string;
  [key: string]: any;
}

/** The stock status of a product (pantryStockStatus in utils/pantry-status.js). */
export interface PantryStock {
  status: string;
  [key: string]: any;
}

/** One entry of the product list: its batches, its stock and how the row opens (productEntries). */
export interface PantryProductEntry {
  key: string;
  id: number | null;
  name: string;
  unit: string | undefined;
  category: string;
  minQuantity: number | null;
  batches: PantryItem[];
  stock: PantryStock;
  openForSearch: boolean;
}

/** The page state: what the server said last (never what the user wants, see `intents`). */
export interface PantryPageState {
  items: PantryItem[];
  products: PantryProduct[];
  locations: PantryLocation[];
  categories: PantryCategory[];
  lists: PantryShoppingList[] | null;
  query: string;
  filter: string;
  todayKey: string;
}

/** What the user wants for a batch's quantity while its write waits (adjustQuantity). */
export interface PantryIntent {
  quantity: number;
  seq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  keepalive: boolean;
  base: number;
  flush: () => void;
}

/** The handle of the shared search field (utils/page-search.js). */
export interface PantrySearchHandle {
  input: HTMLInputElement;
  setValue: (value: string) => void;
  clear: () => void;
}

/** The former module lets of pantry.js (state.ts, pantryMod). */
export interface PantryModuleState {
  _container: HTMLElement | null;
  _search: PantrySearchHandle | null;
  QUANTITY_DEBOUNCE_MS_OVERRIDE: number | null;
  _quantitySeq: number;
  _pantryLoadSeq: number;
  _pantryAppliedLoad: number;
  _scrolledFilter: string | null;
  _quantityFlushBound: boolean;
}

/** The calls from a lower part up into a higher one (state.ts, pantryHooks). */
export interface PantryHooks {
  renderList: typeof renderList | null;
}
