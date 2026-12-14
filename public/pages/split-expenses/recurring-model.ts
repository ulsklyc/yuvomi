/**
 * The readers of a recurring expense: frequency, state, rights and stored split.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { amountToInput, toStoredNumber } from '/utils/money.js';
import { isArchivedView, readOnly } from './common.ts';
import type { SplitRecurring } from './types.ts';

/** Der Rhythmus einer Serie in Worten - die Intervall-Namen des Budgets. */
export function frequencyLabel(frequency: string) {
  return t(`budget.interval${frequency.charAt(0).toUpperCase()}${frequency.slice(1)}`);
}

/** Darf an dieser Serie gehandelt werden: Modulrecht, kein Archiv, und die Regel des Servers. */
export function mayActOnRecurring(recurring: SplitRecurring | null | undefined) {
  return !readOnly() && !isArchivedView() && Boolean(recurring?.can_edit);
}

/**
 * Die gespeicherte Aufteilung einer Serie als Feldwerte. Anders als eine
 * Ausgabe (`deriveSplitValues` rechnet aus gebuchten Anteilen zurueck) bewahrt
 * eine Serie ihre EINGABE auf - Betrag, Prozent oder Anteile je Person -, also
 * wird nichts rekonstruiert, nur in die Schreibweise der Region gesetzt.
 */
export function recurringSplitValues(recurring: SplitRecurring) {
  const method = recurring.split_method;
  const values: Record<string, string> = {};
  for (const split of recurring.splits || []) {
    if (method === 'exact' && split.amount != null) values[split.user_id] = amountToInput(split.amount, recurring.currency);
    else if (method === 'percentage' && split.percentage != null) {
      const pct = Number(split.percentage);
      values[split.user_id] = Number.isFinite(pct) ? toStoredNumber(pct) : String(split.percentage);
    } else if (method === 'shares' && split.shares != null) values[split.user_id] = String(split.shares);
  }
  return values;
}

/** Zustand einer Serie in Worten: pausiert, und warum sie nicht bucht. Leer, wenn sie einfach laeuft. */
export function recurringStateText(recurring: SplitRecurring) {
  return [
    recurring.paused_at ? t('splitExpenses.recurring.paused') : '',
    recurring.blocked_reason ? t(`splitExpenses.recurring.reason.${recurring.blocked_reason}`) : '',
    recurringIsFailing(recurring) ? t('splitExpenses.recurring.failing') : '',
  ].filter(Boolean).join(' · ');
}

/**
 * Ob der Lauf diese Serie unerwartet nicht buchen kann (#1746): `failed_at`
 * vom Server, an einer Serie, die laeuft. Eine pausierte wird nicht neu
 * versucht, also sagt sie es auch nicht.
 */
export function recurringIsFailing(recurring: SplitRecurring) {
  return Boolean(recurring.failed_at) && !recurring.paused_at;
}

/** Das Zeichen zum Zustand: Pause, oder ein Warnzeichen fuer eine scheiternde, laufende Serie. */
export function recurringStateIcon(recurring: SplitRecurring) {
  return recurring.paused_at || !recurringIsFailing(recurring) ? 'circle-pause' : 'alert-triangle';
}
