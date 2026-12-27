/**
 * The axis chart of a vital.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing, svg, type TemplateResult } from 'lit-html';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { foreign, foreignSvg, type Markup } from '/utils/lit-draw.ts';
import { CHART, chartScales, chartXLabelsMarkup, niceDomain } from '/utils/chart.ts';
import { widenToSpan } from '/utils/health-vitals.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { fmtChannelValue, vitalValueText, type VitalAxis, type VitalMetric } from '../format.ts';
import { CHANNEL_COLORS, chartGridFor, chartRatioStyle, vitalPointLabel, type ChannelKey, type ChartGeo, type VitalSeries, type VitalSeriesMark } from '../charts.ts';
import { chartTableMarkup } from '../ui-parts.ts';

/**
 * Die Kurve einer Messart. EINE ACHSE JE EINHEIT (R21, Critique 2026-10-21, D6):
 * eine Messart mit `axes` (Blutdruck: Systole und Diastole in mmHg, der Puls in
 * Schlaegen je Minute) zeichnet je Achse ein eigenes Diagramm untereinander.
 * Der Puls stand auf der mmHg-Achse und teilte sich deren Skala - eine Zahl
 * ohne gemeinsamen Massstab.
 */
export function chartMarkup(metric: VitalMetric, series: VitalSeries, geo: ChartGeo = CHART) {
  const axes: VitalAxis[] = metric.axes ?? [{ channels: metric.channels.map((_, idx) => idx) }];
  const charts = axes.map((axis, i) => axisChartMarkup(metric, series, geo, axis, { primary: i === 0 }));
  return html`${charts}`;
}

/** Die Einheit, die an der Achse steht (R21, D6): Dauer in Stunden, Stufe ohne. */
function axisUnitText(metric: VitalMetric, series: VitalSeries, axis: VitalAxis) {
  if (axis.unit) return axis.unit;
  if (metric?.format === 'duration') return t('health.duration.unitH');
  if (metric?.format === 'scale') return '';
  return series.latest?.unit || metric.units?.[0] || '';
}

/** Uhrzeit einer Messung (Wanduhr aus `measured_at`, ohne Zone). */
export function readingTime(reading: { measured_at?: string | null } | null) {
  const hhmm = /T(\d{2}:\d{2})/.exec(String(reading?.measured_at ?? ''))?.[1];
  return hhmm ? formatTime(hhmm) : '';
}

/** Wie eine einzelne Messung im Diagramm heisst: am Tag die Uhrzeit, sonst Tag und Uhrzeit. */
function readingLabel(series: VitalSeries, reading: VitalSeriesMark) {
  const time = readingTime(reading);
  if (series.gran === 'hour') return time;
  return time ? `${dateText(reading.date)} ${time}` : dateText(reading.date);
}

/** Der Wert eines Buckets: das Mittel, bei mehreren verschiedenen Werten mit seiner Spanne. */
function bucketValueText(metric: VitalMetric, point: VitalSeriesMark, key: ChannelKey) {
  const lo = point.min?.[key];
  const hi = point.max?.[key];
  const mean = fmtChannelValue(metric, point[key]);
  if (lo === null || lo === undefined || hi === null || hi === undefined || !(hi > lo)) return mean;
  return t('health.vitals.bandValue', { mean, low: fmtChannelValue(metric, lo), high: fmtChannelValue(metric, hi) });
}

