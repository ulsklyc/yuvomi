/**
 * Cycles, due dates and the status of a subscription: when it renews, ends or is done.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { getLocale, t } from '/i18n.js';
import { todayKey } from '/shared/date.ts';
import { dateText, daysFromTodayText } from '/utils/date-format.ts';
import { COUNTDOWN_EXACT_DAYS } from '/utils/countdown.ts';
import { UNIT_SENTENCE_KEYS } from '/utils/interval-sentence.ts';
import type { BillingCycle, Subscription } from './types.ts';

export function addMonths(date: Date, count: number) {
  const next = new Date(date);
  const day = next.getDate();
  next.setMonth(next.getMonth() + count, 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

export function addCycleDate(date: Date, cycle: BillingCycle, interval: number) {
  const next = new Date(date);
  if (cycle === 'daily') next.setDate(next.getDate() + interval);
  else if (cycle === 'weekly') next.setDate(next.getDate() + (interval * 7));
  else if (cycle === 'yearly') next.setFullYear(next.getFullYear() + interval);
  else return addMonths(next, interval);
  return next;
}

// Letztes einzuplanendes Fälligkeitsdatum bei begrenztem Abo (#594), sonst null.
// Für 'after_count' wird das Startdatum um die verbleibenden Zyklen fortgeschrieben.
export function subscriptionEndBoundary(subscription: Subscription) {
  if (subscription.end_type === 'on_date' && subscription.end_date) {
    return new Date(`${subscription.end_date}T00:00:00`);
  }
  if (subscription.end_type === 'after_count') {
    const remaining = Number(subscription.occurrence_count) - Number(subscription.occurrences_done || 0);
    if (remaining <= 0) return new Date(0);
    let last = new Date(`${subscription.next_payment_date}T00:00:00`);
    for (let index = 1; index < remaining; index += 1) {
      last = addCycleDate(last, subscription.billing_cycle, subscription.cycle_interval || 1);
    }
    return last;
  }
  return null;
}

export function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(key: string) {
  const [year, month] = key.split('-').map(Number);
  return new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', month: 'short' }).format(new Date(year, month - 1, 1));
}

// Die Zeile sagt denselben Satz wie der Dialog (R24 S4): "Alle 2 Monate" aus
// dem Satz der Einheit, mit der Pluralform der Zahl - "Co 2 miesiące" neben
// "Co 5 miesięcy". Bis dahin setzte sie ein festes Pluralwort ein
// (`subscriptions.cyclePlural`), das im Polnischen, Tschechischen, Russischen
// und Ukrainischen bei 2-4 falsch war. Bei 1 bleibt das Adverb ("Monatlich").
export function cycleLabel(subscription: Subscription) {
  const key = `subscriptions.cycle.${subscription.billing_cycle}`;
  const sentence = UNIT_SENTENCE_KEYS[subscription.billing_cycle as keyof typeof UNIT_SENTENCE_KEYS];
  return subscription.cycle_interval === 1 || !sentence
    ? t(key)
    : t(sentence, { count: subscription.cycle_interval });
}

export function daysUntil(date: string) {
  // The checker types a Date as an object: both dates carry a type-only cast on their declaration.
  const today = new Date(`${todayKey()}T00:00:00`) as Date & number;
  const due = new Date(`${date}T00:00:00`) as Date & number;
  return Math.round((due - today) / 86400000);
}

export function dueLabel(subscription: Subscription) {
  const days = daysUntil(subscription.next_payment_date);
  if (days < 0) return t('subscriptions.overdueDays', { count: Math.abs(days) });
  if (days === 0) return t('subscriptions.dueToday');
  if (days === 1) return t('subscriptions.dueTomorrow');
  // UEBER EINEN MONAT DIE GROBE STUFE (R23 D11, Rest aus S7): "Faellig in
  // 140 Tagen" verlangte Kopfrechnen fuer eine Jahreszahlung. Wie jeder
  // Abstand in der App (utils/date-format.ts): bis 30 Tage genau, dann
  // Wochen, Monate, Jahre - das Datum davor nennt den Tag.
  if (days > COUNTDOWN_EXACT_DAYS) return daysFromTodayText(days);
  return t('subscriptions.dueInDays', { count: days });
}

/** Abgeschlossen (#594)? Karte, Leseansicht und Dialog fragen dasselbe (#2009). */
export function isCompleted(subscription: Subscription | null | undefined) {
  return subscription?.status === 'completed';
}

export function statusMeta(subscription: Subscription) {
  const status = subscription.status || (subscription.enabled ? 'active' : 'paused');
  if (status === 'completed') return { cardClass: 'subscription-card--completed', badgeClass: 'subscription-status--completed', label: t('subscriptions.completed') };
  if (status === 'active') return { cardClass: '', badgeClass: 'subscription-status--active', label: t('subscriptions.active') };
  return { cardClass: 'subscription-card--disabled', badgeClass: '', label: t('subscriptions.disabled') };
}

// Ende-Zeile in der Card (#594): abgeschlossen, Enddatum oder Restzahlungen.
export function endInfoLabel(subscription: Subscription) {
  if (subscription.status === 'completed') {
    // completed_at ist ein ZEITPUNKT: dateText rechnet ihn in die Haushaltszone
    // (R23) - der abgeschnittene UTC-String nannte abends den Folgetag.
    return { icon: 'circle-check', text: subscription.completed_at ? t('subscriptions.completedOn', { date: dateText(subscription.completed_at) }) : t('subscriptions.completed') };
  }
  if (subscription.end_type === 'on_date' && subscription.end_date) {
    return { icon: 'calendar-x', text: t('subscriptions.endsOn', { date: dateText(subscription.end_date) }) };
  }
  if (subscription.end_type === 'after_count') {
    return { icon: 'list-ordered', text: t('subscriptions.endsAfter', { count: Number(subscription.occurrences_remaining ?? 0) }) };
  }
  return null;
}

// Die Zeile fuehrt ZWEI Aktionen, und welche, sagt der Rang (§2, Session 16):
// der Zeilenanfang die primaere positive - eine Zahlung buchen -, das Zeilenende
// das Destruktive. Bearbeiten liegt auf dem TAP, nicht auf einer Wischrichtung
// und nicht mehr auf einem eigenen Knopf; der Zustandsschalter ist ganz
// entfallen, weil dasselbe Feld im Bearbeiten-Formular steht. Vier Icon-Knoepfe
// je Zeile waren die lauteste Stelle des Bildschirms, uebrig sind zwei.
//
// BEWUSST kein aria-label am Zeilenkoerper: `role=button` ist per ARIA "children
// presentational", das Label haette also den ganzen Inhalt ersetzt - Name,
// Status, Faelligkeit, Zyklus, Zahlungsart und Betrag zusammen zu "Bearbeiten,
// Schaltfläche". Genau derselbe Beschluss steht in `pantry.js` (Critique P1,
// WCAG 1.3.1/4.1.2) und `contacts.js`. Aus demselben Grund tragen Name und
// Beschreibung `<span>` statt `<h3>`/`<p>`: Content-Model eines `<button>` ist
// Phrasing Content. Was der Knopf TUT, kommt als sr-only Zusatz ans Ende.
/** Der Standard der Erinnerung (Dialog und Route: 3 Tage vorher). */
export const DEFAULT_REMINDER_DAYS = 3;

/** Weicht die Erinnerung dieses Abos vom Standard ab (aus oder andere Frist)? */
export function reminderDiffers(subscription: Subscription) {
  return subscription.reminder_enabled === false || Number(subscription.reminder_days ?? DEFAULT_REMINDER_DAYS) !== DEFAULT_REMINDER_DAYS;
}
