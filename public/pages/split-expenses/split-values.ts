/**
 * The split values of a stored expense and the default split of a group.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { amountToInput, toStoredNumber } from '/utils/money.js';
import type { DefaultSplitEntry, ExpenseSplit, SplitExpense, SplitGroup } from './types.ts';

/**
 * Rekonstruiert die pro-Teilnehmer Split-Eingabewerte aus einer gespeicherten
 * Ausgabe, damit der Bearbeiten-Dialog denselben Aufteilungsmodus vorbelegt.
 * - exact: exakte Beträge (verlustfrei)
 * - percentage: Prozentanteile, Restbetrag auf letzten Teilnehmer (Summe = 100)
 * - shares: ganzzahlige Anteile über den ggT der Minor-Beträge
 * - equal: keine Werte nötig
 *
 * Die Werte landen in Eingabefeldern und stehen deshalb in der Schreibweise der
 * Region (amountToInput / toStoredNumber aus utils/money.js): gelesen werden sie
 * von toDecimalString, und ein Feld, das "12.50" vorbelegt und "0,00" als
 * Platzhalter zeigt, widerspricht sich selbst.
 */
export function deriveSplitValues(expense: SplitExpense) {
  const method = expense.split_method;
  const splits = expense.splits || [];
  const values: Record<string, string> = {};
  if (method === 'exact') {
    for (const split of splits) values[split.user_id] = amountToInput(split.amount, split.currency || expense.currency);
  } else if (method === 'percentage') {
    const totalMinor = splits.reduce((sum: number, split: ExpenseSplit) => sum + Math.abs(Number(split.amount_minor || 0)), 0) || 1;
    let acc = 0;
    splits.forEach((split, index) => {
      if (index === splits.length - 1) {
        values[split.user_id] = toStoredNumber(Number((100 - acc).toFixed(2)));
      } else {
        const pct = Number(((Math.abs(Number(split.amount_minor || 0)) / totalMinor) * 100).toFixed(2));
        acc += pct;
        values[split.user_id] = toStoredNumber(pct);
      }
    });
  } else if (method === 'shares') {
    const amounts = splits.map((split) => Math.abs(Number(split.amount_minor || 0)));
    const divisor = amounts.reduce((a, b) => splitGcd(a, b), 0) || 1;
    splits.forEach((split, index) => {
      values[split.user_id] = String(Math.max(1, Math.round(amounts[index] / divisor)));
    });
  }
  return values;
}

function splitGcd(a: number, b: number): number {
  return b === 0 ? a : splitGcd(b, a % b);
}

/**
 * Standard-Aufteilung einer Gruppe (#517). Die API liefert default_split_config
 * als JSON-String ([{ user_id, percentage }] bzw. [{ user_id, shares }]); dieser
 * Helfer parst tolerant in ein Array.
 */
function parseSplitConfig(raw: SplitGroup['default_split_config']): DefaultSplitEntry[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Übersetzt die gespeicherte Standard-Config einer Gruppe in die pro-Mitglied
 * Split-Eingabewerte, mit denen eine neue Ausgabe vorbelegt wird. Nur für
 * percentage/shares relevant; equal/exact brauchen keine Werte.
 */
export function defaultSplitValues(group: SplitGroup | null | undefined) {
  const method = group?.default_split_method;
  if (method !== 'percentage' && method !== 'shares') return {};
  const values: Record<string, string> = {};
  for (const entry of parseSplitConfig(group?.default_split_config)) {
    values[entry.user_id] = method === 'shares' ? String(entry.shares) : String(entry.percentage);
  }
  return values;
}
