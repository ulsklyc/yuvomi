/**
 * The rows the inventory API answers with and the state of the inventory page. Types only: every
 * part imports them with `import type`, which leaves nothing at run time.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { BudgetConversion } from '/utils/budget-conversion.ts';

/** A location of the first level with its sublocations (GET /inventory/locations). */
export interface InventoryLocation {
  id: number;
  name: string;
  subcategories?: { id: number; name: string }[];
}

/** A category (GET /inventory/categories): seed rows carry `label_key`, own rows `name`. */
export interface InventoryCategory {
  key: string;
  name: string | null;
  label_key?: string | null;
  icon?: string | null;
  tracks_odometer?: number;
}

/** A tracked deadline of an item (TUeV, service). */
export interface TrackedDate {
  id?: number;
  label: string;
  date: string;
  reminder_offset_days?: number | null;
  interval_months?: number | null;
  interval_distance?: number | null;
}

/** A budget booking linked to an item. */
interface LinkedEntry {
  entry_id: number;
  title: string;
  amount: number;
  date: string;
  role: string;
  /** Only on a booking of an account in another currency than the household's (#3785). */
  currency?: string;
}

/** A document attached to an item; null without the right to read documents (#1358). */
export interface ItemAttachment {
  document_id?: number | null;
  name?: string | null;
  original_name?: string | null;
}

/** An item as GET /inventory/items answers it. */
export interface InventoryItem {
  id: number;
  name: string;
  category: string;
  category_name?: string | null;
  category_label_key?: string | null;
  category_icon?: string;
  location_id?: number | null;
  location_path?: string | null;
  status: string;
  condition: string;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  vendor?: string | null;
  account_username?: string | null;
  purchase_date?: string | null;
  purchase_price?: number | null;
  currency?: string | null;
  warranty_months?: number | null;
  notes?: string | null;
  photo_data?: string | null;
  odometer?: number | null;
  odometer_unit?: string | null;
  odometer_on?: string | null;
  created_by?: number | null;
  tracked_dates?: TrackedDate[];
  attachments?: ItemAttachment[] | null;
  linked_entries?: LinkedEntry[];
  linked_entries_total?: number;
  linked_entries_conversion?: BudgetConversion;
}

/** One line of the history timeline (server/routes/inventory/service-log.js#loadHistory). */
export interface HistoryEntry {
  type: 'service_log' | 'budget_entry' | 'document' | string;
  label: string;
  date: string;
  vendor?: string | null;
  odometer?: number | null;
  note?: string | null;
  role?: string;
  amount?: number;
  currency?: string;
}

/** GET /inventory/items/:id/history. */
export interface ItemHistory {
  timeline: HistoryEntry[];
  total?: number | null;
  /** What the total converted or left out, as in the budget (#3785). */
  conversion?: BudgetConversion;
}

/** A budget entry the booking picker offers (GET /budget?month=). */
export interface BudgetEntry {
  id: number;
  title: string;
  date: string;
  amount: number;
  recurrence_parent_id?: number | null;
  is_pending?: number | boolean | null;
  account_id?: number | null;
}

/** What the booking picker resolves with. */
export interface PickedBooking {
  entry: BudgetEntry;
  role: string;
  /** Of the booking's account; undefined where it cannot be told. */
  currency?: string;
}

/** A group of rows under one title (a category or a top-level location). */
export interface ItemGroup {
  key: string;
  name: string;
  items: InventoryItem[];
}

/** The data state of the page (`state`, the name the tests reach). */
export interface InventoryPageState {
  items: InventoryItem[];
  locations: InventoryLocation[];
  categories: InventoryCategory[];
  query: string;
  filterAttention: boolean;
  activeCategory: string | null;
}

/** The search of the head (utils/page-search.ts, wirePageSearch). */
interface PageSearch {
  input: HTMLInputElement | null;
  clear: () => void;
}

/** The list and detail building block (utils/master-detail.ts, mountMasterDetail). */
type MasterDetail = ReturnType<typeof mountMasterDetail>;

/** The module state that more than one part reads or writes. */
export interface InventoryModuleState {
  _container: HTMLElement | null;
  _search: PageSearch | null;
  _householdCurrency: string;
  _budgetMonthStart: number;
  _md: MasterDetail | null;
  _userId: number | null;
}

/** How the read view of an item opens: in the detail column (`pane`) or as a sheet. */
export interface DetailOptions {
  pane?: HTMLElement | null;
  signal?: AbortSignal | null;
}

/** Functions of a higher part that a lower part calls (state.ts, inventoryHooks). */
export interface InventoryHooks {
  openItemDetail: (item: InventoryItem, opts?: DetailOptions) => unknown;
  openItemModal: (mode: 'create' | 'edit', item?: InventoryItem | null) => void;
}
