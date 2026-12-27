/**
 * The cycle trend charts and symptom patterns.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing, svg } from 'lit-html';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { foreignSvg } from '/utils/lit-draw.ts';
import { CHART, chartScales, chartGridMarkup, chartXLabelsMarkup, chartX, chartY, niceDomain } from '/utils/chart.ts';
import { todayKey } from '/shared/date.ts';
import { SYMPTOM_TYPES, symptomType, moodType, PHASE, symptomIntensityLabelKey, TYPICAL_CYCLE_RANGE } from '/shared/health-cycle/vocabulary.ts';
import { cycleStats, MIN_HISTORY_GAPS, cycleLengthTrend, isTypicalCycleLength, sortPeriodsAsc, daysBetween } from '/shared/health-cycle/stats.ts';
import { symptomFrequencyByPhase, feelingFrequencyByPhase, symptomIntensityTrend, symptomCyclePattern } from '/shared/health-cycle/symptoms.ts';
import { bbtSeries } from '/shared/health-cycle/temperature.ts';
import { periodFlowLoad, heavyBleedingSignal, painSummary } from '/shared/health-cycle/bleeding-pain.ts';
import { fmtNum } from '../format.ts';
import { CYCLE_TREND_CHART, chartRatioStyle, type ChartGeo } from '../charts.ts';
import { cycle, cycleSettings } from './cycle-model.ts';
import type { CycleSettingsValues } from './cycle-model.ts';
import { advancedSectionTemplate, chartTableMarkup, symptomIntensityDotsHTML } from '../ui-parts.ts';
import type { CycleDayLogRow, CyclePeriodRow } from '../types.ts';

/** Ein Punkt der einfachen Liniendiagramme: Datum und Wert. */
interface TrendPoint {
  date: string;
  value: number;
}

/** Ein Balken des Blutungslast-Trends: Datum plus periodFlowLoad(). */
interface FlowLoadPoint {
  date: string;
  load: number;
  loggedDays: number;
}

/** Eine Zeile aus symptomFrequencyByPhase()/feelingFrequencyByPhase(): Zaehler je Phase. */
interface PhaseFrequencyRow {
  key: string;
  menstruation: number;
  luteal: number;
  other: number;
  total: number;
  avgIntensity?: number | null;
}

/** Die drei Eimer, in die symptomFrequencyByPhase() zaehlt. */
type PhaseKey = 'menstruation' | 'luteal' | 'other';

/** Die Optionen von simpleLineChartMarkup() - jedes Feld, das ein Aufrufer setzt. */
interface LineChartOptions {
  points: TrendPoint[];
  titleText: string;
  formatPointTooltip: (point: TrendPoint) => string;
  formatTableValue: (value: number) => string;
  tableHeader: string;
  formatTick?: (value: number, wholeTicks: boolean) => string;
  dateScaled?: boolean;
  yDomain?: [number, number] | null;
  geo?: ChartGeo;
}

// --------------------------------------------------------
// Trends (Phase 4) — rein additiv über bereits vorhandenen Daten, deshalb
// zuletzt gebaut: erst ab genug Historie zeigt ein Trend etwas.
// --------------------------------------------------------

// Drei Eimer statt der fünf Ring-/Kalender-Phasen (siehe symptomFrequencyByPhase()
// im Util) - Menstruation und Luteal beantworten die eigentlich gefragten
// Muster, "other" ist eine bewusste Sammelkategorie, kein eigener Phasenwert.
// Farben: --cycle-period ist schon etabliert; Luteal bekommt den Modul-Akzent
// statt eines neuen, unvalidierten Tons; "other" bleibt neutral/gedämpft, wie
// eine Sammelkategorie es sein sollte.
const SYMPTOM_PHASE_COLOR: Record<string, string> = {
  [PHASE.MENSTRUATION]: 'var(--cycle-period)',
  [PHASE.LUTEAL]: 'var(--module-health)',
  other: 'var(--color-text-secondary)',
};
// BBT-Werte tragen 2 Nachkommastellen (0,01 °C ist die uebliche Aufloesung
// eines Basalthermometers); fmtNum()s Standard (1 Stelle) wuerde die Ziffer
// verschlucken, die detectTemperatureShift() tatsaechlich auswertet.
const BBT_DECIMALS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };

const SYMPTOM_PHASE_LABEL_KEYS: Record<string, string> = {
  [PHASE.MENSTRUATION]: 'health.cycle.phase.menstruation',
  [PHASE.LUTEAL]: 'health.cycle.phase.luteal',
  other: 'health.cycle.trends.phaseOther',
};

// A-7: ab welcher Lücke (Tage) zwischen zwei aufeinanderfolgenden Messungen
// die datumsskalierte Linie bricht statt durchzuzeichnen - eine 5+ Tage
// Erfassungspause soll keine Steigung behaupten, die die Daten nicht zeigen.
const DATE_SCALE_GAP_BREAK_DAYS = 5;

/**
 * A-7: eigene X-Beschriftung für `dateScaled`-Punkte - chartXLabelsMarkup()
 * wählt per INDEX (erstes/mittleres/letztes Element), was bei sehr ungleich
 * verteilten Daten ein Label weit von seiner tatsächlichen x-Position zeigen
 * würde. Erstes/letztes Datum plus bis zu zwei echte Zwischendaten (keine
 * erfundene "Mitte"), jedes an seiner TATSÄCHLICHEN x-Position.
 * @param {Array<{date: string}>} points
 * @param {(index: number) => number} xFor
 */
