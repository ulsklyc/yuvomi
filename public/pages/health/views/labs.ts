/**
 * The labs area: reports, results and trends.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing, svg, type TemplateResult } from 'lit-html';
import { draw, foreign, foreignSvg, type Markup } from '/utils/lit-draw.ts';
import { CHART, chartScales, niceDomain, chartTimePositions, chartTimeLabelsMarkup } from '/utils/chart.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { summarizeReport, analyteNames, analyteTrend, defaultTrendAnalyte, referencePosition, LAB_FLAGS } from '/utils/health-labs.ts';
import { cardEmptyRowHtml } from '/utils/empty-state.ts';
import type { LabReportRow, LabResultRow } from '../types.ts';
import { healthState } from '../state.ts';
import { areaEmptyHtml, areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { fmtNum } from '../format.ts';
import { chartGridFor, chartXLabels } from '../charts.ts';
import { canEditFor, readOnly } from '../access.ts';
import { LAB_FLAG_LABEL_KEYS, flagIndicatorMarkup, labs } from './labs-model.ts';
import { beginLoad, withoutPendingDeletes } from '../undo-delete.ts';
import { chartTableMarkup, readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { openLabModal } from '../dialogs/lab.ts';
import { refreshHealthFab } from '../fab.ts';
import { drawHealthCharts } from './vitals-cards.ts';
import { adoptSessionPerson, loadHealthMembers } from './vitals.ts';

export function maybeMountLabs(activeRoute: string) {
  if (activeRoute !== '/health/labs') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-labs-root]');
  if (!root) return;
  adoptSessionPerson(labs);
  if (labs.root === root && labs.loaded) return;
  labs.root = root;
  mountLabs();
}

async function mountLabs() {
  draw(labs.root!, areaLoadingMarkup('labs', 'list'));

  try {
    await loadHealthMembers(labs, healthState.healthUser);
    const current = await loadLabs();
    labs.loaded = true;
    if (!current) return;
    labs.error = false;
  } catch (err) {
    console.error('[Health] labs mount error:', err);
    labs.error = err;
    labs.loaded = true;
  }
  renderLabsShell();
}

/** The newest load the page shows, as its list or as its error. */
let shownLoad = 0;

/**
 * Loads can overlap and end in any order (#3864): one for a person no longer picked, or
 * older than what the page shows, changes nothing.
 * @param quiet  a failure is not shown on the page, so an older load still counts
 * @returns false when it was such a load; the other one draws
 */
async function loadLabs({ quiet = false } = {}) {
  const load = beginLoad('labResults');
  const { personId } = labs;
  const query = personId ? `?user_id=${encodeURIComponent(personId)}` : '';
  const passed = () => labs.personId !== personId || load < shownLoad;
  let res;
  try {
    res = await api.get(`/health/labs${query}`);
  } catch (err) {
    if (passed()) return false;
    if (!quiet) shownLoad = load;
    throw err;
  }
  if (passed()) return false;
  shownLoad = load;
  const reports: LabReportRow[] = res.data || [];
  // Ein Wert in der Ruecknahmefrist steht am Server noch. Ein Nachladen in
  // dieser Zeit darf ihn nicht zurueckbringen (#3698).
  const rows = reports.flatMap((r) => r.results || []).filter((row): row is LabResultRow & { id: number } => row.id != null);
  const kept = new Set(withoutPendingDeletes('labResults', rows, load).map((r) => r.id));
  for (const report of reports) {
    report.results = (report.results || []).filter((row) => row.id == null || kept.has(row.id));
  }
  labs.reports = reports;
  // Auswahl/Trend-Analyt an die neue Liste angleichen.
  if (!labs.reports.some((r) => r.id === labs.selectedReportId)) {
    labs.selectedReportId = labs.reports[0]?.id ?? null;
  }
  const names = analyteNames(labs.reports);
  if (!names.includes(labs.trendAnalyte!)) labs.trendAnalyte = defaultTrendAnalyte(labs.reports);
  return true;
}

function selectedReport() {
  return labs.reports.find((r) => r.id === labs.selectedReportId) || null;
}

async function switchLabsPerson() {
  labs.selectedReportId = null;
  labs.trendAnalyte = null;
  try {
    if (!await loadLabs()) return;
    labs.error = false;
  } catch (err) {
    console.error('[Health] labs load error:', err);
    labs.error = err;
  }
  renderLabsShell();
}

