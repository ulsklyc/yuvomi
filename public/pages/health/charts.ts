/**
 * Chart geometry and axes shared by the vitals, the labs, the activity and the cycle.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { formatMonthYear } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { nothing } from 'lit-html';
import { CHART, chartGridMarkup, chartXLabelsMarkup } from '/utils/chart.js';
import { splitDuration } from '/utils/health-vitals.js';
import { fmtNum, type VitalMetric } from './format.ts';
import type { VitalRow } from './types.ts';

/* MOBIL OEFFNET EINE KACHEL IHR DETAILBLATT (Re-Critique 2026-09-27, M3 /
 * A6 P1-2). Dieselbe Grenze wie das Zwei-Spalten-Raster der Kacheln
 * (health.css) und die Telefon-Grenze der App (calendar.js). Gefragt wird
 * beim Tipp und beim Zeichnen, nicht beim Laden: ein gedrehtes Telefon
 * wechselt die Seite der Grenze. */
export const PHONE_QUERY = '(max-width: 639px)';
export const isPhone = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia(PHONE_QUERY).matches;

/** Die Flaeche eines Diagramms: die geteilte Geometrie (`CHART`) oder eine
 *  Variante mit denselben Raendern und eigener Hoehe (`VITAL_SHEET_CHART`). */
export interface ChartGeo {
  W: number;
  H: number;
  PAD_L: number;
  PAD_R: number;
  PAD_T: number;
  PAD_B: number;
}

/** Ein Zeitraum der Vitalwerte; `RANGE_LABELS` fuehrt sie. */
export type VitalRange = keyof typeof RANGE_LABELS;

/** Die drei Zahlenkanaele einer Messung (health_vitals.value_num...). */
export type ChannelKey = 'value_num' | 'value_num2' | 'value_num3';
type ChannelValues = Record<ChannelKey, number | null>;

/** Ein Punkt (Bucket) oder eine Messung der Serie: was das Diagramm zeichnet. */
export interface VitalSeriesMark extends ChannelValues {
  date: string;
  index: number;
  minutes?: number;
  measured_at?: string | null;
  bucket?: boolean;
  min?: ChannelValues;
  max?: ChannelValues;
}

/** Die Serie einer Messart, wie `computeVitalSeries` (utils/health-vitals.js) sie liefert. */
export interface VitalSeries {
  type: string;
  range: string;
  from: string;
  to: string;
  gran: string;
  channels: string[];
  unit: string | null;
  points: VitalSeriesMark[];
  readings: VitalSeriesMark[];
  hasData: boolean;
  latest: VitalRow | null;
  previous: VitalRow | null;
  deltas: ChannelValues;
}

/* Das Diagramm im Blatt steht in voller Breite und MINDESTENS 200px hoch -
 * mit dem 3:1 der geteilten Geometrie waeren es bei 390px Breite ~110px (auf
 * der Seite gemessen 324x96). Dieselben Raender, nur eine hoehere Flaeche; die
 * Hoehe liest `chartMarkup` aus `chartScales(geo)` zurueck, damit viewBox und
 * Seitenverhaeltnis immer zu dem passen, was die Geometrie wirklich zeichnet. */
export const VITAL_SHEET_CHART = Object.freeze({ ...CHART, H: 440 });
// Die Zyklus-Trends stehen ab einer breiten Detailspalte NEBEN dem Kalender
// (cyclePairMarkup, health.css @container cycle-pair) - in einer Spalte von
// 448-472px. Im 3:1 der geteilten Geometrie war ein Diagramm dort 92px hoch
// (gemessen, R11 C7); 600x260 haelt es ab der Paar-Schwelle ueber 160px und
// gibt den gestapelten Diagrammen (mobil ~124px statt ~95px) mehr Hoehe.
export const CYCLE_TREND_CHART = Object.freeze({ ...CHART, H: 260 });
/** `.chart` haelt das 3:1 der geteilten Geometrie (panel.css); eine andere
 *  Flaeche nennt ihr eigenes Verhaeltnis am SVG - als Wert einer
 *  `style`-Bindung (lit-html), `nothing` laesst das Attribut weg. */
