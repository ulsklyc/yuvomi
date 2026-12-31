/**
 * The history of an item: the odometer chart with its table and the timeline.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, svg, nothing } from 'lit-html';
import { draw, foreignSvg } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formatMoney } from '/utils/money.ts';
import { conversionText } from '/utils/budget-conversion.ts';
import { CHART, chartScales, chartY, chartGridMarkup, niceDomain, chartTimePositions, chartTimeLabelsMarkup } from '/utils/chart.ts';
import { inventoryState } from '../state.ts';
import type { HistoryEntry, InventoryItem, ItemHistory } from '../types.ts';
import { formatOdometer, roleLabel, odometerUnitLabel } from '../common.ts';

/** Eine Zeile der Verlaufs-Ansicht (Service-Log-Eintrag, verknuepfte Buchung
 *  oder verknuepftes Dokument) - eine Zeitleiste aus drei Quellen, die es
 *  schon gibt (server/routes/inventory/service-log.js#loadHistory). */
function historyEntryLine(entry: HistoryEntry, odometerUnit: string) {
  const line = document.createElement('div');
  line.className = 'inventory-history-entry';
  const main = document.createElement('div');
  main.className = 'inventory-history-entry__main';

  const label = document.createElement('span');
  label.className = 'inventory-history-entry__label';
  label.textContent = entry.label;
  main.appendChild(label);

  const subParts = [dateText(entry.date)];
  if (entry.type === 'service_log') {
    if (entry.vendor) subParts.push(entry.vendor);
    if (entry.odometer != null) {
      subParts.push(t('inventory.historyOdometerValue', { value: formatOdometer(entry.odometer), count: entry.odometer, unit: odometerUnit }));
    }
    if (entry.note) subParts.push(entry.note);
  } else if (entry.type === 'budget_entry') {
    subParts.push(roleLabel(entry.role!));
  }
  const sub = document.createElement('span');
  sub.className = 'inventory-history-entry__sub';
  sub.textContent = subParts.join(' · ');
  main.appendChild(sub);
  line.appendChild(main);

  if (entry.type === 'budget_entry') {
    const amount = document.createElement('span');
    amount.className = 'inventory-history-entry__amount';
    amount.textContent = formatMoney(entry.amount!, entry.currency || inventoryState._householdCurrency);
    line.appendChild(amount);
  }
  return line;
}

/** Barrierefreie Tabelle unter dem Chart - lokales Gegenstueck zu
 *  health.js#chartTableMarkup (dort ebenfalls nicht geteilt: die Geometrie in
 *  utils/chart.ts ist gemeinsam, das Vokabular je Modul eigen). */
function chartTable(caption: string, headers: string[], rows: string[][]): Markup {
  const head = headers.map((h) => html`<th scope="col">${h}</th>`);
  const body = rows.map((cells) =>
    html`<tr>${cells.map((c, i) => (i === 0
      ? html`<th scope="row">${c}</th>`
      : html`<td>${c}</td>`))}</tr>`);
  return html`
    <table class="sr-only">
      <caption>${caption}</caption>
      <thead><tr>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

/** Kilometerstand-Trend ueber die Zeit - dieselbe Geometrie wie die
 *  Health-Charts (utils/chart.ts#simpleLineChartMarkup-Muster), hier fuer die
 *  eine Zeitreihe, die ein Gegenstand hat. Mindestens zwei Punkte, sonst ist
 *  "ueber die Zeit" gar keine Aussage. */
export function odometerChart(points: { date: string; value: number }[], unit: string): Markup {
  if (points.length < 2) return nothing;
  const { W, H } = CHART;
  const { bottom } = chartScales();

  // Runde Achse und Zeitachse nach Datum (C4, utils/chart.ts): Wartungen
  // liegen in ungleichen Abstaenden, der Zaehlerstand je Tag ist die Aussage.
  const values = points.map((p) => p.value);
  const { min, max, steps } = niceDomain(Math.min(...values), Math.max(...values));
  const from = points[0].date;
  const to = points[points.length - 1].date;
  // Zwei Wartungen am selben Tag: chartTimePositions verteilt sie, statt sie
  // auf die linke Kante zu legen.
  const xs = chartTimePositions(points.map((p) => p.date));
  const x = (i: number) => xs[i];
  const y = (v: number) => chartY(v, min, max);

  const spine = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = svg`<polygon class="inventory-chart__area" points="${x(0).toFixed(1)},${bottom.toFixed(1)} ${spine} ${x(points.length - 1).toFixed(1)},${bottom.toFixed(1)}" />`;
  const dots = points.map((p, i) => svg`<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5" fill="var(--module-inventory)"><title>${`${dateText(p.date)}: ${formatOdometer(p.value)} ${unit}`}</title></circle>`);

  const grid = chartGridMarkup(min, max, (val: number) => formatOdometer(Math.round(val)), CHART, steps);
  const xLabels = chartTimeLabelsMarkup(from, to, dateText);
  const titleText = t('inventory.odometerChartTitle');
  const table = chartTable(titleText, [t('inventory.completePerformedOnLabel'), t('inventory.odometerLabel')],
    points.map((p) => [dateText(p.date), `${formatOdometer(p.value)} ${unit}`]));

  return html`
    <div class="inventory-chart-section">
      <div class="inventory-chart-section__title">${titleText}</div>
      <svg class="chart inventory-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${titleText}">
        ${foreignSvg(grid)}
        ${area}
        <polyline fill="none" stroke="var(--module-inventory)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${spine}" />
        ${dots}
        ${foreignSvg(xLabels)}
      </svg>
      ${table}
    </div>`;
}

