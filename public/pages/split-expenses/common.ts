/**
 * Helpers every part shares: rights, money, group labels, categories, row keys.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { collapseRow } from '/utils/list-motion.ts';
import { formatMoney } from '/utils/money.ts';
import { unhandledErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { categoryPaint } from '/utils/budget-category-colors.ts';
import { budgetCategoryLabel, budgetSubcategoryLabel } from '/utils/category-labels.ts';
import { state, splitState } from './state.ts';
import type { Settlement, SplitDebt, SplitGroup } from './types.ts';

/**
 * Darf dieser Nutzer hier schreiben? (#467, #1265 P7)
 *
 * `budget`, nicht ein eigenes Modul: `server/scopes.js` fuehrt
 * `split-expenses` als zweiten Praefix von `budget`, und die Rechte kennen
 * keinen Schluessel `split-expenses` - eine Frage danach fiele still auf
 * `write` (die Falle, in die `birthdays.js` in P1 lief). Dasselbe gilt fuer
 * einen Gast: auch seine Schreibwege misst der Server an `budget`.
 *
 * NICHT zu verwechseln mit dem Archiv (`isArchivedView()`): das ist eine
 * Eigenschaft der GRUPPE, dies eine des NUTZERS. Beide fuehren zur selben
 * Leseansicht, aber aus verschiedenen Gruenden - und nur das Archiv bietet
 * „Wiederherstellen" an, weil das dort ein Schreibrecht voraussetzt, das
 * der Nutzer hat.
 */
export function readOnly() {
  return isNavModuleReadOnly('budget');
}

/**
 * What a dialog says that catches its own failure so the form can be sent again: the same as the
 * app for an error nobody caught (shell/router/global-events.ts). An expired session says nothing,
 * the way to the sign-in page is the answer (#4097).
 */
export function reportFailure(err: unknown) {
  if ((err as { status?: number } | null)?.status !== 401) showToast(unhandledErrorSentence(err), 'danger');
}

// loadGroupData publishes the members and activity for the same group together.
export function loadedGroupId() {
  return state.activityGroupId === state.activeGroupId ? state.activeGroupId : null;
}

/**
 * Der Rumpf eines Dialogs fuer `openModal({ mount })`. Die Vorlage entsteht beim
 * Oeffnen, wie vorher der `content`-String; `mount` zeichnet sie nur noch
 * (bei `staged` erst nach dem ersten Bild - der Zustand gilt dann schon nicht mehr).
 */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}

/**
 * Der Titel eines Abschnitts der Gruppe: eingebettet h4, sonst h3 (die Stufe
 * der Gliederung Budget > Aufteilung > Gruppe > Abschnitt). Je Stufe eine feste
 * Vorlage - lit bindet keinen Tag-Namen.
 */
export function sectionTitle(tag: 'h3' | 'h4', text: string): Markup {
  return tag === 'h4'
    ? html`<h4 class="split-section-title u-section-title">${text}</h4>`
    : html`<h3 class="split-section-title u-section-title">${text}</h3>`;
}

// Format aus utils/money.ts - EINE Quelle für das ganze Budget-Modul (Critique
// P0). Geteilte Ausgaben tragen die Rolle `plain`: ein Rechnungsposten der
// Gruppe ist keine Bewegung auf dem Konto des Betrachters, wer ihn ausgelegt
// hat, hat eine Forderung und kein Minus. Die Rollentabelle steht in money.js.
export function money(amount: string | number | null | undefined, currency: string) {
  const n = Number(amount || 0);
  if (!Number.isFinite(n)) return `${amount} ${currency}`;
  return formatMoney(n, currency);
}

/**
 * DER TYP EINER GRUPPE, WENN ER ETWAS SAGT (R22, D9). Die Gruppe "Haushalt"
 * vom Typ Haushalt stand als "Haushalt / Haushalt" im Kopf und als
 * "Haushalt · Haushalt · 2 Mitglieder" in der Wahl. Gleicht der Typ dem
 * Namen, faellt er weg; das Zeichen der Kachel sagt ihn weiter.
 */
export function groupTypeLabel(group: SplitGroup) {
  const label = t(`splitExpenses.groupType.${group.type}`);
  const same = String(group.name ?? '').trim().toLocaleLowerCase(getLocale()) === String(label).trim().toLocaleLowerCase(getLocale());
  return same ? '' : label;
}

export function groupIcon(type: string) {
  return ({
    household: 'home',
    couple: 'heart',
    travel: 'plane',
    event: 'party-popper',
    shopping: 'shopping-cart',
    general: 'users',
  } as Record<string, string>)[type] || 'users';
}

export function isSplitGuest() {
  return state.user?.access_scope === 'split_guest';
}

export function isArchivedView() {
  return state.groupStatus === 'archived';
}

/** Klappt die Zeile `key` aus, bevor die Gruppe ohne sie neu gezeichnet wird. */
export function collapseSplitRow(key: string) {
  return collapseRow(splitState._container?.querySelector(`#split-main [data-row-key="${key}"]`) ?? null);
}