function dateScaledXLabelsMarkup(points: Array<{ date: string }>, xFor: (index: number) => number, geo: typeof CHART = CHART) {
  const n = points.length;
  const y = geo.H - 7;
  const picks = n <= 4
    ? points.map((_, i) => i)
    : [...new Set([0, Math.floor((n - 1) / 3), Math.floor((2 * (n - 1)) / 3), n - 1])];
  return picks.map((i) => {
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    return svg`<text x="${xFor(i).toFixed(1)}" y="${y}" class="chart__axis" text-anchor="${anchor}">${dateText(points[i].date)}</text>`;
  });
}

/**
 * Ein einzelnes, unaufgefülltes Liniendiagramm (Zykluslänge, BBT) - dieselbe
 * Geometrie wie die Vitalwerte-Charts (utils/chart.ts), aber ohne deren
 * Mehrkanal-/Zeitraum-Maschinerie, die hier keine Entsprechung hat: ein Trend
 * zeigt die GESAMTE Historie, keinen gewählten Ausschnitt.
 *
 * A-7: `dateScaled: true` positioniert die Punkte nach ihrem TATSÄCHLICHEN
 * Datum über die Zeitspanne der Reihe statt nach Index (chartX()) und bricht
 * die Linie an Lücken > DATE_SCALE_GAP_BREAK_DAYS in mehrere <polyline>-
 * Segmente - sonst zeichnete eine 30-Tage-Lücke zwischen zwei BBT-Messungen
 * dieselbe Steigung wie ein Ein-Tage-Abstand (live verifiziert). Die
 * Zykluslänge-/Schweregrad-Charts bleiben index-basiert (Standard) - dort ist
 * jeder Punkt ein eigener Zyklus/Eintrag, keine Zeitreihe mit Lücken-Bedeutung.
 * Die Flächenfüllung entfällt im datumsskalierten Modus (eine Fläche über eine
 * gebrochene Linie hinweg würde auch die Lücke füllen und wäre irreführend;
 * eine Basaltemperatur-Kurve ist ohnehin kein "Fläche unter der Linie"-Wert).
 *
 * `yDomain: [min, max]` fixiert die Werteachse statt sie aus den Datenwerten
 * mit 10%-Polsterung abzuleiten (A-8: eine ordinale 1-3-Skala braucht ihre
 * ECHTEN Grenzen, keine geglättete Spanne, die die Randwerte in die Polsterung
 * schiebt).
 */
function simpleLineChartMarkup({ points, titleText, formatPointTooltip, formatTableValue, tableHeader, formatTick, dateScaled = false, yDomain = null, geo = CYCLE_TREND_CHART }: LineChartOptions) {
  if (points.length < 2) return nothing;
  const { W, H } = geo;
  const { bottom, left, right } = chartScales(geo);

  let min, max;
  let steps = 4;
  if (yDomain) {
    [min, max] = yDomain;
  } else {
    // Runde Achsenwerte (C4) statt 10 % Polsterung um die rohe Spanne.
    const values = points.map((p) => p.value);
    ({ min, max, steps } = niceDomain(Math.min(...values), Math.max(...values)));
  }

  const firstDate = points[0].date;
  const lastDate = points[points.length - 1].date;
  const span = dateScaled ? Math.max(1, daysBetween(firstDate, lastDate)) : null;

  const x = dateScaled
    ? (i: number) => left + (daysBetween(firstDate, points[i].date) / span!) * (right - left)
    : (i: number) => chartX(i, points.length, geo);
  const y = (v: number) => chartY(v, min, max, geo);

  // A-7: Segmente an Lücken > DATE_SCALE_GAP_BREAK_DAYS brechen (nur im
  // datumsskalierten Modus - im index-Modus ist jeder Abstand "1", nie eine
  // Lücke).
  const segments = [];
  let current = [0];
  for (let i = 1; i < points.length; i += 1) {
    const gap = dateScaled ? daysBetween(points[i - 1].date, points[i].date) : 1;
    if (dateScaled && gap > DATE_SCALE_GAP_BREAK_DAYS) {
      segments.push(current);
      current = [i];
    } else {
      current.push(i);
    }
  }
  segments.push(current);

  const polylines = segments
    // Ein einzelner Punkt ohne Nachbarn innerhalb der Lücken-Schwelle bekommt
    // keine Linie (ein <polyline> mit einem Punkt wäre unsichtbar) - der
    // Punkt selbst (dots, s.u.) bleibt trotzdem sichtbar.
    .filter((seg) => seg.length >= 2)
    .map((seg) => {
      const spine = seg.map((i) => `${x(i).toFixed(1)},${y(points[i].value).toFixed(1)}`).join(' ');
      return svg`<polyline fill="none" stroke="var(--module-health)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${spine}" />`;
    });

  const area = dateScaled ? nothing : (() => {
    const spine = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
    return svg`<polygon class="health-chart__area" points="${x(0).toFixed(1)},${bottom.toFixed(1)} ${spine} ${x(points.length - 1).toFixed(1)},${bottom.toFixed(1)}" />`;
  })();

  const dots = points.map((p, i) =>
    svg`<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5" fill="var(--module-health)"><title>${formatPointTooltip(p)}</title></circle>`);

  const grid = foreignSvg(chartGridMarkup(min, max, (val, wholeTicks) => (formatTick ? formatTick(val, wholeTicks) : String(wholeTicks ? Math.round(val) : fmtNum(val))), geo, steps));
  const xLabels = dateScaled ? dateScaledXLabelsMarkup(points, x, geo) : foreignSvg(chartXLabelsMarkup(points.map((p) => dateText(p.date)), geo));
  const table = chartTableMarkup(titleText, [t('health.cycle.trends.date'), tableHeader],
    points.map((p) => [dateText(p.date), formatTableValue(p.value)]));

  return html`
    <div class="health-chart-section">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${titleText}</div></div>
      <svg class="chart health-chart" viewBox="0 0 ${W} ${H}" role="img" style=${chartRatioStyle(geo)} aria-label="${titleText}">
        ${grid}
        <g class="health-chart__lines">
          ${area}
          ${polylines}
          ${dots}
        </g>
        ${xLabels}
      </svg>
      ${table}
    </div>`;
}

