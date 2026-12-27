/**
 * Modul: Vitalwerte-Aggregation (Health)
 * Zweck: Reine, DOM-freie Logik für den Vitalwerte-Tab — Metrik-Definitionen
 *        plus die testbare Kernfunktion computeVitalSeries(), die Rohmessungen
 *        in ein zeitraum-gebucketetes Trend-Serien-Objekt (fürs SVG-Chart) und
 *        Kennzahlen (letzter Wert + Delta zum Vorwert, fürs Karten-Grid)
 *        überführt.
 * Abhängigkeiten: /utils/date.js (ebenfalls DOM-frei) — bewusst KEINE i18n/DOM,
 *        damit die Funktion in Node ohne Browser-Umgebung getestet werden kann.
 */

import {
  toLocalDateKey,
  parseLocalDateKey,
  addLocalDays,
  startOfLocalWeekKey,
  todayKey,
} from '/shared/date.ts';
import {
  VITAL_UNITS,
  convertVitalValue,
  isConvertibleVitalUnit,
  vitalLimitReading,
} from '/shared/vital-units.ts';

export { convertVitalValue };

/** Die drei Zahlenkanaele einer Messung (health_vitals.value_num...). */
export type VitalChannelKey = 'value_num' | 'value_num2' | 'value_num3';
type VitalChannelValues = Record<VitalChannelKey, number | null>;

type VitalValue = number | string | null | undefined;

interface MoodStep {
  value: number;
  icon: string;
  labelKey: string;
}

interface VitalAxis {
  channels: number[];
  unit?: string;
  minSpan?: number;
}

interface VitalMetricDef {
  type: string;
  icon: string;
  labelKey: string;
  channels: string[];
  channelLabelKeys: string[];
  units: readonly string[];
  format?: string;
  minSpan?: Record<string, number | undefined>;
  axes?: VitalAxis[];
  domain?: { min: number; max: number };
  ceiling?: number;
}

interface VitalRowLike {
  id?: number | null;
  type?: string | null;
  value_num?: VitalValue;
  value_num2?: VitalValue;
  value_num3?: VitalValue;
  unit?: string | null;
  measured_at?: string | null;
  note?: string | null;
}

interface VitalPlausibilityInput {
  type: string;
  unit?: string | null;
  value_num?: number | null;
  value_num2?: number | null;
  value_num3?: number | null;
}

type PlausibilityChannel = 'value' | 'sys' | 'dia' | 'pulse';

type LimitRangeEntry = readonly number[] | { readonly sys?: readonly number[]; readonly dia?: readonly number[] };

interface VitalPlausibilityResult {
  hard: Array<{ channel: PlausibilityChannel; issue: 'impossible' | 'bpOrder' }>;
  soft: Array<{ channel: PlausibilityChannel; issue: 'low' | 'high' }>;
}

interface VitalMeasureFields {
  value_num?: number | string | null;
  value_num2?: number | string | null;
  value_num3?: number | string | null;
  unit?: string | null;
}

interface VitalBucket {
  key: string;
  date: string;
  gran: string;
}

interface VitalBuckets {
  buckets: VitalBucket[];
  from: string;
  to: string;
  gran: string;
}

interface VitalSeriesOptions {
  type: string;
  range?: string;
  anchor?: string | null;
  weekStartsOn?: number;
  today?: string;
  /** Readings per type and unit over the whole history, where `rows` holds only a part of it. */
  unitCounts?: VitalUnitCount[] | null;
}

export interface VitalUnitCount {
  type: string;
  unit: string | null;
  count: number;
}

interface VitalAccumulator {
  count: number;
  sums: Record<VitalChannelKey, number>;
  counts: Record<VitalChannelKey, number>;
  min: Record<VitalChannelKey, number | null>;
  max: Record<VitalChannelKey, number | null>;
}

/** Ein Bucket der Serie: Mittelwert je Kanal, dazu kleinster und groesster
 *  Wert. Ohne Messung sind alle Werte `null`. Einen `index` traegt er nicht. */
export interface VitalSeriesPoint extends VitalChannelValues {
  key: string;
  date: string;
  count: number;
  min: VitalChannelValues;
  max: VitalChannelValues;
}

/** Eine einzelne Messung des Fensters; `index` ist ihr Bucket. */
interface VitalSeriesReading extends VitalChannelValues {
  id?: number | null;
  index: number;
  date: string;
  minutes: number;
  measured_at?: string | null;
  note?: string | null;
}

/** Die Serie einer Messart, wie `computeVitalSeries` sie liefert. `latest` und
 *  `previous` reichen die Zeile mit all ihren Feldern zurueck, deshalb ist der
 *  Zeilentyp ein Parameter. */
export interface VitalSeries<R extends VitalRowLike = VitalRowLike> {
  type: string;
  range: string;
  from: string;
  to: string;
  gran: string;
  channels: string[];
  unit: string | null;
  points: VitalSeriesPoint[];
  readings: VitalSeriesReading[];
  hasData: boolean;
  latest: R | null;
  previous: R | null;
  deltas: VitalChannelValues;
}