export async function reloadLabs() {
  try {
    if (!await loadLabs()) return;
    labs.error = false;
  } catch (err) {
    console.error('[Health] labs reload error:', err);
    labs.error = err;
  }
  renderLabsShell();
}

/** Loads the list behind a page that is already right enough: a failure throws and leaves it. */
export async function refreshLabs() {
  if (!await loadLabs({ quiet: true })) return;
  labs.error = false;
  renderLabsShell();
}

export function renderLabsShell() {
  if (!labs.root?.isConnected) return;

  if (labs.error) {
    labs.root.replaceChildren();
    mountAreaLoadError(labs, 'labs', mountLabs);
    return;
  }

  // OHNE BEFUND IST DER BEREICH LEER (R22, D12): "Noch keine Befunde." und
  // darunter "Waehle einen Befund" - eine Auswahl ohne etwas zu waehlen.
  if (!labs.reports.length) {
    const canAdd = canEditFor(labs.personId, labs.meId) && !readOnly();
    draw(labs.root, html`
      ${foreign(personSwitcherMarkup(labs.members, labs.personId, labs.meId,
        { menuId: 'health-person-menu-labs', label: t('health.labs.personsLabel') }))}
      ${readOnlyBannerMarkup(labs.members, labs.personId, canEditFor(labs.personId, labs.meId), labs.meId)}
      ${areaEmptyHtml('/health/labs', { action: canAdd ? { id: 'labs-add-first', label: t('health.labs.add') } : null })}`);
    wireLabs();
    labs.root.querySelector('[data-action="labs-add-first"]')?.addEventListener('click', () => openLabModal(null));
    refreshHealthFab();
    return;
  }

  draw(labs.root, html`
    ${foreign(personSwitcherMarkup(labs.members, labs.personId, labs.meId,
      { menuId: 'health-person-menu-labs', label: t('health.labs.personsLabel') }))}
    ${readOnlyBannerMarkup(labs.members, labs.personId, canEditFor(labs.personId, labs.meId), labs.meId)}
    <div class="health-labs__toolbar">
      <h3 class="health-labs__section-title u-section-title">${t('health.labs.reportsTitle')}</h3>
    </div>
    <div class="health-labs__list" id="health-labs-list">${labReportListMarkup()}</div>
    <div class="health-labs__detail" id="health-labs-detail">${labDetailMarkup()}</div>
  `);
  wireLabs();
  refreshHealthFab();
}

function labReportListMarkup() {
  if (!labs.reports.length) {
    return html`${foreign(cardEmptyRowHtml(t('health.labs.noReports'), { className: 'card-empty-row--surface' }))}`;
  }
  return html`${labs.reports.map(labReportCardMarkup)}`;
}

function labReportCardMarkup(report: LabReportRow) {
  const sum = summarizeReport(report);
  const active = report.id === labs.selectedReportId;
  const dateLabel = dateText(report.report_date);
  const countLabel = t('health.labs.analyteCount', { count: sum.total });
  const abnormalBadge = sum.hasAbnormal
    ? html`<span class="health-lab-badge health-lab-badge--warn">
         <i data-lucide="alert-triangle" aria-hidden="true"></i>${t('health.labs.abnormalBadge', { count: sum.abnormal })}
       </span>`
    : nothing;

  return html`
    <button type="button" class="health-lab-card${active ? ' is-active' : ''}" data-report-id="${report.id}"
      aria-pressed="${active}">
      <span class="health-lab-card__head">
        <span class="health-lab-card__date">${dateLabel}</span>
        ${abnormalBadge}
      </span>
      ${report.lab_name ? html`<span class="health-lab-card__name">${report.lab_name}</span>` : nothing}
      <span class="health-lab-card__count">${countLabel}</span>
    </button>`;
}

