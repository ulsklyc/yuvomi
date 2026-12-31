/**
 * Which cycle every day log belongs to, worked out once for all evaluations that ask
 * (symptom patterns, frequency by phase, pain summary, strongest pain day).
 */

import { cycleBounds, phaseOnDay, reconstructCycles } from './phases.ts';
import { dayKey, dayNumber } from './stats.ts';
import { normalizeSymptomEntries } from './vocabulary.ts';
import type { CycleBounds, DayPhase, ReconstructedCycle } from './phases.ts';
import type { CycleDayLog, CyclePeriod, CycleSettingsInput, SymptomEntry } from './vocabulary.ts';

/** Der Platz eines Tages in EINEM Zyklus. */
interface CycleMatch {
  /** Index in CycleHistory.cycles. */
  index: number;
  /** Zyklustag, 1-indiziert ab cycleStart. */
  day: number;
  phase: DayPhase;
}

export interface HistoryRow {
  log: CycleDayLog;
  symptoms: readonly SymptomEntry[];
  /** null: der Log traegt kein Datum und zaehlt nur, wo keines gebraucht wird. */
  dateKey: string | null;
  /** Der AELTESTE Zyklus, der den Tag enthaelt; null vor dem ersten Zyklus. */
  oldest: CycleMatch | null;
  /** Der JUENGSTE Zyklus, der den Tag enthaelt. */
  newest: CycleMatch | null;
}

export interface CycleHistory {
  /** Aelteste zuerst, ALLE Zyklen - wer nur die letzten will, begrenzt selbst. */
  cycles: readonly ReconstructedCycle[];
  bounds: readonly CycleBounds[];
  rows: readonly HistoryRow[];
}

/**
 * Zyklen, Grenzen und die Zuordnung Tages-Log -> Zyklus in EINEM Durchlauf (#2361).
 *
 * ZWEI TREFFER JE LOG: gueltige Zyklen ueberschneiden sich nie, ein Startdatum wie
 * "2026-02-30" (Date.parse liest es als 2. Maerz) aber schon. Die Haeufigkeiten und
 * die Schmerzwerte suchen vom aeltesten Zyklus her, die Symptom-Muster vom
 * juengsten; beide behalten ihre Richtung.
 */
export function cycleHistory(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}): CycleHistory {
  const cycles = reconstructCycles(periods, settings);
  const bounds = cycles.map(cycleBounds);
  const matchAt = (index: number, n: number): CycleMatch => ({ index, day: n - bounds[index].start + 1, phase: phaseOnDay(bounds[index], n) });

  const rows: HistoryRow[] = [];
  for (const log of (dayLogs || [])) {
    if (!log) continue;
    const symptoms = normalizeSymptomEntries(log.symptoms);
    if (!log.log_date) {
      rows.push({ log, symptoms, dateKey: null, oldest: null, newest: null });
      continue;
    }
    const dateKey = dayKey(log.log_date);
    const n = dayNumber(dateKey);
    let first = -1;
    let last = -1;
    for (let i = 0; i < bounds.length; i += 1) {
      if (!(n >= bounds[i].start && n < bounds[i].next)) continue;
      if (first < 0) first = i;
      last = i;
    }
    const oldest = first < 0 ? null : matchAt(first, n);
    rows.push({ log, symptoms, dateKey, oldest, newest: last === first ? oldest : matchAt(last, n) });
  }
  return { cycles, bounds, rows };
}