// --------------------------------------------------------
// Metrik-Definitionen
// --------------------------------------------------------
// Die fünf Stufen der Stimmungs-Skala (#609). Der gespeicherte Wert ist die
// Zahl; die Stufe liefert Label und Gesicht dazu. Steht vor VITAL_METRICS, weil
// die Metrik ihre Achsengrenzen von hier bezieht.
export const MOOD_SCALE: readonly MoodStep[] = Object.freeze([
  { value: 1, icon: 'frown', labelKey: 'health.vitals.mood.veryBad' },
  { value: 2, icon: 'annoyed', labelKey: 'health.vitals.mood.bad' },
  { value: 3, icon: 'meh', labelKey: 'health.vitals.mood.okay' },
  { value: 4, icon: 'smile', labelKey: 'health.vitals.mood.good' },
  { value: 5, icon: 'laugh', labelKey: 'health.vitals.mood.veryGood' },
]);

export const MOOD_MIN = MOOD_SCALE[0].value;
export const MOOD_MAX = MOOD_SCALE[MOOD_SCALE.length - 1].value;

// `channels` beschreibt die genutzten numerischen Kanäle (value_num,
// value_num2, value_num3). Blutdruck belegt drei (Systole/Diastole/Puls),
// alle übrigen Metriken genau einen. `units` listet die im Erfassungs-Dialog
// wählbaren Einheiten; die erste ist der Default (utils/vital-units.js, die
// Quelle auch für den Server, #2375).
//
// `format` sagt, wie ein Wert gelesen wird, und steuert damit zugleich das
// Eingabefeld: 'pair' zeigt zwei Kanäle als 120/80, 'duration' rechnet die in
// `value_num` gespeicherten Dezimalstunden in Stunden und Minuten zurück,
// 'scale' zeigt eine Stufe der Skala statt einer nackten Zahl. Fehlt das Feld,
// ist der Wert eine schlichte Zahl mit Einheit. Vor #609 stand diese
// Fallunterscheidung als `type === 'bp'` an fünf Stellen im Seitenmodul; jede
// weitere Metrik hätte sie ein weiteres Mal vervielfacht.
// `minSpan` (R21, Critique 2026-10-21, D6) ist die MINDESTSPANNE der Werteachse
// je Einheit. Ohne sie zoomte das Diagramm auf die vorkommenden Werte: drei
// Blutzuckerwerte zwischen 88 und 90 standen auf einer Achse "88 / 88,5 / 89 /
// 89,5 / 90" und sahen aus wie ein Ausschlag - Rauschen als Drama. Die Spanne
// ist so gewaehlt, dass eine alltaegliche Schwankung flach bleibt und eine
// echte Veraenderung sichtbar wird; sie ist keine Bewertung und kein
// Normbereich. `axes` teilt die Kanaele auf eigene Achsen: der Puls zaehlt
// Schlaege je Minute und stand auf der mmHg-Achse des Blutdrucks.
export const VITAL_METRICS: readonly VitalMetricDef[] = Object.freeze([
  {
    type: 'bp',
    icon: 'heart-pulse',
    labelKey: 'health.vitals.metric.bp',
    channels: ['value_num', 'value_num2', 'value_num3'],
    channelLabelKeys: [
      'health.vitals.channel.systolic',
      'health.vitals.channel.diastolic',
      'health.vitals.channel.pulse',
    ],
    units: VITAL_UNITS.bp,
    format: 'pair',
    minSpan: { mmHg: 40 },
    axes: [
      { channels: [0, 1] },
      { channels: [2], unit: '/min', minSpan: 40 },
    ],
  },
  {
    type: 'glucose',
    icon: 'droplet',
    labelKey: 'health.vitals.metric.glucose',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.glucose'],
    units: VITAL_UNITS.glucose,
    minSpan: { 'mg/dL': 40, 'mmol/L': 2 },
  },
  {
    type: 'weight',
    icon: 'scale',
    labelKey: 'health.vitals.metric.weight',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.weight'],
    units: VITAL_UNITS.weight,
    minSpan: { kg: 5, lb: 10 },
  },
  // Körpermaße (#683). Stehen bewusst neben dem Gewicht: bei einem Säugling
  // werden die drei gemeinsam erhoben, und wer eines eintragen will, sucht die
  // anderen daneben. Beide bleiben rohe Messwerte ohne Bewertung - eine
  // Perzentile braucht Referenzdaten nach Geschlecht und Alter und wäre ein
  // eigenes Vorhaben, keine Eigenschaft der Metrik.
  {
    type: 'height',
    icon: 'ruler',
    labelKey: 'health.vitals.metric.height',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.height'],
    units: VITAL_UNITS.height,
    minSpan: { cm: 10, in: 4 },
  },
  {
    type: 'head_circumference',
    icon: 'circle-dot',
    labelKey: 'health.vitals.metric.headCircumference',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.headCircumference'],
    units: VITAL_UNITS.head_circumference,
    minSpan: { cm: 4, in: 2 },
  },
  {
    type: 'spo2',
    icon: 'activity',
    labelKey: 'health.vitals.metric.spo2',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.spo2'],
    units: VITAL_UNITS.spo2,
    minSpan: { '%': 10 },
    ceiling: 100,
  },
  {
    type: 'temp',
    icon: 'thermometer',
    labelKey: 'health.vitals.metric.temp',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.temp'],
    units: VITAL_UNITS.temp,
    minSpan: { '°C': 2, '°F': 4 },
  },
  // Schlafdauer einer Nacht (#609). Gespeichert werden Dezimalstunden, damit
  // Trend, Mittelwert und Delta dieselbe Rechnung wie bei jeder anderen Metrik
  // benutzen; gelesen und eingegeben wird in Stunden und Minuten, weil niemand
  // „7,5" für siebeneinhalb Stunden tippt. `measured_at` ist das Ende des
  // Schlafs (der Morgen), nicht das Zubettgehen - sonst läge eine Nacht je nach
  // Einschlafzeit mal vor, mal nach Mitternacht und damit im falschen Tag.
  {
    type: 'sleep',
    icon: 'moon',
    labelKey: 'health.vitals.metric.sleep',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.sleep'],
    units: VITAL_UNITS.sleep,
    format: 'duration',
    minSpan: { h: 4 },
  },
  // Stimmung als 1-5-Skala (#609). Bewusst ohne Einheit: die Zahl ist eine
  // Stufe, kein Messwert. Nicht zu verwechseln mit der Stimmung im
  // Zyklus-Tagebuch - die benennt eine ART (gereizt, ängstlich, sensibel) und
  // gehört zu einem Zyklustag, diese hier misst, wie gut es einem geht, und
  // steht jeder Person offen, auch ohne Zyklus-Tab.
  // `domain` klemmt die Chart-Achse auf die volle Skala. Ohne sie zoomt der
  // Chart auf die vorkommenden Werte: eine Woche zwischen 4 und 5 sähe dann aus
  // wie ein Absturz, und die gerundeten Achsen-Ticks wiederholten sich
  // („5, 5, 5, 4, 4"). Eine Stufenskala ist nur vor ihrer eigenen Spannweite zu
  // lesen - bei Messwerten mit offener Spanne wäre dieselbe Klemmung falsch.
  {
    type: 'mood',
    icon: 'smile',
    labelKey: 'health.vitals.metric.mood',
    channels: ['value_num'],
    channelLabelKeys: ['health.vitals.metric.mood'],
    units: VITAL_UNITS.mood,
    format: 'scale',
    domain: { min: MOOD_MIN, max: MOOD_MAX },
  },
]);

