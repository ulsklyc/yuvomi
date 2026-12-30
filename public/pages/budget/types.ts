/**
 * Types of the budget page: the rows the budget API answers with and the page state.
 * Rows follow the answers of server/routes/budget/ (operations in server/openapi/paths/budget.js);
 * the fields the page reads are named, the rest stays open.
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import type { renderBody } from './views/body.ts';
import type { openEntryReadView } from './dialogs/entry-read.ts';

/** A booking of the month or of the ledger search (GET /budget, /budget/search). */
export interface BudgetEntry {
  id: number | string;
  title: string;
  amount: number;
  category: string;
  subcategory?: string | null;
  date: string;
  account_id?: number | null;
  is_recurring?: number | boolean;
  is_pending?: number | boolean;
  confirmed_at?: string | null;
  /** The next due day at the time of the confirmation (#3489). */
  covers_until?: string | null;
  /** The due day of an occurrence whose date was moved (#3489). */
  due_date?: string | null;
  recurrence_parent_id?: number | null;
  recurrence_virtual?: number | boolean;
  recurrence_interval?: string | null;
  recurrence_interval_count?: number | null;
  recurrence_full_amount?: number | null;
  recurrence_confirm?: number | boolean;
  /** End of the series, on every entry of it (#1742). */
  series_end_date?: string | null;
  series_start_date?: string | null;
  transfer_entry_id?: number | null;
  loan_id?: number | null;
  loan_payment_id?: number | null;
  visibility?: string;
  details_hidden?: number | boolean;
  responsible_users?: Array<{ id: number; [key: string]: any }> | null;
  attachments?: any[];
  [key: string]: any;
}

/** An account with its balance (GET /budget/accounts). */
export interface BudgetAccount {
  id: number;
  name: string;
  type: string;
  color?: string | null;
  currency?: string | null;
  /** One unit in the household currency; null without a rate, absent in the household currency (#3785). */
  household_rate?: number | null;
  starting_balance?: number;
  current_balance?: number;
  credit_limit?: number | null;
  credit_bank?: string | null;
  archived?: number | boolean;
  entry_count?: number;
  [key: string]: any;
}

/** One installment of a loan. */
export interface LoanPayment {
  id: number;
  amount: number;
  paid_date?: string | null;
  installment_number?: number | null;
  budget_entry_id?: number | null;
  [key: string]: any;
}

/** A loan with its figures (GET /budget/loans). */
export interface BudgetLoan {
  id: number;
  title: string;
  direction?: string;
  borrower?: string | null;
  currency?: string | null;
  total_amount: number;
  installment_amount?: number;
  installment_count?: number | null;
  payments?: LoanPayment[];
  status?: string;
  [key: string]: any;
}

/** The answer of GET /budget/loans. */
export interface BudgetLoans {
  loans: BudgetLoan[];
  summary: { active_count: number; remaining_amount: number; remaining_installments: number; [key: string]: any };
  [key: string]: any;
}

/** The month figures (GET /budget/summary); open, the page reads them by name. */
export type BudgetSummary = Record<string, any>;

/** The categories of the household (GET /budget/meta). */
interface BudgetMeta {
  expenseCategories: string[];
  incomeCategories: string[];
  subcategories: Record<string, any>;
  [key: string]: any;
}

/** A household member for the responsible picker (#1057). */
export interface BudgetMember {
  id: number;
  display_name?: string;
  [key: string]: any;
}

/** The page state (state.ts `state`). */
export interface BudgetPageState {
  month: string;
  entries: BudgetEntry[];
  loadError: any;
  summary: BudgetSummary | null;
  prevSummary: BudgetSummary | null;
  loans: BudgetLoans;
  accounts: BudgetAccount[];
  netWorth: number | null;
  netWorthInfo: { approx: boolean; ratesAt: string | null; byCurrency: any[] };
  accountFilterId: number | null;
  accountFilterFrom: string | null;
  accountsShowArchived: boolean;
  groupAccountsByType: boolean;
  categoryFilter: string | null;
  subcategoryFilter: { category: string; key: string } | null;
  activeTab: string;
  loanFilterId: number | null;
  loanStatusFilter: string;
  loanSort: string | null;
  ledgerSort: string | null;
  currency: string;
  budgetMode: string;
  budgetMonthStart: number;
  members: BudgetMember[];
  responsibleFilterId: number | string | null;
  groupByResponsible: boolean;
  groupByDay: boolean;
  scope: string;
  expensesOnly: boolean;
  categoriesExpanded: boolean;
  plannedExpandedMonth: string | null;
  balanceExpanded: boolean;
  loanPaymentsExpanded: boolean;
  meta: BudgetMeta;
  metaError: any;
  range: string;
  reportAnchor: string;
  reportPeriod: string;
  reportRangeFrom: string | null;
  reportRangeTo: string | null;
  ledgerQuery: string;
  ledgerResults: BudgetEntry[] | null;
  ledgerTruncated: boolean;
  ledgerError: any;
  [key: string]: any;
}

/** The former module lets of budget.js (state.ts `budgetMod`). */
export interface BudgetModuleState {
  _ledgerSeq: number;
  _monthInFlight: string | null;
  _container: HTMLElement | null;
  _user: any;
  _tablist: any;
  _scopeTablist: any;
  _asideFit: ResizeObserver | null;
  _headFit: ResizeObserver | null;
}

/** The calls from a lower part up into a higher one (state.ts `budgetHooks`, set by index.ts). */
export interface BudgetHooks {
  renderBody: typeof renderBody | null;
  openEntryReadView: typeof openEntryReadView | null;
  syncPeriod: (() => void) | null;
}
