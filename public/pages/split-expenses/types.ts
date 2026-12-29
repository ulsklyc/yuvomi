/**
 * Types of the split expenses page: the rows the split expenses API answers with
 * (server/openapi/paths/splitexpenses.js) and the page state. Amounts travel as decimal
 * text of the server; ids are numbers.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import type { LinkedAttachment } from '/components/document-attach.ts';
import type { wirePageSearch } from '/utils/page-search.ts';
import type { wireTablist } from '/utils/tablist.ts';

type SplitMethod = 'equal' | 'percentage' | 'exact' | 'shares';
export type GroupStatus = 'active' | 'archived';

/** /split-expenses/meta. */
interface SplitMeta {
  default_currency: string;
  currencies: string[];
  group_types: string[];
}

/** A sum per currency, as the dashboard of /split-expenses/dashboard lists it. */
export interface CurrencyTotal {
  amount: string | number;
  currency: string;
}

/** /split-expenses/dashboard: what the user is owed and owes over all active groups. */
interface SplitDashboard {
  total_owed?: CurrencyTotal[];
  total_owing?: CurrencyTotal[];
}

/** A group of /split-expenses/groups. */
export interface SplitGroup {
  id: number;
  name: string;
  description?: string | null;
  type: string;
  default_currency: string;
  default_split_method?: SplitMethod | null;
  default_split_config?: string | DefaultSplitEntry[] | null;
  member_count?: number;
}

/** An entry of a group's default split. */
export interface DefaultSplitEntry {
  user_id: number;
  percentage?: string | number;
  shares?: number;
}

