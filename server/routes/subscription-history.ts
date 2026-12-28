/**
 * Module: the earlier payments of a subscription (#1056)
 * Purpose: preview and book the payments that were due before the subscription
 *          was entered. The server computes the due dates and the amounts; a
 *          request only says per date whether it is paid, still open or left out.
 * Depends on: routes/subscription-helpers.ts (the row, the write rule, the account and
 *          currency of a booking), routes/subscriptions.js (the rate of a booking),
 *          services/subscription-history.ts.
 */

// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import {
  actorId, bookingAccountId, bookingCurrency, budgetMode, decorate, loadSubscription, mayEditSub, subscriptionGone, syncReminder,
  type Request as ActingRequest,
} from './subscription-helpers.ts';
import { fetchBookingRates } from './subscriptions.js';
import { convertAmount, occurrencesRemaining, parseDateKey } from '../services/subscriptions.js';
import { subscriptionBudgetTitle } from '../services/subscription-budget-projection.js';
import {
  EARLIEST_HISTORY_DATE, historyRows, pastDueDates, writeHistory, type HistoryRow, type HistorySubscription,
} from '../services/subscription-history.ts';
import { forgetRenewal } from '../services/subscription-renew-undo.js';
import { todayKey } from '../utils/timezone.js';

const router = express.Router();

/** What the two routes read of the request; the body has passed validateRequest(). */
type Request = ActingRequest & {
  params: { id: string };
  body: {
    from: string; to: string; amount: number;
    currency: string; booking_currency?: string; account_id?: number | null;
    rows?: { date: string; status: 'paid' | 'pending' | 'skip'; shown: 'new' | 'similar' | 'counted'; counted: boolean }[];
  };
};
type Response = { status: (code: number) => Response; json: (body: unknown) => unknown };
type Rates = { currency: string; budgetCurrency: string; rates: Record<string, number> };
/** The row of loadSubscription(): the history columns and what else the answers read. */
type Row = HistorySubscription & { account_id: number | null; account_archived: number | null; book_expense: number };
type Context = { row: Row; currency: string; amount: number | null; list: HistoryRow[] };

const changed = (res: Response) => res.status(409).json({ error: 'The subscription or its payments changed since the preview.', code: 409, reason: 'subscriptions_history_changed' });

/**
 * Everything both routes need, read in one synchronous step: the row, the price
 * in the currency of its booking and the dates of the range. Answers the request
 * itself and returns null when there is nothing to work with. Without the rate
 * it needs, `amount` is null and nothing but the currency is read.
 */
function historyContext(req: Request, res: Response, rates: Rates | null): Context | null {
  const row = loadSubscription(Number(req.params.id)) as Row | undefined;
  if (!row) { subscriptionGone(res); return null; }
  if (!mayEditSub(req, row)) {
    res.status(403).json({ error: 'You cannot modify this subscription.', code: 403 });
    return null;
  }
  // Earlier payments are budget entries; a subscription that is not booked has none (#3788).
  if (!row.book_expense) {
    res.status(409).json({ error: 'This subscription is not booked as an expense.', code: 409, reason: 'subscriptions_history_not_booked' });
    return null;
  }
  // The price was typed in this currency; read in another one it would be another price.
  if (req.body.currency !== row.currency) { changed(res); return null; }
  const { from, to } = req.body;
  const price = Number(req.body.amount);
  try { parseDateKey(from); parseDateKey(to); } catch { res.status(400).json({ error: 'Date is invalid.', code: 400 }); return null; }
  if (from > to || from < EARLIEST_HISTORY_DATE) {
    res.status(400).json({ error: `The range must start on or after ${EARLIEST_HISTORY_DATE} and not after its end.`, code: 400, reason: 'subscriptions_history_range' });
    return null;
  }
  if (to >= todayKey(db.get())) {
    res.status(400).json({ error: 'Only payments before today can be added.', code: 400, reason: 'subscriptions_history_not_past' });
    return null;
  }
  const dates = pastDueDates(row, from, to);
  if (!dates) { res.status(400).json({ error: 'The range holds too many payments.', code: 400, reason: 'subscriptions_history_too_long' }); return null; }
  const currency: string = bookingCurrency(row);
  let amount: number | null = price;
  if (currency !== row.currency) {
    // Strictly: without a rate nothing is written, also in the budget currency.
    const fits = rates?.currency === row.currency && rates.budgetCurrency === currency;
    amount = fits ? convertAmount(price, row.currency, currency, rates.rates) : null;
    if (amount === null) return { row, currency, amount: null, list: [] };
  }
  const list = historyRows(db.get(), row, dates, { viewer: actorId(req), mode: budgetMode() });
  return { row, currency, amount: Math.abs(amount), list };
}

