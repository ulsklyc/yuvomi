/**
 * Module: expected subscription entries that wait for an exchange rate (#3867)
 * Purpose: a subscription on an account in another currency gets no entry while there is
 *          no rate, and the forecast starts from that entry. This writes it once the
 *          rate is there, without anyone saving the subscription again.
 * Dependencies: subscription-budget-projection.js, subscription-renew-undo.js,
 *               ../logger.js
 */

import { createLogger } from '../logger.js';
import { subscriptionBudgetCurrency } from './subscription-budget-projection.js';
import { noteWaitedEntry } from './subscription-renew-undo.js';

const log = createLogger('SubscriptionBookings');

/** A currency the source does not know is asked for twice a day, not every hour: its free plan counts requests. */
const RETRY_MS = 12 * 60 * 60 * 1000;

/** @typedef {{ id: number, currency: string, target: string }} Waiting */

/**
 * @param {{
 *   connection: () => import('../authorize/index.ts').Database,
 *   load: (id: number) => any,
 *   currencyOf: (row: any) => string,
 *   isPaid: (row: any) => boolean,
 *   book: (id: number, fetched: { currency: string, budgetCurrency: string, rates: Record<string, number> }) => unknown,
 * }} routes  how the subscription routes read a row and write its entry
 */
export function waitingBookings({ connection, load, currencyOf, isPaid, book }) {
  /** @type {Map<string, number>} */
  const lastRequest = new Map();

  /**
   * Whether an entry waits or was deleted by hand shows in the rate cache: its rows are
   * never removed, so an entry that was once written has its pair in it. A deleted entry
   * looks like a waiting one only when it was written without that pair: the account or
   * the budget has changed its currency since, or it dates from before the pair was needed.
   * @returns {Waiting[]}
   */
  const waiting = () => {
    const database = connection();
    const budgetCurrency = subscriptionBudgetCurrency(database);
    const known = database.prepare('SELECT 1 FROM subscription_exchange_rates WHERE base_currency = ? AND quote_currency = ?');
    return /** @type {{ id: number }[]} */ (database.prepare(`
      SELECT id FROM budget_subscriptions
      WHERE enabled = 1 AND book_expense = 1 AND completed_at IS NULL AND budget_entry_id IS NULL AND account_id IS NOT NULL ORDER BY id
    `).all()).map(({ id }) => {
      const row = load(id);
      return { id, currency: row.currency, target: currencyOf(row) };
    }).filter((row) => row.target !== row.currency && row.target !== budgetCurrency
      && !known.get(row.target, row.currency));
  };

  const write = (/** @type {Waiting[]} */ rows, /** @type {Record<string, number>} */ rates) => {
    for (const { id, currency, target } of rows) {
      const row = rates[currency] ? load(id) : null;
      // Something may have been saved, paid, paused or taken out of the budget while the rate was fetched.
      if (!row || row.budget_entry_id || isPaid(row) || !row.enabled || !row.book_expense || row.completed_at) continue;
      if (row.currency !== currency || currencyOf(row) !== target) continue;
      book(id, { currency, budgetCurrency: target, rates });
      noteWaitedEntry(id, load(id).budget_entry_id);
    }
  };

  return {
    /**
     * Fetches the rates to `base` and writes the entries that waited for one of them.
     * @template {{ rates: Record<string, number> }} T
     * @param {string} base
     * @param {() => Promise<T>} fetchRates
     */
    async afterRates(base, fetchRates) {
      const rows = waiting().filter((row) => row.target === base);
      const result = await fetchRates();
      write(rows, result.rates);
      return result;
    },

    /**
     * The part of the hourly run that asks for the rates nobody asks for by saving.
     * @param {Date} now
     * @param {(base: string, currencies: string[]) => Promise<{ rates: Record<string, number> }>} ratesFor
     */
    async requestRates(now, ratesFor) {
      /** @type {Map<string, Waiting[]>} */
      const byTarget = new Map();
      for (const row of waiting()) byTarget.set(row.target, [...(byTarget.get(row.target) ?? []), row]);
      for (const [target, rows] of byTarget) {
        const currencies = [...new Set(rows.map((row) => row.currency))].sort();
        const key = `${target}<-${currencies}`;
        if (now.getTime() - (lastRequest.get(key) ?? -Infinity) < RETRY_MS) continue;
        lastRequest.set(key, now.getTime());
        try {
          write(rows, (await ratesFor(target, currencies)).rates);
        } catch (err) {
          log.warn(`No exchange rates for ${key}:`, err);
        }
      }
    },
  };
}
