/**
 * The sheet of one vital: chart, range steps and recent readings.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { drawChartOnce } from '/utils/chart-motion.ts';
import { openModal } from '/components/modal/index.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { computeVitalSeries, stepVitalAnchor, VITAL_METRICS, vitalMetric } from '/utils/health-vitals.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { periodStepperHtml } from '/utils/period-stepper.ts';
import { healthHooks } from '../state.ts';
import { vitalUnitText, vitalValueText, type VitalMetric } from '../format.ts';
import { RANGE_LABELS, VITAL_RANGES, VITAL_SHEET_CHART, type VitalRange, type VitalSeries } from '../charts.ts';
import { canEditFor, readOnly } from '../access.ts';
import { wireTablistKeys } from '../ui-parts.ts';
import { vitals, vitalPeriodFailed, vitalPeriodReady } from '../vitals-state.ts';
import { mountAreaLoadError } from '../common.ts';
import { chartMarkup, readingTime } from './vital-chart.ts';
import { openVitalModal } from '../dialogs/vital.ts';
import type { VitalRow } from '../types.ts';

// Kompakte Historie der gewählten Metrik: jüngste Messungen mit Bearbeiten-
// Weg (nur eigene Ansicht) - macht Tippfehler ohne Umweg korrigierbar.
export function recentMeasurementsMarkup(metric: VitalMetric) {
  const rows = vitals.rows
    .filter((r) => r.type === metric.type)
    .sort((a, b) => String(b.measured_at).localeCompare(String(a.measured_at)))
    .slice(0, 8);
  if (!rows.length) return nothing;
  const own = canEditFor(vitals.personId, vitals.meId);
  const valueText = (r: VitalRow) => vitalValueText(metric, r);
  return html`
    <div class="health-recent">
      <div class="health-recent__title">${t('health.vitals.recentMeasurements')}</div>
      <ul class="health-recent__list">
        ${rows.map((r) => {
          // DIE ZEILE OEFFNET (R23, Critique G5 P2; Zeilen-Endzone R21 D10).
          // Hier stand eine Eigenbau-Zeile mit einem Stift als einzigem Ziel;
          // jetzt ist die ganze Zeile der Knopf (`.list-row__main--interactive`
          // streckt sich ueber sie), sein Name ist ihr Inhalt: Tag und Wert.
          // UHRZEIT UND NOTIZ (#1699): beide waren mit jeder Messung gespeichert,
          // die Liste zeigte nur den Tag. Drei Zuckerwerte eines Tages standen
          // als drei gleiche Daten untereinander.
          const time = readingTime(r);
          const note = String(r.note ?? '').trim();
          const cells = html`
            <span class="health-recent__when">
              <span class="health-recent__date">${dateText(r.measured_at)}</span>
              ${time ? html`<span class="health-recent__time">${time}</span>` : nothing}
            </span>
            <span class="health-recent__body">
              <span class="health-recent__value">${valueText(r)}${vitalUnitText(metric, r) ? html` <small>${vitalUnitText(metric, r)}</small>` : nothing}</span>
              ${note ? html`<span class="health-recent__note">${note}</span>` : nothing}
            </span>`;
          return html`
          <li class="list-row health-recent__row">
            ${own ? html`<button type="button" class="list-row__main list-row__main--interactive health-recent__open" data-vital-edit="${r.id}">${cells}</button>`
              : html`<span class="list-row__main health-recent__open">${cells}</span>`}
          </li>`;
        })}
      </ul>
    </div>`;
}

// --------------------------------------------------------
// Mobil: Detailblatt je Metrik (Re-Critique 2026-09-27, M3 / A6 P1-2)
// --------------------------------------------------------

/* Bei 390x844 lag das Diagramm unter neun Kacheln (y=1060, 324x96), und der
 * Umschalter Woche/Monat/Jahr ganz oben wirkte auf etwas 800px tiefer. Mobil
 * oeffnet der Tipp auf eine Kachel jetzt ein Blatt (Sheet-Grammatik R7 ueber
 * openModal): Zeitraum-Umschalter und Stepper IM Blatt, darunter das Diagramm
 * in voller Breite und mindestens 200px hoch, darunter die Messliste mit dem
 * Bearbeiten-Weg aus R8. Bearbeiten und Erfassen fuehren zurueck ins Blatt.
 * Am Desktop bleibt es bei Kachel + Detail darunter. */
