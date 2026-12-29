/**
 * The cycle evaluations as they were computed until #2361: each one rebuilds the
 * cycles and looks up the cycle of every log on its own, and the symptom pattern
 * does it once per symptom. Frozen on purpose - test-health-cycle.js compares the
 * shared computation with them.
 */
import { addLocalDays } from '../../public/shared/date.ts';
import { PAIN_SYMPTOM_VALUES } from '../../public/shared/health-cycle/bleeding-pain.ts';
import { reconstructCycles } from '../../public/shared/health-cycle/phases.ts';
import { dayKey, mean } from '../../public/shared/health-cycle/stats.ts';
import { normalizeFeelingEntries } from '../../public/shared/health-cycle/symptoms.ts';
import { normalizeSymptomEntries, PHASE } from '../../public/shared/health-cycle/vocabulary.ts';
import type { PainSummary, PeakPainDay } from '../../public/shared/health-cycle/bleeding-pain.ts';
import type { DayPhase, ReconstructedCycle } from '../../public/shared/health-cycle/phases.ts';
import type { PhaseFrequency, SymptomPattern } from '../../public/shared/health-cycle/symptoms.ts';
import type { SymptomEntry } from '../../public/shared/health-cycle/vocabulary.ts';

const MIN_CYCLES_FOR_PEAK_PAIN_DAY = 2;
const MIN_AVG_INTENSITY_FOR_PEAK_PAIN_DAY = 2;

