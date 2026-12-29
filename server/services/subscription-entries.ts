/**
 * Module: the budget entry of one payment of a subscription
 * Purpose: the one insert behind every booking: the expected entry, a renewal
 *          and a payment added afterwards (#1056) write the same columns, and
 *          a due date is recorded as booked in the same place (#1233), or as
 *          counted without an entry (#3788).
 * Depends on: nothing; the connection is handed in.
 */

import type { Database } from '../authorize/index.ts';

/** What an entry takes from its subscription row, `budget_subcategory_key` of the category joined. */
export type EntrySubscription = {
  budget_subcategory_key?: string | null;
  created_by: number;
  owner_id?: number | null;
  visibility?: string | null;
};

/** `amount` is positive; the entry is an expense. */
export function insertSubscriptionEntry(
  database: Database,
  subscription: EntrySubscription,
  { title, amount, date, accountId, pending = false }: { title: string; amount: number; date: string; accountId: number | null; pending?: boolean },
): number | bigint {
  const result = database.prepare(`
    INSERT INTO budget_entries
      (title, amount, category, subcategory, date, is_recurring, created_by, owner_id, visibility, account_id, is_pending)
    VALUES (?, ?, 'subscriptions', ?, ?, 0, ?, ?, ?, ?, ?)
  `).run(
    title, -amount, subscription.budget_subcategory_key || '', date, subscription.created_by,
    subscription.owner_id ?? subscription.created_by, subscription.visibility || 'shared', accountId, pending ? 1 : 0,
  ) as { changes: number | bigint; lastInsertRowid: number | bigint };
  return result.lastInsertRowid;
}

/** Remembers that `entryId` is the booking of this due date; it is never booked twice. */
export function recordSubscriptionPayment(database: Database, subscriptionId: number, dueDate: string, entryId: number | bigint): void {
  database.prepare('INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, ?, ?)')
    .run(subscriptionId, dueDate, entryId);
}

type DueSubscription = { id: number; next_payment_date: string };

/** Has this due date been booked already (#1233)? The entry it is linked to is only expected. */
export const isPaid = (database: Database, { id, next_payment_date: due }: DueSubscription): boolean =>
  Boolean(database.prepare('SELECT 1 FROM subscription_payments WHERE subscription_id = ? AND due_date = ?').get(id, due));

/**
 * Has this due date been counted already? A booked one has; one that was renewed
 * while nothing was booked (#3788) or it was paused has no entry and may still get one, but it is
 * no second payment.
 */
export const isCounted = (database: Database, subscription: DueSubscription): boolean => isPaid(database, subscription)
  || Boolean(database.prepare('SELECT 1 FROM subscription_unbooked_payments WHERE subscription_id = ? AND due_date = ?')
    .get(subscription.id, subscription.next_payment_date));

/** Remembers a due date that was counted without an entry (#3788). */
export function recordUnbookedPayment(database: Database, { id, next_payment_date: due }: DueSubscription): void {
  database.prepare('INSERT INTO subscription_unbooked_payments (subscription_id, due_date) VALUES (?, ?)').run(id, due);
}

/** Takes that back, for the undo of a renewal. */
export function forgetUnbookedPayment(database: Database, { id, next_payment_date: due }: DueSubscription): void {
  database.prepare('DELETE FROM subscription_unbooked_payments WHERE subscription_id = ? AND due_date = ?').run(id, due);
}

/**
 * The payment happened; only its entry is gone (#4135). Deleting a budget entry
 * is bookkeeping, not an undo, so a due date that was booked in the normal way
 * stays counted afterwards, the same as one counted without booking (#3788):
 * the row in `subscription_payments` goes with the deleted entry (cascade), so
 * its due date needs the independent marker before that happens.
 */
export function keepPaymentCountedOnEntryDeletion(database: Database, entryId: number | bigint): void {
  const payment = database.prepare('SELECT subscription_id, due_date FROM subscription_payments WHERE budget_entry_id = ?')
    .get(entryId) as { subscription_id: number; due_date: string } | undefined;
  if (payment) {
    database.prepare('INSERT OR IGNORE INTO subscription_unbooked_payments (subscription_id, due_date) VALUES (?, ?)')
      .run(payment.subscription_id, payment.due_date);
  }
}
