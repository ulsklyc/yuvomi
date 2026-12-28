/**
 * Module: the note under a budget total that covers accounts in other currencies (#3785)
 * Purpose: the server totals in the household currency and says in `conversion` what it
 *          converted and what it left out for want of a rate. One sentence for the budget
 *          page, its statistics and plan tabs, and the dashboard tile.
 * Dependencies: /i18n.js, /utils/money.ts, /utils/date-format.ts
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { formatSignedAmount } from '/utils/money.ts';

/** `conversion` of GET /budget/summary, /stats, /plans and of the dashboard tile. */
export interface BudgetConversion {
  approx: boolean;
  rates_at: string | null;
  unconverted: { currency: string; income: number; expenses: number; transfers?: number }[];
}

/** The amounts no rate is known for, each in its currency: "-20.000 ¥ · +50 CHF". */
function missingAmounts(conversion: BudgetConversion): string {
  return conversion.unconverted.flatMap(({ currency, income, expenses, transfers = 0 }) => {
    const parts = [income, expenses].filter((n) => n !== 0);
    // Transfers alone: the total of the transfers card lacks them.
    if (!parts.length && transfers) parts.push(-transfers);
    return parts.map((n) => formatSignedAmount(n, { role: 'flow', currency }).text);
  }).join(' · ');
}

/**
 * The same for the period a trend compares with, headed by its name: an amount that is
 * missing there reads as a change that never was. Empty when the current period already
 * says the same about the rates.
 */
export function previousConversionText(previous: BudgetConversion | null | undefined, label: string, current: BudgetConversion | null | undefined): string {
  const text = conversionText(previous);
  if (!text || (!missingAmounts(previous!) && current?.approx)) return '';
  return `${label}: ${text}`;
}

/** The sentences, empty when every amount is in the household currency. */
export function conversionText(conversion: BudgetConversion | null | undefined): string {
  if (!conversion) return '';
  const missing = missingAmounts(conversion);
  return [
    conversion.approx && conversion.rates_at
      ? t('budget.netWorthApproxNote', { date: dateText(conversion.rates_at, { year: true }) }) : '',
    missing ? t('budget.missingRateNote', { amounts: missing }) : '',
  ].filter(Boolean).join('. ');
}