export function labDetailMarkup() {
  const report = selectedReport();
  if (!report) {
    return html`${foreign(cardEmptyRowHtml(t('health.labs.selectHint'), { className: 'card-empty-row--surface' }))}`;
  }

  const own = canEditFor(labs.personId, labs.meId);
  const results = Array.isArray(report.results) ? report.results : [];
  const dateLabel = dateText(report.report_date);

  const table = results.length
    ? html`
      <div class="health-lab-table-wrap">
        <table class="health-lab-table">
          <thead>
            <tr>
              <th scope="col">${t('health.labs.col.analyte')}</th>
              <th scope="col">${t('health.labs.col.value')}</th>
              <th scope="col">${t('health.labs.col.reference')}</th>
            </tr>
          </thead>
          <tbody>${results.map(resultRowMarkup)}</tbody>
        </table>
      </div>
      ${resultListMarkup(results)}`
    : html`${foreign(cardEmptyRowHtml(t('health.labs.noAnalytes')))}`;

  return html`
    <div class="health-lab-detail">
      <div class="health-lab-detail__head">
        <div class="health-lab-detail__title">
          <span class="health-lab-detail__date">${dateLabel}</span>
          ${report.lab_name ? html`<span class="health-lab-detail__lab">${report.lab_name}</span>` : nothing}
        </div>
        ${/* Die Abschnittsaktion ist EINE btn--secondary btn--sm (D5, #2042),
             kein Geisterknopf in der Karte (R24, Critique G5 P3-5). */ nothing}
        ${own ? html`
          <button type="button" class="btn btn--secondary btn--sm" data-action="lab-edit" data-report-id="${report.id}">${t('health.labs.edit')}</button>` : nothing}
      </div>
      ${report.note ? html`<div class="health-lab-detail__note">${report.note}</div>` : nothing}
      ${table}
      ${labTrendMarkup()}
    </div>`;
}

/* DER ANALYT IST DER WEG ZU SEINEM VERLAUF (R24, Critique G5 P3-5). Der
 * Verlauf waehlte seinen Analyten ueber ein natives <select> unter der
 * Tabelle, und die Spalte „Bewertung" stand leer bis auf eine Zeile. Jetzt
 * waehlt der Tipp auf den Namen den Verlauf darunter (aria-pressed), und die
 * Bewertung steht als Zeichen an ihrem Wert - Pfeil und Wort, wie mobil. */
function labTrendButtonMarkup(r: { analyte: string }) {
  const selected = r.analyte === currentTrendAnalyte();
  return html`<button type="button" class="health-lab-analyte" data-lab-trend="${r.analyte}" aria-pressed="${selected}"
    aria-controls="health-lab-trend" aria-label="${t('health.labs.trend.showFor', { name: r.analyte })}">${r.analyte}</button>`;
}

/* THE VALUE ON ITS REFERENCE RANGE (#1798): a short bar per row, the range as a band
 * and the value as a point. Hidden from screen readers: the reference, the value and
 * its flag stand next to it as text. Drawn in percent, so the circle stays round at
 * every width. */
function referenceBarMarkup(r: LabResultRow) {
  const pos = referencePosition(r.value_num, r.ref_low, r.ref_high);
  if (!pos) return nothing;
  const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
  const out = r.flag === 'low' || r.flag === 'high';
  return html`<svg class="health-lab-range${out ? ' health-lab-range--out' : ''}" aria-hidden="true" focusable="false">
      <rect class="health-lab-range__track" x="0" y="5" width="100%" height="2" rx="1" />
      <rect class="health-lab-range__band" x="${percent(pos.from)}" y="4" width="${percent(pos.to - pos.from)}" height="4" rx="2" />
      <circle class="health-lab-range__point" cx="${percent(pos.point)}" cy="6" r="4" />
    </svg>`;
}

function resultRowMarkup(r: LabResultRow) {
  const unit = r.unit ? ` ${r.unit}` : '';
  const refText = referenceLabel(r.ref_low, r.ref_high);
  const flag = flagIndicatorMarkup(r.flag);
  return html`
    <tr>
      <th scope="row" class="health-lab-table__analyte">${labTrendButtonMarkup(r)}</th>
      <td class="health-lab-table__value">${fmtNum(r.value_num)}${unit}${flag !== nothing ? html` ${flag}` : nothing}</td>
      <td class="health-lab-table__ref">${refText}${referenceBarMarkup(r)}</td>
    </tr>`;
}

