/**
 * Module: budget - the budget block of GET /dashboard as one overview slice
 *         (phase 2, section D, contract E10)
 * Purpose: everything the overview answer carries from the budget module's own
 *          tables: the month's income, expenses, balance and entry count, the
 *          largest expense categories and the monthly savings goal.
 *
 * THE CONTRACT. budgetOverviewSlice(db, actor, ctx, options, guard) is synchronous
 * and reads no clock: the month comes in `options.month` (the month of the
 * household day the route reads once for every block). Personal or shared comes
 * from authorize (resolveBudgetMode), read inside the guard as before, so a
 * failing mode read still empties only this block; in personal mode the reader's
 * own id is the owner bind.
 *
 * THE SPLIT BALANCE IS A SECOND SLICE OF THIS FILE (splitBalanceOverviewSlice
 * below): the shared expenses belong to the budget module (server/scopes.js
 * gates `split-expenses` as the second prefix of `budget`, table-owners.ts gives
 * expense_groups, expense_group_members and expense_ledger_entries to `budget`),
 * so one module, one file. Its own slice and not a key of budgetOverviewSlice,
 * because it fails alone under its own name with its own failure value.
 *
 * ONE FAILURE, AS BEFORE: the three reads used to share one try/catch in the
 * route; `guard` (the route's runSlice()) carries that under the old name `budget`
 * and with the old failure value (budgetBlockFailed(month): the empty form WITHOUT
 * `savingsGoal`, exactly what the old catch wrote). The savings goal keeps its own
 * inner guard: a missing budget_plans table means no goal, not a failed block.
 * Without a guard a failure throws.
 *
 * MONEY IS WORD FOR WORD: the SQL (SUM(CASE ...), ABS(SUM(...)), the month bounds
 * `-01`/`-31`, the pending and transfer exclusions), the rounding of the goal and
 * every Math.abs are the route's. The golden master (test:overview-golden) holds
 * the answers.
 *
 * Dependencies: server/authorize/index.ts (budget mode), services/split-expenses.js
 * (open balances). Erasable TS syntax only.
 */

import type { Database, RowReader } from '../authorize/index.ts';
import { budgetDetailsVisibleWhere, resolveBudgetMode } from '../authorize/index.ts';
import type { SearchActor, SearchRow, TableSearchQuery } from './search-text.ts';
import { SEARCH_LIMIT, firstMatches, narrowByWords, pick } from './search-text.ts';
import type { OverviewContext, SliceGuard } from './tasks-slices.ts';
import * as splitExpenses from './split-expenses.js';
import { budgetPeriod } from '../../public/shared/budget-period.ts';
import { budgetMonthStart } from './budget-month-start.js';
import { householdAmounts } from './budget-household-amount.ts';
import type { HouseholdConversion } from './budget-household-amount.ts';

// The JS reader infers its option types from its defaults; this is the shape the
// overview calls it with. Same function, same call.
const openBalancesForUser = splitExpenses.openBalancesForUser as unknown as (
  db: Database, userId: number | null, options: Readonly<{ householdCurrency: string }>,
) => SplitBalance;

/** Query options of the overview that act on the budget block. */
export type BudgetOverviewOptions = Readonly<{
  /** YYYY-MM, the month of the household day (ctx.today). */
  month: string;
}>;

type BudgetTopExpense = { category: unknown; categoryName: string | null; amount: number };

type BudgetTile = {
  month: string;
  income: number;
  expenses: number;
  balance: number;
  entryCount: number;
  topExpenseCategory: unknown;
  topExpenseCategoryName: string | null;
  topExpenseAmount: number;
  topExpenses: BudgetTopExpense[];
  savingsGoal?: number | null;
  /** Only when an account in another currency is in the month (#3785). */
  conversion?: HouseholdConversion;
};

export type BudgetOverview = { budget: BudgetTile };

/**
 * The empty form: a denied or switched-off budget module (DENIED_PAYLOAD in the
 * route). The month stays: it is no budget figure but the period the tile is
 * labelled with. The key order is the route's old emptyBudget().
 */
export function emptyBudgetOverview(month: string): BudgetOverview {
  return {
    budget: {
      month,
      income: 0,
      expenses: 0,
      balance: 0,
      entryCount: 0,
      topExpenseCategory: null,
      topExpenseCategoryName: null,
      topExpenseAmount: 0,
      topExpenses: [],
      savingsGoal: null,
    },
  };
}

/**
 * What the block answers when one of its reads fails. Kept as the route wrote it:
 * unlike the empty form it has NO `savingsGoal` key.
 */
export function budgetBlockFailed(month: string): BudgetOverview {
  return {
    budget: {
      month,
      income: 0,
      expenses: 0,
      balance: 0,
      entryCount: 0,
      topExpenseCategory: null,
      topExpenseCategoryName: null,
      topExpenseAmount: 0,
      topExpenses: [],
    },
  };
}