/**
 * Zykluslänge als Balkendiagramm mit typisch/untypisch-Färbung (Phase 4d,
 * ersetzt das vorherige Linien-/Flächendiagramm) - ein Balken pro Wert macht
 * "wie weicht DIESER Zyklus ab" direkter lesbar als eine Linie, deren Sinn
 * (Anstieg/Abfall) hier ohnehin nicht die eigentliche Aussage ist. Nullbasiert
 * (min=0), nicht um die Daten herum gepolstert wie simpleLineChartMarkup() -
 * ein Balkendiagramm mit verkürzter Achse würde Unterschiede verzerren, eine
 * Linie nicht (siehe dataviz-Anti-Pattern "truncated bar baseline").
 * Dieselbe geteilte Geometrie (chart.js), nur <rect> statt <polyline>+<circle>.
 */
function cycleLengthTrendChartMarkup(trend: Array<{ date: string; days: number }>) {
  const geo = CYCLE_TREND_CHART;
  const { W, H } = geo;
  const { left, right, bottom } = chartScales(geo);
  const n = trend.length;

  // Nullbasiert und rund (C4): 0/10/20/30/40 statt Viertel von max*1,08.
  const { min, max, steps } = niceDomain(0, Math.max(...trend.map((e) => e.days), TYPICAL_CYCLE_RANGE.max));
  const y = (v: number) => chartY(v, min, max, geo);

  // Referenzband für den allgemein üblichen Bereich - dieselbe Klasse/Optik
  // wie das Laborwert-Normband (analyteTrendChartMarkup), keine neue Farbe.
  const yHigh = y(TYPICAL_CYCLE_RANGE.max);
  const yLow = y(TYPICAL_CYCLE_RANGE.min);
  const band = svg`
    <rect class="health-chart__band" x="${left}" y="${yHigh.toFixed(1)}" width="${(right - left).toFixed(1)}" height="${(yLow - yHigh).toFixed(1)}" />
    <line class="health-chart__band-line" x1="${left}" y1="${yHigh.toFixed(1)}" x2="${right}" y2="${yHigh.toFixed(1)}" />
    <line class="health-chart__band-line" x1="${left}" y1="${yLow.toFixed(1)}" x2="${right}" y2="${yLow.toFixed(1)}" />`;

  // Bandskala statt chartX(): das teilt sich eine Geometrie mit den Linien-
  // Charts, deren Punkte am Rand (chartX(0,n) === left) genau auf die
  // Plotgrenze fallen duerfen, weil ein Punkt kein Volumen hat. Ein Balken hat
  // welches - an derselben Stelle zentriert ragt er zur Haelfte seiner Breite
  // ueber die Plotgrenze hinaus (Befund: der erste Balken uebermalte die
  // rechte Haelfte der "10"-Beschriftung, "10" sah wie "1" aus) und beruehrt
  // ohne Abstand die Achse. Jeder Balken bekommt stattdessen eine eigene,
  // gleich breite Bahn (bandWidth); der Balken selbst nimmt nur einen Teil
  // davon ein, der Rest ist Polsterung zu beiden Seiten - auch zu den
  // Plotgrenzen hin, nicht nur zwischen den Balken.
  const bandWidth = (right - left) / n;
  const barW = Math.max(6, Math.min(28, bandWidth * 0.5));
  const xFor = (i: number) => left + bandWidth * (i + 0.5);
  const typicalLabel = (typical: boolean) => t(typical ? 'health.cycle.trends.typical' : 'health.cycle.trends.atypical');

  const bars = trend.map((e, i) => {
    const cx = xFor(i);
    const by = y(e.days);
    const typical = isTypicalCycleLength(e.days);
    const color = typical ? 'var(--module-health)' : 'var(--color-warning)';
    const label = `${dateText(e.date)}: ${t('health.cycle.unit.days', { value: fmtNum(e.days), count: e.days })} (${typicalLabel(typical)})`;
    return svg`<rect class="chart__bar" x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${(bottom - by).toFixed(1)}" rx="2" fill="${color}"><title>${label}</title></rect>`;
  });

  const grid = foreignSvg(chartGridMarkup(min, max, (val, whole) => (whole ? String(Math.round(val)) : fmtNum(val)), geo, steps));
  // Eine eigene Beschriftung statt chartXLabelsMarkup() (dessen "erstes/
  // mittleres/letztes"-Auswahl fuer eine LINIE gedacht ist, deren Punkte
  // zwischen den drei Marken nur den Verlauf, keine eigene Kategorie tragen):
  // ein Balken IST eine eigene Kategorie und will grundsaetzlich sein eigenes
  // Datum darunter. Erst ab mehr Balken, als der 600 Einheiten breite Plot
  // ueberlappungsfrei beschriften kann, duennt eine feste Schrittweite aus -
  // Anfang und Ende bleiben dabei immer beschriftet.
  const MAX_BAR_LABELS = 8;
  const dense = n > MAX_BAR_LABELS;
  const labelStride = dense ? Math.ceil(n / MAX_BAR_LABELS) : 1;
  // Bei wenigen Balken (der Normalfall) darf jedes Label mittig unter seinem
  // eigenen Balken stehen - die Bandpolsterung schuetzt schon vor einem
  // Ueberlauf ueber die Plotgrenze. Erst wenn viele Balken die Baender schmal
  // machen, brauchen die beiden aeussersten Labels wieder den alten
  // Rand-Anker (start/end), sonst liefe der ausgeduennte erste/letzte Wert
  // ueber den Rand hinaus.
  const xLabels = trend.map((e, i) => {
    if (i !== 0 && i !== n - 1 && i % labelStride !== 0) return nothing;
    const anchor = i === 0 ? (dense ? 'start' : 'middle') : i === n - 1 ? (dense ? 'end' : 'middle') : 'middle';
    return svg`<text x="${xFor(i).toFixed(1)}" y="${H - 7}" class="chart__axis" text-anchor="${anchor}">${dateText(e.date)}</text>`;
  });
  const titleText = t('health.cycle.trends.cycleLength');
  const table = chartTableMarkup(titleText, [t('health.cycle.trends.date'), titleText],
    trend.map((e) => [dateText(e.date), `${t('health.cycle.unit.days', { value: fmtNum(e.days), count: e.days })} (${typicalLabel(isTypicalCycleLength(e.days))})`]));
  // Ohne Legende war die Bar-Farbe die einzige Auskunft "typisch/untypisch" -
  // sichtbar nur im Hover-Tooltip, auf einem Touch-Geraet also gar nicht.
  // Dieselbe .cycle-legend-Komponente wie Kalender und Symptom-Haeufigkeit,
  // keine neue Legenden-Optik erfunden.
  const legend = html`
    <div class="cycle-legend">
      <span class="cycle-legend__item"><span class="cycle-legend__swatch" style="background:var(--module-health)"></span>${typicalLabel(true)}</span>
      <span class="cycle-legend__item"><span class="cycle-legend__swatch" style="background:var(--color-warning)"></span>${typicalLabel(false)}</span>
    </div>`;

  return html`
    <div class="health-chart-section">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${titleText}</div></div>
      <p class="health-chart-section__caption">${t('health.cycle.trends.typicalRangeLabel', { min: TYPICAL_CYCLE_RANGE.min, max: TYPICAL_CYCLE_RANGE.max })}</p>
      <svg class="chart health-chart" viewBox="0 0 ${W} ${H}" role="img" style=${chartRatioStyle(geo)} aria-label="${titleText}">
        ${grid}
        ${band}
        ${bars}
        ${xLabels}
      </svg>
      ${legend}
      ${table}
    </div>`;
}

