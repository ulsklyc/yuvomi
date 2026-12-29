/**
 * The analytics: renewal forecast, area chart and breakdowns.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { getNumberFormat, t } from '/i18n.js';
import { todayKey } from '/shared/date.ts';
import { state } from '../state.ts';
import { budgetMonthOf, budgetPeriod } from '/shared/budget-period.ts';
import { withBudgetRange } from '/utils/date-format.ts';
import type { AmountBucket, Subscription } from '../types.ts';
import { categoryLabel, money, paymentMethodLabel } from '../common.ts';
import { addCycleDate, addMonths, monthKey, monthLabel, subscriptionEndBoundary } from '../dates.ts';

/** Eine Zeile eines Diagramms: Beschriftung und Betrag. */
interface ChartRow {
  label: string;
  /** The label with its days, for a budget month off the calendar month (#2063). */
  named?: string;
  amount: number;
}

export function renderAnalytics() {
  const categories = amountRows(state.summary?.by_category || [], categoryLabel);
  const methods = amountRows(state.summary?.by_payment_method || [], paymentMethodLabel);
  const forecast = renewalForecast();
  return html`
    <section class="subscriptions-analytics">
      ${renderAreaChart(t('subscriptions.renewalForecast'), forecast)}
      ${renderBreakdown(t('subscriptions.byCategory'), categories)}
      ${renderBreakdown(t('subscriptions.byPaymentMethod'), methods)}
    </section>
  `;
}

