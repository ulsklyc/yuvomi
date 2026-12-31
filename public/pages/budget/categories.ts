/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { SAVINGS_CHART_CATEGORY } from '/shared/budget-chart-category.ts';
import { t, getLocale } from '/i18n.js';
import { html } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { budgetCategoryLabel, budgetSubcategoryLabel } from '/utils/category-labels.ts';
import { categoryColorIndex } from '/utils/budget-category-colors.ts';
import { state } from './state.ts';

interface CategoryItem {
  key: string;
  name?: string;
  [key: string]: any;
}

/** Muss mit BUDGET_MASKED_CATEGORY in server/services/budget-visibility.js uebereinstimmen. */
const MASKED_CATEGORY = '__private__';

/* Reihenfolge = Offenheit, von geschlossen nach offen. 'shared_amount' steht
 * zwischen den beiden, weil es genau das ist: die halbe Oeffnung (#659).
 * Muss mit BUDGET_VISIBILITY_VALUES im gleichnamigen Server-Modul uebereinstimmen. */
export const VISIBILITY_LEVELS = ['private', 'shared_amount', 'shared'];

export function categoryLabel(category: string | CategoryItem | null | undefined): string {
  // Der Sammel-Bucket fremder 'shared_amount'-Buchungen (#659) ist keine echte
  // Kategorie und steht in keiner Kategorienliste - er kommt vom Server als
  // Schluessel, damit die Maske nicht an einer Sprache klebt.
  if (category === MASKED_CATEGORY) return t('budget.maskedCategory');
  if (category === SAVINGS_CHART_CATEGORY) return t('budget.catSaving');
  // An imported entry has no category until somebody gives it one (#1000).
  if (category === '') return t('budget.uncategorized');
  const item = typeof category === 'object'
    ? category
    : [...expenseCategories(), ...incomeCategories()].find((c) => c.key === category);
  const key = item?.key ?? category;
  const name = item?.name ?? category;
  return budgetCategoryLabel(key as string, name as string, t);
}

export function subcategoryLabel(subcategory: string | CategoryItem | null | undefined): string {
  const item = typeof subcategory === 'object'
    ? subcategory
    : (Object.values(state.meta.subcategories ?? {}).flat() as CategoryItem[]).find((s) => s.key === subcategory);
  const key = item?.key ?? subcategory;
  const name = item?.name ?? subcategory;
  return budgetSubcategoryLabel(key as string, name as string, t);
}

export function expenseCategories(): CategoryItem[] {
  return (state.meta.expenseCategories ?? []) as unknown as CategoryItem[];
}

/** Farbzuordnung des gezeigten Zeitraums - die Farbe kommt aus der Katalogstelle (R19). */
export function categoryColors(byCategory: Array<{ category: string; expenses: number }>): Map<string, number> {
  return categoryColorIndex(byCategory, expenseCategories().map((c) => c.key));
}

export function incomeCategories(): CategoryItem[] {
  return (state.meta.incomeCategories ?? []) as unknown as CategoryItem[];
}

export function getSubcategories(category: string): CategoryItem[] {
  return (state.meta.subcategories?.[category] || []) as CategoryItem[];
}

/* DIE UNTERKATEGORIE WIRD GEWAEHLT, NICHT GESETZT (Re-Critique 2026-09-27,
 * R8 H4-Rest). Nach Wahl von "Essen" stand sie still auf ihrem ersten Eintrag -
 * dieselbe Klasse wie die vorbelegte Kategorie: wer sie nicht ansieht, bucht
 * sie. Bei mehreren steht ein Platzhalter und die Wahl ist Pflicht; bei genau
 * einer gibt es nichts zu entscheiden, sie steht vorgewaehlt; ohne keine gibt
 * es auch keine Pflicht (der Server laesst sie dann leer). Ein Bestandswert,
 * der zur Kategorie gehoert, bleibt stehen. Markup und Kategoriewahl im
 * offenen Dialog lesen beide diese eine Regel. */
export function subcategoryChoice(category: string, selected: string | null | undefined = ''): { value: string; required: boolean; placeholder: boolean } {
  const subs = getSubcategories(category);
  const several = subs.length > 1;
  const value = subs.some((s) => s.key === selected) ? (selected as string) : (subs.length === 1 ? subs[0].key : '');
  return { value, required: several, placeholder: several };
}

export function subcategoryPlaceholderOption(selected: boolean | string | null | undefined): Markup {
  return html`<option value="" disabled ?selected=${Boolean(selected)}>${t('budget.subcategoryPlaceholder')}</option>`;
}

/* Leerer Platzhalter der Kategorie-Auswahl im Buchungsdialog (A5 P2-4). Hier
 * stand `defaultCategory()` - die erste Kategorie als Vorgabe, genau die Regel,
 * die still Miete buchte; aufgerufen wurde sie zuletzt nirgends mehr. `disabled`:
 * zurueck auf "keine Wahl" fuehrt kein Weg, nur zu einer anderen Kategorie. */
export function categoryPlaceholderOption(selected: boolean | string | null | undefined): Markup {
  return html`<option value="" disabled ?selected=${Boolean(selected)}>${t('budget.categoryPlaceholder')}</option>`;
}

export function getMonthName(monthIndex: number): string {
  // monthIndex: 0-based (0=Januar, 11=Dezember)
  const date = new Date(2000, monthIndex, 1);
  return new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', month: 'long' }).format(date);
}