function bbtTrendChartMarkup(series: ReturnType<typeof bbtSeries>) {
  return simpleLineChartMarkup({
    points: series.map((e) => ({ date: e.date, value: e.celsius })),
    titleText: t('health.cycle.bbt.label'),
    formatPointTooltip: (p) => `${dateText(p.date)}: ${fmtNum(p.value, BBT_DECIMALS)} ${t('health.cycle.bbt.celsius')}`,
    formatTableValue: (v) => `${fmtNum(v, BBT_DECIMALS)} ${t('health.cycle.bbt.celsius')}`,
    tableHeader: t('health.cycle.bbt.label'),
    // BBT-Spannen liegen typischerweise unter 1 °C - hier ist die Nachkommastelle
    // die eigentliche Auskunft, nicht Pseudo-Präzision (siehe chart.js-Kommentar).
    formatTick: (val) => fmtNum(val, BBT_DECIMALS),
    // A-7: Messungen liegen selten an jedem Tag vor - datumsproportional statt
    // indexbasiert, sonst zeigt eine 30-Tage-Erfassungspause dieselbe Steigung
    // wie ein Ein-Tage-Abstand.
    dateScaled: true,
  });
}

/**
 * Symptom-Häufigkeit je Phase als gestapelte Anteilsbalken (DESIGN.md: ein
 * Verhältnis als Anteil am Element via flex-grow, eine Bahn, die Farbe traegt
 * die Fuellung) - Top 8 nach Gesamthäufigkeit, damit die Liste nicht alle
 * 20 Presets zeigt, auch wenn sie irgendwann alle mal vorkamen.
 */
/**
 * Schweregrad-Verlauf eines Symptoms (Phase 4b) - dieselbe simpleLineChartMarkup()-
 * Geometrie wie Zykluslänge/BBT, nur mit 1-3 statt Tagen/Grad als Werteachse.
 *
 * A-8: `yDomain: [1, 3]` fixiert die Achse auf die ECHTEN Grenzen der Skala -
 * ohne das verschluckte simpleLineChartMarkup()s 10%-Polsterung die Randwerte
 * 1 und 3 (nur "2" landete zufällig auf einer der 5 Gitterlinien). Die
 * Tick-Beschriftung zeigt die Intensitäts-WÖRTER ("Leicht"/"Mäßig"/"Stark",
 * dieselben wie symptomIntensityLabelKey() im Tooltip/der Tabelle) statt der
 * nackten Zahl 1-3 - eine ordinale Skala ohne Einheit ist als Wort auf Anhieb
 * lesbar, eine Zahl bräuchte eine zusätzliche Legende dafür. Wie breit die
 * Wörter sind, entscheidet die Sprache ("Mäßig" 36px, "Umiarkowane" 78px):
 * den Platz dafür misst `watchChartGutters()` (utils/chart.ts, #1722).
 */
