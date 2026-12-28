/**
 * Types of the pantry page: the rows GET /api/v1/pantry answers with and the page state.
 * Rows follow the measured answer (test/page-golden/pantry.js, `batch()` and `product()`;
 * the route has no 200 schema yet, #3346); the fields the page reads are named, the rest
 * stays open.
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import type { renderList } from './views/list.ts';
import type { PantryStepKey } from './outbox.ts';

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
  purchased_on: string | null;
  min_quantity: number | null;
  notes?: string | null;
  product_id: number | null;
  version?: number;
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
interface PantryCategory {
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

/** The stock status of a product (pantryStockStatus in utils/pantry-status.ts). */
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

/** A product that stays at its place in the list while its stepper is in use (#3845). */
export interface PantryHold {
  key: string;
  index: number;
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

/** One step sent before the current intent whose outcome stayed open (#3417, #3388). */
export interface PantryOpenStep {
  quantity: number;
  /** The batch version this step produces if it lands (`expected_version + 1`), or null without versions. */
  version: number | null;
}

/** What the user wants for a batch's quantity while its write waits (adjustQuantity). */
export interface PantryIntent {
  quantity: number;
  seq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  keepalive: boolean;
  base: number;
  /** The batch `version` that `base` came from, or null when unversioned. */
  baseVersion: number | null;
  /**
   * What the steps before this one sent and got no answer for (#3417, #3388):
   * the stock is `(base, baseVersion)` or one of these. One array per chain of
   * steps, shared by every step that replaced another; a step tapped on a
   * settled row starts a new one.
   */
  sent: PantryOpenStep[];
  /** What the step is parked under, with the steps it replaced while they were open (#3722). */
  key: PantryStepKey;
  flush: () => void;
}

/** The handle of the shared search field (utils/page-search.ts). */
interface PantrySearchHandle {
  input: HTMLInputElement;
  setValue: (value: string) => void;
  clear: () => void;
}

/** The former module lets of pantry.js (state.ts, pantryMod). */
export interface PantryModuleState {
  _container: HTMLElement | null;
  _search: PantrySearchHandle | null;
  QUANTITY_DEBOUNCE_MS_OVERRIDE: number | null;
  LATE_LANDING_MS_OVERRIDE: number | null;
  _quantitySeq: number;
  _pantryLoadSeq: number;
  _pantryAppliedLoad: number;
  _scrolledFilter: string | null;
  _quantityFlushBound: boolean;
  _onlineReadBound: boolean;
  _userId: number | null;
}

/** The calls from a lower part up into a higher one (state.ts, pantryHooks). */
export interface PantryHooks {
  renderList: typeof renderList | null;
}

/** An expiry or stock badge of a row (expiryBadge, stockBadge). */
export interface PantryBadge {
  tone: string;
  text: string;
}

/** Quantity and unit as a row or a product total carries them. */
export interface PantryQuantity {
  quantity: number | string | null;
  unit: string | undefined;
}

/** What a shortfall needs: a batch, or a product's total as an object. */
export interface PantryShortfallItem {
  quantity: number | string;
  min_quantity: number | string | null | undefined;
  unit: string | undefined;
}

/** One entry of a pantry-to-shopping transfer, as the API takes it. */
export interface PantryTransferEntry {
  pantry_item_id?: number | null;
  pantry_product_id?: number | null;
  quantity?: string | null;
  [key: string]: any;
}

/** One category section of the product list (productSections). */
export interface PantryProductSection {
  key: string;
  label: string;
  products: PantryProductEntry[];
}

/** The payload POST/PUT /pantry takes (saveItem). */
export interface PantryItemPayload {
  name: string;
  quantity: number;
  unit: string;
  location_id: number | null;
  category: string;
  expires_on: string | null;
  purchased_on?: string | null;
  notes: string | null;
  min_quantity?: number | null;
}

/** The options rowMarkup() takes; rowOptions() fills all four, other callers fewer. */
export interface PantryRowOptions {
  batch: boolean;
  byDate?: boolean;
  total: number | null;
  stock?: PantryStock | null;
}

/** A product as productEntryOf() finds it after a step (no category, no search flag). */
export interface PantryProductItem {
  key: string;
  id: number | null;
  name: string;
  unit: string | undefined;
  minQuantity: number | null;
  batches: PantryItem[];
  stock: PantryStock;
}

/** A section of the pantry list: products in a category, products for "low", or flat batches. */
export interface PantryListSection {
  key: string;
  label: string | null;
  products?: PantryProductEntry[];
  items?: PantryItem[];
}