function daysBetween(aKey: unknown, bKey: unknown): number {
  const a = Date.parse(`${dayKey(aKey)}T00:00:00Z`);
  const b = Date.parse(`${dayKey(bKey)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  return Math.round((b - a) / 86400000);
}

function classifyDayPhase(cyc: Omit<ReconstructedCycle, 'nextStart'>, dateKey: string): DayPhase {
  if (daysBetween(cyc.cycleStart, dateKey) >= 0 && daysBetween(dateKey, cyc.mensEnd) >= 0) return PHASE.MENSTRUATION;
  if (daysBetween(cyc.lutealStart, dateKey) >= 0) return PHASE.LUTEAL;
  return 'other';
}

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

function frequencyByPhase(dayLogs: any, periods: any, settings: any, extractEntries: (log: any) => SymptomEntry[]): PhaseFrequency[] {
  const cycles = reconstructCycles(periods, settings);
  if (!cycles.length) return [];

  function phaseFor(dateKey: string): DayPhase | null {
    const cyc = cycles.find((c) => daysBetween(c.cycleStart, dateKey) >= 0 && daysBetween(dateKey, c.nextStart) > 0);
    return cyc ? classifyDayPhase(cyc, dateKey) : null;
  }

  const counts = new Map<string, Omit<PhaseFrequency, 'avgIntensity'> & { _intensities: number[] }>();
  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    const phase = phaseFor(dayKey(log.log_date));
    if (!phase) continue;
    for (const entry of extractEntries(log)) {
      const c = counts.get(entry.key) || { key: entry.key, [PHASE.MENSTRUATION]: 0, [PHASE.LUTEAL]: 0, other: 0, total: 0, _intensities: [] };
      c[phase] += 1;
      c.total += 1;
      if (entry.intensity != null) c._intensities.push(entry.intensity);
      counts.set(entry.key, c);
    }
  }
  // avgIntensity (Phase 4b): Mittel der gradierten Vorkommen, oder null, wenn
  // keine einzige Auswahl gradiert wurde - "nicht gradiert" bleibt von "mild"
  // unterscheidbar. Gefuehle liefern nie eine Intensitaet (s.u.), avgIntensity
  // bleibt fuer sie deshalb immer null - kein erfundener Wert.
  return [...counts.values()]
    .map(({ _intensities, ...c }) => ({ ...c, avgIntensity: mean(_intensities) }))
    .sort((a, b) => b.total - a.total);
}

export function referenceSymptomFrequency(dayLogs: any, periods: any, settings: any): PhaseFrequency[] {
  return frequencyByPhase(dayLogs, periods, settings, (log) => normalizeSymptomEntries(log.symptoms));
}

export function referenceFeelingFrequency(dayLogs: any, periods: any, settings: any): PhaseFrequency[] {
  return frequencyByPhase(dayLogs, periods, settings, normalizeFeelingEntries);
}

export function referencePainSummary(dayLogs: any, periods: any, settings: any, todayKey: string): PainSummary | null {
  const isPainEntry = (entry: SymptomEntry) => PAIN_SYMPTOM_VALUES.includes(entry.key);
  const painEntriesOf = (log: any) => normalizeSymptomEntries(log?.symptoms).filter(isPainEntry);

  const hasAnyPain = (dayLogs || []).some((log: any) => painEntriesOf(log).length > 0);
  if (!hasAnyPain) return null;

  const cycles = reconstructCycles(periods, settings);
  const today = dayKey(todayKey);

  // Schmerztage je rekonstruiertem Zyklus (ein Set aus Datumsschlüsseln - ein
  // Tag mit mehreren Schmerz-Symptomen zählt trotzdem nur einmal).
  const painDaysByCycle = cycles.map(() => new Set<string>());
  const intensities: number[] = [];
  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    const entries = painEntriesOf(log);
    if (!entries.length) continue;
    for (const e of entries) if (e.intensity != null) intensities.push(e.intensity);
    const dk = dayKey(log.log_date);
    const idx = cycles.findIndex((c) => daysBetween(c.cycleStart, dk) >= 0 && daysBetween(dk, c.nextStart) > 0);
    if (idx >= 0) painDaysByCycle[idx].add(dk);
  }

  // Laufender Zyklus = der letzte rekonstruierte (dessen `nextStart` bei einer
  // noch nicht begonnenen Folgeperiode aus dem Ø-Zyklus geschätzt ist, siehe
  // reconstructCycles()) - Schmerztage darin nur bis heute zählen, ein "Tag"
  // in der Zukunft hat ohnehin keinen Log.
  const currentIdx = cycles.length - 1;
  const currentCyclePainDays = currentIdx >= 0
    ? [...painDaysByCycle[currentIdx]].filter((dk) => daysBetween(dk, today) >= 0).length
    : 0;

  // Ø nur über ABGESCHLOSSENE Zyklen (alle außer dem laufenden) - der laufende
  // ist noch nicht fertig beobachtet und würde den Schnitt sonst systematisch
  // nach unten ziehen.
  const pastCounts = painDaysByCycle.slice(0, -1).map((s) => s.size);
  const avgPainDaysPerCycle = pastCounts.length ? mean(pastCounts) : null;

  return { currentCyclePainDays, avgPainDaysPerCycle, avgIntensity: mean(intensities) };
}

export function referencePeakPainDay(dayLogs: any, periods: any, settings: any): PeakPainDay | null {
  const allCycles = reconstructCycles(periods, settings);
  // Der letzte Eintrag ist der laufende Zyklus (siehe Dokblock) - hier immer
  // ausgeschlossen, unabhaengig von "heute", weil diese Funktion rein aus der
  // Historie ableitet; der Aufrufer vergleicht das Ergebnis selbst gegen den
  // aktuellen Zyklustag.
  const pastCycles = allCycles.slice(0, -1);
  if (pastCycles.length < MIN_CYCLES_FOR_PEAK_PAIN_DAY) return null;

  // Eimer je (Symptom, Zyklustag): gradierte Intensitaeten + welche Zyklen
  // (per Index) ueberhaupt beigetragen haben - Letzteres zaehlt VERSCHIEDENE
  // Zyklen, nicht Einzel-Eintraege (ein Symptom kommt je Tag ohnehin nur
  // einmal normalisiert vor, siehe normalizeSymptomEntries()).
  const buckets = new Map<string, { intensities: number[]; cycleIdxs: Set<number> }>();
  let maxDay = 0;
  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    const dk = dayKey(log.log_date);
    const cycIdx = pastCycles.findIndex((c) => daysBetween(c.cycleStart, dk) >= 0 && daysBetween(dk, c.nextStart) > 0);
    if (cycIdx < 0) continue;
    const day = daysBetween(pastCycles[cycIdx].cycleStart, dk) + 1;
    if (day > maxDay) maxDay = day;
    for (const entry of normalizeSymptomEntries(log.symptoms)) {
      if (!PAIN_SYMPTOM_VALUES.includes(entry.key) || entry.intensity == null) continue;
      const key = `${entry.key}|${day}`;
      let b = buckets.get(key);
      if (!b) { b = { intensities: [], cycleIdxs: new Set() }; buckets.set(key, b); }
      b.intensities.push(entry.intensity);
      b.cycleIdxs.add(cycIdx);
    }
  }

  let best: PeakPainDay | null = null;
  for (let day = 1; day <= maxDay; day += 1) {
    for (const symptomKey of PAIN_SYMPTOM_VALUES) {
      const b = buckets.get(`${symptomKey}|${day}`);
      if (!b || b.cycleIdxs.size < MIN_CYCLES_FOR_PEAK_PAIN_DAY) continue;
      const avgIntensity = mean(b.intensities)!;
      if (avgIntensity < MIN_AVG_INTENSITY_FOR_PEAK_PAIN_DAY) continue;
      // Strikt groesser statt >=: die aufsteigende Tagesschleife trifft den
      // frueheren Tag zuerst, ein Gleichstand darf ihn deshalb nicht verdraengen.
      if (!best || avgIntensity > best.avgIntensity) {
        best = { cycleDay: day, symptomKey, avgIntensity, cycles: b.cycleIdxs.size };
      }
    }
  }
  return best;
}