export function openVitalSheet(type: string) {
  const metric = vitalMetric(type) || VITAL_METRICS[0];
  vitals.selectedType = metric.type;
  vitals.sheetType = metric.type;
  const canAdd = !readOnly() && canEditFor(vitals.personId, vitals.meId);
  openModal({
    title: t(metric.labelKey),
    content: '<div class="health-vital-sheet" id="health-vital-sheet"></div>',
    dirtyGuard: false,
    headerAction: canAdd
      ? { id: 'health-vital-sheet-add', label: t('health.vitals.addShort'), onClick: () => {
        vitals.selectedType = metric.type;
        openVitalModal({ onClose: () => backToVitalSheet(metric.type) });
      } }
      : null,
    onSave(panel) {
      renderVitalSheet(panel.querySelector('#health-vital-sheet'));
    },
    onClose() {
      vitals.sheetType = null;
    },
  });
}

/* Nach dem Dialog, den das Blatt geoeffnet hat, geht es dorthin zurueck - wie
 * in Apple Health von der Messung zurueck in ihre Metrik.
 *
 * IM SELBEN ZUG, NICHT NACH DEM AUSGANG. Das Modal-System haelt EINEN
 * History-Marker, solange irgendein `.modal-overlay` steht (overlay-history.js).
 * Wartete das Blatt, bis der Dialog ganz weg ist (whenModalClosed), gab der
 * Abgleich den Marker zurueck (`history.back()`, asynchron) und das Blatt legte
 * sofort einen neuen - gemessen stand das Blatt danach OHNE Marker da, und sein
 * X fuehrte eine Seite zurueck. Im Microtask nach `onClose` steht der
 * schliessende Dialog noch im DOM: netto bleibt ein Overlay offen, die History
 * bleibt unberuehrt. Hat inzwischen ein ANDERER Dialog uebernommen (ein offenes
 * Overlay ohne Ausgangsklasse), bleibt es bei ihm. */
export function backToVitalSheet(type: string) {
  queueMicrotask(() => {
    if (!vitals.root?.isConnected) return;
    if (document.querySelector('.modal-overlay:not(.modal-overlay--closing)')) return;
    openVitalSheet(type);
  });
}

export function refreshVitalSheet() {
  if (!vitals.sheetType) return;
  const host = typeof document !== 'undefined' ? document.getElementById('health-vital-sheet') : null;
  if (host?.isConnected) renderVitalSheet(host);
}

export function vitalSheetMarkup(metric: VitalMetric) {
  const series = computeVitalSeries(vitals.rows, {
    type: metric.type, range: vitals.range as VitalRange, anchor: vitals.anchor, unitCounts: vitals.unitCounts,
  });
  // Eine Metrik ohne jeden Wert (aus „Weitere Messwerte") hat keinen
  // Zeitraum, durch den man blaettern koennte - das Blatt sagt nur das, und
  // „Erfassen" im Kopf ist der Weg zum ersten Wert.
  if (!series.latest) {
    return html`${foreign(emptyHintHTML(t('health.vitals.noValue'), { className: 'health-chart-empty' }))}`;
  }
  return html`
    <div class="segmented health-vitals__ranges health-vital-sheet__ranges" role="tablist" aria-label="${t('health.vitals.chartTitle')}">
      ${VITAL_RANGES.map((r) => html`
        <button type="button" class="segmented__item health-vitals__range${r === vitals.range ? ' is-active' : ''}"
          data-sheet-range="${r}" data-tab-id="${r}" role="tab" aria-selected="${r === vitals.range}" tabindex="${r === vitals.range ? '0' : '-1'}">${t(RANGE_LABELS[r])}</button>`)}
    </div>
    <div class="health-vitals__stepper health-vital-sheet__stepper">${foreign(periodStepperHtml({
      prev: { label: t('health.vitals.prevPeriod'), attrs: { 'data-sheet-step': '-1' } },
      value: { className: 'health-vitals__period', text: vitalPeriodText(series) },
      next: { label: t('health.vitals.nextPeriod'), attrs: { 'data-sheet-step': '1' } },
    }))}</div>
    <div class="health-vital-sheet__chart">
      ${series.hasData
    ? chartMarkup(metric, series, VITAL_SHEET_CHART)
    : foreign(emptyHintHTML(t('health.vitals.noData'), { className: 'health-chart-empty' }))}
    </div>
    ${recentMeasurementsMarkup(metric)}`;
}

