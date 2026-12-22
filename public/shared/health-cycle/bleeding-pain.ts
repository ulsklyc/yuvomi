/**
 * Bleeding and pain summaries: strongest flow and flow load of a period, the calm "talk to a
 * doctor" signal, pain days against the average, the day that usually hurts most.
 */

import { todayKey as householdToday } from '../date.ts';
import { periodDateRange, reconstructCycles } from './phases.ts';
import { dayKey, daysBetween, sortPeriodsAsc, mean } from './stats.ts';
import { DEFAULT_PERIOD, flowLevel, normalizeSymptomEntries } from './vocabulary.ts';
import type { CycleDayLog, CyclePeriod, CycleSettingsInput, SymptomEntry } from './vocabulary.ts';

export interface PeriodFlowStats {
  heaviest: string | null;
  load: number;
  loggedDays: number;
}

export interface PainSummary {
  currentCyclePainDays: number;
  avgPainDaysPerCycle: number | null;
  avgIntensity: number | null;
}

export interface PeakPainDay {
  cycleDay: number;
  symptomKey: string;
  avgIntensity: number;
  cycles: number;
}

/**
 * B-2/B-3: Blutungsstärke-Kennzahlen EINER Periode in
 * EINEM Durchlauf über ihre Log-Spanne (periodDateRange(), dieselbe "offene
 * Episode laeuft avgPeriod Tage"-Regel wie loggedPeriodPhase()) - stärkster
 * geloggter Flow-Wert (B-2, Historie-Chip) UND die Summe der FLOW_LEVELS-
 * Ränge (B-3, Blutungslast-Trend: "insgesamt stärker/schwächer geworden" statt
 * nur "stärkster Tag" - ein einzelner starker Tag in einer sonst leichten
 * Periode soll die Last nicht wie einen durchgehend starken Zyklus aussehen
 * lassen). periodFlowSummary()/periodFlowLoad() waren bislang zwei fast
 * identische Schleifen über dieselbe Spanne; sie bleiben als dünne Wrapper
 * bestehen (kleinerer Diff an den bestehenden Aufrufstellen in health.js).
 *
 * @param period - eine Zeile aus cycle.periods (start_date, end_date?).
 * @param logs - cycle_day_logs (log_date, flow).
 * @param avgPeriod - Fallback-Länge einer offenen
 *        Episode; Aufrufer sollten cycleStats(...).avgPeriod durchreichen,
 *        wenn bekannt (History kennt die echte Zyklushistorie).
 *          null, wenn im Zeitraum kein einziger Tag einen Flow-Wert trägt.
 */
export function periodFlowStats(period: CyclePeriod, logs: readonly CycleDayLog[] | null | undefined, avgPeriod: number = DEFAULT_PERIOD): PeriodFlowStats | null {
  const { start, end } = periodDateRange(period, avgPeriod);
  let heaviestRank = 0;
  let heaviest: string | null = null;
  let load = 0;
  let loggedDays = 0;
  for (const log of (logs || [])) {
    if (!log?.flow || !log.log_date) continue;
    const d = dayKey(log.log_date);
    if (daysBetween(start, d) < 0 || daysBetween(d, end) < 0) continue;
    loggedDays += 1;
    const level = flowLevel(log.flow);
    if (level) {
      load += level.rank;
      if (level.rank > heaviestRank) { heaviestRank = level.rank; heaviest = level.value; }
    }
  }
  return loggedDays ? { heaviest, load, loggedDays } : null;
}

/** Dünner Wrapper um periodFlowStats() - nur der stärkste Flow-Wert + Anzahl geloggter Tage (B-2, Historie-Chip). */
export function periodFlowSummary(period: CyclePeriod, logs: readonly CycleDayLog[] | null | undefined, avgPeriod: number = DEFAULT_PERIOD): Omit<PeriodFlowStats, 'load'> | null {
  const stats = periodFlowStats(period, logs, avgPeriod);
  return stats ? { heaviest: stats.heaviest, loggedDays: stats.loggedDays } : null;
}

