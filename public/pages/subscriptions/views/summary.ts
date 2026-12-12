/**
 * The summary band and the over-budget note.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { percentText } from '/utils/date-format.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { state, subsState } from '../state.ts';
import { money } from '../common.ts';
import { setSort } from '../filter-actions.ts';

export function renderSummary() {
  const summary = state.summary || {
    active_count: 0,
    monthly_total: 0,
    monthly_budget: 0,
    remaining_budget: 0,
    base_currency: state.settings.base_currency,
  };
  const budget = Number(summary.monthly_budget || 0);
  const used = Number(summary.monthly_total || 0);
  const hasBudget = budget > 0;
  // Die echte Auslastung (121 % statt "100 %") nennt die Fussnote vor der
  // Liste (renderOverBudgetNote).
  const isOverBudget = hasBudget && summary.remaining_budget! < 0;
  // Geteilte Kennzahl-Zeile und -Karte des Budget-Moduls (budget.css). Die
  // frühere eigene .subscriptions-summary-card war die zweite von fünf
  // Bauarten im selben Modul (Critique 2026-07-30, P0).
  // Rolle `plain`: Abo-Kosten sind Rechnungsbeträge ohne Kontorichtung.
  //
  // UEBER BUDGET SAGT DASSELBE WIE IM PLAN (Critique 2026-09-25). Eine
  // tatsaechliche Ueberschreitung ist eine Tatsache und traegt den Danger-Ton
  // wie die ueberzogene Plan-Kategorie (seit R21 S7 am Balken, Symbol und
  // Label als Text); die Annaeherung ab 85 % traegt den Warnton am Balken -
  // wie im Plan. Neu ist der Weg zur Handlung: zur Liste, teuerste zuerst.
  // Das ist Lesen, kein Schreiben - der Weg steht bei jedem Recht.
  //
  // DIE WAEHRUNG STEHT EINMAL: die Jahresprognose trug unter „1.363,20 €"
  // noch „EUR". Die Fussnote sagt jetzt, woraus die Zahl entsteht.
  // MOBIL EINE ZEILE (R14 P1, A5 P1-3): vier Karten (2x2, 200px) standen vor
  // der ersten Abo-Zeile (y=478 bei 390x844). Unter 640px nennt eine Zeile die
  // Monatskosten und daneben Zahl und Budgetstand; ein Tipp klappt die Karten
  // auf (metric-glance.js, dieselbe Form wie die Budget-Uebersicht).
  //
  // OHNE MONATSBUDGET DREI KARTEN (#1607). Die Karte „Monatsbudget" zeigte
  // dann „0,00 €" mit leerem Balken, direkt neben „Kein Budgetlimit -
  // Unbegrenzt". Wo kein Budget gesetzt ist, gibt es keine Zahl dafuer; den
  // Zustand nennt die Karte daneben. Drei Karten sind die Grundform der Reihe
  // (panel.css) - seit R19 auch MIT Budget: es steht in der Kostenkarte.
  /* EINE KENNZAHL, EINE ZEILE, IN JEDER BREITE (R24, E2; Critique
   * G4-Budget-P2-3). Bis R24 standen rechts drei Karten - Monatskosten mit
   * Balken, "Ueber Budget 23,60 €" (die zweite Fassung des roten Balkens) und
   * die Jahresprognose -, mobil dieselben hinter einem Aufklapper. Jetzt die
   * Kurzzeile oben in der Bahn: die Monatskosten fuehren, daneben der
   * Budgetstand (ueber dem Budget im Danger-Ton) und das Jahr. Die Zahl der
   * Abos steht am Kopf der Liste, die sie zaehlt. Der Weg zur Handlung bei
   * einer Ueberschreitung ("Teuerste zuerst") steht seit S13 vor der Liste. */
  const budgetFlow = hasBudget
    ? { label: t(isOverBudget ? 'subscriptions.overBudget' : 'subscriptions.remainingBudget'),
      amount: money(Math.abs(summary.remaining_budget!)), tone: isOverBudget ? 'negative' : '' }
    : null;
  return html`
    ${foreign(metricGlanceHtml({
    label: t('subscriptions.monthlyCost'),
    value: money(used),
    lead: true,
    everywhere: true,
    // metricGlanceHtml filtert leere Nebenwerte selbst (flows.filter(Boolean)); ihr JSDoc nennt null nicht.
    flows: [budgetFlow, { label: t('subscriptions.yearlyProjection'), amount: money(used * 12) }] as { label: string; amount?: string; tone?: string }[],
  }))}
  `;
}

/* DIE FUSSNOTE STEHT VOR DER LISTE, DIE SIE SORTIERT (R24 S13, S12-F3).
 * "126 % des Budgets genutzt - Teuerste zuerst" stand unter der Kurzzeile.
 * Deren Skelett (82px) kannte sie nicht, die echte Zeile wuchs auf 111px und
 * schob beim Reiterwechsel den Listenkopf (Shift 0,0233 mobil, 0,0068
 * Desktop). Jetzt ist der Kennzahl-Slot so hoch wie sein Skelett, und die
 * Fussnote kommt im selben Bild wie die Zeilen, die das Listen-Skelett
 * ersetzen - neue Knoten verschieben nichts. Der Weg steht so auch dort, wo
 * er wirkt: direkt ueber den Zeilen, die er umsortiert. */
export function renderOverBudgetNote() {
  const summary = state.summary;
  const budget = Number(summary?.monthly_budget || 0);
  if (!(budget > 0) || !(summary!.remaining_budget! < 0)) return nothing;
  const realPercentage = Math.round((Number(summary!.monthly_total || 0) / budget) * 100);
  return html`<p class="subscriptions-over-budget">${percentText(realPercentage)} ${t('subscriptions.budgetUsed')} <button type="button" class="subscriptions-over-budget-action" id="subscriptions-over-budget-action">${t('subscriptions.overBudgetAction')}</button></p>`;
}

/** „Teuerste zuerst": sortiert die Liste und bringt ihren Kopf in den Blick. */
export function showMostExpensive() {
  setSort('cost-desc');
  const heading = subsState.container!.querySelector<HTMLElement>('#subscriptions-list-title');
  if (!heading) return;
  // NUR der eigene Scrollport bewegt sich. `scrollIntoView` scrollte auch die
  // Vorfahren mit und schob den Budget-Kopf samt Tabs aus dem Bild.
  const port = heading.closest('.page-scrollport');
  if (port) {
    const section = heading.closest('.subscriptions-list-section') ?? heading;
    const top = section.getBoundingClientRect().top - port.getBoundingClientRect().top + port.scrollTop;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    port.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
  }
  heading.focus({ preventScroll: true });
}
