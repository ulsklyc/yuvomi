/**
 * Symptoms and feelings by phase, their trends, and the likelihood for a coming day.
 */

import { addLocalDays, todayKey as householdToday } from '../date.ts';
import { cycleHistory } from './history.ts';
import { phaseOnDay } from './phases.ts';
import { projectFutureCycles } from './prediction.ts';
import { daysBetween, dayKey, mean, sortPeriodsAsc, MIN_HISTORY_GAPS } from './stats.ts';
import { PHASE, normalizeSymptomEntries, MOOD_VALUES } from './vocabulary.ts';
import type { CycleHistory, HistoryRow } from './history.ts';
import type { DayPhase } from './phases.ts';
import type { CycleDayLog, CyclePeriod, CycleSettingsInput, SymptomEntry } from './vocabulary.ts';

/** Zaehlung eines Eintrags je Phase. */
export interface PhaseFrequency {
  key: string;
  menstruation: number;
  luteal: number;
  other: number;
  total: number;
  avgIntensity: number | null;
}

interface SymptomPatternCycle {
  cycleStart: string;
  cycleLength: number;
  occurredOnDays: readonly number[];
  /** Von allen Symptomen EINES Lesers geteilt, siehe cycleReader(). */
  phaseByDay: readonly DayPhase[];
}

export interface SymptomPattern {
  cycles: readonly SymptomPatternCycle[];
  occurredCount: number;
  totalCount: number;
  mostCommonPhase: DayPhase | null;
  typicalDaysBeforePeriod: number | null;
}

export interface SymptomLikelihood {
  likelyDates: string[];
  todayCycleDay: number;
  isLikelyToday: boolean;
  nextLikelyDate: string | null;
}

/**
 * Generischer Kern von symptomFrequencyByPhase()/feelingFrequencyByPhase()
 * (v2) - beide zaehlen Vorkommen einer Tages-Log-Eigenschaft
 * (Symptome bzw. Gefuehle) je Zyklus-Phase; die einzige Abweichung ist, WELCHE
 * Eintraege ein Log traegt. `extractEntries(row)` liefert dieselbe
 * `{key, intensity}[]`-Form wie normalizeSymptomEntries() (intensity darf
 * `null` sein). Tage vor der ersten geloggten Periode gehören zu keinem
 * bekannten Zyklus und werden übersprungen, nicht geraten.
 *
 * @returns absteigend nach total sortiert.
 */
