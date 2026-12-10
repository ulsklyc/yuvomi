/**
 * Balances and the totals by member and by category.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { state } from '../state.ts';
import { categoryDotHtml, categoryLabel, debtSentence, money } from '../common.ts';
import { foldedDebt } from './summary.ts';

/**
 * WAS JEDE PERSON BEZAHLT HAT, DARUNTER IHR EIGENER ANTEIL (#1888). Der Betrag
 * rechts ist das Ausgelegte - die Zahl, auf die man waehrend einer Reise
 * schaut; der Anteil steht als Metazeile darunter und nennt sich selbst. Je
 * Person und Waehrung eine Zeile, ohne Umrechnung, ueber alle Ausgaben der
 * Gruppe (der Server zaehlt, nicht die geladene Seite).
 */
export function renderMemberTotals() {
  const rows = state.balances?.member_totals || [];
  if (!rows.length) return '';
  return `<div class="row-carrier">${rows.map((row) => `
    <div class="split-expense split-total">
      <div class="split-expense__body">
        <strong>${esc(row.display_name || '')}</strong>
        <span>${esc(t('splitExpenses.ownShare', { amount: money(row.share, row.currency) }))}</span>
      </div>
      <div class="split-expense__amount"><span class="sr-only">${esc(t('splitExpenses.paidLabel'))} </span>${esc(money(row.paid, row.currency))}</div>
    </div>`).join('')}</div>`;
}

/** Wohin das Geld ging (#1941): je Budget-Kategorie und Waehrung die Summe, die groesste zuerst (R24, E12). */
export function renderCategoryTotals() {
  const rows = state.balances?.budget_category_totals || [];
  if (!rows.length) return '';
  return `<div class="row-carrier">${rows.map((row) => `
    <div class="split-expense split-total">
      ${categoryDotHtml(row.budget_category)}
      <div class="split-expense__body"><strong>${esc(categoryLabel(row.budget_category))}</strong></div>
      <div class="split-expense__amount">${esc(money(row.total, row.currency))}</div>
    </div>`).join('')}</div>`;
}

/**
 * Die beiden Summen stehen unter den Salden, in derselben Spalte (#1888,
 * #1941): Salden sagen, wer wem schuldet, die Summen, wie es dazu kam. Im
 * DOM folgen sie der Ausgabenliste: zweispaltig setzt das Raster die Liste
 * links fest, und die rechte Spalte fuellt sich in DOM-Folge (Salden, Summen,
 * Wiederkehrend, Verlauf); gestapelt bleibt die erste Ausgabe direkt unter den
 * Salden, wie seit R17 (sieben Summenzeilen davor kosteten mobil rund 600px).
 * Ohne Ausgaben gibt es nichts zu summieren, und beide Abschnitte entfallen.
 */
export function renderTotalsSections(SectionTag: string) {
  const members = renderMemberTotals();
  const categories = renderCategoryTotals();
  return `${members ? `
      <section class="split-section split-section--totals">
        <div class="split-section-head">
          <div class="split-section-head__lead">
            <${SectionTag} class="split-section-title u-section-title">${t('splitExpenses.totalsByMember')}</${SectionTag}>
            <span>${t('splitExpenses.totalsByMemberHint')}</span>
          </div>
        </div>
        ${members}
      </section>` : ''}${categories ? `
      <section class="split-section split-section--totals">
        <div class="split-section-head">
          <${SectionTag} class="split-section-title u-section-title">${t('splitExpenses.totalsByCategory')}</${SectionTag}>
        </div>
        ${categories}
      </section>` : ''}`;
}

export function renderBalances() {
  const debts = state.balances.simplified_debts || [];
  // Die eine eigene Schuld steht schon als Kennzahl (foldedDebt): hier nicht
  // ein zweites Mal.
  if (foldedDebt()) return '';
  if (!debts.length) return `<div class="split-muted">${t('splitExpenses.noBalances')}</div>`;
  return `<div class="row-carrier">${debts.map((debt) => `
    <div class="split-debt">
      <span>${esc(debtSentence(debt))}</span>
      <strong>${money(debt.amount, debt.currency)}</strong>
    </div>
  `).join('')}</div>`;
}