/**
 * Stufe zu einem gespeicherten Stimmungswert. Gerundet, weil die Serie über
 * mehrere Einträge eines Tages mittelt (3,5 zeigt das Gesicht der 4).
 */
export function moodStep(value: number | string | null | undefined): MoodStep | null {
  // Number(null) und Number('') sind 0 und würden auf die unterste Stufe
  // geklemmt - „kein Wert" wäre dann „sehr schlecht".
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.min(MOOD_MAX, Math.max(MOOD_MIN, Math.round(n)));
  return MOOD_SCALE.find((s) => s.value === rounded) || null;
}

/** Dezimalstunden in ganze Stunden + Minuten. 7.5 -> { hours: 7, minutes: 30 }. */
export function splitDuration(value: number | string | null | undefined): { hours: number; minutes: number } | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  // Auf die Minute runden, bevor gesplittet wird: 7.999 darf nicht als
  // „7 h 60 min" herauskommen.
  const totalMinutes = Math.round(n * 60);
  return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
}

// --------------------------------------------------------
// Plausibilitaet (Critique R19, 2026-10-16)
// --------------------------------------------------------
// Zwei Stufen, beide je Messart und Einheit:
//
//   HART  - unmoeglich. Gleiche Zahlen wie der Server
//           (server/routes/health/vital-limits.js, dort mit Belegen je Rand);
//           test:health-vitals haelt beide Tabellen gleich. Das Formular
//           speichert dann nicht, der Fehler steht am Feld.
//   WEICH - moeglich, aber ungewoehnlich: ein Hinweis unter dem Feld, der beim
//           Tippen erscheint und das Speichern NICHT verhindert. Er faengt den
//           Tippfehler (65 kg als 650 kg, 37,5 °C als 375), nicht den Befund -
//           die App bewertet keine Gesundheit, sie fragt nur nach.
//
// Die weichen Raender, grosszuegig gewaehlt und bewusst keine Normbereiche:
//   Blutdruck   systolisch 70-220, diastolisch 40-130 mmHg; Puls 40-180 /min
//               (darueber und darunter liegt der Bereich, in dem man ohnehin
//               nachmisst - Krise, Schock, Leistungssportler-Ruhepuls).
//   Blutzucker  50-350 mg/dL bzw. 2,8-19,4 mmol/L (Unterzucker-Grenze bis
//               deutlich entgleist).
//   Gewicht     2-250 kg bzw. 4,5-550 lb.
//   SpO2        88-100 % (unter 88 % misst man nach).
//   Temperatur  35-41 °C bzw. 95-105,8 °F (Unterkuehlung bis hohes Fieber).

