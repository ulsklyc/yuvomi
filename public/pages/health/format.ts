/**
 * Number, duration and value formats of the readings.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t, getNumberFormat } from '/i18n.js';
import { moodStep, splitDuration } from '/utils/health-vitals.js';

/**
 * Eine Messart aus VITAL_METRICS (utils/health-vitals.js), so weit die
 * Gesundheitsseite sie liest. Die Quelle bleibt das eingefrorene Array dort;
 * `format` und die Grenzen sind je Metrik optional.
 */
export interface VitalMetric {
  type: string;
  icon?: string;
  labelKey: string;
  channels: string[];
  channelLabelKeys?: string[];
  units: readonly string[];
  format?: string;
  minSpan?: Record<string, number | undefined>;
  axes?: VitalAxis[];
  domain?: { min: number; max: number };
  ceiling?: number;
}

/** Eine Achse einer Messart: die Kanaele, die sie traegt (R21, D6). */
export interface VitalAxis {
  channels: number[];
  unit?: string;
  minSpan?: number;
}

/** Der Wert einer Messung: die Zeile aus der Liste oder eine Marke der Serie. */
export interface VitalValueRow {
  value_num: number | null;
  value_num2: number | null;
  unit?: string | null;
}

// --------------------------------------------------------
// Zahlen-/Delta-Formatierung (lokalisiert)
// --------------------------------------------------------

export function fmtNum(value: unknown, opts?: Intl.NumberFormatOptions) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '-';
  return getNumberFormat({ maximumFractionDigits: 1, ...opts }).format(Number(value));
}

export function fmtDelta(value: number | null | undefined) {
  if (value === null || value === undefined) return '';
  return getNumberFormat({ maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(value);
}

// --------------------------------------------------------
// Metrik-abhängige Wertdarstellung
// --------------------------------------------------------
// Eine Metrik sagt über `format`, wie ihre Zahlen gelesen werden; Karten,
// Verlaufsliste, Chart-Tooltips und Übersicht fragen ausschließlich hier nach.
// Vorher trug jede dieser Stellen ihren eigenen `type === 'bp'`-Zweig - mit
// Schlaf und Stimmung wären daraus fünf dreifache Verzweigungen geworden.

/** Dezimalstunden als „7 h 30 min". */
function fmtDuration(value: number | null | undefined) {
  const parts = splitDuration(value);
  if (!parts) return '-';
  const hours = fmtNum(parts.hours, { maximumFractionDigits: 0 });
  const minutes = fmtNum(parts.minutes, { maximumFractionDigits: 0 });
  if (parts.hours && parts.minutes) return t('health.duration.hm', { hours, minutes });
  if (parts.hours) return t('health.duration.h', { hours });
  return t('health.duration.m', { minutes });
}

/** Ein einzelner Kanalwert (Chart-Punkt, Screenreader-Tabelle). */
export function fmtChannelValue(metric: VitalMetric, value: number | null | undefined) {
  if (value === null || value === undefined) return '-';
  if (metric?.format === 'duration') return fmtDuration(value);
  if (metric?.format === 'scale') return t(moodStep(value)?.labelKey || 'health.vitals.noValue');
  return fmtNum(value);
}

/** Der Wert einer ganzen Messung, wie er auf Karte und Verlaufszeile steht. */
export function vitalValueText(metric: VitalMetric, row: VitalValueRow | null) {
  if (!row) return '-';
  if (metric?.format === 'pair') return `${fmtNum(row.value_num)}/${fmtNum(row.value_num2)}`;
  return fmtChannelValue(metric, row.value_num);
}

// Die Einheit steckt bei Dauer und Skala schon im Wertetext („7 h 30 min") oder
// existiert gar nicht - sie ein zweites Mal danebenzusetzen ergäbe „7 h 30 min h".
export function vitalUnitText(metric: VitalMetric, row: VitalValueRow | null) {
  if (metric?.format === 'duration' || metric?.format === 'scale') return '';
  return row?.unit || '';
}

/**
 * Wert und Einheit einer KARTE (Vitalwerte-Tab und Uebersicht).
 *
 * Eine Dauer steht dort als „7:30" mit der Einheit daneben, nicht als der Satz
 * „7 Std. 30 Min.": gemessen bei 390px lief der Satz 13px aus der Karte
 * (scrollWidth 173 > clientWidth 147, Re-Critique 2026-09-28 A6 P2-4). Verlauf,
 * Tooltip und Screenreader-Tabelle behalten den Satz (vitalValueText) - dort
 * ist Platz, und dort wird gelesen statt ueberflogen.
 */
export function vitalCardValue(metric: VitalMetric, row: VitalValueRow | null) {
  if (metric?.format === 'duration') {
    const parts = splitDuration(row?.value_num);
    if (!parts) return { value: '-', unit: '' };
    const hours = fmtNum(parts.hours, { maximumFractionDigits: 0 });
    const minutes = getNumberFormat({ minimumIntegerDigits: 2, maximumFractionDigits: 0, useGrouping: false }).format(parts.minutes);
    return { value: `${hours}:${minutes}`, unit: t('health.duration.unitH') };
  }
  return { value: vitalValueText(metric, row), unit: vitalUnitText(metric, row) };
}

/** Delta zum Vorwert. Bei Schlaf in Minuten, weil „+0,5" niemand als Zeit liest. */
export function fmtVitalDelta(metric: VitalMetric, delta: number | null | undefined) {
  if (delta === null || delta === undefined) return '';
  if (metric?.format === 'duration') {
    const minutes = Math.round(delta * 60);
    return t('health.duration.m', {
      minutes: getNumberFormat({ maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(minutes),
    });
  }
  return fmtDelta(delta);
}