function frequencyByPhase({ rows }: CycleHistory, extractEntries: (row: HistoryRow) => readonly SymptomEntry[]): PhaseFrequency[] {
  const counts = new Map<string, Omit<PhaseFrequency, 'avgIntensity'> & { _intensities: number[] }>();
  for (const row of rows) {
    const phase = row.oldest?.phase;
    if (!phase) continue;
    for (const entry of extractEntries(row)) {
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

/**
 * Symptom-Häufigkeit je Zyklus-Phase, für die Trend-Ansicht (Phase 4) -
 * beantwortet "häufen sich meine Symptome vor der Periode" statt nur "wie oft
 * kam Symptom X überhaupt vor".
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 *          absteigend nach total sortiert.
 */
export function symptomFrequencyByPhase(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, reader: CycleReader = cycleReader(dayLogs, periods, settings)): PhaseFrequency[] {
  return frequencyByPhase(reader.history(), (row) => row.symptoms);
}

/**
 * Gefuehls-Eintraege EINES Tages-Logs, normalisiert auf dieselbe
 * `{key, intensity}`-Form wie normalizeSymptomEntries() (intensity ist hier
 * immer `null` - Gefuehle kennen keine Staerke). `feelings` (Array, seit
 * Migration 211) hat Vorrang - und zwar auch als LEERES Array: ein bewusst
 * geleertes `feelings: []` ist "keine Gefuehle mehr", nicht "keine Angabe",
 * und darf NICHT auf das eingefrorene `mood` zurueckfallen (vorher wurde ein
 * geloeschtes Gefuehl beim naechsten Laden aus dem alten `mood`-Wert
 * wiederbelebt, weil `[].length` falsy ist). Der Fallback
 * auf das alte Einzelfeld `mood` als Ein-Element-Liste greift NUR, wenn
 * `feelings` ueberhaupt fehlt (kein Array ist) - also fuer Zeilen aus der Zeit
 * vor Migration 211, deren Formular `feelings` noch nie gesendet hat.
 * Unbekannte/nicht in MOOD_VALUES enthaltene Werte werden still verworfen,
 * dieselbe Haltung wie normalizeSymptomEntries().
 */
export function normalizeFeelingEntries(log: CycleDayLog | null | undefined): SymptomEntry[] {
  const list = Array.isArray(log?.feelings)
    ? log.feelings
    : (log?.mood ? [log.mood] : []);
  const seen = new Set<string>();
  const out: SymptomEntry[] = [];
  for (const raw of list) {
    const key = String(raw ?? '').trim().toLowerCase();
    if (!MOOD_VALUES.includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, intensity: null });
  }
  return out;
}

/**
 * Gefühls-Häufigkeit je Zyklus-Phase (v2) - dieselbe Frage wie
 * symptomFrequencyByPhase(), nur über `feelings` statt `symptoms` (siehe
 * normalizeFeelingEntries() für die Legacy-`mood`-Rückfalllogik).
 * @param settings - cycle_settings-Zeile (für luteal_length).
 *          absteigend nach total sortiert.
 */
export function feelingFrequencyByPhase(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, reader: CycleReader = cycleReader(dayLogs, periods, settings)): PhaseFrequency[] {
  return frequencyByPhase(reader.history(), (row) => normalizeFeelingEntries(row.log));
}

/**
 * Schweregrad-Verlauf EINES Symptoms über die Zeit (Phase 4b) - anders als
 * symptomFrequencyByPhase() (wie oft/wo im Zyklus) beantwortet das "wird es
 * schlimmer oder besser". Nur gradierte Vorkommen dieses einen Symptoms,
 * chronologisch; ungradierte Auswahl hat keinen Schweregrad zu plotten.
 */
export function symptomIntensityTrend(dayLogs: readonly CycleDayLog[] | null | undefined, symptomKey: string): Array<{ date: string; intensity: number }> {
  const out: Array<{ date: string; intensity: number }> = [];
  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    for (const entry of normalizeSymptomEntries(log.symptoms)) {
      if (entry.key === symptomKey && entry.intensity != null) {
        out.push({ date: dayKey(log.log_date), intensity: entry.intensity });
      }
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : (a.date > b.date ? 1 : 0)));
}

/**
 * Zyklustag-Muster EINES Symptoms über die letzten `maxCycles` Zyklen
 * (Phase 4c) - beantwortet "an welchem Zyklustag taucht das typischerweise
 * auf", eine dritte Frage neben "wie oft" (symptomFrequencyByPhase) und "wie
 * stark" (symptomIntensityTrend). Zyklustage sind 1-indiziert ab dem
 * jeweiligen cycleStart, nicht Kalendertage - erst dadurch lassen sich Zyklen
 * unterschiedlicher Länge im selben Raster vergleichen.
 *
 * `occurredCount`/`totalCount` zählen ZYKLEN (nicht Einzel-Vorkommen): "in 2
 * von 3 Zyklen" - ein Symptom, das innerhalb eines Zyklus mehrfach auftaucht,
 * zählt für diesen einen Zyklus trotzdem nur einmal. `mostCommonPhase` zählt
 * dagegen jedes Einzel-Vorkommen; bei Gleichstand gewinnt Menstruation vor
 * Luteal vor Sonstige (die Sammelkategorie gewinnt einen Gleichstand nie) -
 * eine feste, dokumentierte Regel statt eines unklaren "irgendeine".
 *
 * Jeder Zyklus traegt zusaetzlich `phaseByDay` (ein Eintrag je Zyklustag,
 * 'menstruation' | 'luteal' | 'other') - eine Erweiterung ueber die im Plan
 * skizzierte `{cycleStart, cycleLength, occurredOnDays}`-Form hinaus: die
 * geplante UI (ein Raster mit phasengefaerbten Tageszellen) braucht genau
 * diese Klassifikation, und sie hier einmal mitzuliefern ist die einzige
 * Alternative zu einer dritten, im UI-Code laufenden Kopie derselben
 * Grenzen-Rekonstruktion (siehe phaseOnDay()-Dokblock).
 *
 * `typicalDaysBeforePeriod`: die haeufigste "N Tage vor der naechsten Periode"-
 * Zahl unter den LUTEALEN Vorkommen (nutzerseitig angefragt, statt nur der
 * groben Phase - "tritt 2 Tage vorher auf" ist konkreter als "tritt in der
 * Lutealphase auf"). Nur dort ist "davor" eine natuerliche Bezugsgroesse;
 * waehrend der Menstruation oder in "Sonstige" bleibt sie unbeantwortet
 * (`null`). +1, weil der letzte Zyklustag selbst schon 1 Tag davor liegt,
 * nicht 0 Tage. Erst ab zwei Zyklen mit demselben Wert gilt es als Muster,
 * sonst `null` - ein einzelner Treffer waere Zufall, kein Befund.
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 */
export function symptomCyclePattern(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput | undefined = {}, symptomKey: string, maxCycles: number = 6): SymptomPattern {
  return cycleReader(dayLogs, periods, settings, maxCycles).pattern(symptomKey);
}

/**
 * Alles, was ein Zeichnen aus Perioden und Tages-Logs liest, aus EINER Rechnung.
 * Siehe cycleReader().
 */
export interface CycleReader {
  /** Zyklen und die Zuordnung Tages-Log -> Zyklus. */
  history: () => CycleHistory;
  /** Das Muster eines Symptoms (symptomCyclePattern()). */
  pattern: (symptomKey: string) => SymptomPattern;
}

/** Was ein Symptom in den betrachteten Zyklen hinterlassen hat. */
interface SymptomOccurrences {
  /** Zyklustage je Index in CycleHistory.cycles. */
  byCycle: Map<number, number[]>;
  phaseCounts: Record<DayPhase, number>;
}

/**
 * Der Leser fuer ein Zeichnen. Zyklen, Tagesphasen und die Zuordnung Tages-Log ->
 * Zyklus haengen nicht an der Frage: der Zyklus-Tab liest je Zeichnen rund 60
 * Symptom-Muster (PMS-Fenster, Blase, Auswahl unter dem Kalender, Trends), zwei
 * Haeufigkeiten und zwei Schmerzwerte. Einzeln gerechnet war das der groesste
 * Posten im langen Frame und wuchs mit jedem Tages-Log (#2361).
 *
 * Der Leser gehoert dem Aufrufer und lebt so lange wie dessen Zeichnen. Er merkt
 * sich die Daten vom ersten Lesen - nie ueber eine Aenderung hinweg aufheben.
 * Gerechnet wird erst beim ersten Lesen: eine Ansicht ohne Frage zahlt nichts.
 * Die Antworten teilen sich ihre Listen, deshalb sind sie nur lesbar.
 *
 * @param settings - cycle_settings-Zeile (für luteal_length).
 * @param maxCycles - so viele Zyklen sehen die MUSTER; `history` sieht alle.
 */
export function cycleReader(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput | undefined = {}, maxCycles: number = 6): CycleReader {
  let shared: CycleHistory | null = null;
  let recent: ReturnType<typeof recentSymptoms> | null = null;
  const patterns = new Map<string, SymptomPattern>();
  const history = () => (shared ??= cycleHistory(dayLogs, periods, settings));
  return {
    history,
    pattern(symptomKey) {
      let pattern = patterns.get(symptomKey);
      if (!pattern) {
        recent ??= recentSymptoms(history(), maxCycles);
        pattern = patternOf(recent, symptomKey);
        patterns.set(symptomKey, pattern);
      }
      return pattern;
    },
  };
}

/** Der Teil der Muster-Rechnung, der fuer jedes Symptom derselbe ist. */
function recentSymptoms({ cycles, bounds, rows }: CycleHistory, maxCycles: number) {
  // Juengster Zyklus zuerst, auf maxCycles gedeckelt.
  const recent = cycles.map((cycle, index) => {
    const { start, next } = bounds[index];
    return { index, cycleStart: cycle.cycleStart, cycleLength: next - start };
  }).reverse().slice(0, maxCycles).map((c) => ({
    ...c,
    phaseByDay: Array.from({ length: c.cycleLength }, (_, i) => phaseOnDay(bounds[c.index], bounds[c.index].start + i)),
  }));
  const oldestIndex = recent.at(-1)?.index ?? 0;

  const occurrences = new Map<string, SymptomOccurrences>();
  for (const { symptoms, newest } of rows) {
    if (!newest || newest.index < oldestIndex) continue;
    for (const { key } of symptoms) {
      let occ = occurrences.get(key);
      if (!occ) {
        occ = { byCycle: new Map(), phaseCounts: { [PHASE.MENSTRUATION]: 0, [PHASE.LUTEAL]: 0, other: 0 } };
        occurrences.set(key, occ);
      }
      // Nach dem INDEX des Zyklus, nicht nach cycleStart: zwei Perioden mit
      // identischem Startdatum (entartete, aber vom Schema nicht ausgeschlossene
      // Eingabe) haetten sonst denselben Schluessel und teilten sich dieselbe
      // occurredOnDays-Liste.
      const days = occ.byCycle.get(newest.index);
      if (days) days.push(newest.day); else occ.byCycle.set(newest.index, [newest.day]);
      occ.phaseCounts[newest.phase] += 1;
    }
  }
  return { recent, occurrences };
}

function patternOf({ recent, occurrences }: ReturnType<typeof recentSymptoms>, symptomKey: string): SymptomPattern {
  if (!recent.length) return { cycles: [], occurredCount: 0, totalCount: 0, mostCommonPhase: null, typicalDaysBeforePeriod: null };

  const occ = occurrences.get(symptomKey);
  const phaseCounts: Record<DayPhase, number> = occ?.phaseCounts ?? { [PHASE.MENSTRUATION]: 0, [PHASE.LUTEAL]: 0, other: 0 };
  const cycles = recent.map(({ index, cycleStart, cycleLength, phaseByDay }) => ({
    cycleStart,
    cycleLength,
    occurredOnDays: (occ?.byCycle.get(index) ?? []).sort((a, b) => a - b),
    phaseByDay,
  }));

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

// Mindestanteil der ELIGIBLEN Zyklen (die diesen Zyklustag ueberhaupt hatten),
// in denen ein Symptom an genau diesem Tag vorkam, bevor "typischerweise an
// Tag N" als Muster gilt - ein Anteil, kein Absolutwert, damit er unabhaengig
// von der Zyklusanzahl bleibt. Ungefaehr Clues sichtbares Verhalten; dieselbe
// undogmatische Haltung wie beim Zykluslaenge-Referenzbereich (Phase 4d) -
// kein Anspruch auf einen validierten klinischen Wert.
const LIKELIHOOD_THRESHOLD = 0.5;

// Unter zwei eligiblen Zyklen ist ein Treffer Zufall, kein Muster.
const MIN_ELIGIBLE_CYCLES_FOR_DAY = 2;

/**
 * Sagt vorher, an welchen Tagen des AKTUELLEN Zyklus ein Symptom aufgrund
 * seines bisherigen Zyklustag-Musters (symptomCyclePattern(), Phase 4c)
 * wahrscheinlich auftritt (Phase 4e) - die einzige Funktion in diesem Modul,
 * die tatsaechlich VORWAERTS vorhersagt statt Historie zusammenzufassen.
 *
 * Fuer jeden Zyklustag zaehlt nur, wie oft er unter den Zyklen vorkam, die
 * UEBERHAUPT so lang waren (kuerzere Zyklen verduennen den Anteil sonst zu
 * Unrecht) - "eligibel" statt pauschal "alle betrachteten Zyklen".
 *
 * Ohne mindestens MIN_HISTORY_GAPS betrachtete Zyklen (dieselbe Schwelle wie
 * Phase 0 fuer den Zykluslaenge-Mittelwert, statt einer vierten eigenen
 * Konstante) gibt es keine Vorhersage - nur `todayCycleDay` bleibt sinnvoll
 * berechenbar, unabhaengig von der Vorhersage-Zuverlaessigkeit.
 *
 * WORTWAHL IST HIER WICHTIGER ALS SONST IM MODUL: "wahrscheinlich" bleibt
 * eine Musteraussage ("tritt oft um diesen Tag auf"), keine medizinisch
 * klingende Prognose - dieselbe "kein Medizinprodukt"-Disziplin wie beim
 * bestehenden Fruchtbarkeitsfenster-Disclaimer.
 *
 * C-2: die gefundenen Zyklustage werden zusätzlich auf den NÄCHSTEN
 * projizierten Zyklus gemappt (nicht nur den laufenden) - sonst liegt bei
 * einem Symptom, das typischerweise zur Zyklusmitte oder später auftritt,
 * jeder Marker spätestens ab Zyklusmitte schon in der Vergangenheit (live
 * beobachtet). Der nächste Start kommt bewusst aus der KALENDERMETHODE
 * (projectFutureCycles()[0].start, derselbe Wert wie predictCycle().nextStart
 * ohne BBT-Bestätigung) - ein per Temperaturanstieg bestätigter Eisprung
 * bestätigt nur den EISPRUNG DIESES Zyklus, nie den Beginn des nächsten.
 *
 * @param settings - cycle_settings-Zeile.
 * @param reader - der Leser DERSELBEN Daten, wenn mehr als eine Frage gestellt wird.
 */
export function predictSymptomLikelihood(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput | undefined = {}, symptomKey: string, todayKey: string = householdToday(), reader: CycleReader = cycleReader(dayLogs, periods, settings)): SymptomLikelihood {
  const asc = sortPeriodsAsc(periods);
  if (!asc.length) return { likelyDates: [], todayCycleDay: 0, isLikelyToday: false, nextLikelyDate: null };

  const today = dayKey(todayKey);
  const lastStart = dayKey(asc[asc.length - 1].start_date);
  const todayCycleDay = daysBetween(lastStart, today) + 1;

  const pattern = reader.pattern(symptomKey);
  if (pattern.totalCount < MIN_HISTORY_GAPS) {
    return { likelyDates: [], todayCycleDay, isLikelyToday: false, nextLikelyDate: null };
  }

  const maxDay = Math.max(...pattern.cycles.map((c) => c.cycleLength));
  const likelyDayNumbers: number[] = [];
  for (let day = 1; day <= maxDay; day++) {
    const eligible = pattern.cycles.filter((c) => c.cycleLength >= day);
    if (eligible.length < MIN_ELIGIBLE_CYCLES_FOR_DAY) continue;
    const hits = eligible.filter((c) => c.occurredOnDays.includes(day)).length;
    if (hits / eligible.length >= LIKELIHOOD_THRESHOLD) likelyDayNumbers.push(day);
  }

  const nextProjected = projectFutureCycles(asc, settings, today)[0] || null;

  const likelyDates = likelyDayNumbers.map((day) => addLocalDays(lastStart, day - 1));
  if (nextProjected) {
    for (const day of likelyDayNumbers) likelyDates.push(addLocalDays(nextProjected.start, day - 1));
  }

  const isLikelyToday = likelyDayNumbers.includes(todayCycleDay);
  const futureDates = likelyDates.filter((d) => daysBetween(today, d) > 0).sort();
  const nextLikelyDate = futureDates.length ? futureDates[0] : null;

  return { likelyDates, todayCycleDay, isLikelyToday, nextLikelyDate };
}
