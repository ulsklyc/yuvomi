/**
 * Module: payments that were due before a subscription was entered (#1056)
 * Purpose: a subscription has no start date; the range the person chooses
 *          supplies it. The due dates are counted backwards from the next
 *          payment on the rhythm of the subscription, so two ranges (one per
 *          price) meet on the same days.
 * Depends on: services/subscriptions.js (rhythm), services/subscription-entries.ts.
 *          No import of server/db.js: the connection is handed in.
 */

import { addBillingCycle } from './subscriptions.js';
import { addCycle } from '../utils/interval-date.js';
import { budgetDetailsVisibleWhere } from '../authorize/index.ts';
import { insertSubscriptionEntry, recordSubscriptionPayment, type EntrySubscription } from './subscription-entries.ts';
import type { Database } from '../authorize/index.ts';

/** The columns of budget_subscriptions the history reads. */
export type HistorySubscription = EntrySubscription & {
  id: number;
  name: string;
  currency: string;
  billing_cycle: string;
  cycle_interval: number;
  next_payment_date: string;
  budget_entry_id?: number | null;
  end_type?: string | null;
  occurrence_count?: number | null;
  occurrences_done?: number | null;
  completed_at?: string | null;
};
/** The flag `counted`: its payment was counted without an entry (#3788); booked now, it is not counted again. */
export type HistoryRow = { date: string; status: 'new' | 'existing' | 'similar' | 'counted'; counted?: true };

/** More than a year of daily payments; a longer history is added in parts. */
const MAX_HISTORY_ROWS = 400;
export const EARLIEST_HISTORY_DATE = '1900-01-01';

/** Days in one step of a cycle; a step is never longer than this, so a jump never goes too far. */
const STEP_DAYS: Record<string, number> = { daily: 1, weekly: 7, monthly: 31, yearly: 366 };

/** The days of the rhythm before the next payment, oldest first; null when there are more than `limit`. */
function dueDates(
  subscription: Pick<HistorySubscription, 'next_payment_date' | 'billing_cycle' | 'cycle_interval'>, from: string, to: string, limit: number,
): string[] | null {
  const { next_payment_date: next, billing_cycle: cycle } = subscription;
  const interval = Number(subscription.cycle_interval);
  // Refuses an unknown cycle or interval, as a renewal does.
  addBillingCycle(next, cycle, interval);
  const dates: string[] = [];
  // The steps after `to` are jumped over, so a next payment typed far ahead is no long loop.
  const first = Math.max(1, Math.floor((Date.parse(next) - Date.parse(to)) / (STEP_DAYS[cycle] * interval * 86_400_000)));
  for (let step = first; ; step += 1) {
    const date = addCycle(next, cycle, -interval * step);
    if (date < from) break;
    if (date > to) continue;
    dates.push(date);
    if (dates.length > limit) return null;
  }
  return dates.reverse();
}

/**
 * The due dates from `from` to `to` (both included) that lie before the next
 * payment, oldest first. Each is counted from the next payment itself, not from
 * its neighbour: a 31st stays the 31st after a February.
 * Null when there are more than MAX_HISTORY_ROWS.
 */
export const pastDueDates = (
  subscription: Pick<HistorySubscription, 'next_payment_date' | 'billing_cycle' | 'cycle_interval'>, from: string, to: string,
): string[] | null => dueDates(subscription, from, to, MAX_HISTORY_ROWS);

/**
 * The due dates that a payment recorded on another day stands for: somebody
 * moved the next payment, or renewals went from the 31st over February to the
 * 28th. Counted back from the next payment, the days no longer meet the recorded
 * ones, and each of them would be offered as a payment that is missing. A payment
 * counted while nothing was booked (#3788) stands for its day as well (`counted`).
 */
function shiftedPayments(database: Database, subscription: HistorySubscription, from: string, to: string): { paid: Set<string>; counted: Set<string> } {
  const { next_payment_date: next, billing_cycle: cycle } = subscription;
  const interval = Number(subscription.cycle_interval);
  // One cycle more on both sides: a payment there can be the one of the first or last row.
  // The grid goes one further, or a payment at its edge would miss its own due date (#4079).
  const around = (cycles: number) => [addCycle(from, cycle, -interval * cycles), addCycle(to, cycle, interval * cycles)] as const;
  const recorded = database.prepare(`
    SELECT due_date, MIN(counted) AS counted FROM (
      SELECT subscription_id, due_date, 0 AS counted FROM subscription_payments
      UNION SELECT subscription_id, due_date, 1 FROM subscription_unbooked_payments
    ) WHERE subscription_id = ? AND due_date BETWEEN ? AND ? GROUP BY due_date ORDER BY due_date
  `).all(subscription.id, ...around(1)) as { due_date: string; counted: number }[];
  const grid = [...dueDates(subscription, ...around(2), MAX_HISTORY_ROWS * 2) ?? [], next];
  const shifted = { paid: new Set<string>(), counted: new Set<string>() };
  const distance = (date: string, day: string) => Math.abs(Date.parse(date) - Date.parse(day));
  let at = 0;
  // Both lists are in order, so the nearest day only ever moves forward.
  for (const { due_date: day, counted } of recorded) {
    while (at + 1 < grid.length && distance(grid[at + 1], day) < distance(grid[at], day)) at += 1;
    if (grid[at] !== day) (counted ? shifted.counted : shifted.paid).add(grid[at]);
  }
  return shifted;
}