/** Typ -> Einheit -> Raender. Blutdruck nach Kanal (sys, dia, pulse). */
export const VITAL_HARD_LIMITS = Object.freeze({
  bp: Object.freeze({ mmHg: Object.freeze({ sys: [40, 300], dia: [20, 200] }) }),
  glucose: Object.freeze({ 'mg/dL': [10, 2000], 'mmol/L': [0.5, 111] }),
  weight: Object.freeze({ kg: [0.2, 700], lb: [0.4, 1550] }),
  spo2: Object.freeze({ '%': [1, 100] }),
  temp: Object.freeze({ '°C': [10, 46], '°F': [50, 115] }),
});
export const PULSE_HARD_LIMITS = Object.freeze([20, 300]);

export const VITAL_SOFT_RANGES = Object.freeze({
  bp: Object.freeze({ mmHg: Object.freeze({ sys: [70, 220], dia: [40, 130] }) }),
  glucose: Object.freeze({ 'mg/dL': [50, 350], 'mmol/L': [2.8, 19.4] }),
  weight: Object.freeze({ kg: [2, 250], lb: [4.5, 550] }),
  spo2: Object.freeze({ '%': [88, 100] }),
  temp: Object.freeze({ '°C': [35, 41], '°F': [95, 105.8] }),
});
export const PULSE_SOFT_RANGE = Object.freeze([40, 180]);

const isFiniteNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Wie plausibel ist diese Messung? Je Kanal hoechstens ein Befund.
 *
 * @param m
 * @returns
 */
// Nur EIGENE Schluessel der Grenztabellen: eine Einheit aus API oder Import
// ("constructor", "toString") fand sonst eine geerbte Eigenschaft (Review #2049).
const ownEntry = <T>(table: Readonly<Record<string, T>> | null | undefined, key: string | null | undefined): T | undefined =>
  (table && key != null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

export function vitalPlausibility({ type, unit, value_num: v1, value_num2: v2, value_num3: v3 }: VitalPlausibilityInput): VitalPlausibilityResult {
  const hard: VitalPlausibilityResult['hard'] = [];
  const soft: VitalPlausibilityResult['soft'] = [];
  const check = (channel: PlausibilityChannel, value: number | null | undefined, hardRange: LimitRangeEntry | undefined, softRange: LimitRangeEntry | undefined): void => {
    if (!isFiniteNum(value)) return;
    if (hardRange && (value < (hardRange as readonly number[])[0] || value > (hardRange as readonly number[])[1])) {
      hard.push({ channel, issue: 'impossible' });
      return;
    }
    if (softRange && value < (softRange as readonly number[])[0]) soft.push({ channel, issue: 'low' });
    else if (softRange && value > (softRange as readonly number[])[1]) soft.push({ channel, issue: 'high' });
  };
  if (type === 'bp') {
    const bpUnit = vitalLimitReading('bp', unit).unit;
    const hardBp = ownEntry(VITAL_HARD_LIMITS.bp, bpUnit);
    const softBp = ownEntry(VITAL_SOFT_RANGES.bp, bpUnit);
    check('sys', v1, hardBp?.sys, softBp?.sys);
    check('dia', v2, hardBp?.dia, softBp?.dia);
    // Systolisch ueber diastolisch gilt ohne Einheit - am unteren Feld, weil
    // meist das vertauscht oder vertippt ist. Nur, wenn beide fuer sich gehen.
    if (isFiniteNum(v1) && isFiniteNum(v2) && v1 <= v2 && !hard.length) hard.push({ channel: 'dia', issue: 'bpOrder' });
    check('pulse', v3, PULSE_HARD_LIMITS, PULSE_SOFT_RANGE);
    return { hard, soft };
  }
  // Eine Saettigung liegt in jeder Schreibweise in [1, 100], auch ohne oder mit
  // fremder Einheit - beide Raender, wie der Server (vital-limits.js).
  // Wie am Server gilt die umgerechnete Messung (#2375): eine Altzeile in Gramm
  // haelt im Dialog an denselben Raendern an wie an der API.
  const reading = vitalLimitReading(type, unit, v1);
  const hardRange = type === 'spo2' ? VITAL_HARD_LIMITS.spo2['%'] : ownEntry(ownEntry<Readonly<Record<string, LimitRangeEntry>>>(VITAL_HARD_LIMITS, type), reading.unit);
  check('value', reading.value, hardRange, ownEntry(ownEntry<Readonly<Record<string, LimitRangeEntry>>>(VITAL_SOFT_RANGES, type), reading.unit));
  return { hard, soft };
}

/**
 * Aendert dieser PATCH-Body die Messung selbst? Der Dialog schickt die Werte immer
 * mit; nur wenn sie vom Bestand abweichen, zaehlen die harten Grenzen, wie am Server
 * (#2375). Eine Altzeile mit 9.000.000 g nimmt so weiter eine Notiz an. Die Einheit
 * steht nur im Body, wenn sie sich geaendert hat (vitalPatchBody).
 */
export function vitalMeasureChanged(row: VitalMeasureFields | null | undefined, patch: VitalMeasureFields | null | undefined): boolean {
  if (patch!.unit !== undefined) return true;
  return (['value_num', 'value_num2', 'value_num3'] as const).some((key) => (patch![key] ?? null) !== (row![key] ?? null));
}

/** Stunden + Minuten in Dezimalstunden. Umkehrung von splitDuration(). */
export function durationToHours(hours: number | string | null | undefined, minutes: number | string | null | undefined): number | null {
  const h = Number(hours) || 0;
  const m = Number(minutes) || 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || m < 0) return null;
  return Math.round((h * 60 + m)) / 60;
}

