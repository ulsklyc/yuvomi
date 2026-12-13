/**
 * Balances and the totals by member and by category.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { categoryDot, categoryLabel, debtSentence, money, sectionTitle } from '../common.ts';
import { foldedDebt } from './summary.ts';

/**
 * WAS JEDE PERSON BEZAHLT HAT, DARUNTER IHR EIGENER ANTEIL (#1888). Der Betrag
 * rechts ist das Ausgelegte - die Zahl, auf die man waehrend einer Reise
 * schaut; der Anteil steht als Metazeile darunter und nennt sich selbst. Je
 * Person und Waehrung eine Zeile, ohne Umrechnung, ueber alle Ausgaben der
 * Gruppe (der Server zaehlt, nicht die geladene Seite).
 */
export function renderMemberTotals(): Markup {
  const rows = state.balances?.member_totals || [];
  if (!rows.length) return nothing;
  return html`<div class="row-carrier">${rows.map((row) => html`
    <div class="split-expense split-total">
      <div class="split-expense__body">
        <strong>${row.display_name || ''}</strong>
        <span>${t('splitExpenses.ownShare', { amount: money(row.share, row.currency) })}</span>
      </div>
      <div class="split-expense__amount"><span class="sr-only">${t('splitExpenses.paidLabel')} </span>${money(row.paid, row.currency)}</div>
    </div>`)}</div>`;
}

/** Wohin das Geld ging (#1941): je Budget-Kategorie und Waehrung die Summe, die groesste zuerst (R24, E12). */
export function renderCategoryTotals(): Markup {
  const rows = state.balances?.budget_category_totals || [];
  if (!rows.length) return nothing;
  return html`<div class="row-carrier">${rows.map((row) => html`
    <div class="split-expense split-total">
      ${categoryDot(row.budget_category)}
      <div class="split-expense__body"><strong>${categoryLabel(row.budget_category)}</strong></div>
      <div class="split-expense__amount">${money(row.total, row.currency)}</div>
    </div>`)}</div>`;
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
export function renderTotalsSections(sectionTag: 'h3' | 'h4'): Markup {
  const members = renderMemberTotals();
  const categories = renderCategoryTotals();
  return html`${members !== nothing ? html`
      <section class="split-section split-section--totals">
        <div class="split-section-head">
          <div class="split-section-head__lead">
            ${sectionTitle(sectionTag, t('splitExpenses.totalsByMember'))}
            <span>${t('splitExpenses.totalsByMemberHint')}</span>
          </div>
        </div>
        ${members}
      </section>` : nothing}${categories !== nothing ? html`
      <section class="split-section split-section--totals">
        <div class="split-section-head">
          ${sectionTitle(sectionTag, t('splitExpenses.totalsByCategory'))}
        </div>
        ${categories}
      </section>` : nothing}`;
}

export function renderBalances(): Markup {
  const debts = state.balances.simplified_debts || [];
  // Die eine eigene Schuld steht schon als Kennzahl (foldedDebt): hier nicht
  // ein zweites Mal.
  if (foldedDebt()) return nothing;
  if (!debts.length) return html`<div class="split-muted">${t('splitExpenses.noBalances')}</div>`;
  return html`<div class="row-carrier">${debts.map((debt) => html`
    <div class="split-debt">
      <span>${debtSentence(debt)}</span>
      <strong>${money(debt.amount, debt.currency)}</strong>
    </div>
  `)}</div>`;
}
