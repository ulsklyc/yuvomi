/**
 * The budget month (#2063): THE ONE definition of which days `YYYY-MM` covers,
 * for server and client. No second one anywhere.
 *
 * A household picks the day its month starts on (1 to 28, default 1). A period
 * is named by its start day, so every name is unique: with a start day from 1 to
 * 15 it carries the month it starts in, from 16 to 28 the month it ends in.
 */

const DEFAULT_BUDGET_MONTH_START = 1;
export const MAX_BUDGET_MONTH_START = 28;
const LAST_DAY_NAMING_ITS_START = 15;

export type BudgetPeriod = {
  /** First day, YYYY-MM-DD. */
  from: string;
  /**
   * Inclusive upper bound for comparing date keys (`BETWEEN`). With start day 1
   * it is `YYYY-MM-31` whatever the month's length, as the queries always were.
   */
  to: string;
  /** Last day that exists, for showing the range and walking its days. */
  end: string;
};

const isStartDay = (value: number): boolean =>
  Number.isInteger(value) && value >= DEFAULT_BUDGET_MONTH_START && value <= MAX_BUDGET_MONTH_START;

/** A stored or received value as a start day; anything unusable is the default. */
export function normalizeBudgetMonthStart(value: unknown): number {
  const day = Number(value);
  return isStartDay(day) ? day : DEFAULT_BUDGET_MONTH_START;
}

function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split('-').map(Number);
  const index = year * 12 + (m - 1) + by;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

const dayKey = (month: string, day: number): string => `${month}-${String(day).padStart(2, '0')}`;

/** The days of the budget month named `month` (YYYY-MM). */
export function budgetPeriod(month: string, startDay: number = DEFAULT_BUDGET_MONTH_START): BudgetPeriod {
  if (startDay === DEFAULT_BUDGET_MONTH_START) {
    const [year, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
    return { from: dayKey(month, 1), to: `${month}-31`, end: dayKey(month, last) };
  }
  const first = startDay <= LAST_DAY_NAMING_ITS_START ? month : shiftMonth(month, -1);
  const end = dayKey(shiftMonth(first, 1), startDay - 1);
  return { from: dayKey(first, startDay), to: end, end };
}

/** The name (YYYY-MM) of the budget month a day (YYYY-MM-DD) falls in. */
export function budgetMonthOf(dateKey: string, startDay: number = DEFAULT_BUDGET_MONTH_START): string {
  const month = dateKey.slice(0, 7);
  if (startDay === DEFAULT_BUDGET_MONTH_START) return month;
  const started = Number(dateKey.slice(8, 10)) >= startDay;
  if (startDay <= LAST_DAY_NAMING_ITS_START) return started ? month : shiftMonth(month, -1);
  return started ? shiftMonth(month, 1) : month;
}

/** What an answer says about the days it covers: the last one is a day that exists. */
export function budgetPeriodDays(month: string, startDay: number = DEFAULT_BUDGET_MONTH_START): { from: string; to: string } {
  const { from, end } = budgetPeriod(month, startDay);
  return { from, to: end };
}

/** The start day behind an answered period; undefined when the answer names none. */
export function budgetStartDayOf(period: { from?: string } | null | undefined): number | undefined {
  const day = Number(String(period?.from ?? '').slice(8, 10));
  return isStartDay(day) ? day : undefined;
}

/** The calendar months (YYYY-MM) a budget month touches: one, or two. */
export function budgetPeriodCalendarMonths(month: string, startDay: number = DEFAULT_BUDGET_MONTH_START): string[] {
  const { from, end } = budgetPeriod(month, startDay);
  return [...new Set([from.slice(0, 7), end.slice(0, 7)])];
}