/**
 * What each due date is: `existing` has its booking already and is never booked
 * again; `similar` has an unlinked subscriptions entry of the same name on that
 * day (a payment from before bookings were recorded, or of a deleted
 * subscription) or is the nearest one to a payment recorded on another day
 * (shiftedPayments), left out unless the person says otherwise; so is
 * `counted`, one that was counted while nothing was booked (#3788) and has no
 * such entry. `new` otherwise.
 */
export function historyRows(
  database: Database, subscription: HistorySubscription, dates: string[], { viewer, mode }: { viewer: number; mode: string },
): HistoryRow[] {
  const booked = new Set((database.prepare(`
    SELECT due_date AS date FROM subscription_payments WHERE subscription_id = ?
    UNION
    SELECT date FROM budget_entries WHERE id = ?
  `).all(subscription.id, subscription.budget_entry_id ?? null) as { date: string }[]).map((row) => row.date));
  const unbooked = new Set((database.prepare('SELECT due_date FROM subscription_unbooked_payments WHERE subscription_id = ?')
    .all(subscription.id) as { due_date: string }[]).map((row) => row.due_date));
  // Only what the viewer can read in the budget: the answer must not tell what a
  // masked entry is for.
  const readable = mode === 'personal' ? ` AND ${budgetDetailsVisibleWhere('b', '?', { mode })}` : '';
  const similar = database.prepare(`
    SELECT 1 FROM budget_entries b
    WHERE b.date = ? AND b.category = 'subscriptions' AND b.title IN (?, ?) AND b.owner_id = ?
      AND NOT EXISTS (SELECT 1 FROM subscription_payments p WHERE p.budget_entry_id = b.id)
      AND NOT EXISTS (SELECT 1 FROM budget_subscriptions s WHERE s.budget_entry_id = b.id)${readable}
  `);
  const shifted = dates.length ? shiftedPayments(database, subscription, dates[0], dates[dates.length - 1]) : null;
  const names = [subscription.name, `${subscription.name} (${subscription.currency})`];
  const owner = subscription.owner_id ?? subscription.created_by;
  return dates.map((date) => {
    if (booked.has(date)) return { date, status: 'existing' };
    const found = shifted?.paid.has(date) || similar.get(date, ...names, owner, ...(readable ? [viewer] : []));
    if (unbooked.has(date) || shifted?.counted.has(date)) return { date, status: found ? 'similar' : 'counted', counted: true };
    return { date, status: found ? 'similar' : 'new' };
  });
}

/**
 * Writes the chosen payments and counts them: every created row is one payment
 * of the contract, also a pending one, or "ends after 12" would charge it again.
 * A subscription that reaches its number of payments is completed; its expected
 * entry goes, and its next payment date stays. Call inside a transaction.
 * Returns whether this completed the subscription.
 */
export function writeHistory(
  database: Database, subscription: HistorySubscription, payments: { date: string; pending: boolean; counted?: true }[],
  booking: { title: string; amount: number; accountId: number | null },
): boolean {
  if (!payments.length) return false;
  for (const { date, pending, counted } of payments) {
    const entryId = insertSubscriptionEntry(database, subscription, { ...booking, date, pending });
    recordSubscriptionPayment(database, subscription.id, date, entryId);
    // A counted day can be booked on the day the month-end clamp moved it to.
    // The old marker stays on the day it was counted. The entry goes with its
    // payment row, so the day it was booked on needs its own marker (#4111).
    if (counted) {
      database.prepare('INSERT OR IGNORE INTO subscription_unbooked_payments (subscription_id, due_date) VALUES (?, ?)').run(subscription.id, date);
    }
  }
  const done = Number(subscription.occurrences_done || 0) + payments.filter((payment) => !payment.counted).length;
  database.prepare('UPDATE budget_subscriptions SET occurrences_done = ? WHERE id = ?').run(done, subscription.id);
  const completes = subscription.end_type === 'after_count' && !subscription.completed_at
    && done >= Number(subscription.occurrence_count);
  if (completes) {
    database.prepare(`
      UPDATE budget_subscriptions
      SET enabled = 0, completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), budget_entry_id = NULL
      WHERE id = ?
    `).run(subscription.id);
    if (subscription.budget_entry_id) {
      database.prepare('DELETE FROM budget_entries WHERE id = ?').run(subscription.budget_entry_id);
    }
  }
  return completes;
}
