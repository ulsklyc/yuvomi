/**
 * The question before a subscription renews automatically from a date in the past (#1233).
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { askOverModal } from '/components/modal/index.ts';
import { missedDatesChoice, type MissedAnswer } from '/components/missed-dates-choice.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { missedPaymentsToBook, nextPaymentNotBefore } from '/shared/interval-date.ts';
import { isCompleted } from '../dates.ts';
import type { ModalContext, Subscription } from '../types.ts';

/** What the form says about the payments; `next_payment_date` is a valid day. */
type FormPayments = {
  auto_renew: boolean;
  enabled: boolean;
  book_expense: boolean;
  next_payment_date: string;
  billing_cycle: string;
  cycle_interval: number;
  end_date: string | null;
  occurrence_count: number | null;
};

/**
 * Payments from before today may already be in the budget, entered by hand, so
 * the server books them only when somebody says so. The number is what it would
 * book: up to yesterday (today is booked either way), within the end condition,
 * without the days already paid.
 *
 * Asked when it is switched on or gets another date. Not for one that already
 * renews automatically: its missed days are the server's to catch up, and after
 * a pause it continues from today, because nothing was paid meanwhile. One that
 * was created paused never ran and is asked, as is a completed one: its contract
 * may have gone on. So is one that is booked again; without booking there is
 * nothing to ask (#3788).
 *
 * undefined: no question; null: cancelled, or `dialog` is no longer the open one.
 */
export async function missedPaymentsChoice(form: FormPayments, existing: Subscription | null, dialog: ModalContext): Promise<MissedAnswer | undefined> {
  if (!form.auto_renew || !form.enabled || !form.book_expense) return undefined;
  const date = form.next_payment_date;
  if (existing?.auto_renew && existing.book_expense !== false && !existing.never_started && !isCompleted(existing) && existing.next_payment_date === date) return undefined;
  const today = todayKey();
  const next = nextPaymentNotBefore(date, form.billing_cycle, form.cycle_interval, today, form.end_date);
  if (!next.skipped) return undefined;
  // What is paid by now, not when the page was loaded: somebody else or the run may have booked since.
  let stored = existing;
  if (existing) {
    const list = await api.get('/budget/subscriptions');
    stored = (list.data.subscriptions as Subscription[]).find((row) => row.id === existing.id) ?? existing;
    // A question never goes over a dialog that was opened meanwhile.
    if (!dialog.isOpen()) return null;
  }
  const count = missedPaymentsToBook(date, form.billing_cycle, form.cycle_interval, today, {
    lastDay: form.end_date,
    left: form.occurrence_count == null ? null : form.occurrence_count - Number(stored?.occurrences_done || 0),
    paid: stored?.paid_days,
    counted: stored?.counted_days,
  });
  // Past the end date there is no next payment to start from; the server would refuse it.
  const over = Boolean(form.end_date && next.date > form.end_date);
  // All of it paid: nothing to ask. Keeping the date lets the run move over it to the end.
  if (!count) return over ? 'book' : undefined;
  // The sentences of the recurring split expenses: the same decision, the same words.
  return askOverModal(() => missedDatesChoice({
    title: t('splitExpenses.recurring.pastQuestion'),
    detail: t('splitExpenses.recurring.pastDetail', { count, date: dateText(date) }),
    skipLabel: over ? null : t('splitExpenses.recurring.pastSkip', { date: dateText(next.date) }),
    bookLabel: t('splitExpenses.recurring.missedBook', { date: dateText(date) }),
  }));
}
