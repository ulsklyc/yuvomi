/**
 * The vital cards, sparklines and the detail of a vital.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { CHART } from '/utils/chart.ts';
import { drawChartOnce } from '/utils/chart-motion.ts';
import { trendIcon, trendValence } from '/utils/metric-card.ts';
import { computeVitalSeries, VITAL_METRICS, vitalMetric } from '/utils/health-vitals.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { healthState, healthHooks } from '../state.ts';
import { areaEmptyHtml } from '../common.ts';
import { fmtVitalDelta, vitalCardValue, type VitalMetric } from '../format.ts';
import { PHONE_QUERY, isPhone, type ChannelKey, type VitalRange, type VitalSeries, type VitalSeriesMark } from '../charts.ts';
import { canEditFor, readOnly } from '../access.ts';
import { overview } from './overview-model.ts';
import { activity } from './activity-model.ts';
import { vitals, vitalPeriodReady } from '../vitals-state.ts';
import { syncHoists } from '../detail-chrome.ts';
import { chartMarkup } from './vital-chart.ts';
import { openVitalModal } from '../dialogs/vital.ts';
import { openVitalSheet, recentMeasurementsMarkup } from './vital-sheet.ts';

// --------------------------------------------------------
// Karten je Metrik
// --------------------------------------------------------

/* NUR GEMESSENES BEKOMMT EINE KACHEL, AUF JEDER BREITE (R21, Critique
 * 2026-10-21, D6). Unter 640px galt das seit M3; darueber stand je Messart
 * ohne Wert eine graue Kachel mit "-" - bei einem Kind ohne Messung neun
 * davon. Jetzt stehen die leeren Messarten auf jeder Breite in der Zeile
 * "Weitere Messwerte" (renderMoreMetrics), deren Eintraege das Blatt der
 * Messart oeffnen. Ist gar nichts gemessen, steht statt der Kacheln EINE
 * ruhige Zeile mit der Erfassen-Aktion, und Zeitraum und Diagramm entfallen
 * (`.health-vitals--empty`, health.css). */
/** Zeitraum der Kacheln: der gewaehlte, am Tag die Woche (eine Linie braucht mehr als einen Bucket). */
const cardRange = (): VitalRange => (vitals.range === 'day' ? 'week' : vitals.range) as VitalRange;

export function renderCards() {
  const host = vitals.root!.querySelector('#health-vitals-cards');
  // A period still on its way keeps what is drawn; its answer draws it.
  if (!host || !vitalPeriodReady()) return;
  watchPhoneQuery();
  const phone = isPhone();
  const empty: VitalMetric[] = [];
  const measured: VitalMetric[] = [];
  const all = VITAL_METRICS.map((metric) => ({
    metric,
    // Die Trendlinie der Kachel braucht einen Verlauf; am Tag zeigt sie die Woche.
    series: computeVitalSeries(vitals.rows, { type: metric.type, range: cardRange(), anchor: vitals.anchor, unitCounts: vitals.unitCounts }) as unknown as VitalSeries,
  }));
  for (const entry of all) (entry.series.latest ? measured : empty).push(entry.metric);
  // Die gewaehlte Messart ist eine gemessene - sonst zeigte das Diagramm
  // daneben "Keine Messwerte" fuer eine Kachel, die es nicht gibt.
  if (measured.length && !measured.some((m) => m.type === vitals.selectedType)) vitals.selectedType = measured[0].type;
  vitals.root!.classList.toggle('health-vitals--empty', !measured.length);
  const cards = measured.length
    ? all.filter((entry) => entry.series.latest).map(({ metric, series }) => cardMarkup(metric, series, { phone }))
    : vitalsEmptyRowMarkup();
  draw(host, html`${cards}`);
  host.querySelector('[data-action="vitals-add-first"]')?.addEventListener('click', () => openVitalModal());
  // Die Mini-Trendlinien zeichnen sich wie das Detail-Diagramm EINMAL je
  // Messgroesse und Sitzung ein (Critique 2026-10-16, A5: sie standen ohne
  // jede Einblendung da). Ohne Achse beschneidet der Helfer das ganze Bild.
  host.querySelectorAll<HTMLElement>('.metric-card__spark').forEach((spark) =>
    drawChartOnce(`health-spark-${spark.closest<HTMLElement>('[data-type]')?.dataset.type ?? ''}`, { lines: spark }));

  host.querySelectorAll<HTMLElement>('.metric-card--select').forEach((card) =>
    card.addEventListener('click', () => {
      // Mobil liegt das Diagramm nicht mehr 800px unter der Kachel, sondern
      // im Blatt, das sie oeffnet.
      if (isPhone()) { openVitalSheet(card.dataset.type as string); return; }
      vitals.selectedType = card.dataset.type as string;
      host.querySelectorAll<HTMLElement>('.metric-card--select').forEach((c) => {
        const on = c.dataset.type === vitals.selectedType;
        c.classList.toggle('is-active', on);
        // aria-pressed muss den Toggle mitgehen - vorher blieb der beim
        // Render gesetzte Wert stehen und log nach dem ersten Klick.
        c.setAttribute('aria-pressed', String(on));
      });
      renderDetail();
    }));

  renderMoreMetrics(empty);
}