/* LABORWERTE MOBIL ALS ZEILEN (Critique 2026-10-16). Unter 640px war der
 * Befund eine Tabelle, die seitlich scrollte: Analyt, Wert und Referenz
 * passten, die Bewertung („Niedrig") lag rechts ausserhalb des Bilds - genau
 * die Angabe, fuer die man den Befund oeffnet. Mobil steht jeder Analyt jetzt
 * als Zeile: links der Name, rechts der Wert, darunter Referenz und
 * Bewertung als Text mit Pfeil. Auffaellige Werte (niedrig/hoch) stehen
 * vorn, sonst bleibt die Reihenfolge des Befunds. Die Tabelle bleibt ab
 * 640px; beide Fassungen stehen im Markup, CSS zeigt je Breite eine
 * (`display: none` nimmt die andere auch aus dem Accessibility-Baum). */
function resultListMarkup(results: LabResultRow[]) {
  const abnormal = (r: LabResultRow) => r.flag === 'low' || r.flag === 'high';
  const ordered = [...results.filter(abnormal), ...results.filter((r) => !abnormal(r))];
  return html`
    <ul class="health-lab-rows">${ordered.map((r) => {
    const unit = r.unit ? ` ${r.unit}` : '';
    const refText = referenceLabel(r.ref_low, r.ref_high);
    const ref = refText === '-' ? nothing : html`<span class="health-lab-rows__ref">${t('health.labs.col.reference')} ${refText}</span>`;
    const flag = r.flag && LAB_FLAGS.includes(r.flag) ? flagIndicatorMarkup(r.flag) : nothing;
    return html`
      <li class="health-lab-rows__row${abnormal(r) ? ` health-lab-rows__row--${r.flag}` : ''}">
        <span class="health-lab-rows__analyte">${labTrendButtonMarkup(r)}</span>
        <span class="health-lab-rows__value">${fmtNum(r.value_num)}${unit}</span>
        ${ref !== nothing || flag !== nothing ? html`<span class="health-lab-rows__meta">${ref}${flag}</span>` : nothing}
        ${referenceBarMarkup(r)}
      </li>`;
  })}
    </ul>`;
}

function referenceLabel(refLow: number | null, refHigh: number | null) {
  const low = refLow == null ? null : fmtNum(refLow);
  const high = refHigh == null ? null : fmtNum(refHigh);
  if (low !== null && high !== null) return `${low} - ${high}`;
  if (low !== null) return `≥ ${low}`;
  if (high !== null) return `≤ ${high}`;
  return '-';
}

// --------------------------------------------------------
// Trend eines wiederkehrenden Analyten (native SVG-Kurve)
// --------------------------------------------------------

/** Der Analyt, dessen Verlauf gerade steht: gewaehlt, sonst der Vorschlag. */
function currentTrendAnalyte() {
  const names = analyteNames(labs.reports);
  return names.includes(labs.trendAnalyte!) ? labs.trendAnalyte : defaultTrendAnalyte(labs.reports);
}

function labTrendMarkup() {
  const names = analyteNames(labs.reports);
  if (names.length === 0) return nothing;
  const selected = currentTrendAnalyte();
  const points = analyteTrend(labs.reports, selected!);

  const body = points.length >= 2
    ? labTrendChart(points, selected!)
    : html`${foreign(cardEmptyRowHtml(t('health.labs.trend.tooFew')))}`;

  return html`
    <div class="health-lab-trend" id="health-lab-trend">
      <div class="health-lab-trend__head">
        <span class="health-lab-trend__title">${t('health.labs.trend.title')} · ${selected}</span>
      </div>
      ${body}
    </div>`;
}

