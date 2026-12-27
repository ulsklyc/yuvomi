/**
 * The question before a subscription renews automatically from a date in the past (#1233).
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { askOverModal } from '/components/modal.js';
import { missedDatesChoice, type MissedAnswer } from '/components/missed-dates-choice.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { nextPaymentNotBefore } from '/shared/interval-date.ts';
import { isCompleted } from '../dates.ts';
import type { Subscription } from '../types.ts';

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
 * book: up to yesterday (today is booked either way), within the end condition.
 *
 * Asked when it is switched on or gets another date. Not for one that already
 * renews automatically: its missed days are the server's to catch up, and after
 * a pause it continues from today, because nothing was paid meanwhile. A
 * completed one is asked: its contract may have gone on. So is one that is
 * booked again (#3788).
 *
 * undefined: no question; null: cancelled.
 */
export async function missedPaymentsChoice(form: FormPayments, existing: Subscription | null): Promise<MissedAnswer | undefined> {
  // Nothing is booked, so there is nothing to ask (#3788).
  if (!form.auto_renew || !form.enabled || !form.book_expense) return undefined;
  const date = form.next_payment_date;
  if (existing?.auto_renew && existing.book_expense !== false && !isCompleted(existing) && existing.next_payment_date === date) return undefined;
  const next = nextPaymentNotBefore(date, form.billing_cycle, form.cycle_interval, todayKey(), form.end_date);
  const left = form.occurrence_count == null ? Infinity : form.occurrence_count - Number(existing?.occurrences_done || 0);
  const count = Math.min(next.skipped, left);
  if (!(count > 0)) return undefined;
  // The sentences of the recurring split expenses: the same decision, the same words.
  return askOverModal(() => missedDatesChoice({
    title: t('splitExpenses.recurring.pastQuestion'),
    detail: t('splitExpenses.recurring.pastDetail', { count, date: dateText(date) }),
    // Past the end date there is no next payment; the server would refuse it.
    skipLabel: form.end_date && next.date > form.end_date ? null : t('splitExpenses.recurring.pastSkip', { date: dateText(next.date) }),
    bookLabel: t('splitExpenses.recurring.missedBook', { date: dateText(date) }),
  }));
}