/** Ohne jede Messung ist der BEREICH leer (R22, D12): der Leerzustand der
 * Bereiche mit dem Weg zum Erfassen; "Weitere Messwerte" bleibt darunter. */
function vitalsEmptyRowMarkup() {
  const canAdd = canEditFor(vitals.personId, vitals.meId) && !readOnly();
  return areaEmptyHtml('/health/vitals', {
    action: canAdd ? { id: 'vitals-add-first', label: t('health.vitals.add') } : null,
    className: 'health-vitals__empty',
  });
}

/* EINE ZEILE FUER DIE LEEREN METRIKEN (M3). „Groesse" und „Kopfumfang" ohne
 * Wert belegten mobil je eine volle Kachel (173x122) mit einem Strich. Unter
 * 640px blendet health.css diese Kacheln aus, und hier steht stattdessen EIN
 * Aufklapper „Weitere Messwerte", dessen Zeilen das Blatt der Metrik oeffnen -
 * dort wird der erste Wert erfasst. Ab 640px gibt es die Zeile nicht, die
 * Kacheln bleiben, wie sie waren. */
function renderMoreMetrics(empty: VitalMetric[]) {
  const host = vitals.root?.querySelector<HTMLElement>('#health-vitals-more');
  if (!host) return;
  if (!empty.length) { host.replaceChildren(); return; }
  draw(host, moreMetricsMarkup(empty));
  const toggle = host.querySelector('.health-vitals__more-toggle');
  const items = host.querySelector<HTMLElement>('#health-vitals-more-items');
  toggle?.addEventListener('click', () => {
    vitals.moreExpanded = !vitals.moreExpanded;
    toggle.setAttribute('aria-expanded', String(vitals.moreExpanded));
    items!.hidden = !vitals.moreExpanded;
  });
  host.querySelectorAll<HTMLElement>('[data-sheet-type]').forEach((btn) =>
    btn.addEventListener('click', () => openVitalSheet(btn.dataset.sheetType as string)));
}