/** A household member (/family/members) or a member of a group (/groups/:id/members). */
export interface SplitMember {
  id?: number;
  user_id?: number;
  display_name: string;
  role?: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** A person who could join a group (/groups/:id/member-candidates). */
export interface MemberCandidate {
  source: 'user' | 'contact' | string;
  user_id?: number | null;
  contact_id?: number | null;
  display_name: string;
  in_group?: boolean;
  group_role?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** The share of one person in an expense. */
export interface ExpenseSplit {
  user_id: number;
  display_name?: string;
  amount: string;
  amount_minor?: number | string;
  currency?: string;
}

/** A document attached to an expense. */
interface ExpenseAttachment extends LinkedAttachment {
  id: number;
}

/** An expense of a group (/groups/:id/expenses). */
export interface SplitExpense {
  id: number;
  group_id?: number;
  title: string;
  description?: string | null;
  amount: string;
  currency: string;
  expense_date: string;
  created_at: string;
  payer_id?: number;
  payer_name?: string | null;
  split_method?: SplitMethod;
  splits?: ExpenseSplit[];
  budget_category?: string | null;
  budget_subcategory?: string | null;
  attachments?: ExpenseAttachment[];
  converted_amount?: string | null;
  converted_currency?: string | null;
  exchange_snapshot?: unknown;
  deleted_at?: string | null;
}

/** An expense dialog fills from a stored expense or from a hand-over of the budget. */
export type ExpenseDraft = Omit<Partial<SplitExpense>, 'amount' | 'expense_date'> & { amount?: string | number; expense_date?: string | null };

/** What the budget hands over to a new expense (#1057). */
export interface SplitPrefill {
  title?: string;
  amount?: string | number;
  currency?: string;
  date?: string | null;
  participantIds?: (number | string)[];
  category?: string | null;
  subcategory?: string | null;
}

/** The stored input of one person in a series. */
interface RecurringSplit {
  user_id: number;
  amount?: string | null;
  percentage?: string | number | null;
  shares?: number | null;
}

/** A recurring expense of a group (/groups/:id/recurring). */
export interface SplitRecurring {
  id: number;
  title: string;
  description?: string | null;
  amount: string;
  currency: string;
  frequency: string;
  next_run_date: string;
  resume_date?: string | null;
  paused_at?: string | null;
  failed_at?: string | null;
  missed_count?: number;
  blocked_reason?: string | null;
  can_edit?: boolean;
  payer_id: number;
  payer_name?: string | null;
  split_method?: SplitMethod;
  splits?: RecurringSplit[];
  participants?: number[];
  budget_category?: string | null;
}

/** The form of a series as the route reads it (readRecurringForm). */
export interface RecurringForm {
  title: string;
  amount: string;
  currency: string;
  payer_id: number;
  frequency: string;
  next_run_date: string;
  split_method: string;
  budget_category: string | null;
  description: string;
  participants: number[];
  splits: SplitPayloadEntry[];
}

/** One entry of the split payload of an expense or a series. */
export interface SplitPayloadEntry {
  user_id: number;
  percentage?: string;
  amount?: string;
  shares?: number;
}

/** A simplified debt between two members. */
export interface SplitDebt {
  from_user_id: number;
  to_user_id: number;
  from_name?: string;
  to_name?: string;
  amount: string;
  currency: string;
}

/** A balance row: one member in one currency. */
export interface BalanceRow {
  user_id: number;
  net: string;
  net_minor?: number;
  currency: string;
}

/** What each person paid and owes. */
interface MemberTotal {
  display_name?: string | null;
  paid: string;
  share: string;
  currency: string;
}

/** The sum per budget category. */
interface CategoryTotal {
  budget_category: string | null;
  total: string;
  currency: string;
}

/** /groups/:id/balances. */
interface SplitBalances {
  balances: BalanceRow[];
  simplified_debts: SplitDebt[];
  member_totals?: MemberTotal[];
  budget_category_totals?: CategoryTotal[];
}

/** Linked Budget income summary attached to a settlement in the activity feed (#2593). */
interface SettlementBudgetIncome {
  id: number;
  title: string;
  amount: number;
  currency: string;
  date: string;
  account_id: number | null;
  owner_id: number | null;
  category: string;
  edited: boolean;
  can_remove: boolean;
}

/** A payment in the activity. */
export interface Settlement {
  id: number;
  payer_id?: number;
  payee_id?: number;
  payer_name?: string | null;
  payee_name?: string | null;
  amount: string;
  currency: string;
  reversed_at?: string | null;
  can_reverse?: boolean;
  can_add_income?: boolean;
  budget_income?: SettlementBudgetIncome | null;
  budget_income_recorded?: boolean;
}

/** An entry of the group activity (/groups/:id/activity). */
export interface ActivityItem {
  id: number;
  type: string;
  created_at: string;
  actor_name?: string | null;
  entity_type?: string | null;
  entity_id?: number | string | null;
  metadata?: { title?: string; amount?: string | null; currency?: string | null } | null;
  settlement?: Settlement | null;
  expense?: { deleted_at?: string | null } | null;
}

/** The cursor of the next page of the activity. */
export interface ActivityCursor {
  before_at: string;
  before_id: number;
}

/** The cursor of the next page of the expenses. */
export interface ExpenseCursor {
  before_date: string;
  before_at: string;
  before_id: number;
}

/** A page of a list answer with its cursor. */
export interface PagedAnswer<T, C> {
  data?: T[];
  pagination?: { has_more?: boolean; next_cursor?: C | null };
}

/** An expense category of the budget (/budget/meta). */
interface BudgetCategory {
  key: string;
  name?: string;
}

/** The user the router hands to render(). */
interface SplitUser {
  id: number;
  access_scope?: string | null;
  [key: string]: unknown;
}

/** The data state of the page (`state`). */
export interface SplitPageState {
  meta: SplitMeta | null;
  dashboard: SplitDashboard | null;
  groups: SplitGroup[];
  members: SplitMember[];
  groupMembers: SplitMember[];
  memberCandidates: MemberCandidate[];
  activeGroupId: number | null;
  expenses: SplitExpense[];
  expensesCursor: ExpenseCursor | null;
  expensesKey: string | null;
  expensesLoadingMore: boolean;
  recurring: SplitRecurring[];
  balances: SplitBalances;
  activity: ActivityItem[];
  activityCursor: ActivityCursor | null;
  activityGroupId: number | null;
  activityLoadingMore: boolean;
  query: string;
  category: string;
  budgetCategories: BudgetCategory[];
  /** Subcategories of the budget, per category key (#2592). */
  budgetSubcategories: Record<string, Array<{ key: string, name: string }>>;
  groupStatus: GroupStatus;
  user: SplitUser | null;
}

/** The module state that more than one part reads or writes (`splitState`). */
export interface SplitModuleState {
  _container: HTMLElement | null;
  _embedded: boolean;
  _pendingPrefill: SplitPrefill | null;
  _statusTablist: ReturnType<typeof wireTablist> | null;
  _onAddableChange: (() => void) | null;
  _onBudgetEntriesChange: (() => void) | null;
  _groupPickerOpen: boolean;
  _groupSearch: ReturnType<typeof wirePageSearch> | null;
  _activityGeneration: number;
  _recurringToggleBusy: boolean;
}

/** Options of render(): budget.js draws the page embedded. */
export interface SplitRenderOptions {
  user?: SplitUser | null;
  embedded?: boolean;
  onAddableChange?: (() => void) | null;
  onBudgetEntriesChange?: (() => void) | null;
}