export const chartRatioStyle = ({ W, H }: ChartGeo) => (H === CHART.H ? nothing : `aspect-ratio: ${W} / ${H}`);

export const RANGE_LABELS = {
  day: 'health.vitals.range.day',
  week: 'health.vitals.range.week',
  month: 'health.vitals.range.month',
  year: 'health.vitals.range.year',
};
// Der Tag steht vorn (#1699): vom Einzelnen zum Ueberblick, wie in Apple Health.
export const VITAL_RANGES = Object.keys(RANGE_LABELS) as VitalRange[];

// Kanal-Farben (Trend-Chart). Nur Tokens — keine Wertung, rein zur Unterscheidung.
export const CHANNEL_COLORS = ['var(--module-health)', 'var(--color-info)', 'var(--color-warning)'];

// Die Chart-Geometrie STAND HIER und ist nach `utils/chart.js` gezogen: sie
// loeste den Fall fuer die drei Charts dieses Moduls, und dieselbe Aufgabe
// stellte sich dem Budget-Trend und dem Abo-Flaechenchart - beide haben sie je
// eigen und je falscher beantwortet (Achse ausserhalb des SVG, verzerrende
// Skalierung). Was hier bleibt, ist das VOKABULAR: wie ein Achsenwert dieses
// Moduls aussieht, weiss nur dieses Modul.
export const chartGridFor = (min: number, max: number, metric: VitalMetric | undefined, geo: ChartGeo | undefined, steps: number, unit = '') => chartGridMarkup(min, max, (val, wholeTicks) => axisTickText(metric, val, wholeTicks), geo, steps, { unit });

// Achsen-Tick. Eine Dauer darf hier nicht dezimal stehen: „8,4" neben einer
// Verlaufszeile mit „8 Std. 24 Min." wäre dieselbe Größe in zwei Zahlensystemen.
// Kompakt (8:24) statt ausgeschrieben, weil eine Y-Achse keinen Platz für Wörter
// hat - die Zahl bleibt dabei dieselbe.
function axisTickText(metric: VitalMetric | undefined, value: number, wholeTicks: boolean) {
  if (metric?.format === 'duration') {
    const parts = splitDuration(value);
    if (!parts) return '-';
    return `${fmtNum(parts.hours, { maximumFractionDigits: 0 })}:${String(parts.minutes).padStart(2, '0')}`;
  }
  // Die Stimmungs-Skala kennt nur ganze Stufen; Zwischenwerte an der Achse
  // wären eine Genauigkeit, die es in der Erfassung nicht gibt.
  if (metric?.format === 'scale') return fmtNum(Math.round(value), { maximumFractionDigits: 0 });
  return fmtNum(wholeTicks ? Math.round(value) : value);
}

// Die Auswahl der drei Marken und ihre Ausrichtung stehen in `utils/chart.js`;
// hier steht nur, dass die Beschriftung dieses Moduls ein DATUM ist.
export const chartXLabels = (dates: string[], geo?: ChartGeo) => chartXLabelsMarkup(dates.map((d) => dateText(d)), geo);
/**
 * Wie ein Punkt der Vitalwerte-Serie heisst: ein Tag als Datum, ein Monat als
 * Monat. Die Jahresansicht fuehrt zwoelf MONATS-Buckets, deren `date` der
 * Monatserste ist - als Achsenmarke und im Tooltip stand deshalb "01.06.2026"
 * unter einem Mittelwert ueber den ganzen Juni (Critique 2026-10-05, R16).
 */
export function vitalPointLabel(series: VitalSeries, point: VitalSeriesMark) {
  if (series.gran !== 'month') return dateText(point.date);
  const [year, month] = String(point.date).split('-');
  return formatMonthYear(Number(year), Number(month), { month: 'short' }) || dateText(point.date);
}
