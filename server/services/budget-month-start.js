/**
 * Modul: Budget month start (#2063)
 * Zweck: the household's stored start day. What a month then covers is decided
 *        in public/shared/budget-period.ts, nowhere else.
 */
import { normalizeBudgetMonthStart } from '../../public/shared/budget-period.ts';

/** @param {any} database @returns {number} 1 to 28 */
export function budgetMonthStart(database) {
  return normalizeBudgetMonthStart(
    database.prepare("SELECT value FROM sync_config WHERE key = 'budget_month_start'").get()?.value,
  );
}