const passThrough: SliceGuard = (_name, read) => read();

type TotalsRow = { income: number | null; expenses: number | null; balance: number | null; entry_count: number | null };
type TopExpenseRow = { category: unknown; category_name: string | null; amount: number | null };

/**
 * The budget block of the overview.
 *
 * @param db      the connection of the request
 * @param actor   the row reader of the request (its `userId` is the owner in personal mode)
 * @param _ctx    today, zone and now of the request (the month comes in options)
 * @param options the month of the household day
 * @param guard   the route's runSlice(); without it a failing read throws
 */
export function budgetOverviewSlice(
  db: Database,
  actor: RowReader,
  _ctx: OverviewContext,
  options: BudgetOverviewOptions,
  guard: SliceGuard = passThrough,
): BudgetOverview {
  const userId = actor.userId;
  const currentMonth = options.month;
  return guard('budget', (): BudgetOverview => {
    const startDay = budgetMonthStart(db);
    const { from, to, end } = budgetPeriod(currentMonth, startDay);
    // Personal or shared (#476/#505): in personal mode the dashboard widget shows
    // the own budget (owner_id = me), otherwise the whole household budget.
    const ownerClause = resolveBudgetMode(db) === 'personal' ? ' AND owner_id = ?' : '';
    const ownerParams = ownerClause ? [userId] : [];

    // Over all accounts, in the household currency (#3785).
    const household = householdAmounts(db);
    const amount = household.expr();
    const totals = db.prepare(`
      SELECT
        SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END) AS income,
        SUM(CASE WHEN ${amount} < 0 THEN ${amount} ELSE 0 END) AS expenses,
        SUM(${amount}) AS balance,
        COUNT(*) AS entry_count
      FROM budget_entries
      -- Erwartete, noch unbestaetigte Buchungen zaehlen nicht mit (#637), wie in
      -- Uebersicht, Statistik, Plan und Kontostand.
      WHERE date BETWEEN ? AND ?${ownerClause} AND is_pending = 0 AND +transfer_entry_id IS NULL
    `).get(from, to, ...ownerParams) as TotalsRow | undefined;

    // The largest expense categories, not only the largest one: the tall budget
    // tile (1x2) fills its height with content instead of an empty band above the
    // footer (critique 2026-09-23). It shows three; FIVE, because a stretched tile
    // shows more (U14, height becomes content) - the same grouping, two rows more.
    // The first stays as `topExpenseCategory`/`topExpenseAmount` as well - the flat
    // tile and older clients read exactly these two fields.
    //
    // `category_name` (#3420): a category of one's own always has a row in
    // `budget_categories` under its current name, including after a rename -
    // unlike the key, the name is read fresh on every answer, not cached
    // anywhere. A built-in category (`housing`, `food`, ...) has a row there
    // too (the baseline seed's own, untranslated name), but the client ignores
    // it: budgetCategoryLabel() in public/pages/dashboard/format.ts translates
    // a built-in from its key first and only falls back to this name - and then
    // the key itself - for a category this household made. Deleting a category
    // leaves the key in past entries with no row to join, so the name is NULL.
    const topExpenses = db.prepare(`
      SELECT be.category, bc.name AS category_name, SUM(${household.expr('be')}) AS amount
      FROM budget_entries be
      LEFT JOIN budget_categories bc ON bc.key = be.category
      WHERE be.amount < 0 AND be.date BETWEEN ? AND ?${ownerClause} AND be.is_pending = 0 AND +be.transfer_entry_id IS NULL
      GROUP BY be.category, bc.name
      -- Two categories with the same sum: the name decides, not the scan order.
      ORDER BY ABS(SUM(${household.expr('be')})) DESC, be.category ASC
      LIMIT 5
    `).all(from, to, ...ownerParams) as TopExpenseRow[];
    const topExpense = topExpenses[0];

    const conversion = household.conversion(
      `date BETWEEN ? AND ?${ownerClause} AND is_pending = 0 AND transfer_entry_id IS NULL`, [from, to, ...ownerParams]);
    const figure = (value: number | null | undefined) => (conversion ? Math.round((value || 0) * 100) / 100 : value || 0);

    // Monthly savings goal (budget plan #468): its own guard, so older or minimal
    // databases without a budget_plans table do not fail the budget aggregation.
    let savingsGoal: number | null = null;
    try {
      const goalRow = db.prepare("SELECT amount FROM budget_plans WHERE category = '__savings__'").get() as { amount: number } | undefined;
      if (goalRow) savingsGoal = Math.round(goalRow.amount * 100) / 100;
    } catch { /* table missing (legacy/test) -> no savings goal */ }

    return {
      budget: {
        month: currentMonth,
        // Only off the calendar month: the tile shows the days it sums (#2063).
        ...(startDay === 1 ? {} : { period: { from, to: end } }),
        income: figure(totals?.income),
        expenses: Math.abs(figure(totals?.expenses)),
        balance: figure(totals?.balance),
        entryCount: totals?.entry_count || 0,
        topExpenseCategory: topExpense?.category || null,
        topExpenseCategoryName: topExpense?.category_name || null,
        topExpenseAmount: Math.abs(figure(topExpense?.amount)),
        topExpenses: topExpenses.map((row) => ({ category: row.category, categoryName: row.category_name || null, amount: Math.abs(figure(row.amount)) })),
        savingsGoal,
        ...(conversion ? { conversion } : {}),
      },
    };
  }, budgetBlockFailed(currentMonth));
}

