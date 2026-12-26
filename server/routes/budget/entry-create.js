/**
 * Modul: Budget-Tracker – Teile von POST /budget
 * Zweck: der Titel einer Buchung ohne Titel (#2403) und `split` (#2592) - wann
 *        eine neue Buchung geteilt werden kann, was die Aufteilungs-Ausgabe von
 *        ihr uebernimmt, und wie die Absage aussieht. Titel, Betrag, Datum,
 *        Waehrung und Kategorien kommen aus der Buchung, nie aus `split`.
 */

import * as db from '../../db.js';
import { MembershipRefusal, Refusal, createExpense } from '../split-expenses/core.ts';
import { budgetAccountCurrency, localizedCategory, localizedSubcategory, refusal, refuse, requestLang } from './helpers.js';

/**
 * Blank title falls back to the localized subcategory or category name (#2403).
 * API callers without a title get the household-language label, matching what
 * the dialog sends when the field is left blank.
 * @param {unknown} lang  `?lang=`
 * @param {string} category
 * @param {string} subcategory
 * @returns {string}
 */
export function fallbackTitle(lang, category, subcategory) {
  const language = requestLang(lang);
  if (subcategory) {
    const row = db.get().prepare('SELECT key, name FROM budget_subcategories WHERE key = ?').get(subcategory);
    return row ? localizedSubcategory(row, language).label : subcategory;
  }
  const row = db.get().prepare('SELECT key, name FROM budget_categories WHERE key = ?').get(category);
  return row ? localizedCategory(row, language).label : category;
}

/**
 * Nur eine gebuchte, einzelne Ausgabe: eine Serie, eine wartende Buchung oder
 * eine Einnahme hat keinen Betrag, der heute geteilt werden koennte.
 * @param {any} res
 * @param {any} split  der `split`-Rumpf, oder null
 * @param {{ amount: unknown, isRecurring: unknown, isPending: unknown }} entry
 * @returns {boolean} true, wenn abgewiesen und beantwortet
 */
export function refusedSplit(res, split, { amount, isRecurring, isPending }) {
  if (!split || (Number(amount) < 0 && !isRecurring && !isPending)) return false;
  refuse(res, [refusal('entry_split_invalid', 'Only a single booked expense can be split.')]);
  return true;
}

/**
 * Die Ausgabe zur neuen Buchung, in der Transaktion des Aufrufers: wirft sie,
 * gibt es auch die Buchung nicht.
 * @param {any} req
 * @param {any} split  der geprueft `split`-Rumpf, oder null
 * @param {{ title: string, amount: number, date: string, accountId: number|null, category: string, subcategory: string }} entry
 * @returns {{ id: number, group_id: number } | null}
 */
export function splitNewEntry(req, split, { title, amount, date, accountId, category, subcategory }) {
  if (!split) return null;
  const groupId = Number(split.group_id);
  const id = createExpense(req, groupId, {
    title,
    amount: String(Math.abs(amount)),
    currency: budgetAccountCurrency(accountId),
    expense_date: date,
    budget_category: category,
    budget_subcategory: subcategory || null,
    payer_id: split.payer_id,
    split_method: split.split_method,
    participants: split.participants,
    splits: split.splits,
  });
  return { id, group_id: groupId };
}

/**
 * Die Absage, wenn die Aufteilung scheitert: die Transaktion ist zurueckgerollt.
 * Drei Gruende - archivierte Gruppe, jemand nicht in der Gruppe (auch eine
 * Gruppe, die der Aufrufer nicht sieht), alles andere am Teilen selbst.
 * @param {any} res
 * @param {any} err
 * @returns {boolean} false fuer jeden anderen Fehler
 */
export function sendSplitFailure(res, err) {
  if (!(err instanceof Refusal) && err?.name !== 'SplitInputError') return false;
  const nothing = 'The split could not be saved, so nothing was added.';
  if (/** @type {any} */ (err).status === 409) {
    res.status(409).json({ error: `${nothing} The group is archived.`, code: 409, reason: 'entry_split_archived' });
  } else if (err instanceof MembershipRefusal) {
    refuse(res, [refusal('entry_split_not_member', `${nothing} You, the payer or a participant is not a member of the group.`)]);
  } else {
    refuse(res, [refusal('entry_split_invalid', nothing)]);
  }
  return true;
}