export function labTrendChart(points: ReturnType<typeof analyteTrend>, analyteName: string) {
  const { W, H } = CHART;
  const { left, right, top: pTop, bottom: pBottom } = chartScales();
  const n = points.length;

  // Referenzbereich (Normalband). Erster nicht-leerer Wert je Grenze — in der
  // Praxis über Befunde konstant. Fließt in die Skala ein, damit das Band sichtbar ist.
  const refLow = points.find((p) => p.refLow != null)?.refLow ?? null;
  const refHigh = points.find((p) => p.refHigh != null)?.refHigh ?? null;

  const domain = points.map((p) => p.value);
  if (refLow != null) domain.push(refLow);
  if (refHigh != null) domain.push(refHigh);
  // Runde Achsenwerte (C4) - die Luft der frueheren 10-%-Polsterung kommt
  // aus dem runden Schritt.
  const { min, max, steps } = niceDomain(Math.min(...domain), Math.max(...domain));

  /* BEFUNDE LIEGEN NACH IHREM DATUM, NICHT NACH IHRER NUMMER (C4). Ein Befund
   * vom Januar, einer vom Februar und einer vom Dezember standen in gleichen
   * Abstaenden - der Februar in der Mitte, und die Steigung zum Dezember sah
   * aus wie die zum Februar. Liegen alle am selben Tag, bleibt der Index
   * (chartTimePositions). */
  const from = points[0].date;
  const to = points[n - 1].date;
  const timed = from !== to;
  const xs = chartTimePositions(points.map((p) => p.date));
  const x = (i: number) => xs[i];
  const y = (v: number) => pBottom - ((v - min) / (max - min)) * (pBottom - pTop);

  // Referenzband: gefülltes Rechteck zwischen ref_low und ref_high, sonst eine
  // einzelne gestrichelte Grenzlinie.
  let band: Markup = nothing;
  if (refLow != null && refHigh != null) {
    const yHigh = y(refHigh);
    const yLow = y(refLow);
    const top = Math.min(yHigh, yLow);
    const h = Math.abs(yLow - yHigh);
    band = svg`
      <rect class="health-chart__band" x="${left}" y="${top.toFixed(1)}" width="${(right - left).toFixed(1)}" height="${h.toFixed(1)}" />
      <line class="health-chart__band-line" x1="${left}" y1="${yHigh.toFixed(1)}" x2="${right}" y2="${yHigh.toFixed(1)}" />
      <line class="health-chart__band-line" x1="${left}" y1="${yLow.toFixed(1)}" x2="${right}" y2="${yLow.toFixed(1)}" />`;
  } else if (refLow != null || refHigh != null) {
    const yr = y(refLow != null ? refLow : refHigh!);
    band = svg`<line class="health-chart__band-line" x1="${left}" y1="${yr.toFixed(1)}" x2="${right}" y2="${yr.toFixed(1)}" />`;
  }

  const unit = points.find((p) => p.unit)?.unit || '';
  const ariaLabel = unit ? `${analyteName} (${unit})` : analyteName;

  const linePts = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const dots: TemplateResult[] = points.map((p, i) => {
    const color = FLAG_DOT_COLORS[p.flag as string] || 'var(--module-health)';
    const val = unit ? `${fmtNum(p.value)} ${unit}` : fmtNum(p.value);
    return svg`<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5" fill="${color}"><title>${`${dateText(p.date)}: ${val}`}</title></circle>`;
  });

  // Screenreader-Tabelle: Datum, Wert, Referenz, Einordnung — dieselben Daten wie
  // die Punkt-Farben, aber vorlesbar.
  const refText = (lo: number | null, hi: number | null) => {
    if (lo != null && hi != null) return `${fmtNum(lo)}-${fmtNum(hi)}`;
    if (lo != null) return `≥ ${fmtNum(lo)}`;
    if (hi != null) return `≤ ${fmtNum(hi)}`;
    return '-';
  };
  const tableRows = points.map((p) => [
    dateText(p.date),
    unit ? `${fmtNum(p.value)} ${unit}` : fmtNum(p.value),
    refText(p.refLow, p.refHigh),
    p.flag ? t(LAB_FLAG_LABEL_KEYS[p.flag]) : '-',
  ]);
  const table = chartTableMarkup(
    ariaLabel,
    [t('health.labs.field.reportDate'), t('health.labs.col.value'), t('health.labs.col.reference'), t('health.labs.col.flag')],
    tableRows,
  );

  const grid = foreignSvg(chartGridFor(min, max, undefined, undefined, steps));
  const xLabels = foreignSvg(timed
    ? chartTimeLabelsMarkup(from, to, dateText)
    : chartXLabels(points.map((p) => p.date)));

  return html`
    <svg class="chart health-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${ariaLabel}">
      ${grid}
      ${band}
      <g class="health-chart__lines">
        <polyline fill="none" stroke="var(--module-health)" stroke-width="2"
          stroke-linejoin="round" stroke-linecap="round" points="${linePts}" />
        ${dots}
      </g>
      ${xLabels}
    </svg>
    ${table}
    ${unit ? html`<div class="health-lab-trend__unit">${t('health.labs.trend.unit', { unit })}</div>` : nothing}`;
}