/** The options of the request that act on the split balance. */
export type SplitBalanceOverviewOptions = Readonly<{
  /** The viewer (`req.authUserId || req.session.userId`): their open balances. */
  userId: number | null;
}>;

/** The viewer's net per currency (minor units and the decimal string). */
type SplitNet = { currency: string; netMinor: number; amount: string };

/** One open debt the viewer takes part in, as the settlement view of its group shows it. */
type SplitPosition = {
  direction: 'owe' | 'owed';
  userId: number;
  name: string;
  groupId: number;
  groupName: string;
  currency: string;
  amountMinor: number;
  amount: string;
};

type SplitBalance = { net: SplitNet[]; positions: SplitPosition[] };

export type SplitBalanceOverview = { splitBalance: SplitBalance };

/**
 * The empty form of the split balance: a denied or switched-off budget module
 * (DENIED_PAYLOAD in the route, after emptyBudgetOverview(month)) and the
 * failure value of the block.
 */
export function emptySplitBalanceOverview(): SplitBalanceOverview {
  return { splitBalance: { net: [], positions: [] } };
}

/**
 * Shared expenses: what the viewer has open (the "settlement open" figure). No
 * query of its own - the balances come from the same function as the settlement
 * view of the module, so overview and module never show two figures for the same
 * debt (and a fix like #1445 heals both). A split guest never reaches /dashboard
 * (gate in server/index.js).
 *
 * The household currency is read INSIDE the guard, as the route did: its failure
 * empties only this block. The guard carries the old name `split balance` and the
 * old failure value (the empty form). Without a guard a failure throws.
 *
 * @param db      the connection of the request
 * @param _actor  the row reader of the request (balances are read for `options.userId`)
 * @param _ctx    today, zone and now of the request (the balance has no day)
 * @param options the viewer
 * @param guard   the route's runSlice(); without it a failing read throws
 */
export function splitBalanceOverviewSlice(
  db: Database,
  _actor: RowReader,
  _ctx: OverviewContext,
  options: SplitBalanceOverviewOptions,
  guard: SliceGuard = passThrough,
): SplitBalanceOverview {
  const { userId } = options;
  return guard('split balance', (): SplitBalanceOverview => {
    const householdCurrency = (db.prepare("SELECT value FROM sync_config WHERE key = 'currency'").get() as { value?: string } | undefined)?.value || 'EUR';
    return { splitBalance: openBalancesForUser(db, userId, { householdCurrency }) };
  }, emptySplitBalanceOverview());
}

/**
 * The budget hits of the global search (services/search.js runTableSearch, bucket
 * `budget`). No FTS index: the rows come in the SQL order and the first
 * SEARCH_LIMIT that match stay. The row rule comes from authorize
 * (budgetDetailsVisibleWhere, bound to `actor.userId` as `@userId` in personal
 * mode, as before). The SQL is the search's, word for word.
 */
export function budgetSearchSlice(db: Database, actor: SearchActor, query: TableSearchQuery): SearchRow[] {
  const { matches } = query;
  const userId = actor.userId;
  const limit = SEARCH_LIMIT;
  // Budget: gesucht wird im TITEL, also nur dort, wo der Betrachter den Titel
  // sieht - budgetDetailsVisibleWhere, nicht budgetVisibilityWhere. Eine
  // 'shared_amount'-Zeile eines anderen zeigt ihm Datum und Betrag, aber nicht
  // den Zweck (#659); fand die Suche sie ueber den Zweck, verriete schon der
  // Treffer, was die Stufe verschweigt. Neueste zuerst.
  const mode = resolveBudgetMode(db);
  const narrow = narrowByWords('b.title', query.words);
  return firstMatches(db.prepare(`
      SELECT b.id, b.title, b.amount, b.date
      FROM budget_entries b
      WHERE ${budgetDetailsVisibleWhere('b', '@userId', { mode })} AND ${narrow.sql}
      ORDER BY b.date DESC, b.id DESC
    `).iterate({ ...narrow.params, ...(mode === 'personal' ? { userId } : {}) }) as Iterable<SearchRow>, matches, (b) => [b.title], limit)
    .map((b) => pick(b, ['id', 'title', 'amount', 'date']));
}
