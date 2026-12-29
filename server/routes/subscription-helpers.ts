/**
 * Module: what the subscription routes share
 * Purpose: read a subscription row, who may change it, where and in which
 *          currency it books, its reminder and the form of an answer. Used by
 *          routes/subscriptions.js and routes/subscription-history.ts.
 * Depends on: db.js, authorize, services/subscriptions.js, budget/helpers.js.
 */

import * as db from '../db.js';
import { canEditEntry, resolveBudgetMode } from '../authorize/index.ts';
import { occurrencesRemaining, reminderDate } from '../services/subscriptions.js';
import { subscriptionBudgetCurrency } from '../services/subscription-budget-projection.js';
import { budgetAccountCurrency } from './budget/helpers.js';

/** A row of loadSubscription(); its columns are those of the table and grow with it. */
type Row = any;
type Response = { status: (code: number) => { json: (body: unknown) => unknown } };
export type Request = { authUserId?: number; session: { userId: number } };

// #1909: die Faelle, die ein Nutzer erreicht, nennen sich mit `reason`; den
// Satz dazu besitzt die App. `error` bleibt der englische Text fuer die API.
export function subscriptionGone(res: Response) {
  return res.status(404).json({ error: 'Subscription not found.', code: 404, reason: 'subscriptions_subscription_not_found' });
}

export function actorId(req: Request): number {
  return req.authUserId || req.session.userId;
}

// Persönlich/geteilt (#476/#505): Abonnements folgen dem Haushalts-Budget-Modus.
export function budgetMode() {
  return resolveBudgetMode(db.get());
}

/** Schreib-Berechtigung im personal-Modus (kein Admin-Bypass); shared-Modus offen. */
export function mayEditSub(req: Request, row: Row): boolean {
  if (budgetMode() !== 'personal') return true;
  return canEditEntry(row, { id: actorId(req) });
}

export function syncReminder(subscription: Row): void {
  const database = db.get();
  database.prepare(`
    DELETE FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?
  `).run(subscription.id);
  if (!subscription.enabled || !subscription.reminder_enabled) return;
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('subscription', ?, ?, ?)
  `).run(
    subscription.id,
    reminderDate(subscription.next_payment_date, subscription.reminder_days),
    subscription.created_by,
  );
}

/**
 * DAS KONTO AM ABO (#1277), mitgelesen: Name und ob es archiviert ist. Eine
 * Huelle (archived = 2, budget/helpers.js) zaehlt als archiviert - eine
 * Vorgabe zeigt nie auf sie, denn das Loeschen eines Kontos leert jede.
 */
export const ACCOUNT_COLUMNS = 'a.name AS account_name, a.archived AS account_archived';

/**
 * Das Konto, auf das die Buchung des Abos geht: die Vorgabe, solange ihr Konto
 * aktiv ist. Ist es archiviert, bucht das Abo OHNE Konto (Entscheidung zu
 * #1277) und sagt es am Abo (`account_archived`) - auf ein archiviertes Konto
 * soll nichts Neues mehr laufen, und eine Absage braeche jede Zahlung ab.
 */
export function bookingAccountId(row: Row): number | null {
  return row.account_id != null && !row.account_archived ? row.account_id : null;
}

export function loadSubscription(id: number): Row {
  return db.get().prepare(`
    SELECT s.*, c.name AS category_name, c.color AS category_color,
           c.label_key AS category_label_key, c.budget_subcategory_key,
           p.name AS payment_method_name, p.label_key AS payment_method_label_key,
           u.display_name AS creator_name, ${ACCOUNT_COLUMNS}
    FROM budget_subscriptions s
    LEFT JOIN subscription_categories c ON c.id = s.category_id
    LEFT JOIN subscription_payment_methods p ON p.id = s.payment_method_id
    LEFT JOIN users u ON u.id = s.created_by
    LEFT JOIN budget_accounts a ON a.id = s.account_id
    WHERE s.id = ?
  `).get(id);
}

function subscriptionStatus(row: Row) {
  if (row.completed_at) return 'completed';
  return row.enabled ? 'active' : 'paused';
}

// Response-Form: enabled als Boolean + abgeleiteter Status + verbleibende Zahlungen.
export function decorate(row: Row) {
  return {
    ...row,
    enabled: Boolean(row.enabled),
    book_expense: Boolean(row.book_expense),
    reminder_enabled: Boolean(row.reminder_enabled),
    auto_renew: Boolean(row.auto_renew),
    account_archived: row.account_id != null && Boolean(row.account_archived),
    status: subscriptionStatus(row),
    occurrences_remaining: occurrencesRemaining(row),
  };
}

export function budgetCurrency(): string {
  return subscriptionBudgetCurrency(db.get());
}

/**
 * Die Waehrung der Buchung (#2302): die ihres Kontos, ohne Konto die
 * Budget-Waehrung. Eine Buchung auf einem Konto in Fremdwaehrung steht in
 * dessen Waehrung wie jede andere dort; das Abo rechnet mit demselben
 * Kurs-Cache in sie um wie bisher in die Budget-Waehrung.
 */
export function bookingCurrency(row: Row): string {
  const accountId = bookingAccountId(row);
  return accountId != null ? budgetAccountCurrency(accountId) : budgetCurrency();
}