/** Kilometerstand-Messpunkte: jede Service-Log-Zeile mit eigenem Wert, plus
 *  die aktuelle Ablesung des Items selbst, falls sie zu keiner Log-Zeile
 *  gehoert (z. B. direkt im Formular eingetragen, nie ueber "Erledigt"). */
function odometerChartPoints(history: ItemHistory | null, item: InventoryItem) {
  const points = (history?.timeline || [])
    .filter((e) => e.type === 'service_log' && e.odometer != null)
    .map((e) => ({ date: e.date, value: e.odometer! }));
  if (item.odometer != null && item.odometer_on && !points.some((p) => p.date === item.odometer_on)) {
    points.push({ date: item.odometer_on, value: item.odometer });
  }
  return points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Verlaufs-Knoten: Kilometerstand-Trend (falls genug Messpunkte) + Zeitleiste
 *  + Gesamtkosten - reine Anzeige, keine eigene Datenhaltung (server-seitig
 *  eine Zusammenfuehrung, kein neuer Speicher). */
export function historyDetailNode(history: ItemHistory | null, item: InventoryItem, historyLoadFailed: boolean) {
  // Ein Ladefehler sieht sonst genauso aus wie "nichts protokolliert" - beides
  // liefert history === null (Review #1257).
  if (historyLoadFailed) {
    const error = document.createElement('p');
    error.className = 'form-error';
    error.setAttribute('role', 'alert');
    error.textContent = t('inventory.historyLoadError');
    return error;
  }

  const odometerUnit = odometerUnitLabel(item.odometer_unit);
  const chart = odometerChart(odometerChartPoints(history, item), odometerUnit);
  const hasTimeline = !!(history && history.timeline.length);
  if (chart === nothing && !hasTimeline) return null;

  const wrap = document.createElement('div');
  if (chart !== nothing) draw(wrap, chart);

  if (hasTimeline) {
    const list = document.createElement('div');
    list.className = 'inventory-history-list';
    history!.timeline.forEach((entry) => list.appendChild(historyEntryLine(entry, odometerUnit)));
    wrap.appendChild(list);
    const conversion = conversionText(history!.conversion);
    if (history!.total || conversion) {
      const total = document.createElement('div');
      total.className = 'inventory-history-total';
      const label = document.createElement('span');
      label.textContent = t('inventory.historyTotalLabel');
      const value = document.createElement('span');
      value.textContent = formatMoney(history!.total, inventoryState._householdCurrency);
      total.append(label, value);
      wrap.appendChild(total);
      if (conversion) {
        const note = document.createElement('p');
        note.className = 'inventory-conversion-note';
        note.textContent = conversion;
        wrap.appendChild(note);
      }
    }
  }
  return wrap;
}