/** The context with the rate it needs; the row is read again after the await. */
async function contextWithRate(req: Request, res: Response): Promise<(Context & { amount: number }) | null> {
  let rates: Rates | null = null;
  for (let attempt = 0; ; attempt += 1) {
    const context = historyContext(req, res, rates);
    if (!context || context.amount !== null) return context as (Context & { amount: number }) | null;
    if (attempt > 0) {
      res.status(409).json({ error: 'There is no exchange rate to the currency of the account.', code: 409, reason: 'subscriptions_no_exchange_rate' });
      return null;
    }
    rates = await fetchBookingRates(context.row.currency, context.currency) as Rates;
  }
}

router.post('/:id/history/preview', validateRequest(), async (req: Request, res: Response) => {
  const context = await contextWithRate(req, res);
  if (!context) return;
  const { row, currency, amount, list } = context;
  res.json({
    data: {
      rows: list,
      amount,
      currency: row.currency,
      booking_currency: currency,
      account_id: bookingAccountId(row),
      account_archived: row.account_id != null && Boolean(row.account_archived),
      remaining: occurrencesRemaining(row),
      completed: Boolean(row.completed_at),
      next_payment_date: row.next_payment_date,
    },
  });
});

router.post('/:id/history', validateRequest(), async (req: Request, res: Response) => {
  const context = await contextWithRate(req, res);
  if (!context) return;
  // Bis hierher nach dem letzten await nichts: pruefen und schreiben in einem Schritt.
  const { row, currency, amount, list } = context;
  if (req.body.booking_currency !== currency || req.body.account_id !== bookingAccountId(row)) return changed(res);
  const choices = new Map((req.body.rows ?? []).map((choice) => [choice.date, choice]));
  const dates = new Set(list.map((item) => item.date));
  if (choices.size !== (req.body.rows ?? []).length || [...choices.keys()].some((date) => !dates.has(date))
    || list.some((item) => item.status !== 'existing' && !choices.has(item.date))) return changed(res);
  // A row to be booked is no longer what the preview showed (#4079): an entry of the same
  // name came, or its payment was counted or booked meanwhile. It was chosen without knowing that.
  if (list.some((item) => {
    const choice = choices.get(item.date);
    return item.status !== 'existing' && choice && choice.status !== 'skip'
      && (choice.shown !== item.status || choice.counted !== Boolean(item.counted));
  })) return changed(res);
  const payments = list
    .filter((item) => item.status !== 'existing' && choices.get(item.date)?.status !== 'skip')
    .map((item) => ({ date: item.date, pending: choices.get(item.date)?.status === 'pending', counted: item.counted }));
  const remaining = occurrencesRemaining(row);
  if (remaining !== null && payments.filter((payment) => !payment.counted).length > remaining) {
    return res.status(400).json({ error: 'More payments than the subscription has left.', code: 400, reason: 'subscriptions_history_too_many' });
  }
  withTx(db.get(), () => {
    const completes = writeHistory(db.get(), row, payments, {
      title: subscriptionBudgetTitle(row, currency), amount, accountId: bookingAccountId(row),
    });
    // One that was counted before has its entry now: an undo would take the count and leave the entry (#3788).
    if (payments.some((payment) => payment.counted)) forgetRenewal(row.id);
    if (completes) syncReminder({ ...row, enabled: 0 });
  });
  res.json({ data: { created: payments.length, subscription: decorate(loadSubscription(row.id)) } });
});

export default router;