/** Dünner Wrapper um periodFlowStats() - nur die Blutungslast + Anzahl geloggter Tage (B-3, Trend). */
export function periodFlowLoad(period: CyclePeriod, logs: readonly CycleDayLog[] | null | undefined, avgPeriod: number = DEFAULT_PERIOD): Omit<PeriodFlowStats, 'heaviest'> | null {
  const stats = periodFlowStats(period, logs, avgPeriod);
  return stats ? { load: stats.load, loggedDays: stats.loggedDays } : null;
}

// Letzten wie vielen ABGESCHLOSSENEN Episoden das Blutungsstärke-Muster
// (heavyBleedingSignal()) betrachtet - 5 ist großzügig genug für ein Muster,
// ohne uralte Historie mitzuziehen, die für die aktuelle Situation nichts
// mehr aussagt.
const HEAVY_BLEEDING_LOOKBACK = 5;

// Ab wie vielen "schweren" Episoden unter den betrachteten das Muster gilt -
// zwei von fünf wäre noch im Rahmen normaler Schwankung, drei ein wiederholter
// Befund.
const HEAVY_BLEEDING_MIN_HEAVY_COUNT = 3;

// Eine Periode über 7 Tage gilt in gängiger Patientenaufklärung (z. B.
// ACOG-nahe Quellen) als "verlängert" - dieselbe undogmatische Haltung wie
// TYPICAL_CYCLE_RANGE, kein Anspruch auf einen klinisch validierten Wert.
const LONG_PERIOD_THRESHOLD_DAYS = 7;

/**
 * B-4: ruhiges Muster-Prädikat für den ergänzenden Hinweis "das mit einem Arzt
 * besprechen" - KEINE Diagnose, dieselbe Zurückhaltung wie der übrige
 * "kein Medizinprodukt"-Disclaimer. Betrachtet nur ABGESCHLOSSENE Episoden
 * (end_date gesetzt) - eine noch laufende Periode ist weder als "schwer" noch
 * als "lang" fertig beobachtet. 'heavy' hat Vorrang vor 'long', wenn beides
 * zuträfe - die UI zeigt ohnehin nur EINEN Hinweis, keine Rangfolge sonst nötig.
 */
export function heavyBleedingSignal(periods: readonly CyclePeriod[] | null | undefined, logs: readonly CycleDayLog[] | null | undefined): false | 'heavy' | 'long' {
  const completed = sortPeriodsAsc(periods).filter((p) => p.end_date).slice(-HEAVY_BLEEDING_LOOKBACK);
  if (!completed.length) return false;

  const heavyCount = completed.filter((p) => periodFlowSummary(p, logs)?.heaviest === 'heavy').length;
  if (heavyCount >= HEAVY_BLEEDING_MIN_HEAVY_COUNT) return 'heavy';

  const hasLongEpisode = completed.some((p) => daysBetween(p.start_date, p.end_date) + 1 > LONG_PERIOD_THRESHOLD_DAYS);
  if (hasLongEpisode) return 'long';

  return false;
}

// Die vier schmerzbezogenen Symptom-Presets - eine feste, kleine Liste
// (kein weiteres Preset-Feld auf SYMPTOM_TYPES, das jedes andere Symptom auch
// bräuchte, nur um an EINER Stelle vier Werte auszuzeichnen).
export const PAIN_SYMPTOM_VALUES: readonly string[] = Object.freeze(['cramps', 'headache', 'backache', 'joint_pain']);