function axisChartMarkup(metric: VitalMetric, series: VitalSeries, geo: ChartGeo, axis: VitalAxis, { primary = true } = {}) {
  const pts = series.points;
  const readingsAll = series.readings ?? [];
  // DIE TAGESANSICHT (#1699): eine Stundenachse, jede Messung an ihrer Uhrzeit.
  const hourly = series.gran === 'hour';
  /* DER BLUTDRUCK IST EIN BALKEN JE MESSUNG (#1798): von diastolisch bis
   * systolisch, statt zweier Kurven, die wie unabhaengige Reihen lasen. Im
   * Jahr steht je Monat ein Balken zwischen den Mittelwerten - eine Messung
   * je Balken waeren dort hunderte Striche. */
  const bars = metric.format === 'pair' && axis.channels.includes(0) && axis.channels.includes(1);

  // Aktive Kanäle: die dieser Achse, die im Zeitraum mindestens einen Wert tragen.
  const channels = axis.channels
    .map((idx) => ({ key: metric.channels[idx] as ChannelKey, idx }))
    .filter(({ key }) => pts.some((p) => p[key] !== null));
  // Eine zweite Achse ohne Werte (Blutdruck ohne Puls) entfaellt still; nur
  // die erste sagt, dass es nichts zu zeichnen gibt.
  if (!channels.length) {
    return primary ? html`${foreign(emptyHintHTML(t('health.vitals.noData'), { className: 'health-chart-empty' }))}` : nothing;
  }
  const hasValue = (r: Record<ChannelKey, number | null>) => channels.some(({ key }) => r[key] !== null && r[key] !== undefined);

  // Was gezeichnet wird: Messungen (Tag, Blutdruck-Balken) oder Buckets.
  const marks: VitalSeriesMark[] = hourly || (bars && series.gran !== 'month')
    ? readingsAll.filter(hasValue)
    : pts.map((p, i) => ({ ...p, index: i, bucket: true })).filter(hasValue);

  // Weniger als zwei Buckets ergeben keine Kurve - dann ein ehrlicher
  // Low-Data-Hinweis statt eines einzelnen Punkts im Leerraum. Am Tag ist die
  // eine Messung genau die Auskunft, und zwei Blutdruck-Balken eines Tages
  // stehen fuer sich.
  const enough = hourly ? marks.length >= 1
    : bars ? marks.length >= 2
      : pts.filter(hasValue).length >= 2;
  if (!enough) {
    return primary ? html`${foreign(emptyHintHTML(t('health.vitals.sparse'), { className: 'health-chart-empty' }))}` : nothing;
  }

  const unit = axisUnitText(metric, series, axis);
  // Die Achse traegt auch die Raender der Tagesbaender - sonst schnitte sie
  // die 190 ab, die das Band gerade zeigen soll.
  const allValues = channels.flatMap(({ key }) => (marks[0]?.bucket
    ? marks.flatMap((p) => [p[key], p.min?.[key], p.max?.[key]])
    : marks.map((r) => r[key]))).filter((v) => v !== null && v !== undefined);
  let min: number;
  let max: number;
  let steps = 4;
  if (metric.domain) {
    // Feste Skala: keine Polsterung, die Grenzen sind die Aussage.
    ({ min, max } = metric.domain);
  } else {
    // Runde Achsenwerte (C4): 50/75/100/125/150 statt 126/108/91/73/55. Die
    // Luft, die die 10-%-Polsterung gab, kommt jetzt aus dem runden Schritt.
    // Vorher die Mindestspanne der Messart (R21, D6): drei Werte zwischen 88
    // und 90 standen sonst auf einer Achse in 0,5er-Schritten.
    const span = axis.minSpan ?? metric.minSpan?.[unit] ?? 0;
    const { lo, hi } = widenToSpan(Math.min(...allValues), Math.max(...allValues), span, { ceiling: metric.ceiling });
    ({ min, max, steps } = niceDomain(lo, hi));
  }

  // Die Hoehe kommt aus den Plotgrenzen, die `chartScales(geo)` WIRKLICH
  // liefert: Gitter, Achse und Kurve teilen damit immer dieselbe Flaeche.
  const { W } = geo;
  const { left, right, top, bottom } = chartScales(geo);
  const H = bottom + geo.PAD_B;
  /* DIE X-ACHSE IST DER ZEITRAUM, NICHT DIE DATENSPANNE (Re-Critique
   * 2026-09-27, C4). Hier wurde die Achse auf den ersten und letzten Bucket mit
   * Wert geklemmt: Messungen vom 09.09. und 20.09. standen an den Plotkanten,
   * waehrend der Kopf "01.09.2026 - 30.09.2026" sagte - die Kurve behauptete
   * einen Monat, den sie nicht zeigte. Die Buckets sind luekenlos (jeder Tag,
   * jeder Monat), ihr Index IST die Zeit; also spannt die Achse alle. Am Tag
   * ist die Achse 00:00 bis 24:00. */
  const xBucket = (i: number) => left + (pts.length <= 1 ? 0 : (i * (right - left)) / (pts.length - 1));
  const xOf = hourly
    ? (r: VitalSeriesMark) => left + (Math.min(1440, Math.max(0, r.minutes!)) / 1440) * (right - left)
    : (r: VitalSeriesMark) => xBucket(r.index);
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const labelOf = (m: VitalSeriesMark) => (m.bucket ? vitalPointLabel(series, m) : readingLabel(series, m));

  let area: Markup = nothing;
  let seriesSvg: Markup | Markup[] = nothing;
  /* DIE ENDEN DES BALKENS STEHEN UEBER DEM DIAGRAMM, NICHT IM PLOT (#2538).
   * "Systolisch"/"Diastolisch" standen links der letzten Balkengruppe und
   * liefen im dichten Monat ueber die Balken der Vortage; der Puls trug seinen
   * Namen ueber dem letzten Punkt, obwohl er allein auf eigener Achse steht.
   * Die Schrift ist fest 12px, die Geometrie skaliert - wo ein Name keine
   * Marke trifft, weiss das Markup nicht. Eine Zeile im Abschnittskopf
   * (`.health-chart-section__caption`) trifft nie eine. */
  let barKey: Markup = nothing;

  if (bars) {
    /* Mehrere Messungen eines Tages stehen NEBENEINANDER um ihren Tag, in der
     * Reihenfolge der Uhrzeit - nicht uebereinander, wo die zweite die erste
     * verdeckte. Der Abstand bleibt innerhalb des Tages. */
    const color = CHANNEL_COLORS[0];
    const [sysKey, diaKey] = [metric.channels[0] as ChannelKey, metric.channels[1] as ChannelKey];
    const step = pts.length > 1 ? (right - left) / (pts.length - 1) : right - left;
    const perBucket = new Map();
    for (const m of marks) perBucket.set(m.index, (perBucket.get(m.index) ?? 0) + 1);
    const seen = new Map();
    let hasBar = false;
    const pieces = marks.map((m) => {
      let px = xOf(m);
      const n = hourly ? 1 : perBucket.get(m.index);
      const gap = Math.min(12, step / (n + 1));
      if (!hourly) {
        const k = seen.get(m.index) ?? 0;
        seen.set(m.index, k + 1);
        // Die Gruppe rueckt an den Plotkanten als Ganzes nach innen; einzeln
        // geklemmt lagen die Balken des letzten Tages uebereinander.
        const half = ((n - 1) / 2) * gap;
        const center = Math.min(right - half, Math.max(left + half, px));
        px = center + (k - (n - 1) / 2) * gap;
      }
      const sys = m[sysKey];
      const dia = m[diaKey];
      const title = `${t(metric.labelKey)} · ${labelOf(m)}: ${sys !== null && dia !== null ? vitalValueText(metric, m) : fmtChannelValue(metric, sys ?? dia)}${unit ? ` ${unit}` : ''}`;
      const x1 = px.toFixed(1);
      if (sys === null || dia === null) {
        // Ein Wert ohne Paar faellt auf einen Punkt zurueck.
        return svg`<circle class="health-chart__bp-point" cx="${x1}" cy="${y((sys ?? dia)!).toFixed(1)}" r="3.5" fill="${color}"><title>${title}</title></circle>`;
      }
      // Stehen mehrere Balken an einem Tag, werden sie schmaler statt sich zu beruehren.
      const width = n > 1 ? Math.max(2, Math.min(6, gap / 2)) : 6;
      hasBar = true;
      return svg`<line class="health-chart__bp" x1="${x1}" x2="${x1}" y1="${y(Math.max(sys, dia)).toFixed(1)}" y2="${y(Math.min(sys, dia)).toFixed(1)}" stroke="${color}" stroke-width="${width.toFixed(1)}"><title>${title}</title></line>`;
    });
    if (hasBar) {
      barKey = html`<p class="health-chart-section__caption">${t('health.vitals.barKey')}</p>`;
    }
    seriesSvg = pieces;
  } else {
    // Flächenfüllung nur bei Einzelkanal-Metriken (Gewicht, Glukose …) und
    // nicht am Tag: dort sind es einzelne Messungen, keine Verlaufsflaeche.
    if (!hourly && channels.length === 1 && metric.channels.length === 1) {
      const key = channels[0].key;
      const vp = marks.filter((m) => m[key] !== null);
      if (vp.length >= 2) {
        const spine = vp.map((m) => `${xOf(m).toFixed(1)},${y(m[key]!).toFixed(1)}`).join(' ');
        const x0 = xOf(vp[0]).toFixed(1);
        const x1 = xOf(vp[vp.length - 1]).toFixed(1);
        area = svg`<polygon class="health-chart__area" points="${x0},${bottom.toFixed(1)} ${spine} ${x1},${bottom.toFixed(1)}" />`;
      }
    }

    /* Jede Kurve steht allein auf ihrer Achse (R21, D6: der Puls unter dem
     * Blutdruck): die Ueberschrift und die Einheit an der Achse nennen sie,
     * ein Name im Plot verdeckte nur den letzten Tag (#2538). */
    seriesSvg = channels.map(({ key, idx }, pos) => {
      // Die Farbe zaehlt je ACHSE (R24, G5 P3-2): der Puls steht seit R21 auf
      // eigener Achse und trug als dritter Kanal Amber - eine fremde Farbe fuer
      // eine einzelne Kurve. Allein auf seiner Achse traegt er den Modulton.
      const color = CHANNEL_COLORS[pos % CHANNEL_COLORS.length];
      const chName = metric.channelLabelKeys?.[idx] ? t(metric.channelLabelKeys[idx]) : t(metric.labelKey);
      const linePts: string[] = [];
      const dots: TemplateResult[] = [];
      const bands: TemplateResult[] = [];
      marks.forEach((m) => {
        if (m[key] === null || m[key] === undefined) return;
        const px = xOf(m).toFixed(1);
        const py = y(m[key]).toFixed(1);
        linePts.push(`${px},${py}`);
        /* DAS TAGESBAND (#1699): vom kleinsten zum groessten Wert des Buckets,
         * das Mittel als Punkt darauf. Bei einer einzigen Messung faellt es
         * auf den Punkt zusammen und entfaellt - das Diagramm sieht dann aus
         * wie vorher. */
        const lo = m.bucket ? m.min?.[key] : null;
        const hi = m.bucket ? m.max?.[key] : null;
        if (lo !== null && lo !== undefined && hi! > lo) {
          bands.push(svg`<line class="health-chart__range" x1="${px}" x2="${px}" y1="${y(hi!).toFixed(1)}" y2="${y(lo).toFixed(1)}" stroke="${color}" />`);
        }
        const valueText = m.bucket ? bucketValueText(metric, m, key) : fmtChannelValue(metric, m[key]);
        dots.push(svg`<circle cx="${px}" cy="${py}" r="3.5" fill="${color}"><title>${`${chName} · ${labelOf(m)}: ${valueText}`}</title></circle>`);
      });
      const line = linePts.length >= 2
        ? svg`<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"
        stroke-linecap="round" points="${linePts.join(' ')}" />`
        : nothing;
      return svg`
      ${bands}
      ${line}
      ${dots}`;
    });
  }

  const grid = foreignSvg(chartGridFor(min, max, metric, geo, steps, unit));

  // Screenreader-Datentabelle: dieselben Marken wie im Bild - je Messung oder
  // je Bucket mit Wert, ein Bucket mit seiner Spanne.
  const chLabel = (idx: number) => (metric.channelLabelKeys?.[idx] ? t(metric.channelLabelKeys[idx]) : t(metric.labelKey));
  const tableHeaders = [t('health.vitals.field.measuredAt'), ...channels.map(({ idx }) => chLabel(idx))];
  const tableRows = marks.map((m) => [labelOf(m), ...channels.map(({ key }) => (m.bucket ? bucketValueText(metric, m, key) : fmtChannelValue(metric, m[key])))]);
  const caption = primary ? t(metric.labelKey) : channels.map(({ idx }) => chLabel(idx)).join(', ');
  const table = tableRows.length ? chartTableMarkup(caption, tableHeaders, tableRows) : nothing;
  // Die Marken benennen den Zeitraum (Anfang, Mitte, Ende) an ihrer Stelle;
  // am Tag sind es Mitternacht, Mittag, Mitternacht.
  const xLabels = foreignSvg(hourly
    ? chartXLabelsMarkup([formatTime('00:00'), formatTime('12:00'), formatTime('00:00')], geo)
    : chartXLabelsMarkup(pts.map((p) => vitalPointLabel(series, p)), geo));
  // `.chart` haelt das 3:1 der geteilten Geometrie (panel.css); eine hoehere
  // Flaeche nennt ihr eigenes Verhaeltnis.

  return html`${barKey}
    <svg class="chart health-chart${primary ? '' : ' health-chart--secondary'}" viewBox="0 0 ${W} ${H}" role="img" style=${chartRatioStyle({ ...geo, W, H })}
         aria-label="${caption}">
      ${grid}
      <g class="health-chart__lines">
        ${area}
        ${seriesSvg}
      </g>
      ${xLabels}
    </svg>
    ${table}`;
}