export const VITAL_TYPES = Object.freeze(VITAL_METRICS.map((m) => m.type));

export function vitalMetric(type: string | null | undefined): VitalMetricDef | null {
  return VITAL_METRICS.find((m) => m.type === type) || null;
}

/**
 * Die Werteachse einer Messart: mindestens `span` breit, um die Mitte der
 * Werte gelegt (R21, D6). Unter 0 wird keine Spanne erfunden, wenn kein Wert
 * darunter liegt; ueber `ceiling` (Sauerstoffsaettigung: 100 %) ebenso wenig.
 * Die runden Schritte legt danach `niceDomain` (utils/chart.ts).
 * @param lo  kleinster Wert
 * @param hi  groesster Wert
 * @param span  Mindestspanne (0/undefined: unveraendert)
 * @param opts
 * @returns
 */
export function widenToSpan(lo: number, hi: number, span: number | undefined, { ceiling = Infinity }: { ceiling?: number } = {}): { lo: number; hi: number } {
  if (!(span! > 0) || !Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo >= span!) return { lo, hi };
  const mid = (lo + hi) / 2;
  let a = mid - span! / 2;
  let b = mid + span! / 2;
  if (a < 0 && lo >= 0) { b -= a; a = 0; }
  if (b > ceiling && hi <= ceiling) { a -= b - ceiling; b = ceiling; }
  return { lo: a, hi: b };
}

const CHANNEL_KEYS: readonly VitalChannelKey[] = ['value_num', 'value_num2', 'value_num3'];

// EINE EINHEIT JE SERIE (#2328). Altzeilen und die API bringen auch Einheiten,
// die der Dialog nicht anbietet: 95.400 g neben 95,4 kg zeichneten eine Spitze
// bei 95400 und eine Aenderung von +95.304,7. Umgerechnet wird beim Lesen,
// gespeichert bleibt, was kam (Tabelle: utils/vital-units.js).

/**
 * Die Einheit, in der eine Messart gezeigt wird: die haeufigste der im Dialog
 * waehlbaren (`metric.units`), bei Gleichstand die erste der Liste; kommt
 * keine vor (nur Gramm per API), die erste waehlbare.
 */
function vitalDisplayUnit(metric: VitalMetricDef | null, rows: Array<VitalRowLike & { count?: number }>): string | null {
  const units = metric?.units ?? [];
  if (units.length < 2) return units[0] ?? null;
  const counts = new Map<string, number>(units.map((u): [string, number] => [u.toLowerCase(), 0]));
  for (const row of rows) {
    const key = row.unit == null ? '' : String(row.unit).trim().toLowerCase();
    if (counts.has(key)) counts.set(key, counts.get(key)! + (row.count ?? 1));
  }
  let best = units[0];
  for (const u of units) if (counts.get(u.toLowerCase())! > counts.get(best.toLowerCase())!) best = u;
  return best;
}

/** Kopie einer Zeile in der Anzeige-Einheit; ohne Umrechnung die Zeile selbst. */
function toDisplayUnit<R extends VitalRowLike>(row: R, type: string, unit: string | null): R {
  if (!unit || !isConvertibleVitalUnit(type, row.unit) || !isConvertibleVitalUnit(type, unit)) return row;
  const out = { ...row, unit };
  for (const key of CHANNEL_KEYS) {
    const val = toFiniteOrNull(row[key]);
    if (val !== null) out[key] = convertVitalValue(type, val, row.unit, unit);
  }
  return out;
}

/** Datums-Anteil (YYYY-MM-DD) eines measured_at-Zeitstempels ohne UTC-Shift. */
function dateKeyOf(measuredAt: unknown): string {
  return String(measuredAt).slice(0, 10);
}