/**
 * Schmerz-Zusammenfassung über die vier schmerzbezogenen Symptome
 * (PAIN_SYMPTOM_VALUES) - EIN kompaktes Feld statt vier Einzel-Trends.
 * "Schmerztage" zählt TAGE, nicht Einzel-Einträge: ein Tag mit zwei
 * Schmerz-Symptomen zählt trotzdem nur einmal (dieselbe Zählweise wie
 * symptomCyclePattern()s `occurredOnDays`).
 *
 * `currentCyclePainDays`: Schmerztage seit Beginn des laufenden (jüngsten
 * geloggten) Zyklus bis `todayKey`.
 * `avgPainDaysPerCycle`: Mittel der Schmerztage über die ABGESCHLOSSENEN
 * Zyklen (alle außer dem laufenden) - `null` ohne einen einzigen.
 * `avgIntensity`: Mittel ALLER gradierten Schmerz-Vorkommen, unabhängig vom
 * Zyklus - ein einzelner Zyklus hätte oft zu wenige gradierte Werte für ein
 * aussagekräftiges Mittel.
 *
 * `null` als Ganzes, wenn noch nie ein Schmerz-Symptom geloggt wurde - keine
 * Kachel ohne jede Grundlage.
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 */
export function painSummary(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, todayKey: string = householdToday()): PainSummary | null {
  const isPainEntry = (entry: SymptomEntry) => PAIN_SYMPTOM_VALUES.includes(entry.key);
  const painEntriesOf = (log: CycleDayLog | null | undefined) => normalizeSymptomEntries(log?.symptoms).filter(isPainEntry);

  const hasAnyPain = (dayLogs || []).some((log) => painEntriesOf(log).length > 0);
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

// Mindestanzahl VERSCHIEDENER abgeschlossener Zyklen mit einer gradierten
// Auswahl an genau diesem Zyklustag, bevor "dein staerkster Schmerztag" als
// Muster gilt - ein einzelner starker Nachmittag ist Zufall, kein Befund
// (dieselbe Zurueckhaltung wie MIN_ELIGIBLE_CYCLES_FOR_DAY bei
// predictSymptomLikelihood()).
const MIN_CYCLES_FOR_PEAK_PAIN_DAY = 2;

// Ab dieser Ø-Intensitaet (Skala 1-3, siehe INTENSITY_LEVELS) gilt ein Tag
// ueberhaupt erst als schmerzhaft genug fuer die Aussage - "mild" (Ø < 2)
// waere keine "staerkster Schmerztag"-Behauptung wert.
const MIN_AVG_INTENSITY_FOR_PEAK_PAIN_DAY = 2;

/**
 * Der Zyklustag, an dem die Schmerz-Symptome (PAIN_SYMPTOM_VALUES) laut
 * Historie im Mittel am staerksten ausfallen - fuer die Today-Bubble
 * ("heute ist laut deinem Muster oft dein staerkster Schmerztag").
 *
 * Nur ABGESCHLOSSENE Zyklen zaehlen (reconstructCycles() ohne den letzten,
 * laufenden Eintrag - derselbe Grund wie bei painSummary()s
 * `avgPainDaysPerCycle`: ein noch nicht fertig beobachteter Zyklus wuerde das
 * Mittel verzerren, nicht bestaetigen). Je Schmerz-Symptom UND Zyklustag wird
 * ueber alle GRADIERTEN (1-3) Vorkommen der abgeschlossenen Zyklen gemittelt;
 * eine ungradierte Auswahl traegt keine Intensitaet bei (dieselbe Regel wie
 * `avgIntensity` in painSummary()/frequencyByPhase()). Der Tag mit dem
 * hoechsten Mittel gewinnt, aber erst ab MIN_CYCLES_FOR_PEAK_PAIN_DAY
 * verschiedenen Zyklen MIT gradierter Auswahl an genau diesem Tag und einem
 * Mittel ab MIN_AVG_INTENSITY_FOR_PEAK_PAIN_DAY - sonst `null`.
 *
 * Bei Gleichstand gewinnt der FRUEHERE Zyklustag (aufsteigende Tagesschleife,
 * nur ein STRENG hoeheres Mittel ersetzt den bisherigen Bestwert); bei einem
 * Gleichstand zwischen zwei Symptomen am selben Tag gewinnt das Symptom, das
 * zuerst in PAIN_SYMPTOM_VALUES steht - beides eine feste, willkuerliche, aber
 * deterministische Regel statt eines unklaren "irgendeins".
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 */
export function peakPainDay(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}): PeakPainDay | null {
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
