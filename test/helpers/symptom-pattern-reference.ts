/**
 * The symptom pattern as it was computed until #2361: every symptom rebuilds the
 * cycles, the phase of every day and the match of every log on its own. Frozen on
 * purpose - test-health-cycle.js compares the shared computation with it.
 */
import { addLocalDays } from '../../public/shared/date.ts';
import { classifyDayPhase, reconstructCycles } from '../../public/shared/health-cycle/phases.ts';
import { dayKey, daysBetween } from '../../public/shared/health-cycle/stats.ts';
import { normalizeSymptomEntries, PHASE } from '../../public/shared/health-cycle/vocabulary.ts';
import type { DayPhase, ReconstructedCycle } from '../../public/shared/health-cycle/phases.ts';
import type { SymptomPattern } from '../../public/shared/health-cycle/symptoms.ts';

export function referenceSymptomPattern(dayLogs: any, periods: any, settings: any, symptomKey: string, maxCycles: number = 6): SymptomPattern {
  const allCycles = reconstructCycles(periods, settings);
  if (!allCycles.length) return { cycles: [], occurredCount: 0, totalCount: 0, mostCommonPhase: null, typicalDaysBeforePeriod: null };

  // Juengster Zyklus zuerst, auf maxCycles gedeckelt.
  const recent = [...allCycles].reverse().slice(0, maxCycles);
  // Nach dem CYKLUS-OBJEKT selbst indiziert, nicht nach cycleStart: zwei
  // Perioden mit identischem Startdatum (entartete, aber vom Schema nicht
  // ausgeschlossene Eingabe) haetten sonst denselben String-Schluessel und
  // teilten sich dieselbe occurredOnDays-Liste.
  const occByCycle = new Map<ReconstructedCycle, number[]>(recent.map((c) => [c, []]));
  const phaseCounts: Record<DayPhase, number> = { [PHASE.MENSTRUATION]: 0, [PHASE.LUTEAL]: 0, other: 0 };

  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    const dateKey = dayKey(log.log_date);
    const cyc = recent.find((c) => daysBetween(c.cycleStart, dateKey) >= 0 && daysBetween(dateKey, c.nextStart) > 0);
    if (!cyc) continue;
    const hasSymptom = normalizeSymptomEntries(log.symptoms).some((e) => e.key === symptomKey);
    if (!hasSymptom) continue;
    occByCycle.get(cyc)!.push(daysBetween(cyc.cycleStart, dateKey) + 1);
    phaseCounts[classifyDayPhase(cyc, dateKey)] += 1;
  }

  const cycles = recent.map((c) => {
    const cycleLength = daysBetween(c.cycleStart, c.nextStart);
    const phaseByDay = Array.from({ length: cycleLength }, (_, i) => classifyDayPhase(c, addLocalDays(c.cycleStart, i)));
    return {
      cycleStart: c.cycleStart,
      cycleLength,
      occurredOnDays: occByCycle.get(c)!.sort((a, b) => a - b),
      phaseByDay,
    };
  });

  const occurredCount = cycles.filter((c) => c.occurredOnDays.length > 0).length;
  const maxPhaseCount = Math.max(...Object.values(phaseCounts));
  const mostCommonPhase = maxPhaseCount > 0
    ? ([PHASE.MENSTRUATION, PHASE.LUTEAL, 'other'] as const).find((k) => phaseCounts[k] === maxPhaseCount)!
    : null;

  // Haeufigste "N Tage vor der Periode" unter den LUTEALEN Vorkommen - "vor
  // der Periode" ist nur dort eine natuerliche Bezugsgroesse (waehrend der
  // Menstruation oder in der Sammelkategorie "Sonstige" ergibt "davor" keinen
  // intuitiven Sinn). +1, weil der letzte Zyklustag selbst schon 1 Tag vor dem
  // naechsten Periodenbeginn liegt, nicht 0. Erst ab zwei Zyklen mit demselben
  // Wert gilt das als Muster statt Zufall; bei Gleichstand gewinnt der Wert
  // aus dem juengeren Zyklus (cycles ist bereits juengster-zuerst sortiert).
  const lutealDaysBeforeCounts = new Map<number, number>();
  for (const c of cycles) {
    for (const day of c.occurredOnDays) {
      if (c.phaseByDay[day - 1] !== PHASE.LUTEAL) continue;
      const daysBefore = c.cycleLength - day + 1;
      lutealDaysBeforeCounts.set(daysBefore, (lutealDaysBeforeCounts.get(daysBefore) || 0) + 1);
    }
  }
  let typicalDaysBeforePeriod: number | null = null;
  let bestCount = 1;
  for (const [daysBefore, count] of lutealDaysBeforeCounts) {
    if (count > bestCount) { bestCount = count; typicalDaysBeforePeriod = daysBefore; }
  }

  return { cycles, occurredCount, totalCount: cycles.length, mostCommonPhase, typicalDaysBeforePeriod };
}
