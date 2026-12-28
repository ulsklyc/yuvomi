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
export type HistoryRow = { date: string; status: 'new' | 'existing' | 'similar' };

/** More than a year of daily payments; a longer history is added in parts. */
const MAX_HISTORY_ROWS = 400;
export const EARLIEST_HISTORY_DATE = '1900-01-01';

/**
 * The due dates from `from` to `to` (both included) that lie before the next
 * payment, oldest first. Each is counted from the next payment itself, not from
 * its neighbour: a 31st stays the 31st after a February.
 * Null when there are more than MAX_HISTORY_ROWS.
 */
export function pastDueDates(
  subscription: Pick<HistorySubscription, 'next_payment_date' | 'billing_cycle' | 'cycle_interval'>, from: string, to: string,
): string[] | null {
  const { next_payment_date: next, billing_cycle: cycle } = subscription;
  const interval = Number(subscription.cycle_interval);
  // Refuses an unknown cycle or interval, as a renewal does.
  addBillingCycle(next, cycle, interval);
  const dates: string[] = [];
  // Days and weeks are steps of one length: those after `to` are jumped over, so
  // a next payment typed far ahead is no long loop.
  const days = cycle === 'daily' ? 1 : cycle === 'weekly' ? 7 : 0;
  const first = days ? Math.max(1, Math.floor((Date.parse(next) - Date.parse(to)) / (days * interval * 86_400_000))) : 1;
  for (let step = first; ; step += 1) {
    const date = addCycle(next, cycle, -interval * step);
    if (date < from) break;
    if (date > to) continue;
    dates.push(date);
    if (dates.length > MAX_HISTORY_ROWS) return null;
  }
  return dates.reverse();
}

/**
 * The due dates that a payment recorded on another day stands for: somebody
 * moved the next payment, or renewals went from the 31st over February to the
 * 28th. Counted back from the next payment, the days no longer meet the recorded
 * ones, and each of them would be offered as a payment that is missing.
 */
function shiftedPayments(database: Database, subscription: HistorySubscription, from: string, to: string): Set<string> {
  const { next_payment_date: next, billing_cycle: cycle } = subscription;
  const interval = Number(subscription.cycle_interval);
  const recorded = database.prepare('SELECT due_date FROM subscription_payments WHERE subscription_id = ? AND due_date BETWEEN ? AND ?')
    .all(subscription.id, addCycle(from, cycle, -interval), addCycle(to, cycle, interval)) as { due_date: string }[];
  const shifted = new Set<string>();
  for (const { due_date: day } of recorded) {
    const around = [...pastDueDates(subscription, addCycle(day, cycle, -interval), addCycle(day, cycle, interval)) ?? [], next];
    const distance = (date: string) => Math.abs(Date.parse(date) - Date.parse(day));
    const nearest = around.reduce((best, date) => (distance(date) < distance(best) ? date : best));
    if (nearest !== day) shifted.add(nearest);
  }
  return shifted;
}

/**
 * What each due date is: `existing` has its booking already and is never booked
 * again; `similar` has an unlinked subscriptions entry of the same name on that
 * day (a payment from before bookings were recorded, or of a deleted
 * subscription) or is the nearest one to a payment recorded on another day
 * (shiftedPayments), left out unless the person says otherwise; `new` otherwise.
 */
export function historyRows(
  database: Database, subscription: HistorySubscription, dates: string[], { viewer, mode }: { viewer: number; mode: string },
): HistoryRow[] {
  const booked = new Set((database.prepare(`
    SELECT due_date AS date FROM subscription_payments WHERE subscription_id = ?
    UNION
    SELECT date FROM budget_entries WHERE id = ?
  `).all(subscription.id, subscription.budget_entry_id ?? null) as { date: string }[]).map((row) => row.date));
  // Only what the viewer can read in the budget: the answer must not tell what a
  // masked entry is for.
  const readable = mode === 'personal' ? ` AND ${budgetDetailsVisibleWhere('b', '?', { mode })}` : '';
  const similar = database.prepare(`
    SELECT 1 FROM budget_entries b
    WHERE b.date = ? AND b.category = 'subscriptions' AND b.title IN (?, ?) AND b.owner_id = ?
      AND NOT EXISTS (SELECT 1 FROM subscription_payments p WHERE p.budget_entry_id = b.id)
      AND NOT EXISTS (SELECT 1 FROM budget_subscriptions s WHERE s.budget_entry_id = b.id)${readable}
  `);
  const shifted = dates.length ? shiftedPayments(database, subscription, dates[0], dates[dates.length - 1]) : new Set<string>();
  const names = [subscription.name, `${subscription.name} (${subscription.currency})`];
  const owner = subscription.owner_id ?? subscription.created_by;
  return dates.map((date) => {
    if (booked.has(date)) return { date, status: 'existing' };
    const found = shifted.has(date) || similar.get(date, ...names, owner, ...(readable ? [viewer] : []));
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
  database: Database, subscription: HistorySubscription, payments: { date: string; pending: boolean }[],
  booking: { title: string; amount: number; accountId: number | null },
): boolean {
  if (!payments.length) return false;
  for (const { date, pending } of payments) {
    const entryId = insertSubscriptionEntry(database, subscription, { ...booking, date, pending });
    recordSubscriptionPayment(database, subscription.id, date, entryId);
  }
  const done = Number(subscription.occurrences_done || 0) + payments.length;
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
