/**
 * The read view of one subscription.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view/index.ts';
import { subsHooks } from '../state.ts';
import { money, rowCategoryLabel, rowPaymentMethodLabel } from '../common.ts';
import { cycleLabel, dueLabel, endInfoLabel, isCompleted, statusMeta } from '../dates.ts';
import { renewSubscription } from '../actions.ts';
import type { Subscription } from '../types.ts';

/**
 * Die Zeilen der Leseansicht eines Abos (#1265 P7): was der Bearbeiten-Dialog
 * zeigt, als Text. Die Karte traegt schon Name, Status, Faelligkeit, Zyklus,
 * Zahlungsart, Erinnerung und Betrag; nur der Dialog kannte bisher Kategorie
 * (wo eine Beschreibung sie auf der Karte verdraengt), das Konto, unter dem
 * das Abo laeuft, und die Notizen. Die Markenfarbe traegt der Farbstreifen.
 * Leere Zeilen faellt `rowMarkup` selbst weg - die Antwort folgt dem Datensatz.
 */
export function subscriptionReadSections(subscription: Subscription) {
  const converted = subscription.monthly_base === null
    ? t('subscriptions.conversionUnavailable')
    : t('subscriptions.monthlyEquivalent', { amount: money(subscription.monthly_base) });
  const endInfo = endInfoLabel(subscription);
  return [
    { icon: 'banknote', label: t('subscriptions.detailAmountLabel'),
      value: `${money(subscription.amount, subscription.currency)} · ${converted}` },
    { icon: 'info', label: t('subscriptions.filterLabelStatus'), value: statusMeta(subscription).label },
    { icon: 'align-left', label: t('subscriptions.descriptionLabel'), value: subscription.description || '', multiline: true },
    { icon: 'repeat-2', label: t('subscriptions.billingCycleLabel'), value: cycleLabel(subscription) },
    { icon: 'calendar-clock', label: t('subscriptions.detailNextPaymentLabel'),
      // Abgeschlossen: keine naechste Zahlung (#2009, wie die Karte).
      value: subscription.next_payment_date && !isCompleted(subscription)
        ? `${dateText(subscription.next_payment_date, { weekday: true })} · ${dueLabel(subscription)}` : '' },
    { icon: 'refresh-cw', label: t('subscriptions.renewalDetails'),
      value: subscription.auto_renew && !isCompleted(subscription) ? t('subscriptions.autoRenewLabel') : '' },
    // Abgeschlossen: keine Erinnerung (#2011) - syncReminder hat sie entfernt.
    { icon: subscription.reminder_enabled === false ? 'bell-off' : 'bell', label: t('subscriptions.reminderDaysLabel'),
      value: isCompleted(subscription) ? '' : subscription.reminder_enabled === false ? t('subscriptions.noReminder') : t('subscriptions.reminderMeta', { count: subscription.reminder_days }) },
    { icon: endInfo?.icon || 'calendar-x', label: t('subscriptions.endLabel'), value: endInfo?.text || '' },
    { icon: 'tags', label: t('subscriptions.categoryLabel'), value: subscription.category_id ? rowCategoryLabel(subscription) : '' },
    { icon: 'wallet-cards', label: t('subscriptions.paymentMethodLabel'),
      value: subscription.payment_method_id ? rowPaymentMethodLabel(subscription) : '' },
    { icon: 'wallet', label: t('budget.accountLabel'),
      value: subscription.account_id == null || subscription.book_expense === false ? ''
        : (subscription.account_archived
          ? t('subscriptions.accountArchivedMeta', { name: subscription.account_name || '' })
          : subscription.account_name || '') },
    // Only when it is not booked (#3788): booked is the usual case.
    { icon: 'circle-off', label: t('subscriptions.bookExpenseLabel'),
      value: subscription.book_expense === false ? t('subscriptions.notBooked') : '' },
    { icon: 'at-sign', label: t('subscriptions.accountUsernameLabel'), value: subscription.account_username || '' },
    { icon: 'sticky-note', label: t('subscriptions.notesLabel'), value: subscription.notes || '', multiline: true },
  ];
}

/**
 * DAS ABO ALS LESEBLATT (R24, E1; Critique G4-Budget-P2-4). Bis R24 oeffnete
 * der Tipp auf die Zeile das Formular, den Namen fokussiert - am Telefon mit
 * der Tastatur ueber dem halben Blatt. Jetzt zuerst das Blatt mit Betrag,
 * Turnus, naechster Zahlung, Zahlart und Konto; Bearbeiten ist der EINE
 * Primaerknopf (withPrimaryEdit), "Verlaengert" steht sekundaer davor, solange
 * das Abo eine naechste Zahlung hat. Bei `budget: read` (P1-Muster) dasselbe
 * Blatt ohne Fuss.
 */
export function openSubscriptionReadView(subscription: Subscription, { editable = false }: { editable?: boolean } = {}) {
  const leave = (next: () => unknown) => async ({ close }: { close?: (options: { force: boolean }) => unknown } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    await next();
  };
  const actions = editable ? withPrimaryEdit([
    !isCompleted(subscription) && {
      id: 'subscription-read-renew',
      label: t('subscriptions.markRenewed'),
      icon: 'calendar-check',
      variant: 'secondary',
      onClick: leave(() => renewSubscription(subscription)),
    },
  ], {
    id: 'subscription-read-edit',
    label: t('common.edit'),
    onClick: leave(() => subsHooks.openSubscriptionModal(subscription)),
  }) : [];
  return openDetailView({
    title: subscription.name,
    key: `subscription:${subscription.id}`,
    accentColor: subscription.brand_color || subscription.category_color || 'var(--module-budget)',
    size: 'sm',
    sections: subscriptionReadSections(subscription),
    actions,
  });
}