export function moreMetricsMarkup(empty: VitalMetric[]) {
  const names = empty.map((m) => t(m.labelKey)).join(', ');
  return html`
    <div class="row-divided health-vitals__more-list">
      <button type="button" class="health-vitals__more-row health-vitals__more-toggle"
              aria-expanded="${vitals.moreExpanded ? 'true' : 'false'}" aria-controls="health-vitals-more-items">
        <span class="health-vitals__more-text">
          <span class="health-vitals__more-title">${t('health.vitals.moreMetrics')}</span>
          <span class="health-vitals__more-names">${names}</span>
        </span>
        <i data-lucide="chevron-down" class="icon-sm health-vitals__more-chevron" aria-hidden="true"></i>
      </button>
      <div class="row-divided health-vitals__more-items" id="health-vitals-more-items" ?hidden=${!vitals.moreExpanded}>
        ${empty.map((m) => html`
        <button type="button" class="health-vitals__more-row" data-sheet-type="${m.type}" aria-haspopup="dialog">
          <i data-lucide="${m.icon}" class="icon-sm health-vitals__more-icon" aria-hidden="true"></i>
          <span class="health-vitals__more-title">${t(m.labelKey)}</span>
          <i data-lucide="chevron-right" class="icon-sm health-vitals__more-chevron" aria-hidden="true"></i>
        </button>`)}
      </div>
    </div>`;
}
export function watchPhoneQuery() {
  if (healthState._phoneQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  healthState._phoneQuery = window.matchMedia(PHONE_QUERY);
  healthState._phoneQuery.addEventListener?.('change', () => {
    if (vitals.root?.isConnected && vitals.loaded && !vitals.error) renderCards();
    // Die Uebersicht ordnet ihre Karten je Breite anders (overviewGridMarkup).
    if (overview.root?.isConnected && overview.loaded && !overview.error) healthHooks.renderOverviewShell!();
    // Das Aktivitaets-Diagramm rechnet je Breite auf einer anderen Flaeche
    // (activityChartGeometry) - sonst bliebe nach dem Drehen die alte stehen.
    if (activity.root?.isConnected && activity.loaded && !activity.error) healthHooks.renderActivityShell!();
    syncHoists();
  });
}

export function cardMarkup(metric: VitalMetric, series: VitalSeries, { phone = false } = {}) {
  const active = metric.type === vitals.selectedType;
  const latest = series.latest;
  const label = t(metric.labelKey);

  let valueHtml;
  let metaHtml = html`<span class="metric-card__note">${t('health.vitals.noValue')}</span>`;

  if (latest) {
    const card = vitalCardValue(metric, latest);
    const unit = card.unit;
    valueHtml = html`<span class="metric-card__value">${card.value}</span>${unit ? html` <span class="metric-card__unit">${unit}</span>` : nothing}`;
    metaHtml = html`
      <span class="metric-card__meta">
        ${deltaMarkup(series.deltas.value_num, metric)}
        <span>${dateText(latest.measured_at)}</span>
      </span>`;
  } else {
    valueHtml = html`<span class="metric-card__value metric-card__value--empty">-</span>`;
  }

  // Mobil oeffnet die Kachel ein Blatt (openVitalSheet) - dann ist sie kein
  // Umschalter, und `aria-pressed` wuerde einen Zustand behaupten, den es
  // dort nicht gibt. Eine leere Kachel gibt es seit R21 nicht mehr (renderCards).
  return html`
    <button type="button" class="metric-card metric-card--select${active && !phone ? ' is-active' : ''}" data-type="${metric.type}"
      aria-haspopup=${phone ? 'dialog' : nothing} aria-pressed=${phone ? nothing : String(active)}>
      <span class="metric-card__head">
        <i data-lucide="${metric.icon}" class="metric-card__icon" aria-hidden="true"></i>
        <span class="metric-card__label">${label}</span>
      </span>
      <span class="metric-card__body">${valueHtml}</span>
      ${latest ? sparklineMarkup(series.points, 'value_num', metric) : nothing}
      ${metaHtml}
    </button>`;
}

/**
 * Laesst die Diagramme eines Bereichs (Aktivitaet, Laborwerte, Zyklus-Trends)
 * sich EINMAL je Sitzung einzeichnen (Critique 2026-10-16, A5: sie standen ohne
 * jede Einblendung da, waehrend Budget-Berichte und Vitalkurven sich
 * einzeichnen). Linien haengen an `.health-chart__lines`, Balken tragen
 * `.chart__bar`; Raster und Achse stehen. Den Merker benennt das Diagramm
 * selbst (`aria-label`), ein neuer Analyt ist ein neues Diagramm, eine neue
 * Woche nicht. Der Helfer ist `drawChartOnce` (utils/chart-motion.ts).
 * @param {ParentNode|null} root
 * @param {string} prefix  Bereich, Teil des Merkers
 */
export function drawHealthCharts(root: ParentNode | null, prefix: string) {
  root?.querySelectorAll?.('svg.health-chart').forEach((svg) => {
    drawChartOnce(`${prefix}:${svg.getAttribute('aria-label') ?? ''}`, {
      lines: svg.querySelector('.health-chart__lines'),
      bars: svg.querySelectorAll('.chart__bar'),
    });
  });
}

// Mini-Trendlinie für die Metrik-Karte: gibt der Karte Sub-Domänen-Charakter, ohne
// den vollen Chart zu wiederholen. Rein dekorativ (aria-hidden) — die exakten Werte
// liefern Karte, Detail-Chart und Screenreader-Tabelle. Nur bei ≥2 Datenpunkten.
export function sparklineMarkup(points: VitalSeriesMark[], key: ChannelKey, metric: VitalMetric) {
  const withVal = points
    .map((p, i) => ({ v: p[key], i }))
    .filter((o) => o.v !== null && o.v !== undefined);
  if (withVal.length < 2) return nothing;
  const W = 100;
  const H = 26;
  const PAD = 3;
  const vals = withVal.map((o) => o.v!);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  // Feste Skala auch hier: sonst zeigte die Mini-Linie einer Karte einen
  // anderen Verlauf als der Chart darunter, aus denselben Werten.
  if (metric?.domain) ({ min, max } = metric.domain);
  if (min === max) { min -= 1; max += 1; }
  const n = withVal.length;
  const x = (idx: number) => PAD + (idx * (W - 2 * PAD)) / (n - 1);
  const y = (v: number) => H - PAD - ((v - min) / (max - min)) * (H - 2 * PAD);
  const pts = withVal.map((o, idx) => `${x(idx).toFixed(1)},${y(o.v!).toFixed(1)}`).join(' ');
  const lastX = x(n - 1).toFixed(1);
  const lastY = y(withVal[n - 1].v!).toFixed(1);
  // Farbe steht in panel.css am geteilten Bauteil, nicht hier (R18: Modulton
  // mit Flaechenverlauf, Begruendung dort). Die Flaeche schliesst die Linie
  // unten; ihr Verlauf braucht eine Kennung je Metrik, weil mehrere Trendlinien
  // im selben Dokument stehen. Der letzte Punkt ist eine Linie der Laenge null
  // mit runder Kappe: ein `<circle>` wurde von `preserveAspectRatio="none"`
  // zur Ellipse gestreckt (gemessen 100x26 auf 176x22).
  const fillId = `metric-spark-${String(metric?.type ?? key).replace(/[^a-z0-9_-]/gi, '')}`;
  return html`<svg class="metric-card__spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${fillId}" x1="0" y1="0" x2="0" y2="1">
        <stop class="metric-card__spark-from" offset="0" /><stop class="metric-card__spark-to" offset="1" />
      </linearGradient></defs>
      <polygon class="metric-card__spark-area" fill="url(#${fillId})" points="${x(0).toFixed(1)},${H} ${pts} ${lastX},${H}" />
      <polyline points="${pts}" fill="none" stroke-width="1.5"
        stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      <line class="metric-card__spark-ring" x1="${lastX}" x2="${lastX}" y1="${lastY}" y2="${lastY}" vector-effect="non-scaling-stroke" /><line class="metric-card__spark-end" x1="${lastX}" x2="${lastX}" y1="${lastY}" y2="${lastY}" vector-effect="non-scaling-stroke" />
    </svg>`;
}

export function deltaMarkup(delta: number | null | undefined, metric: VitalMetric) {
  if (delta === null || delta === undefined) return html`<span class="metric-card__trend"></span>`;
  // betterWhen bleibt null: „hoch" ist je nach Metrik gut ODER schlecht
  // (Gewichtsabnahme, SpO₂, Glukose-Kontrolle) - die Farbe bleibt neutral,
  // die Richtung trägt allein der Pfeil (utils/metric-card.ts).
  // Dasselbe Markup wie trendMarkup() (utils/metric-card.ts), als Template:
  // Valenz und Pfeil aus denselben Funktionen; ein Paritaetstest haelt beide gleich.
  return html`<span class="metric-card__trend metric-card__trend--${trendValence(delta, null)}"><i data-lucide="${trendIcon(delta)}" class="icon-sm" aria-hidden="true"></i>${fmtVitalDelta(metric, delta)}</span>`;
}

// --------------------------------------------------------
// Detail: Trend-Chart der ausgewählten Metrik
// --------------------------------------------------------

/**
 * DAS DIAGRAMM HAT EINE HOEHE, NICHT EIN SEITENVERHAELTNIS (R24, Critique G5
 * P3-2). Die Flaeche 600x200 wuchs mit der Spalte: bei 1440 stand der
 * Blutdruck mit Puls 2 x 270px hoch fuer drei Messungen. Ab der Grundbreite
 * haelt das Diagramm CHART.H in Pixeln: die Breite bleibt 600 Einheiten (an
 * ihr haengt der Schriftmassstab `--chart-scale`, panel.css), die Hoehe in
 * Einheiten schrumpft im selben Verhaeltnis - es wird breiter, nicht hoeher.
 * `chartRatioStyle` traegt das neue Verhaeltnis ans SVG. Schmaler als die
 * Grundbreite skaliert es wie bisher.
 */
function vitalDetailGeometry(host: HTMLElement | null) {
  const pad = 2 * 16; // .health-chart-section polstert mit --space-4 je Seite
  const width = Math.round((host?.getBoundingClientRect?.().width ?? 0) - pad);
  if (!(width > CHART.W)) return CHART;
  return Object.freeze({ ...CHART, H: Math.max(100, Math.round((CHART.W * CHART.H) / width)) });
}

/* Die Breite steht oft erst fest, wenn der Bereich sichtbar wird (das Panel
 * wird verborgen gebaut) - und sie aendert sich mit dem Fenster. Ein
 * Beobachter je Wirt zeichnet das Diagramm neu, sobald seine Geometrie nicht
 * mehr passt; die Einzeichnung laeuft dabei nicht noch einmal (drawChartOnce). */
const _vitalDetailObservers = new WeakMap();
function watchVitalDetailWidth(host: HTMLElement, drawnH: number) {
  host.dataset.chartH = String(drawnH);
  if (typeof ResizeObserver !== 'function' || _vitalDetailObservers.has(host)) return;
  const observer = new ResizeObserver(() => {
    if (!host.isConnected) { observer.disconnect(); _vitalDetailObservers.delete(host); return; }
    if (String(vitalDetailGeometry(host).H) !== host.dataset.chartH && vitals.root?.contains(host)) renderDetail();
  });
  observer.observe(host);
  _vitalDetailObservers.set(host, observer);
}

export function renderDetail() {
  const host = vitals.root!.querySelector<HTMLElement>('#health-vitals-detail');
  if (!host || !vitalPeriodReady()) return;
  // Ohne jede Messung gibt es nichts zu zeichnen (R21, D6): die ruhige Zeile
  // ueber dem Diagramm sagt es, ein leeres Diagramm darunter nicht noch einmal.
  if (vitals.root!.classList.contains('health-vitals--empty')) { host.replaceChildren(); return; }
  const metric = vitalMetric(vitals.selectedType) || VITAL_METRICS[0];
  const series = computeVitalSeries(vitals.rows, {
    type: metric.type, range: vitals.range as VitalRange, anchor: vitals.anchor, unitCounts: vitals.unitCounts,
  }) as unknown as VitalSeries;

  const geo = vitalDetailGeometry(host);
  watchVitalDetailWidth(host, geo.H);
  draw(host, html`
    <div class="health-chart-section">
      <div class="health-chart-section__head">
        <div class="health-chart-section__title">${t(metric.labelKey)}</div>
      </div>
      ${series.hasData
    ? chartMarkup(metric, series, geo)
    : foreign(emptyHintHTML(t('health.vitals.noData'), { className: 'health-chart-empty' }))}
    </div>
    ${recentMeasurementsMarkup(metric)}`);
  // DIE KURVE ZEICHNET SICH EINMAL EIN (Critique R18): die Vitaldiagramme
  // standen fertig da, waehrend die Berichte im Budget sich einzeichnen. Einmal
  // je Messgroesse und Sitzung - wer den Zeitraum blaettert, vergleicht und
  // wartet nicht noch einmal 300ms (drawChartOnce, utils/chart-motion.ts). Raster und
  // Achse stehen; der Beschnitt haengt an der Gruppe aus Flaeche und Kurven.
  drawChartOnce(`health-vitals-${metric.type}`, { lines: host.querySelector('.health-chart__lines') });

  // Der Riegel vor dem einen schreibenden Weg dieser Ansicht (#1265): der
  // Zeitraum-Stepper darueber liest, das Bearbeiten darunter nicht.
  if (readOnly()) return;

  // Korrekturpfad (Audit R2, A2-08; R8 H9): die Zeile oeffnet die Messung
  // im Bearbeiten-Dialog - wie Vorsorge, Aktivitaet und Naehrwerte. Bis R8
  // trug sie nur einen Papierkorb, und korrigieren hiess loeschen und neu
  // erfassen. Loeschen steht jetzt links im Dialogfuss.
  host.querySelectorAll<HTMLElement>('[data-vital-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.vitalEdit);
      const row = vitals.rows.find((r) => r.id === id);
      if (row) openVitalModal({ row });
    }));
}