function renderVitalSheet(host: HTMLElement | null) {
  if (!host) return;
  if (vitals.error) {
    // The page behind shows the failed load; the sheet says the same.
    mountAreaLoadError({ ...vitals, root: host }, 'vitals', () => healthHooks.retryVitals!());
    return;
  }
  const failed = vitalPeriodFailed();
  if (!vitalPeriodReady() && !failed) {
    showVitalPeriodLoading(host, [host.querySelector('.health-vital-sheet__chart')]);
    return;
  }
  const metric = vitalMetric(vitals.sheetType) || VITAL_METRICS[0];
  // Der Fokus lag auf einem Knopf, den der Neuaufbau ersetzt - er kommt an
  // denselben Knopf zurueck statt auf <body>.
  const active = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
  const again = host.contains?.(active)
    ? (active!.dataset?.sheetRange ? `[data-sheet-range="${active!.dataset.sheetRange}"]`
      : active!.dataset?.sheetStep ? `[data-sheet-step="${active!.dataset.sheetStep}"]` : null)
    : null;
  draw(host, vitalSheetMarkup(metric));
  const chart = host.querySelector<HTMLElement>('.health-vital-sheet__chart');
  if (failed && chart) mountVitalPeriodError(chart);
  drawChartOnce(`health-vital-sheet-${metric.type}`, { lines: host.querySelector<HTMLElement>('.health-chart__lines') });
  wireTablistKeys(host);
  attachSegmentIndicator(host.querySelector<HTMLElement>('.health-vital-sheet__ranges')!, { key: 'health-vital-sheet-range' });

  host.querySelectorAll<HTMLElement>('[data-sheet-range]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (vitals.range === btn.dataset.sheetRange) return;
      vitals.range = btn.dataset.sheetRange as string;
      healthHooks.renderVitalsShell!();
    }));
  host.querySelectorAll<HTMLElement>('[data-sheet-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      stepAnchor(Number(btn.dataset.sheetStep));
      healthHooks.renderVitalsShell!();
    }));
  if (again) host.querySelector<HTMLElement>(again)?.focus();

  // Derselbe Riegel wie im Detail darunter (#1265): Zeitraum und Stepper
  // lesen, das Bearbeiten nicht.
  if (readOnly()) return;
  host.querySelectorAll<HTMLElement>('[data-vital-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.vitalEdit);
      const row = vitals.rows.find((r) => r.id === id);
      if (row) openVitalModal({ row, onClose: () => backToVitalSheet(metric.type) });
    }));
}

/**
 * A period on its way: `controls` name it at once, so a second tap is no
 * surprise, and `busy` (what still shows the period before) says it is loading.
 * The next draw brings fresh nodes and ends both.
 */
export function showVitalPeriodLoading(controls: Element | null, busy: (Element | null)[]) {
  if (!controls) return;
  const label = controls.querySelector('.health-vitals__period');
  if (label) label.textContent = vitalPeriodText(computeVitalSeries([], { type: VITAL_METRICS[0].type, range: vitals.range as VitalRange, anchor: vitals.anchor }));
  controls.querySelectorAll<HTMLElement>('.health-vitals__range').forEach((btn) => {
    const on = btn.dataset.tabId === vitals.range;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.setAttribute('tabindex', on ? '0' : '-1');
  });
  for (const el of busy) el?.setAttribute('aria-busy', 'true');
}

/** The load error of one period, in the place of its chart. */
export function mountVitalPeriodError(host: HTMLElement) {
  mountAreaLoadError({ ...vitals, root: host, error: vitals.periodError?.error }, 'vitals', () => {
    vitals.periodError = null;
    healthHooks.renderVitalsShell!();
  });
}

/** Der Zeitraum ueber dem Diagramm; ein Tag mit Wochentag (#1699). */
export function vitalPeriodText(series: VitalSeries) {
  if (series.gran === 'hour') return dateText(series.from, { weekday: true });
  return dateRangeText(series.from, series.to);
}

export function stepAnchor(dir: number) {
  vitals.anchor = stepVitalAnchor(vitals.range as VitalRange, vitals.anchor, dir);
}
