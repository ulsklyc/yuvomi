/**
 * Modul: Budget-Tracker - Betrag in den Nachkommastellen eines Kontos
 * Zweck: Rundet einen gesendeten Betrag so, wie die Waehrung seines Kontos rechnet (#4006).
 */

import { minorUnit } from '../../services/split-expenses.js';
import { budgetAccountCurrency } from './helpers.js';

/** Auf Cent, bei einer Waehrung mit drei Nachkommastellen (KWD) auf diese. */
export function roundForAccount(amount: number, accountId: number | null): number {
  const scale = 10 ** Math.max(2, minorUnit(budgetAccountCurrency(accountId)));
  return Math.round(amount * scale) / scale;
}