function symptomIntensityTrendChartMarkup(trend: ReturnType<typeof symptomIntensityTrend>, symptomLabel: string) {
  return simpleLineChartMarkup({
    points: trend.map((e) => ({ date: e.date, value: e.intensity })),
    titleText: symptomLabel,
    formatPointTooltip: (p) => `${dateText(p.date)}: ${t(symptomIntensityLabelKey(p.value)!)}`,
    formatTableValue: (v) => t(symptomIntensityLabelKey(v)!),
    tableHeader: t('health.cycle.trends.severity'),
    formatTick: (val) => (Number.isInteger(val) && val >= 1 && val <= 3 ? t(symptomIntensityLabelKey(val)!) : ''),
    yDomain: [1, 3],
  });
}

/**
 * Der Satz eines Zyklustag-Musters, OHNE das Raster - eigene Funktion, damit
 * die Symptom-Chips im Kalenderabschnitt (symptomLikelihoodMarkup()) denselben
 * Satz wie das Trends-Aufklappelement (symptomCyclePatternMarkup()) zeigen
 * koennen, statt einer zweiten, parallel gepflegten Formulierung.
 *
 * "N Tage vor der Periode" ist konkreter als "in der Lutealphase" und gewinnt
 * deshalb, wenn typicalDaysBeforePeriod ein echtes Muster gefunden hat (mind.
 * 2 Zyklen mit demselben Wert - siehe symptomCyclePattern()). Sonst faellt es
 * auf die grobe Phasen-Aussage zurueck, die immer verfuegbar ist, sobald das
 * Symptom ueberhaupt einmal vorkam; ganz ohne Vorkommen (totalCount>=2, aber
 * kein Treffer) bleibt die "kam nicht wieder vor"-Aussage der einzige Fall
 * ohne echtes Muster.
 */
function symptomCyclePatternSentence(pattern: ReturnType<typeof symptomCyclePattern>, symptomLabel: string) {
  if (pattern.totalCount < 2) return '';
  const phaseLabel = pattern.mostCommonPhase ? t(SYMPTOM_PHASE_LABEL_KEYS[pattern.mostCommonPhase]) : null;
  return pattern.typicalDaysBeforePeriod != null
    ? t('health.cycle.trends.cyclePatternDaysBefore', { symptom: symptomLabel, days: pattern.typicalDaysBeforePeriod })
    : phaseLabel
      ? t('health.cycle.trends.cyclePatternSentence', { symptom: symptomLabel, phase: phaseLabel, occurred: pattern.occurredCount, total: pattern.totalCount })
      : t('health.cycle.trends.cyclePatternNone', { symptom: symptomLabel, total: pattern.totalCount });
}

/**
 * Zyklustag-Muster eines Symptoms (Phase 4c) - Satz + kompaktes Raster (ein
 * Balken je Zyklus, Tageszellen phasengefaerbt, Ring um die Zelle markiert
 * ein tatsaechliches Vorkommen). Kein eigener Farbcode fuer "Treffer" - eine
 * Umrandung bleibt auch fuer Farbfehlsichtige von der Fuellfarbe unterscheidbar,
 * ausserdem traegt title="" denselben Zyklustag als Text.
 */
function symptomCyclePatternMarkup(pattern: ReturnType<typeof symptomCyclePattern>, symptomLabel: string) {
  if (pattern.totalCount < 2) return nothing;
  const sentence = symptomCyclePatternSentence(pattern, symptomLabel);

  const rows = pattern.cycles.map((c) => {
    const cells = c.phaseByDay.map((phase, i) => {
      const day = i + 1;
      const hit = c.occurredOnDays.includes(day);
      return html`<span class="cycle-pattern-grid__cell${hit ? ' cycle-pattern-grid__cell--hit' : ''}" style="background:${SYMPTOM_PHASE_COLOR[phase]}" title="${t('health.cycle.ring.cycleDay', { day })}"></span>`;
    });
    return html`
      <div class="cycle-pattern-grid__row">
        <span class="cycle-pattern-grid__label">${dateText(c.cycleStart)}</span>
        <div class="cycle-pattern-grid__days">${cells}</div>
      </div>`;
  });

  return html`
    <div class="cycle-pattern">
      <p class="cycle-pattern__sentence">${sentence}</p>
      <div class="cycle-pattern-grid">${rows}</div>
    </div>`;
}

