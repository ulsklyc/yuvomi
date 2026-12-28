/**
 * Types of the subscriptions page: the rows the subscriptions API answers with
 * (server/openapi/paths/budget.js, /budget/subscriptions) as far as the page reads them, and the
 * page state. Ids are numbers, days are day keys (YYYY-MM-DD); SQLite flags arrive as 0/1 or as
 * booleans.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

type Flag = boolean | 0 | 1;

/** What the page reads of a failed request (ApiError of /api.js): the reason the server names. */
export interface ApiErrorLike {
  status?: number;
  data?: { reason?: string; params?: Record<string, unknown>; fields?: Record<string, unknown> } | null;
}

/** A billing cycle unit of /budget/subscriptions/meta (`weekly`, `monthly`, ...). */
export type BillingCycle = string;

/** How a subscription ends: never, after a number of payments, or on a day. */
type EndType = 'never' | 'on_date' | 'after_count';

/** A subscription of /budget/subscriptions, with its normalized costs and denormalized names. */
export interface Subscription {
  id: number;
  name: string;
  description?: string | null;
  notes?: string | null;
  amount: number;
  currency: string;
  billing_cycle: BillingCycle;
  cycle_interval: number;
  next_payment_date: string;
  status?: string;
  /** Older answers carry `enabled` instead of `status`. */
  enabled?: Flag;
  /** false: active, but its payments are no budget entries (#3788). */
  book_expense?: Flag;
  end_type?: EndType | null;
  end_date?: string | null;
  occurrence_count?: number | null;
  occurrences_done?: number | null;
  occurrences_remaining?: number | null;
  completed_at?: string | null;
  monthly_base?: number | null;
  monthly_native?: number | null;
  reminder_enabled?: Flag;
  /** The server books each due date by itself (#1233). */
  auto_renew?: Flag;
  /** Created paused and never switched on (#3858). */
  never_started?: Flag;
  /** The due days already paid, as the list sends them (#3858). */
  paid_days?: string[];
  /** The due days counted while nothing was booked (#3788). */
  counted_days?: string[];
  reminder_days?: number | null;
  category_id?: number | null;
  category_name?: string | null;
  category_label_key?: string | null;
  category_color?: string | null;
  payment_method_id?: number | null;
  payment_method_name?: string | null;
  payment_method_label_key?: string | null;
  account_id?: number | null;
  account_name?: string | null;
  account_archived?: Flag;
  account_username?: string | null;
  website_url?: string | null;
  logo_data?: string | null;
  brand_color?: string | null;
  visibility?: string;
}

/** A category or payment method of /budget/subscriptions/meta (seeded rows carry `label_key`). */
export interface MetaItem {
  id: number;
  name: string;
  label_key?: string | null;
  color?: string | null;
  usage_count?: number;
}

/** A budget account a subscription may book to. */
interface MetaAccount {
  id: number;
  name: string;
  archived?: Flag;
}

/** /budget/subscriptions/meta. */
interface SubscriptionMeta {
  categories: MetaItem[];
  payment_methods: MetaItem[];
  billing_cycles: BillingCycle[];
  accounts?: MetaAccount[];
  budget_mode?: string;
}

/** One bucket of a breakdown: a category or payment method, `id` null for the catch-all. */
export interface AmountBucket {
  id: number | null;
  name: string | null;
  label_key: string | null;
  amount: number;
}

/** The summary of /budget/subscriptions. */
interface SubscriptionSummary {
  active_count?: number;
  disabled_count?: number;
  completed_count?: number;
  base_currency?: string;
  monthly_total?: number;
  monthly_budget?: number;
  remaining_budget?: number | null;
  by_category?: AmountBucket[];
  by_payment_method?: AmountBucket[];
}

/** /budget/subscriptions/settings. */
interface SubscriptionSettings {
  monthly_budget: number;
  base_currency: string;
}

/** The status filter of the list. */
export type StatusFilter = 'all' | 'active' | 'paused' | 'completed';

/** The sort of the list. */
export type SortKey = 'due' | 'cost-desc' | 'cost-asc' | 'name';

/** The data state of the page (`state`, the name the tests reach). */
export interface SubscriptionsPageState {
  subscriptions: Subscription[];
  summary: SubscriptionSummary | null;
  meta: SubscriptionMeta;
  settings: SubscriptionSettings;
  rates: Record<string, unknown> | null;
  query: string;
  categoryId: string;
  paymentMethodId: string;
  status: StatusFilter;
  sort: SortKey;
  user: { id: number; role?: string } | null;
  /** Day the budget month starts on (#2063), handed in by the budget page. */
  budgetMonthStart: number;
}

/** The handle of the open dialog (captureModalContext() of components/modal/). */
export type ModalContext = ReturnType<typeof import('/components/modal/index.ts').captureModalContext>;

/** The page instance an answer belongs to (pageOwner()). */
export interface PageOwner {
  el: HTMLElement | null;
  gen: number;
}

/** Where the focus goes after the manage dialog is rebuilt (#2152). */
interface MetaFocus {
  kind: string;
  id?: number | string | null;
  target?: 'handle' | 'more';
  index?: number;
}

/** The module state more than one part reads or writes. */
export interface SubscriptionsModuleState {
  container: HTMLElement | null;
  searchField: { clear?: () => void; [key: string]: unknown } | null;
  loadTicket: number;
  latestLoad: Promise<boolean> | null;
  pageGeneration: number;
  metaFocus: MetaFocus | null;
}

/** Options of a redraw of the list. */
export interface RenderContentOptions {
  motion?: boolean;
}

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export interface SubscriptionsHooks {
  renderContent: (options?: RenderContentOptions) => void;
  renderFilters: () => void;
  openSubscriptionModal: (subscription?: Subscription | null) => void;
  openMetadataModal: () => void;
  resetFilters: () => Promise<void> | void;
}