/** Minuten seit Mitternacht eines measured_at-Zeitstempels (Wanduhr, ohne Zone). */
function minutesOf(measuredAt: unknown): number {
  const m = /T(\d{2}):(\d{2})/.exec(String(measuredAt));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

function toFiniteOrNull(value: unknown): number | null {
  // Ein fehlender Wert ist keine Null (Re-Critique 2026-10-17, P1): Number(null)
  // und Number('') sind 0, und ein Blutdruck ohne Puls zeichnete Puls 0 - die
  // Achse reichte dann bis 0 und die Druckkurven lagen flach am Rand.
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Laenge des gleitenden Standardfensters je Zeitraum (Tage, endend heute). */
export const ROLLING_WINDOW_DAYS = { week: 7, month: 30 };

/** Kennung des Kalenderzeitraums eines Tages: Wochenanfang bzw. YYYY-MM. */
function periodId(range: string, key: string, weekStartsOn: number): string {
  return range === 'week' ? startOfLocalWeekKey(key, weekStartsOn) : key.slice(0, 7);
}

/** Letzter Tag des Kalenderzeitraums (Woche/Monat), in dem `key` liegt. */
function periodEnd(range: string, key: string, weekStartsOn: number): string {
  if (range === 'week') return addLocalDays(startOfLocalWeekKey(key, weekStartsOn), 6);
  const d = parseLocalDateKey(key);
  return toLocalDateKey(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

/**
 * Gilt fuer diesen Anker das gleitende Fenster? Nur, wenn er im laufenden
 * Zeitraum liegt UND nicht hinter heute. Ein Anker hinter heute im laufenden
 * Zeitraum meint dessen Kalenderfenster: Messwerte und Einheiten duerfen ein
 * Datum in der Zukunft tragen, und der Rest der Woche bzw. des Monats laege
 * sonst in KEINEM erreichbaren Fenster (gleitend endet heute, "Weiter"
 * begann erst mit dem naechsten Kalenderzeitraum).
 */
export function isRollingAnchor(range: string, anchorKey: string | null | undefined, weekStartsOn: number = 1, { today = todayKey() }: { today?: string } = {}): boolean {
  if (range !== 'week' && range !== 'month') return false;
  const anchor = anchorKey || today;
  return anchor <= today && periodId(range, anchor, weekStartsOn) === periodId(range, today, weekStartsOn);
}

/**
 * Blaettert den Anker um einen Zeitraum. Die Fenster reihen sich lueckenlos:
 *
 *   ... voriger Kalenderzeitraum <-> gleitend bis heute
 *       <-> laufender Kalenderzeitraum <-> naechster Kalenderzeitraum ...
 *
 * Der Halt "laufender Kalenderzeitraum" (Anker = dessen letzter Tag) entfaellt,
 * wenn heute selbst der letzte Tag ist - dann liegt nichts mehr dahinter. Der
 * Monat blaettert ueber den Monatsersten: `setMonth()` auf einem 31. lief in
 * den uebernaechsten Monat ueber und liess einen ganzen Monat aus.
 *
 * @param range
 * @param anchorKey  YYYY-MM-DD
 * @param dir        -1 zurueck, +1 weiter
 * @param weekStartsOn
 * @param opts  `today` nur fuer Tests
 * @returns der neue Anker
 */
export function stepVitalAnchor(range: string, anchorKey: string | null | undefined, dir: number, weekStartsOn: number = 1, { today = todayKey() }: { today?: string } = {}): string {
  const anchor = anchorKey || today;
  if (range === 'day') return addLocalDays(anchor, dir);
  if (range === 'year') {
    const d = parseLocalDateKey(anchor);
    d.setFullYear(d.getFullYear() + dir);
    return toLocalDateKey(d);
  }
  const kind = range === 'week' ? 'week' : 'month';
  const current = periodId(kind, today, weekStartsOn);
  const end = periodEnd(kind, today, weekStartsOn);
  const hasRest = end > today;
  if (periodId(kind, anchor, weekStartsOn) === current) {
    if (anchor <= today && dir > 0 && hasRest) return end;
    if (anchor > today && dir < 0) return today;
  }
  let next: string;
  if (kind === 'week') {
    next = addLocalDays(anchor, 7 * dir);
  } else {
    const d = parseLocalDateKey(anchor);
    next = toLocalDateKey(new Date(d.getFullYear(), d.getMonth() + dir, 1));
  }
  if (periodId(kind, next, weekStartsOn) !== current) return next;
  // Von hinten kommend zuerst das Kalenderfenster, von vorn das gleitende.
  return dir < 0 && hasRest ? end : today;
}

/**
 * Baut die Bucket-Achse für einen Zeitraum.
 * - day:   ein Bucket (der Tag), Achse in Stunden
 * - week:  7 Tages-Buckets
 * - month: ein Tages-Bucket je Tag
 * - year:  12 Monats-Buckets (Jan–Dez) des Anker-Jahres
 *
 * DER LAUFENDE ZEITRAUM IST GLEITEND (Critique 2026-10-05, R16). Woche und
 * Monat waren Kalenderfenster: am 05.10. zeigte "Monat" fuenf Tage, und ueber
 * vier Messungen der Vorwoche stand "Zu wenige Messwerte fuer einen Trend".
 * Liegt HEUTE im Kalenderzeitraum des Ankers und der Anker nicht hinter heute
 * (`isRollingAnchor`), ist das Fenster deshalb die letzten 7 bzw. 30 Tage,
 * endend heute. Wer zurueckblaettert (der Anker liegt
 * in einer anderen Woche, einem anderen Monat), bekommt wie bisher die
 * Kalenderwoche ab `weekStartsOn` bzw. den Kalendermonat - "September" ist
 * dort die Frage, nicht "die 30 Tage vor dem 5. September". `from`/`to` nennen
 * das Fenster, das wirklich gilt; die Beschriftung liest sie.
 *
 * @param range
 * @param anchorKey   YYYY-MM-DD im Zeitraum, Standard heute
 * @param weekStartsOn
 * @param opts  `today` nur fuer Tests; sonst `todayKey()`
 *        (Tag des Haushalts, utils/date.js).
 * @returns
 */
export function buildVitalBuckets(range: string, anchorKey?: string | null, weekStartsOn: number = 1, { today = todayKey() }: { today?: string } = {}): VitalBuckets {
  const anchor = anchorKey || today;
  const rolling = (days: number): VitalBuckets => {
    const buckets: VitalBucket[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = addLocalDays(today, -i);
      buckets.push({ key: d, date: d, gran: 'day' });
    }
    return { buckets, from: buckets[0].date, to: today, gran: 'day' };
  };

  // DER TAG (#1699) ist kein vierter Bucket-Zuschnitt: sein einziger Bucket
  // traegt die Kennzahlen, gezeichnet werden die einzelnen Messungen
  // (`readings`) an ihrer Uhrzeit. `gran: 'hour'` sagt dem Diagramm, dass die
  // X-Achse die Stunden des Tages sind.
  if (range === 'day') {
    return { buckets: [{ key: anchor, date: anchor, gran: 'day' }], from: anchor, to: anchor, gran: 'hour' };
  }

  if (range === 'year') {
    const year = parseLocalDateKey(anchor).getFullYear();
    const buckets: VitalBucket[] = [];
    for (let m = 0; m < 12; m++) {
      const first = toLocalDateKey(new Date(year, m, 1));
      buckets.push({ key: first.slice(0, 7), date: first, gran: 'month' });
    }
    return { buckets, from: buckets[0].date, to: toLocalDateKey(new Date(year, 11, 31)), gran: 'month' };
  }

  if (range === 'week') {
    const start = startOfLocalWeekKey(anchor, weekStartsOn);
    if (isRollingAnchor('week', anchor, weekStartsOn, { today })) return rolling(ROLLING_WINDOW_DAYS.week);
    const buckets: VitalBucket[] = [];
    for (let i = 0; i < 7; i++) {
      const d = addLocalDays(start, i);
      buckets.push({ key: d, date: d, gran: 'day' });
    }
    return { buckets, from: start, to: buckets[6].date, gran: 'day' };
  }

  // month (Default)
  // Am 31. reichen 30 Tage nur bis zum 2.: der Monatserste laege weder hier
  // noch im Vormonat. Das Fenster waechst dann auf den ganzen Monat.
  if (isRollingAnchor('month', anchor, weekStartsOn, { today })) {
    return rolling(Math.max(ROLLING_WINDOW_DAYS.month, Number(today.slice(8, 10))));
  }
  const d = parseLocalDateKey(anchor);
  const year = d.getFullYear();
  const month = d.getMonth();
  const days = new Date(year, month + 1, 0).getDate();
  const buckets: VitalBucket[] = [];
  for (let i = 1; i <= days; i++) {
    const key = toLocalDateKey(new Date(year, month, i));
    buckets.push({ key, date: key, gran: 'day' });
  }
  return { buckets, from: buckets[0].date, to: buckets[days - 1].date, gran: 'day' };
}

/**
 * Aggregiert Rohmessungen zu einer Trend-Serie plus Kennzahlen.
 *
 * @param rows  - Vitalwerte-Zeilen (beliebige Typen; wird intern
 *                                 nach `type` gefiltert). Erwartete Felder:
 *                                 type, value_num, value_num2, value_num3,
 *                                 unit, measured_at.
 * @param opts
 * @param opts.type            - Metrik-Typ (bp|glucose|weight|spo2|temp)
 * @param opts.range
 * @param opts.anchor        - Anker-Datum (YYYY-MM-DD) im Zeitraum
 * @param opts.weekStartsOn
 * @returns
 */
export function computeVitalSeries<R extends VitalRowLike = VitalRowLike>(rows: readonly R[] | null | undefined, opts: VitalSeriesOptions = {} as VitalSeriesOptions): VitalSeries<R> {
  const { type, range = 'month', anchor, weekStartsOn = 1, today, unitCounts } = opts;
  const metric = vitalMetric(type);
  const channels = metric ? metric.channels : ['value_num'];

  const ownRows = (Array.isArray(rows) ? rows : []).filter((r) => r && r.type === type);
  // #2328: vor Delta, Mittelwert und Achse alles in eine Einheit.
  const unit = vitalDisplayUnit(metric, unitCounts ? unitCounts.filter((c) => c.type === type) : ownRows);
  const typeRows = ownRows.map((r) => toDisplayUnit(r, type, unit));

  // Kennzahlen: letzter + vorletzter Wert über ALLE Messungen dieses Typs,
  // unabhängig vom gewählten Zeitraum (das Delta zeigt die jüngste Änderung).
  const sorted = [...typeRows].sort((a, b) => {
    const ka = String(a.measured_at);
    const kb = String(b.measured_at);
    if (ka === kb) return (b.id || 0) - (a.id || 0);
    return ka < kb ? 1 : -1;
  });
  const latest = sorted[0] || null;
  const previous = sorted[1] || null;

  const deltas: Record<VitalChannelKey, number | null> = { value_num: null, value_num2: null, value_num3: null };
  if (latest && previous) {
    for (const key of CHANNEL_KEYS) {
      const cur = toFiniteOrNull(latest[key]);
      const prev = toFiniteOrNull(previous[key]);
      if (cur !== null && prev !== null) deltas[key] = cur - prev;
    }
  }

  // Zeitraum-Serie: Buckets aufbauen und Messungen einsortieren.
  const { buckets, from, to, gran } = buildVitalBuckets(range, anchor, weekStartsOn, today ? { today } : undefined);
  const index = new Map<string, number>(buckets.map((b, i): [string, number] => [b.key, i]));
  const acc: VitalAccumulator[] = buckets.map((): VitalAccumulator => ({
    count: 0,
    sums: { value_num: 0, value_num2: 0, value_num3: 0 },
    counts: { value_num: 0, value_num2: 0, value_num3: 0 },
    min: { value_num: null, value_num2: null, value_num3: null },
    max: { value_num: null, value_num2: null, value_num3: null },
  }));

  // DIE EINZELNEN MESSUNGEN BLEIBEN STEHEN (#1699, #1798). Der Mittelwert je
  // Bucket machte aus 55 um 07:00 und 190 um 13:00 einen unauffaelligen Punkt.
  // Jeder Bucket fuehrt deshalb auch den kleinsten und den groessten Wert (das
  // Tagesband), und `readings` traegt jede Messung des Fensters mit Uhrzeit:
  // die Tagesansicht zeichnet sie an ihrer Stunde, der Blutdruck als eigenen
  // Balken.
  const readings: VitalSeriesReading[] = [];
  for (const row of typeRows) {
    const dk = dateKeyOf(row.measured_at);
    if (dk < from || dk > to) continue;
    const bucketKey = gran === 'month' ? dk.slice(0, 7) : dk;
    const i = index.get(bucketKey);
    if (i === undefined) continue;
    acc[i].count += 1;
    const reading: VitalSeriesReading = { id: row.id, index: i, date: dk, minutes: minutesOf(row.measured_at), measured_at: row.measured_at, note: row.note ?? null, value_num: null, value_num2: null, value_num3: null };
    for (const key of CHANNEL_KEYS) {
      const val = toFiniteOrNull(row[key]);
      reading[key] = val;
      if (val === null) continue;
      const a = acc[i];
      a.sums[key] += val;
      a.counts[key] += 1;
      if (a.min[key] === null || val < a.min[key]) a.min[key] = val;
      if (a.max[key] === null || val > a.max[key]) a.max[key] = val;
    }
    readings.push(reading);
  }
  readings.sort((a, b) => {
    const ka = String(a.measured_at);
    const kb = String(b.measured_at);
    if (ka === kb) return (a.id || 0) - (b.id || 0);
    return ka < kb ? -1 : 1;
  });

  const points = buckets.map((b, i): VitalSeriesPoint => {
    const a = acc[i];
    const avg = (key: VitalChannelKey): number | null => (a.counts[key] > 0 ? a.sums[key] / a.counts[key] : null);
    return {
      key: b.key,
      date: b.date,
      count: a.count,
      value_num: avg('value_num'),
      value_num2: avg('value_num2'),
      value_num3: avg('value_num3'),
      min: { ...a.min },
      max: { ...a.max },
    };
  });

  return {
    type,
    range,
    from,
    to,
    gran,
    channels,
    unit,
    points,
    readings,
    hasData: points.some((p) => p.count > 0),
    latest,
    previous,
    deltas,
  };
}
