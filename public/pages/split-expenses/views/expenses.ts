/**
 * The expense list with paging.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state, splitState } from '../state.ts';
import { categoryDot, categoryLabel, isArchivedView, money, readOnly } from '../common.ts';
import { EXPENSE_PAGE, expensesKeyOf, expensesPath, nextExpenseCursor } from '../data.ts';
import { openExpenseReadView } from '../dialogs/expense.ts';
import type { SplitExpense } from '../types.ts';

/**
 * "Mehr laden" unter den Ausgaben (#2108), dasselbe Verhalten wie im Verlauf:
 * die naechste Seite hinter dem Geladenen, ein zweiter Klick waehrend der
 * Ladung tut nichts, eine Antwort nach Gruppenwechsel oder Neuladen wird
 * verworfen. Lesen ist keine Handlung - der Knopf steht bei jedem Recht und
 * im Archiv.
 */
export async function loadMoreExpenses() {
  const groupId = state.activeGroupId;
  const key = state.expensesKey;
  const cursor = state.expensesCursor;
  if (!cursor || !groupId || state.expensesLoadingMore || key !== expensesKeyOf(groupId, state.category)) return;
  const generation = splitState._activityGeneration;
  state.expensesLoadingMore = true;
  const hadFocus = typeof document !== 'undefined'
    && document.activeElement?.matches?.('[data-expenses-more]');
  renderExpenseBox({ keepFocus: hadFocus });
  let res;
  try {
    res = await api.get(expensesPath(groupId, state.category, EXPENSE_PAGE, cursor));
  } catch (err) {
    if (generation === splitState._activityGeneration) {
      state.expensesLoadingMore = false;
      renderExpenseBox({ keepFocus: hadFocus });
    }
    throw err;
  }
  if (generation !== splitState._activityGeneration || key !== state.expensesKey) return;
  state.expensesLoadingMore = false;
  const seen = new Set(state.expenses.map((item) => item.id));
  state.expenses = [...state.expenses, ...(res?.data || []).filter((item: SplitExpense) => !seen.has(item.id))];
  state.expensesCursor = nextExpenseCursor(res);
  renderExpenseBox({ keepFocus: hadFocus });
}

/**
 * Delegierter Klick in der Ausgabenliste: "Mehr laden" liest (#2108), eine
 * Zeile oeffnet ihre Ausgabe.
 */
export function onExpenseListClick(e: Event) {
  if ((e.target as Element).closest<HTMLElement>('[data-expenses-more]')) return loadMoreExpenses();
  // Zwei Wege, je nach Markup: `data-expense-view` liest (Archiv und
  // `budget: read`), `data-expense-id` bearbeitet. Den zweiten gibt es bei
  // `read` gar nicht - und fragt openExpenseModal() trotzdem, verzweigt es
  // selbst in die Leseansicht.
  const btn = (e.target as Element).closest<HTMLElement>('[data-expense-view], [data-expense-id]');
  if (!btn) return undefined;
  const expense = state.expenses.find((item) => item.id === Number(btn.dataset.expenseView ?? btn.dataset.expenseId));
  if (!expense) return undefined;
  openExpenseReadView(expense, { editable: !btn.dataset.expenseView && !readOnly() && !isArchivedView() });
  return undefined;
}

// Regel 6 aus utils/module-access.js: der Parameter hiess `readOnly` und meinte
// die archivierte Gruppe. Er heisst jetzt nach dem, was er bewirkt - der
// Aufrufer odert Archiv und Modulrecht hinein (renderMain).
export function renderExpenses(asList = false): Markup {
  // Unter einem Filter sagt die leere Liste, dass der Filter der Grund ist (#1941).
  if (!state.expenses.length) return html`<div class="split-muted">${t(state.category ? 'splitExpenses.noExpensesInCategory' : 'splitExpenses.noExpenses')}</div>`;
  // "Mehr laden" (#2108) ist derselbe Knopf wie im Verlauf (#1309), mit
  // demselben Text: Lesen, keine Handlung, also bei jedem Recht und im Archiv.
  // Waehrend eine Seite unterwegs ist `aria-disabled` statt `disabled`, damit
  // der Fokus bleibt; den zweiten Klick faengt loadMoreExpenses() ab.
  const busy = state.expensesLoadingMore;
  const more = state.expensesCursor
    ? html`<button type="button" class="btn btn--secondary split-expenses-more" data-expenses-more aria-disabled=${busy ? 'true' : nothing} aria-busy=${busy ? 'true' : nothing}>${t('splitExpenses.loadMoreActivity')}</button>`
    : nothing;
  return html`<div class="row-carrier split-expense-rows" tabindex="-1">${state.expenses.map((expense) => {
    // Beleg-Marke (#583): dass ein Nachweis vorliegt, ist die Information -
    // wie viele es sind, beantwortet keine Frage vor dem Öffnen.
    const receiptCount = expense.attachments?.length ?? 0;
    const receiptMark = receiptCount
      ? html` <span class="split-expense__receipt" role="img" aria-label="${t('splitExpenses.receiptsAttachedLabel', { count: receiptCount })}"><i data-lucide="paperclip" aria-hidden="true"></i></span>`
      : nothing;
    const categoryMeta = expense.budget_category ? ` · ${categoryLabel(expense.budget_category)}` : '';
    const body = html`
      ${categoryDot(expense.budget_category)}
      <div class="split-expense__body">
        <strong>${expense.title}</strong>
        <span>${t('splitExpenses.paidBy')}: ${expense.payer_name || ''} · ${dateText(expense.expense_date)}${categoryMeta}${receiptMark}</span>
      </div>
      <div class="split-expense__amount">${money(expense.amount, expense.currency)}</div>
    `;
    // Im Archiv und bei `budget: read` oeffnet der Eintrag die LESEANSICHT
    // (#1265 P7), nicht das Bearbeiten - deshalb nennt sein Name dort keine
    // Handlung, der Inhalt (Titel, Zahler, Datum, Betrag) sagt, was er ist.
    if (asList) {
      return html`
      <button type="button" class="split-expense" data-expense-view="${expense.id}" data-row-key="expense-${expense.id}">
        ${body}
      </button>
    `;
    }
    return html`
      ${/* NAME AUS DEM INHALT, DIE HANDLUNG ALS NACHSATZ (R20, WCAG 2.5.3):
           das `aria-label` „<Titel> - Ausgabe bearbeiten" liess Zahler, Datum
           und Betrag weg, die die Zeile zeigt - wer per Sprache „38,50"
           ansagte, traf nichts. Jetzt liest die Zeile, was sie zeigt, und
           nennt danach, was der Tipp tut. */ nothing}
      <button type="button" class="split-expense" data-expense-id="${expense.id}" data-row-key="expense-${expense.id}">
        ${body}
      </button>
    `;
  })}</div>${more}`;
}

/**
 * Zeichnet nur die Ausgabenliste neu (nach "Mehr laden"), wie
 * renderActivityBox den Verlauf. Hatte der Knopf den Fokus, bekommt ihn der
 * neue - oder, ist alles geladen, die Liste.
 */
export function renderExpenseBox({ keepFocus = false } = {}) {
  const box = splitState._container?.querySelector('#split-expense-list');
  if (!box) return;
  draw(box, renderExpenses(isArchivedView() || readOnly()));
  if (typeof window !== 'undefined' && window.lucide) lucide.createIcons({ el: box });
  if (!keepFocus) return;
  (box.querySelector<HTMLElement>('[data-expenses-more]') || box.querySelector<HTMLElement>('.split-expense-rows'))?.focus?.();
}
