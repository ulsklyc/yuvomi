/**
 * Past cycles from logged periods: where a cycle starts, which phase a day belongs to, and the
 * "open episode" rule (a period without an end lasts the average length).
 */

import { addLocalDays } from '../date.ts';
import { sortPeriodsAsc, cycleStats, dayKey, dayNumber, daysBetween } from './stats.ts';
import { PHASE } from './vocabulary.ts';
import type { CyclePeriod, CycleSettingsInput } from './vocabulary.ts';

export interface ReconstructedCycle {
  cycleStart: string;
  nextStart: string;
  mensEnd: string;
  lutealStart: string;
}

/** Die grobe Einordnung eines Tages im rekonstruierten Zyklus. */
export type DayPhase = typeof PHASE.MENSTRUATION | typeof PHASE.LUTEAL | 'other';

/**
 * Zyklus-Grenzen je geloggter Periode - die gemeinsame Basis von
 * symptomFrequencyByPhase() (Phase 4) und symptomCyclePattern() (Phase 4c),
 * herausgezogen statt zweimal dieselbe Rekonstruktion zu pflegen. Aufsteigend
 * sortiert (ältester Zyklus zuerst), wie sortPeriodsAsc() es liefert.
 *
 * Der letzte (ggf. noch laufende) Zyklus hat keinen "nächsten" Periodenstart -
 * er fällt auf Ø-Zykluslänge (cycleStats()) zurück, dieselbe Regel wie
 * predictCycle().
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 */
export function reconstructCycles(periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}): ReconstructedCycle[] {
  const asc = sortPeriodsAsc(periods);
  if (!asc.length) return [];
  const stats = cycleStats(asc, settings);
  return asc.map((p, i) => {
    const cycleStart = dayKey(p.start_date);
    const nextStart = i + 1 < asc.length ? dayKey(asc[i + 1].start_date) : addLocalDays(cycleStart, stats.avgCycle);
    const mensEnd = p.end_date ? dayKey(p.end_date) : addLocalDays(cycleStart, stats.avgPeriod - 1);
    const lutealStart = addLocalDays(nextStart, -stats.lutealLength);
    return { cycleStart, nextStart, mensEnd, lutealStart };
  });
}

/** Die Grenzen eines Zyklus als Tagesnummern (dayNumber()); `next` gehoert nicht mehr dazu. */
export interface CycleBounds {
  start: number;
  next: number;
  mensEnd: number;
  lutealStart: number;
}

export function cycleBounds(cyc: ReconstructedCycle): CycleBounds {
  return { start: dayNumber(cyc.cycleStart), next: dayNumber(cyc.nextStart), mensEnd: dayNumber(cyc.mensEnd), lutealStart: dayNumber(cyc.lutealStart) };
}

/**
 * Ordnet EINEN Tag innerhalb EINES bekannten Zyklus einer von drei Phasen zu.
 *
 * DREI EIMER STATT FÜNF, UND DAS IST ABSICHT: predictCycle()/buildCycleCalendar()
 * kennen fünf Phasen, aber immer nur für EINEN (den aktuellen) Zyklus relativ zu
 * "heute". Für JEDEN historischen Tag dieselben fünf Grenzen (insbesondere
 * follikulär vs. fruchtbar) nachzubilden bräuchte eine zweite, über alle
 * vergangenen Zyklen laufende Kopie dieser Logik - fehleranfällig für einen
 * Nutzen, den ein grobes Raster schon trägt. Menstruation (geloggter Zeitraum)
 * und Luteal (Eisprung-Tag bis zum nächsten Periodenbeginn, aus dem TATSÄCHLICHEN
 * Abstand der jeweiligen Perioden - nicht aus einem Haushalts-Durchschnitt)
 * beantworten die eigentlich gefragten Muster ("PMS-Symptome", "Periodenschmerz");
 * alles andere fällt in eine dritte "other"-Sammelkategorie - kein eigener
 * PHASE-Wert, weil sie bewusst KEIN fruchtbares Fenster behauptet.
 *
 * Gerechnet wird auf Tagesnummern: wer viele Tage fragt, liest jedes Datum nur einmal.
 *
 * @param bounds - cycleBounds() eines Eintrags aus reconstructCycles().
 * @returns PHASE.MENSTRUATION | PHASE.LUTEAL | 'other'
 */
export function phaseOnDay(bounds: CycleBounds, day: number): DayPhase {
  if (day >= bounds.start && day <= bounds.mensEnd) return PHASE.MENSTRUATION;
  if (day >= bounds.lutealStart) return PHASE.LUTEAL;
  return 'other';
}

// --------------------------------------------------------
// Monatskalender
// --------------------------------------------------------

/**
 * Datumsspanne EINER Periode: abgeschlossen → start_date..end_date, offen
 * (kein end_date, laeuft noch) → start_date..start_date+avgPeriod-1. Von
 * loggedPeriodPhase() (Kalenderzellen) UND periodFlowSummary() (B-2,
 * Historie-Chip) geteilt, statt die "offene Episode" Regel zweimal zu pflegen.
 */
export function periodDateRange(period: CyclePeriod, avgPeriod: number): { start: string; end: string } {
  const s = dayKey(period.start_date);
  const e = period.end_date ? dayKey(period.end_date) : addLocalDays(s, avgPeriod - 1);
  return { start: s, end: e };
}

/** Deckt ein Datum eine geloggte Periode ab? (offene Episode → avgPeriod Tage). */
export function loggedPeriodPhase(dateKey: string, periodsAsc: readonly CyclePeriod[], avgPeriod: number): boolean {
  return periodsAsc.some((p) => {
    const { start: s, end: e } = periodDateRange(p, avgPeriod);
    return daysBetween(s, dateKey) >= 0 && daysBetween(dateKey, e) >= 0;
  });
}
