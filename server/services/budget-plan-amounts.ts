/**
 * Module: budget plan amounts (#1001)
 * Purpose: which amount a month is planned with. `budget_plans` holds the steady
 *          amount, `budget_plan_months` an amount for one month only, and
 *          `budget_plan_history` what the steady amount was from which day on.
 *          Visibility plays no part: plans are household-wide.
 */
import { budgetMonthOf, budgetPeriod } from '../../public/shared/budget-period.ts';
import { withTx } from '../db/tx.ts';

type Database = any;
type AmountRow = { category: string; amount: number };

export type PlanAmount = {
  /** What the month is measured against. */
  planned: number;
  /** The steady amount as it is today, null without one. */
  steady: number | null;
  /** The month has an amount of its own. */
  own: boolean;
};

export type MonthPlan = {
  amounts: Map<string, PlanAmount>;
  /**
   * The amounts of a month other than the running one are its own and not
   * today's standing in for them. False for the running month and for months
   * from before the history began.
   */
  recorded: boolean;
};

const rounded = (value: number): number => Math.round(value * 100) / 100;
const byCategory = (rows: AmountRow[]) => new Map(rows.map((row) => [row.category, rounded(row.amount)]));

/** The day the history began (the upgrade that introduced it). */
function historySince(database: Database): string | null {
  return database.prepare("SELECT value FROM sync_config WHERE key = 'budget_plan_history_since'").get()?.value ?? null;
}

export function monthPlan(database: Database, month: string,
  { startDay, currentMonth }: { startDay: number; currentMonth: string }): MonthPlan {
  const steady = byCategory(database.prepare('SELECT category, amount FROM budget_plans').all());
  const own = byCategory(database.prepare('SELECT category, amount FROM budget_plan_months WHERE month = ?').all(month));

  const since = historySince(database);
  const past = month < currentMonth;
  const recordedPast = past && since !== null && month >= budgetMonthOf(since, startDay);
  // A past month takes the last amount set before it ended; NULL is "removed".
  const base = recordedPast
    ? byCategory(database.prepare(`
        SELECT category, amount FROM budget_plan_history AS h
        WHERE changed_on = (SELECT MAX(changed_on) FROM budget_plan_history
                            WHERE category = h.category AND changed_on <= ?)
          AND amount IS NOT NULL
      `).all(budgetPeriod(month, startDay).to))
    : steady;

  const amounts = new Map<string, PlanAmount>();
  for (const category of new Set([...base.keys(), ...own.keys()])) {
    amounts.set(category, {
      planned: own.get(category) ?? base.get(category)!,
      steady: steady.get(category) ?? null,
      own: own.has(category),
    });
  }
  return { amounts, recorded: recordedPast || month > currentMonth };
}

/** Sets (or with null removes) the steady amount from `today` on. */
export function setSteadyAmount(database: Database, category: string, amount: number | null,
  { today, userId = null }: { today: string; userId?: number | null }): void {
  withTx(database, () => {
    if (amount === null) {
      if (!database.prepare('DELETE FROM budget_plans WHERE category = ?').run(category).changes) return;
    } else {
      database.prepare(`
        INSERT INTO budget_plans (category, amount, created_by, updated_at)
        VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        ON CONFLICT(category) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at
      `).run(category, amount, userId);
    }
    // The upgrade wrote the server's date, which can be a day ahead of the household's.
    database.prepare('DELETE FROM budget_plan_history WHERE category = ? AND changed_on > ?').run(category, today);
    database.prepare(`
      INSERT INTO budget_plan_history (category, changed_on, amount) VALUES (?, ?, ?)
      ON CONFLICT(category, changed_on) DO UPDATE SET amount = excluded.amount
    `).run(category, today, amount);
  });
}

/** Sets (or with null removes) the amount of one month; the steady one stays. */
export function setMonthAmount(database: Database, category: string, month: string, amount: number | null): void {
  if (amount === null) {
    database.prepare('DELETE FROM budget_plan_months WHERE category = ? AND month = ?').run(category, month);
    return;
  }
  database.prepare(`
    INSERT INTO budget_plan_months (category, month, amount) VALUES (?, ?, ?)
    ON CONFLICT(category, month) DO UPDATE SET amount = excluded.amount
  `).run(category, month, amount);
}

/** A deleted category takes its plan with it: a new one may get the same key. */
export function forgetCategoryPlan(database: Database, category: string): void {
  for (const table of ['budget_plans', 'budget_plan_months', 'budget_plan_history']) {
    database.prepare(`DELETE FROM ${table} WHERE category = ?`).run(category);
  }
}