function symptomFrequencyChartMarkup(freq: PhaseFrequencyRow[], dayLogs: CycleDayLogRow[], periods: CyclePeriodRow[], settings: CycleSettingsValues) {
  const top = freq.slice(0, 8);
  const legend = Object.keys(SYMPTOM_PHASE_COLOR).map((key) => html`
    <span class="cycle-legend__item"><span class="cycle-legend__swatch" style="background:${SYMPTOM_PHASE_COLOR[key]}"></span>${t(SYMPTOM_PHASE_LABEL_KEYS[key])}</span>`);

  const rows = top.map((row) => {
    const label = symptomType(row.key)?.labelKey ? t(symptomType(row.key)!.labelKey) : row.key;
    const segs = Object.keys(SYMPTOM_PHASE_COLOR)
      .map((key) => ({ key, count: row[key as PhaseKey] || 0 }))
      .filter((s) => s.count > 0)
      .map((s) => html`<span class="cycle-symptom-row__seg" style="--seg-share:${s.count};background:${SYMPTOM_PHASE_COLOR[s.key]}" title="${`${t(SYMPTOM_PHASE_LABEL_KEYS[s.key])}: ${fmtNum(s.count)}`}"></span>`)
      ;
    // Schweregrad-Punkte (Phase 4b): dieselbe Punkt-Komponente wie im Tages-Log-
    // Editor, gerundet auf die naechste Stufe - "nicht gradiert" zeigt bewusst
    // keine Punkte statt einer erfundenen Nullstufe.
    const dots = row.avgIntensity != null ? symptomIntensityDotsHTML(Math.round(row.avgIntensity)) : nothing;
    // EIN Aufklapper statt zwei getrennter ("Schweregrad-Verlauf" +
    // "Zyklustag-Muster") - acht Symptomzeilen mit je zwei Disclosures waren
    // eine Wand. Reihenfolge innen: Muster-Satz, Muster-Raster, dann
    // Schweregrad-Chart (symptomCyclePatternMarkup() liefert Satz+Raster
    // bereits als EIN Block, siehe dort).
    const trend = symptomIntensityTrend(dayLogs, row.key);
    const trendChart = trend.length >= 2 ? symptomIntensityTrendChartMarkup(trend, label) : nothing;
    const pattern = symptomCyclePattern(dayLogs, periods, settings, row.key);
    const patternMarkup = symptomCyclePatternMarkup(pattern, label);
    const detailsInner = [patternMarkup, trendChart].filter((part) => part !== nothing);
    const details = detailsInner.length
      ? advancedSectionTemplate(detailsInner, { label: t('health.cycle.trends.details') })
      : nothing;
    return html`
      <div class="cycle-symptom-row">
        <div class="cycle-symptom-row__head">
          <span class="cycle-symptom-row__name">${label}${dots}</span>
          <strong>${fmtNum(row.total)}</strong>
        </div>
        <div class="cycle-symptom-row__track">${segs}</div>
        ${details}
      </div>`;
  });

  return html`
    <div class="health-chart-section">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${t('health.cycle.trends.symptomFrequency')}</div></div>
      <div class="cycle-legend">${legend}</div>
      <div class="cycle-symptom-list">${rows}</div>
    </div>`;
}

/**
 * Gefühls-Häufigkeit je Phase - dieselbe gestapelte-Anteilsbalken-
 * Darstellung wie symptomFrequencyChartMarkup() (.cycle-symptom-row wird 1:1
 * wiederverwendet), nur über feelingFrequencyByPhase() und MOOD_TYPES statt
 * SYMPTOM_TYPES. Top 6 (statt 8 bei Symptomen) - MOOD_TYPES hat ohnehin nur 7
 * Presets, mehr als 6 wäre kaum eine Kürzung. Kein Aufklapper je Zeile (anders
 * als bei Symptomen): weder ein Schweregrad-Verlauf (Gefühle sind ungraduiert)
 * noch ein Zyklustag-Muster ist hier v1-Scope.
 */
function feelingFrequencyChartMarkup(freq: PhaseFrequencyRow[]) {
  const top = freq.slice(0, 6);
  const legend = Object.keys(SYMPTOM_PHASE_COLOR).map((key) => html`
    <span class="cycle-legend__item"><span class="cycle-legend__swatch" style="background:${SYMPTOM_PHASE_COLOR[key]}"></span>${t(SYMPTOM_PHASE_LABEL_KEYS[key])}</span>`);

  const rows = top.map((row) => {
    const preset = moodType(row.key);
    const label = preset ? t(preset.labelKey) : row.key;
    const icon = preset ? html`<i data-lucide="${preset.icon}" class="icon-sm cycle-symptom-row__icon" aria-hidden="true"></i>` : nothing;
    const segs = Object.keys(SYMPTOM_PHASE_COLOR)
      .map((key) => ({ key, count: row[key as PhaseKey] || 0 }))
      .filter((s) => s.count > 0)
      .map((s) => html`<span class="cycle-symptom-row__seg" style="--seg-share:${s.count};background:${SYMPTOM_PHASE_COLOR[s.key]}" title="${`${t(SYMPTOM_PHASE_LABEL_KEYS[s.key])}: ${fmtNum(s.count)}`}"></span>`)
      ;
    return html`
      <div class="cycle-symptom-row">
        <div class="cycle-symptom-row__head">
          <span class="cycle-symptom-row__name">${icon}${label}</span>
          <strong>${fmtNum(row.total)}</strong>
        </div>
        <div class="cycle-symptom-row__track">${segs}</div>
      </div>`;
  });

  return html`
    <div class="health-chart-section">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${t('health.cycle.trends.feelingFrequency')}</div></div>
      <div class="cycle-legend">${legend}</div>
      <div class="cycle-symptom-list">${rows}</div>
    </div>`;
}

/**
 * B-3: Blutungslast je abgeschlossenem Zyklus als Balkendiagramm - dieselbe
 * Balken-Geometrie wie cycleLengthTrendChartMarkup() (Nullbasis, eigene
 * Datums-Beschriftung je Balken, Ausdünnung ab MAX_BAR_LABELS), aber ohne
 * dessen Typisch/Atypisch-Referenzband: es gibt keinen "allgemein üblichen"
 * Blutungslast-Bereich wie TYPICAL_CYCLE_RANGE bei der Zykluslänge - eine
 * erfundene Referenz wäre unbegründet. `trend` kommt aus periodFlowLoad()
 * (health-cycle/), nur für Perioden mit mindestens einem Flow-Log.
 */