/**
 * EIN SALDO AUS SICHT DESSEN, DER LIEST (Re-Critique 2026-10-17, A4 P3). Hier
 * stand fuer jede Zeile "<Name> schuldet <Name>", auch fuer die eigene: Linda
 * las "Linda Johnson schuldet Alex Johnson". Wer selbst beteiligt ist, liest
 * "Du schuldest Alex Johnson" bzw. "Alex Johnson schuldet dir"; zwischen zwei
 * anderen bleibt der Satz mit beiden Namen - als EIN Schluessel mit beiden
 * Platzhaltern, damit jede Sprache ihre Wortstellung hat (vorher Name + Verb
 * + Name zusammengesetzt).
 */
export function debtSentence(debt: SplitDebt, userId: number | string | null | undefined = state.user?.id) {
  const me = userId == null ? null : Number(userId);
  if (me != null && Number(debt.from_user_id) === me) return t('splitExpenses.debtYouOwe', { name: debt.to_name });
  if (me != null && Number(debt.to_user_id) === me) return t('splitExpenses.debtOwesYou', { name: debt.from_name });
  return t('splitExpenses.debtOwes', { from: debt.from_name, to: debt.to_name });
}

/**
 * DIE KATEGORIE IST EINE BUDGET-KATEGORIE (R24, E12; Critique
 * G4-Aufteilung-P2-6). Bis R24 fuehrte die Aufteilung zwoelf eigene Schluessel
 * mit Icon-Mulden neben den Budget-Kategorien mit Farbpunkt - wer im selben
 * Modul vom Eintrag zur Ausgabe wechselte, las zwei Codierungen fuer dieselbe
 * Frage. Jetzt derselbe Katalog (budget_categories, Typ Ausgabe), derselbe Name
 * (budgetCategoryLabel) und derselbe Punkt in der Farbe der Katalogstelle
 * (categoryPaint, budget-category-colors.js) wie im Journal. `null` ist "ohne
 * Kategorie".
 */
export function categoryLabel(key: string | null | undefined) {
  if (!key || key === 'none') return t('splitExpenses.noCategory');
  const known = state.budgetCategories.find((c) => c.key === key);
  return budgetCategoryLabel(key, known?.name ?? key, t);
}

export function subcategoryLabel(category: string | null | undefined, key: string) {
  const known = state.budgetSubcategories[category ?? '']?.find((s) => s.key === key);
  return budgetSubcategoryLabel(key, known?.name ?? key, t);
}

/**
 * Die Unterkategorie folgt der Kategorie (#2592): die Auswahl zeigt nur die der
 * gewaehlten, ohne Kategorie ist das Feld weg. `selected` bleibt waehlbar, auch
 * wenn es den Schluessel nicht mehr gibt - nur an SEINER Kategorie.
 */
export function wireSubcategory(panel: HTMLElement, category: string | null, selected: string | null) {
  const source = panel.querySelector<HTMLSelectElement>('[name="budget_category"]');
  const select = panel.querySelector<HTMLSelectElement>('[name="budget_subcategory"]');
  if (!source || !select) return;
  const fill = () => {
    const value = source.value === (category ?? '') ? selected ?? '' : '';
    const keys = (state.budgetSubcategories[source.value] ?? []).map((s) => s.key);
    if (value && !keys.includes(value)) keys.push(value);
    select.replaceChildren(...['', ...keys].map((key) => {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = key ? subcategoryLabel(source.value, key) : t('splitExpenses.noSubcategory');
      return option;
    }));
    select.value = value;
    const field = select.closest<HTMLElement>('.form-field');
    if (field) field.hidden = !source.value;
  };
  source.addEventListener('change', fill);
  fill();
}

/** Der Punkt einer Kategorie: Farbe (und Zweitkanal) wie im Budget-Journal, ohne Kategorie neutral. */
export function categoryDot(key: string | null | undefined): Markup {
  const { color, texture } = key
    ? categoryPaint(null, key, state.budgetCategories.map((c) => c.key))
    : { color: null, texture: null };
  // Farbe und Textur kommen aus der festen Palette (budget-category-colors.js), kein freier Text.
  return html`<span class="budget-entry__indicator budget-entry__indicator--expenses split-expense__dot" aria-hidden="true" style=${color ? `--entry-color:${color}` : nothing} data-texture=${color && texture ? texture : nothing}></span>`;
}

/** Die Wahl der Kategorie in den Dialogen: "Ohne Kategorie" und die Ausgaben-Kategorien des Budgets. */
export function categoryOptions(selected: string | null = null): Markup {
  const value = selected || '';
  const list = state.budgetCategories.map((c) => c.key);
  const keys = value && !list.includes(value) ? [...list, value] : list;
  return html`<option value="" ?selected=${!value}>${t('splitExpenses.noCategory')}</option>${keys.map((key) => html`<option value="${key}" ?selected=${key === value}>${categoryLabel(key)}</option>`)}`;
}

/**
 * Die Kategorien, die in der Gruppe vorkommen (#1941), groesste Summe zuerst;
 * 'none' fuer Ausgaben ohne. Quelle sind die Summen des Servers, nicht die
 * geladene Seite der Liste - eine Kategorie weiter unten fehlte sonst im Filter.
 */
export function groupCategories() {
  const keys = (state.balances?.budget_category_totals || []).map((row) => row.budget_category || 'none');
  return [...new Set(keys)];
}

/** Die Werte, die Zeile, Knopf und Rueckfrage einer Zahlung nennen (#1309). */
export function paymentParams(settlement: Settlement) {
  return {
    payer: settlement.payer_name || '',
    payee: settlement.payee_name || '',
    amount: money(settlement.amount, settlement.currency),
  };
}
