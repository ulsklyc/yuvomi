/**
 * Module: the budget entry of one payment of a subscription
 * Purpose: the one insert behind every booking: the expected entry, a renewal
 *          and a payment added afterwards (#1056) write the same columns, and
 *          a due date is recorded as booked in the same place (#1233).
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
