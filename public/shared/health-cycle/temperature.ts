/**
 * Basal temperature: unit conversion, the chart series and the shift that confirms an ovulation.
 */

import { dayKey, mean } from './stats.ts';
import type { CycleDayLog } from './vocabulary.ts';

export interface TemperatureReading {
  date: string;
  celsius: number;
}

// --------------------------------------------------------
// Basaltemperatur (BBT) — Eisprung-Bestätigung per Temperaturanstieg
// --------------------------------------------------------

// 0,2 °C ist die uebliche Schwelle der "3-ueber-6"-Coverline-Methode
// (Fruchtbarkeitsbewusstsein-Praxis, nicht klinisch normiert - siehe
// "kein Medizinprodukt" in docs/SPEC.md). Sechs Tage Basislinie, drei Tage
// ueber der Schwelle in Folge.
const TEMP_SHIFT_THRESHOLD_C = 0.2;

const TEMP_BASELINE_READINGS = 6;

const TEMP_SUSTAINED_DAYS = 3;

/** Celsius aus einem Wert + Einheit ('c'|'f'), oder null bei unbrauchbarer Eingabe. */
function toCelsius(value: unknown, unit: string | null | undefined): number | null {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return unit === 'f' ? (n - 32) * 5 / 9 : n;
}

/**
 * Basaltemperatur-Messungen aus Tages-Logs, nach Celsius vereinheitlicht,
 * chronologisch sortiert. Geteilte Grundlage für detectTemperatureShift() und
 * bbtSeries() - beide brauchen dieselbe Extraktion, nur mit/ohne Zyklus-Filter.
 * @param sinceKey - nur Messungen ab diesem Datum (YYYY-MM-DD).
 */
function temperatureReadings(dayLogs: readonly CycleDayLog[] | null | undefined, sinceKey: string | null = null): TemperatureReading[] {
  const since = sinceKey ? dayKey(sinceKey) : null;
  return (dayLogs || [])
    .filter((l) => l && l.basal_temp != null && (!since || dayKey(l.log_date) >= since))
    .map((l) => ({ date: dayKey(l.log_date), celsius: toCelsius(l.basal_temp, l.basal_temp_unit) }))
    .filter((r): r is TemperatureReading => r.celsius != null)
    .sort((a, b) => (a.date < b.date ? -1 : (a.date > b.date ? 1 : 0)));
}

/**
 * Basaltemperatur-Reihe für die Trend-Ansicht (Phase 4) - alle geloggten
 * Messungen, nicht nur die des laufenden Zyklus (anders als
 * detectTemperatureShift(), das bewusst nur den AKTUELLEN Zyklus bewertet).
 */
export function bbtSeries(dayLogs: readonly CycleDayLog[] | null | undefined): TemperatureReading[] {
  return temperatureReadings(dayLogs);
}

/**
 * Erkennt den Temperaturanstieg, der einen Eisprung bestätigt (Coverline-
 * Methode): der erste Tag, dessen Wert mindestens TEMP_SHIFT_THRESHOLD_C ueber
 * dem Mittel der TEMP_BASELINE_READINGS vorangehenden (niedrigeren) Messungen
 * liegt, sofern die naechsten TEMP_SUSTAINED_DAYS − 1 Tage denselben Schwellwert
 * halten. Arbeitet auf der REIHENFOLGE der tatsaechlich geloggten Messungen,
 * nicht auf Kalendertagen - fehlende Tage sind damit kein Sonderfall.
 *
 * Bewusst KEINE Ausnahme-Regel fuer einen einzelnen Ausreisser-Tag (wie echte
 * Fruchtbarkeitsbewusstsein-Methoden sie kennen) - eine einfache, nachvoll-
 * ziehbare Regel statt einer zweiten, die niemand ohne Anleitung nachrechnen
 * kann. Rauschen (ein Tag unter der Schwelle innerhalb der drei) lässt diesen
 * Kandidaten scheitern; die Schleife prüft den nächsten möglichen Starttag.
 *
 * @param dayLogs - cycle_day_logs-Zeilen (log_date, basal_temp, basal_temp_unit).
 * @param cycleStart - Beginn des aktuellen Zyklus (YYYY-MM-DD); Messungen davor zählen nicht.
 * @returns Datum (YYYY-MM-DD) des ersten Tages im Anstieg, oder null ohne hinreichenden Befund.
 */
export function detectTemperatureShift(dayLogs: readonly CycleDayLog[] | null | undefined, cycleStart: string): string | null {
  const readings = temperatureReadings(dayLogs, cycleStart);

  if (readings.length < TEMP_BASELINE_READINGS + TEMP_SUSTAINED_DAYS) return null;

  for (let i = TEMP_BASELINE_READINGS; i <= readings.length - TEMP_SUSTAINED_DAYS; i += 1) {
    const baseline = mean(readings.slice(i - TEMP_BASELINE_READINGS, i).map((r) => r.celsius));
    if (baseline == null) continue;
    const threshold = baseline + TEMP_SHIFT_THRESHOLD_C;
    const sustained = readings.slice(i, i + TEMP_SUSTAINED_DAYS).every((r) => r.celsius >= threshold);
    if (sustained) return readings[i].date;
  }
  return null;
}