function amountRows(rows: AmountBucket[], labelFor: (row: AmountBucket) => string) {
  return rows
    .map((row) => ({ ...row, label: labelFor(row), amount: Number(row.amount || 0) }))
    .filter((row) => row.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

function dueAmount(subscription: Subscription) {
  if (subscription.monthly_base === null) return 0;
  if (subscription.currency === (state.summary?.base_currency || state.settings.base_currency)) return Number(subscription.amount || 0);
  const nativeMonthly = Number(subscription.monthly_native || 0);
  if (!nativeMonthly) return Number(subscription.monthly_base || 0);
  return Number(subscription.amount || 0) * (Number(subscription.monthly_base || 0) / nativeMonthly);
}

function renewalForecast() {
  const startDay = state.budgetMonthStart;
  const day = (key: string) => new Date(`${key}T00:00:00`);
  // Six budget months from the running one, counted on their first days (#2063).
  const [year, month] = budgetMonthOf(todayKey(), startDay).split('-').map(Number);
  const first = new Date(year, month - 1, 1);
  const months = Array.from({ length: 6 }, (_, index) => {
    const key = monthKey(addMonths(first, index));
    const label = monthLabel(key);
    // The axis keeps the short name; a sentence or list line says the days too.
    return { key, label, named: withBudgetRange(label, key, startDay), amount: 0 };
  });
  const start = day(budgetPeriod(months[0].key, startDay).from);
  const monthMap = new Map(months.map((row) => [row.key, row]));
  const end = day(budgetPeriod(monthKey(addMonths(first, months.length)), startDay).from);
  for (const subscription of state.subscriptions.filter((row) => row.enabled)) {
    const boundary = subscriptionEndBoundary(subscription);
    let due = new Date(`${subscription.next_payment_date}T00:00:00`);
    while (due < start) due = addCycleDate(due, subscription.billing_cycle, subscription.cycle_interval || 1);
    while (due < end && (!boundary || due <= boundary)) {
      const dueKey = `${monthKey(due)}-${String(due.getDate()).padStart(2, '0')}`;
      const row = monthMap.get(budgetMonthOf(dueKey, startDay));
      if (row) row.amount += dueAmount(subscription);
      due = addCycleDate(due, subscription.billing_cycle, subscription.cycle_interval || 1);
    }
  }
  return months.map((row) => ({ ...row, amount: Number(row.amount.toFixed(2)) }));
}

// KEINE geteilte Chart-Geometrie (utils/chart.ts), und das ist Absicht: die
// traegt einen 40px-Gutter fuer eine Werteachse, und diese Flaeche hat keine.
// Sie ist 72px flach, beschriftet alle sechs Monate statt drei Marken und liegt
// damit naeher an der Sparkline der Kennzahlkarte als am Trend-Chart. Eine
// andere FORM, keine andere Fassung derselben.
//
// `vector-effect` ist dagegen faellig: `preserveAspectRatio="none"` streckt
// einen 100x52-viewBox auf rund 300x72, also X um Faktor 3 und Y um 1,4 - ohne
// den Ausschalter wird die 2,5px-Linie in einer Achse dicker als in der
// anderen. Dieselbe Zeile steht an jeder anderen gestreckten Kurve der App.
//
// DIE ZAHL IM KOPF SAGT, WAS SIE IST (Critique 2026-09-25): dort stand nackt
// „196,86 €" - der hoechste Monat, aber weder sichtbar noch vorlesbar als
// solcher benannt, und die Kurve selbst ist aria-hidden. Jetzt traegt die Zahl
// ihr Label, und die sechs Monatswerte stehen als Liste fuer Screenreader.
export function renderAreaChart(title: string, rows: ChartRow[]) {
  const max = Math.max(...rows.map((row) => row.amount), 1);
  const points = rows.map((row, index) => {
    const x = rows.length === 1 ? 50 : Math.round((index / (rows.length - 1)) * 100);
    const y = Math.round(46 - ((row.amount / max) * 34));
    return `${x},${y}`;
  }).join(' ');
  const areaPoints = `0,52 ${points} 100,52`;
  const peak = rows.reduce<ChartRow | null>((best, row) => (row.amount > (best?.amount ?? 0) ? row : best), null);
  return html`
    <article class="subscriptions-chart subscriptions-chart--area">
      <h2 class="u-section-title subscriptions-chart__title">${title}</h2>
      <div class="subscriptions-chart__card">
      ${peak ? html`<p class="subscriptions-chart__figure">
          <span>${t('subscriptions.forecastPeak', { month: peak.named ?? peak.label })}</span>
          <strong>${money(peak.amount)}</strong>
        </p>` : nothing}
      <svg class="subscriptions-area-chart" viewBox="0 0 100 52" preserveAspectRatio="none" aria-hidden="true">
        <polygon points="${areaPoints}"></polygon>
        <polyline points="${points}" vector-effect="non-scaling-stroke"></polyline>
      </svg>
      <div class="subscriptions-chart-axis" aria-hidden="true">
        ${rows.map((row) => html`<span>${row.label}</span>`)}
      </div>
      <ul class="sr-only">
        ${rows.map((row) => html`<li>${row.named ?? row.label}: ${money(row.amount)}</li>`)}
      </ul>
      </div>
    </article>
  `;
}

// EIN BALKEN-BAUSTEIN FUER BEIDE AUFTEILUNGEN. „Nach Kategorie" war eine Torte
// (conic-gradient auf einem div): ohne Textalternative, die Legende ohne Werte,
// und sie zeigte nur vier von sechs Segmenten (Critique 2026-09-25). Jetzt
// dieselbe Zeile wie „Nach Zahlungsart": Name, Balken, Betrag und Anteil. Die
// Zeile IST ihr Textaequivalent - eine Liste mit Name, Betrag und Anteil in
// Klartext; nur der Balken ist Dekor. Die Balkenlaenge misst am groessten
// Posten, der Anteil am Ganzen - beides ehrlich, kein Mindestbreiten-Trick.
export function renderBreakdown(title: string, rows: ChartRow[]) {
  const max = Math.max(...rows.map((row) => row.amount), 1);
  const total = rows.reduce((sum, row) => sum + row.amount, 0) || 1;
  const percent = getNumberFormat({ style: 'percent', maximumFractionDigits: 0 });
  return html`
    <article class="subscriptions-chart">
      <h2 class="u-section-title subscriptions-chart__title">${title}</h2>
      <div class="subscriptions-chart__card">
      ${rows.length ? html`<ul class="subscriptions-chart-rows">${rows.map((row) => html`
        <li class="subscriptions-chart-row">
          <span class="subscriptions-chart-row__label">${row.label}</span>
          <span class="subscriptions-chart-row__track" aria-hidden="true"><span class="budget-bar-row__fill budget-bar-row__fill--expenses" style="--bar-scale:${(row.amount / max).toFixed(4)}"></span></span>
          <strong>${money(row.amount)}</strong>
          <span class="subscriptions-chart-row__share">${percent.format(row.amount / total)}</span>
        </li>
      `)}</ul>` : html`<p>${t('subscriptions.noAnalytics')}</p>`}
      </div>
    </article>
  `;
}
