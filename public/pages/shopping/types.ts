/**
 * Types of the shopping page: the rows the shopping API answers with and the page state.
 * Rows follow the response schemas in server/openapi/schemas/shopping.ts (ShoppingListSummary,
 * ShoppingItem, ShoppingCategory); the fields the page reads are named, the rest stays open.
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import type { acknowledgeOwnChange } from './live.ts';
import type { deleteItemUndoable, toggleShoppingItem } from './item-actions.ts';
import type { openPantryTransfer } from './dialogs/pantry-transfer.ts';
import type { refreshItemName, updateItemsList } from './views/placement.ts';
import type { render } from './index.ts';
import type { reportError } from './errors.ts';
import type { switchList, updateListCounter } from './data.ts';
import type { wireListContentEvents } from './events.ts';

/** A list with its counters, as GET /shopping carries it (ShoppingListSummary). */
interface ShoppingList {
  id: number;
  name: string;
  item_total: number;
  item_checked: number;
  accepts_new_items?: number;
  [key: string]: any;
}

/** An item of a list (ShoppingItem), with the tags and the store the page shows. */
export interface ShoppingItem {
  id: number;
  list_id?: number;
  name: string;
  quantity?: string | null;
  category: string;
  is_checked: number | boolean;
  notes?: string | null;
  url?: string | null;
  price_cents?: number | string | null;
  estimated_price_cents?: number | string | null;
  store_id?: number | null;
  planned_store_id?: number | null;
  sort_order?: number;
  tags?: string[] | null;
  [key: string]: any;
}

/** The price fields of an item (#1003). */
export interface ShoppingPriceItem {
  price_cents?: number | string | null;
  estimated_price_cents?: number | string | null;
  quantity?: string | null;
}

/** A shopping category (ShoppingCategory). */
interface ShoppingCategory {
  id: number;
  name: string;
  icon?: string;
  sort_order?: number;
  [key: string]: any;
}

/** A managed store for the price at an item (#1003). */
interface ShoppingStore {
  id: number;
  name: string;
  [key: string]: any;
}

/** Shop filter for the shopping list (#2825): all items, items without a planned shop, or one store id. */
export type ShopFilter = 'all' | 'none' | number;

/** Grouping mode for the shopping list (#2825): by aisle/category (default) or by planned shop. */
export type GroupMode = 'aisle' | 'shop';

/** The page state (state.ts `state`). */
export interface ShoppingPageState {
  lists: ShoppingList[];
  activeListId: number | null;
  items: ShoppingItem[];
  activeList: ShoppingList | null;
  categories: ShoppingCategory[];
  stores: ShoppingStore[];
  currency: string;
  shoppingWebhookConfigured: boolean;
  listsError: any;
  itemsError: any;
  currentUserId: number | null;
  collapsedCategories: Set<string>;
  collapsedShops: Set<string>;
  shopFilter: ShopFilter;
  groupMode: GroupMode;
  tickedOpen: boolean;
}

/** The former module lets of shopping.js (state.ts `shopState`). */
export interface ShopModuleState {
  BULK_PILL_HOLD_MS_OVERRIDE: number | null;
  pillTimer: any;
  pillPhase: 'idle' | 'visible' | 'deferred' | 'suppressed';
  pillInteracting: boolean;
  pillOwnerContainer: HTMLElement | null;
  _checkSeq: number;
  _loadSeq: number;
  _appliedListsLoad: number;
  _itemsListId: number | null;
  laneBreak: { listId: number | null; key: string | null };
  sortingMode: boolean;
  autocompleteTimeout: any;
  quickAddOpenIntent: boolean;
  quickAddCategoryChosen: boolean;
  quickAddSettledName: string | null;
  itemSortables: { destroy(): void }[];
  SETTLE_PAUSE_MS_OVERRIDE: number | null;
  settleTimer: any;
  settleContainer: HTMLElement | null;
  _liveController: AbortController | null;
  _liveFeed: any;
  _routeSignal: AbortSignal | null;
  _goneReloadRunning: Promise<void> | null;
  _goneReloadWanted: boolean;
  _itemDialog: { id: number; panel: HTMLElement; context: any } | null;
}

/** The calls from a lower part up into a higher one; index.ts installs them. */
export interface ShopHooks {
  acknowledgeOwnChange: typeof acknowledgeOwnChange | null;
  deleteItemUndoable: typeof deleteItemUndoable | null;
  openPantryTransfer: typeof openPantryTransfer | null;
  refreshItemName: typeof refreshItemName | null;
  render: typeof render | null;
  reportError: typeof reportError | null;
  switchList: typeof switchList | null;
  toggleShoppingItem: typeof toggleShoppingItem | null;
  updateItemsList: typeof updateItemsList | null;
  updateListCounter: typeof updateListCounter | null;
  wireListContentEvents: typeof wireListContentEvents | null;
}