// Punkt-Farben je Flag — nur Tokens, farbcodiert wie die Tabelle.
const FLAG_DOT_COLORS: Record<string, string> = {
  low: 'var(--color-info)',
  normal: 'var(--color-success)',
  high: 'var(--color-danger)',
};

export function wireLabs() {
  drawHealthCharts(labs.root, 'health-labs');
  wireTablistKeys(labs.root);
  installPopoverMenus(labs.root!);
  wirePersonSwitcher(labs, switchLabsPerson);


  labs.root!.querySelectorAll<HTMLElement>('.health-lab-card').forEach((card) =>
    card.addEventListener('click', () => {
      const id = Number(card.dataset.reportId);
      if (id === labs.selectedReportId) return;
      labs.selectedReportId = id;
      renderLabsShell();
      // DER FOKUS BLEIBT AUF DEM BEFUND (Re-Critique 2026-10-17, Persona Sam):
      // der Neuaufbau tauschte die Liste aus, und der Fokus fiel auf BODY -
      // der naechste Tab begann wieder oben auf der Seite. Die gewaehlte Karte
      // steht im neuen Baum unter derselben ID.
      labs.root!.querySelector<HTMLElement>(`.health-lab-card[data-report-id="${id}"]`)?.focus({ preventScroll: true });
    }));

  // Kein `return` als Riegel: die Analyt-Auswahl darunter LIEST nur, und eine
  // Seite, die dem Nur-lesen-Mitglied den Trend-Umschalter nimmt, hat die Regel
  // falsch herum angewandt (#1265). Deshalb steht hier der eine schreibende
  // Zweig in einer Bedingung.
  if (!readOnly()) {
    labs.root!.querySelector('[data-action="lab-edit"]')?.addEventListener('click', (e: Event) => {
      const id = Number((e.currentTarget as HTMLElement).dataset.reportId);
      const report = labs.reports.find((r) => r.id === id);
      if (report) openLabModal(report);
    });
  }

  // Lesend (auch ohne Schreibrecht): der Tipp auf den Analyten waehlt den
  // Verlauf. Der Fokus bleibt an demselben Namen (der Neuaufbau ersetzt ihn).
  labs.root!.querySelectorAll<HTMLElement>('[data-lab-trend]').forEach((btn) => btn.addEventListener('click', () => {
    const name = btn.dataset.labTrend;
    const inList = Boolean(btn.closest('.health-lab-rows'));
    labs.trendAnalyte = name!;
    const host = labs.root!.querySelector('#health-labs-detail');
    if (!host) return;
    draw(host as HTMLElement, labDetailMarkup());
    wireLabsDetail();
    const scope = host.querySelector(inList ? '.health-lab-rows' : '.health-lab-table');
    [...(scope?.querySelectorAll<HTMLElement>('[data-lab-trend]') ?? [])].find((b) => b.dataset.labTrend === name)?.focus();
  }));
}

// Verdrahtet nur die Detail-internen Steuerelemente neu (nach Trend-Wechsel).
export function wireLabsDetail() {
  drawHealthCharts(labs.root, 'health-labs');
  if (!readOnly()) {
    labs.root!.querySelector('[data-action="lab-edit"]')?.addEventListener('click', (e: Event) => {
      const id = Number((e.currentTarget as HTMLElement).dataset.reportId);
      const report = labs.reports.find((r) => r.id === id);
      if (report) openLabModal(report);
    });
  }
  // Lesend (auch ohne Schreibrecht): der Tipp auf den Analyten waehlt den
  // Verlauf. Der Fokus bleibt an demselben Namen (der Neuaufbau ersetzt ihn).
  labs.root!.querySelectorAll<HTMLElement>('[data-lab-trend]').forEach((btn) => btn.addEventListener('click', () => {
    const name = btn.dataset.labTrend;
    const inList = Boolean(btn.closest('.health-lab-rows'));
    labs.trendAnalyte = name!;
    const host = labs.root!.querySelector('#health-labs-detail');
    if (!host) return;
    draw(host as HTMLElement, labDetailMarkup());
    wireLabsDetail();
    const scope = host.querySelector(inList ? '.health-lab-rows' : '.health-lab-table');
    [...(scope?.querySelectorAll<HTMLElement>('[data-lab-trend]') ?? [])].find((b) => b.dataset.labTrend === name)?.focus();
  }));
}