function flowLoadTrendChartMarkup(trend: FlowLoadPoint[]) {
  const geo = CYCLE_TREND_CHART;
  const { W, H } = geo;
  const { left, right, bottom } = chartScales(geo);
  const n = trend.length;

  const { min, max, steps } = niceDomain(0, Math.max(...trend.map((e) => e.load)));
  const y = (v: number) => chartY(v, min, max, geo);

  const bandWidth = (right - left) / n;
  const barW = Math.max(6, Math.min(28, bandWidth * 0.5));
  const xFor = (i: number) => left + bandWidth * (i + 0.5);

  const bars = trend.map((e, i) => {
    const cx = xFor(i);
    const by = y(e.load);
    // Last-Wert nennt beides, den rohen Wert UND die Basis (Anzahl geloggter
    // Tage, via die schon bestehende health.cycle.unit.days-Pluralform) - eine
    // Last aus 2 geloggten Tagen ist etwas anderes als dieselbe Last aus 5,
    // das darf im Hover/der Tabelle nicht verschwinden.
    const daysText = t('health.cycle.unit.days', { value: fmtNum(e.loggedDays), count: e.loggedDays });
    const label = `${dateText(e.date)}: ${t('health.cycle.trends.flowLoadValue', { load: fmtNum(e.load, { maximumFractionDigits: 0 }), days: daysText })}`;
    return svg`<rect class="chart__bar" x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${(bottom - by).toFixed(1)}" rx="2" fill="var(--module-health)"><title>${label}</title></rect>`;
  });

  const grid = foreignSvg(chartGridMarkup(min, max, (val, whole) => (whole ? String(Math.round(val)) : fmtNum(val)), geo, steps));
  const MAX_BAR_LABELS = 8;
  const dense = n > MAX_BAR_LABELS;
  const labelStride = dense ? Math.ceil(n / MAX_BAR_LABELS) : 1;
  const xLabels = trend.map((e, i) => {
    if (i !== 0 && i !== n - 1 && i % labelStride !== 0) return nothing;
    const anchor = i === 0 ? (dense ? 'start' : 'middle') : i === n - 1 ? (dense ? 'end' : 'middle') : 'middle';
    return svg`<text x="${xFor(i).toFixed(1)}" y="${H - 7}" class="chart__axis" text-anchor="${anchor}">${dateText(e.date)}</text>`;
  });

  const titleText = t('health.cycle.trends.flowLoad');
  const table = chartTableMarkup(titleText, [t('health.cycle.trends.date'), t('health.cycle.trends.flowLoadColumn')],
    trend.map((e) => {
      const daysText = t('health.cycle.unit.days', { value: fmtNum(e.loggedDays), count: e.loggedDays });
      return [dateText(e.date), t('health.cycle.trends.flowLoadValue', { load: fmtNum(e.load, { maximumFractionDigits: 0 }), days: daysText })];
    }));

  return html`
    <div class="health-chart-section">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${titleText}</div></div>
      <p class="health-chart-section__caption">${t('health.cycle.trends.flowLoadCaption')}</p>
      <svg class="chart health-chart" viewBox="0 0 ${W} ${H}" role="img" style=${chartRatioStyle(geo)} aria-label="${titleText}">
        ${grid}
        ${bars}
        ${xLabels}
      </svg>
      ${table}
    </div>`;
}

/**
 * B-4: ruhiger, nicht-alarmistischer Hinweis, wenn heavyBleedingSignal()
 * (health-cycle/) ein wiederholtes Muster findet - Ton/Optik wie der
 * bestehende Disclaimer (.health-disclaimer, kein Warnfarbton), Mustersprache
 * statt Diagnose. Der allgemeine "kein Medizinprodukt"-Disclaimer steht schon
 * im Footer der Seite (cycleFooterMarkup(), außerhalb dieses Bereichs) - kein
 * zweiter hier nötig, nur der zusätzliche eine Satz.
 */
function heavyBleedingHintMarkup(signal: false | 'heavy' | 'long') {
  if (!signal) return nothing;
  const key = signal === 'heavy' ? 'health.cycle.trends.heavyBleedingHintHeavy' : 'health.cycle.trends.heavyBleedingHintLong';
  return html`<p class="health-disclaimer">${t(key)}</p>`;
}

/**
 * Kompakte Schmerz-Kachel am ANFANG des Trends-Bereichs (eine Kachel,
 * kein Chart) - painSummary() (health-cycle/) liefert die drei Zahlen
 * bereits fertig gerechnet, hier nur Layout/i18n. `avgPainDaysPerCycle`/
 * `avgIntensity` können `null` sein (noch keine abgeschlossenen Zyklen bzw.
 * keine gradierte Auswahl) - dann steht ein "-" statt einer erfundenen Zahl.
 */
function painSummaryTileMarkup(summary: ReturnType<typeof painSummary>) {
  if (!summary) return nothing;
  const avgDaysText = summary.avgPainDaysPerCycle != null ? fmtNum(summary.avgPainDaysPerCycle) : '-';
  const intensityText = summary.avgIntensity != null ? fmtNum(summary.avgIntensity, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '-';
  return html`
    <div class="health-chart-section cycle-pain-tile">
      <div class="health-chart-section__head"><div class="health-chart-section__title">${t('health.cycle.trends.painTitle')}</div></div>
      <div class="cycle-pain-tile__stats">
        <div class="cycle-pain-tile__stat">
          <span class="cycle-pain-tile__value">${fmtNum(summary.currentCyclePainDays, { maximumFractionDigits: 0 })}</span>
          <span class="cycle-pain-tile__label">${t('health.cycle.trends.painCurrentCycleLabel')}</span>
        </div>
        <div class="cycle-pain-tile__stat">
          <span class="cycle-pain-tile__value">${avgDaysText}</span>
          <span class="cycle-pain-tile__label">${t('health.cycle.trends.painAvgPerCycleLabel')}</span>
        </div>
        <div class="cycle-pain-tile__stat">
          <span class="cycle-pain-tile__value">${intensityText}</span>
          <span class="cycle-pain-tile__label">${t('health.cycle.trends.painAvgIntensityLabel')}</span>
        </div>
      </div>
    </div>`;
}

/**
 * Symptom-Wahrscheinlichkeit (Phase 4e; v2 Nutzer-Feedback: aus den Trends IN
 * den Kalenderabschnitt umgezogen - direkt unter der Kalender-Legende, statt
 * ganz unten auf der Seite, wo die einzige sichtbare Wirkung (die Marker) weit
 * oben passierte und ein Chip-Tap wie ein No-op wirkte). Symptom-Wahl treibt
 * weiterhin einen "heute wahrscheinlich"-Hinweis und das Overlay auf dem
 * Monatskalender (siehe cycleCalendarMarkup). Die Auswahl selbst ist EIN
 * globaler UI-Zustand (cycle.likelihoodSymptom), kein Prop dieser Funktion,
 * weil sie den Kalender an anderer Stelle auf der Seite mitbestimmt.
 *
 * Nur Symptome mit genug betrachtbarer Zyklus-Historie (dieselbe
 * MIN_HISTORY_GAPS-Schwelle wie Phase 0/4e) UND mindestens einem
 * tatsaechlichen Vorkommen erscheinen im Wahl-Chips - ein Chip, der immer
 * "zu wenig Daten" sagt, waere kein nuetzlicher Chip.
 *
 * Direkt unter den Chips: derselbe Muster-Satz wie im Trends-Aufklapper
 * (symptomCyclePatternSentence(), keine zweite Formulierung) - das macht eine
 * Auswahl endlich sichtbar wirksam, auch ohne erst zum Kalender hochzuscrollen.
 * candidates garantiert bereits totalCount>=2, der Satz ist also nie leer.
 */
export function symptomLikelihoodMarkup() {
  const settings = cycleSettings();
  const candidates = SYMPTOM_TYPES.filter((s) => {
    const p = symptomCyclePattern(cycle.logs, cycle.periods, settings, s.value);
    return p.totalCount >= MIN_HISTORY_GAPS && p.occurredCount > 0;
  });
  if (!candidates.length) return nothing;

  const selected = candidates.some((s) => s.value === cycle.likelihoodSymptom) ? cycle.likelihoodSymptom : null;
  const chips = candidates.map((s) => html`
    <button type="button" class="health-choice" data-likelihood-symptom="${s.value}" aria-pressed="${s.value === selected}">${t(s.labelKey)}</button>`);

  const selectedType = selected ? symptomType(selected) : null;
  const sentence = selectedType
    ? symptomCyclePatternSentence(symptomCyclePattern(cycle.logs, cycle.periods, settings, selected!), t(selectedType.labelKey))
    : '';

  return html`
    <div class="cycle-likelihood">
      <p class="cycle-likelihood__caption">${t('health.cycle.calendar.likelihoodCaption')}</p>
      <div class="cycle-likelihood__picker" role="group" aria-label="${t('health.cycle.calendar.likelihoodTitle')}">${chips}</div>
      ${sentence ? html`<p class="cycle-pattern__sentence cycle-likelihood__sentence">${sentence}</p>` : nothing}
    </div>`;
}

export function cycleTrendsMarkup() {
  const lengthTrend = cycleLengthTrend(cycle.periods);
  const settings = cycleSettings();
  const symptomFreq = symptomFrequencyByPhase(cycle.logs, cycle.periods, settings);
  const feelingFreq = feelingFrequencyByPhase(cycle.logs, cycle.periods, settings);
  const bbt = bbtSeries(cycle.logs);

  // B-3: Blutungslast NUR für abgeschlossene Perioden mit mindestens einem
  // Flow-Log (periodFlowLoad() liefert sonst null) - eine laufende Episode ist
  // noch nicht fertig geloggt, ein Balken dafür wäre eine Zwischenmeldung, kein
  // abgeschlossener Wert.
  const { avgPeriod } = cycleStats(cycle.periods, settings, todayKey());
  const flowLoadTrend = sortPeriodsAsc(cycle.periods)
    .filter((p) => p.end_date)
    .map((p) => {
      const load = periodFlowLoad(p, cycle.logs, avgPeriod);
      return load ? { date: p.start_date, ...load } : null;
    })
    .filter(Boolean) as FlowLoadPoint[];

  const heavySignal = heavyBleedingSignal(cycle.periods, cycle.logs);
  const pain = painSummary(cycle.logs, cycle.periods, settings, todayKey());

  const sections = [
    painSummaryTileMarkup(pain),
    lengthTrend.length >= 2 ? cycleLengthTrendChartMarkup(lengthTrend) : nothing,
    flowLoadTrend.length >= 2 ? flowLoadTrendChartMarkup(flowLoadTrend) : nothing,
    heavyBleedingHintMarkup(heavySignal),
    symptomFreq.length ? symptomFrequencyChartMarkup(symptomFreq, cycle.logs, cycle.periods, settings) : nothing,
    feelingFreq.length ? feelingFrequencyChartMarkup(feelingFreq) : nothing,
    bbt.length >= 2 ? bbtTrendChartMarkup(bbt) : nothing,
  ].filter((section) => section !== nothing);

  // Kein leerer Abschnitt: ohne genug Historie für auch nur EINEN Trend
  // gibt es hier nichts zu zeigen - der Haupt-Leerzustand deckt das schon.
  if (!sections.length) return nothing;

  return html`
    <section class="cycle-trends">
      <h3 class="cycle-section__title u-section-title">${t('health.cycle.trends.title')}</h3>
      ${sections}
    </section>`;
}
