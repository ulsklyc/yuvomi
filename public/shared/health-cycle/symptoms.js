/**
 * Symptoms and feelings by phase, their trends, and the likelihood for a coming day.
 */

import { addLocalDays, todayKey as householdToday } from '../date.ts';
import { reconstructCycles, classifyDayPhase } from './phases.js';
import { projectFutureCycles } from './prediction.js';
import { daysBetween, dayKey, mean, sortPeriodsAsc, MIN_HISTORY_GAPS } from './stats.js';
import { PHASE, normalizeSymptomEntries, MOOD_VALUES } from './vocabulary.js';

/**
 * Generischer Kern von symptomFrequencyByPhase()/feelingFrequencyByPhase()
 * (v2) - beide zaehlen Vorkommen einer Tages-Log-Eigenschaft
 * (Symptome bzw. Gefuehle) je Zyklus-Phase; die einzige Abweichung ist, WELCHE
 * Eintraege ein Log traegt. `extractEntries(log)` liefert dieselbe
 * `{key, intensity}[]`-Form wie normalizeSymptomEntries() (intensity darf
 * `null` sein). Tage vor der ersten geloggten Periode gehören zu keinem
 * bekannten Zyklus und werden übersprungen, nicht geraten.
 *
 * @param {Array<Object>} dayLogs
 * @param {Array<Object>} periods
 * @param {Object} settings - cycle_settings-Zeile (für luteal_length).
 * @param {(log: Object) => Array<{key: string, intensity: number|null}>} extractEntries
 * @returns {Array<{key: string, menstruation: number, luteal: number, other: number, total: number, avgIntensity: number|null}>}
 *          absteigend nach total sortiert.
 */
function frequencyByPhase(dayLogs, periods, settings, extractEntries) {
  const cycles = reconstructCycles(periods, settings);
  if (!cycles.length) return [];

  function phaseFor(dateKey) {
    const cyc = cycles.find((c) => daysBetween(c.cycleStart, dateKey) >= 0 && daysBetween(dateKey, c.nextStart) > 0);
    return cyc ? classifyDayPhase(cyc, dateKey) : null;
  }

  const counts = new Map();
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

/**
 * Symptom-Häufigkeit je Zyklus-Phase, für die Trend-Ansicht (Phase 4) -
 * beantwortet "häufen sich meine Symptome vor der Periode" statt nur "wie oft
 * kam Symptom X überhaupt vor".
 *
 * @param {Array<Object>} dayLogs
 * @param {Array<Object>} periods
 * @param {Object} [settings] - cycle_settings-Zeile (für luteal_length).
 * @returns {Array<{key: string, menstruation: number, luteal: number, other: number, total: number}>}
 *          absteigend nach total sortiert.
 */
export function symptomFrequencyByPhase(dayLogs, periods, settings = {}) {
  return frequencyByPhase(dayLogs, periods, settings, (log) => normalizeSymptomEntries(log.symptoms));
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
 * @param {Object} log
 * @returns {Array<{key: string, intensity: null}>}
 */
export function normalizeFeelingEntries(log) {
  const list = Array.isArray(log?.feelings)
    ? log.feelings
    : (log?.mood ? [log.mood] : []);
  const seen = new Set();
  const out = [];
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
 * @param {Array<Object>} dayLogs
 * @param {Array<Object>} periods
 * @param {Object} [settings] - cycle_settings-Zeile (für luteal_length).
 * @returns {Array<{key: string, menstruation: number, luteal: number, other: number, total: number, avgIntensity: null}>}
 *          absteigend nach total sortiert.
 */
export function feelingFrequencyByPhase(dayLogs, periods, settings = {}) {
  return frequencyByPhase(dayLogs, periods, settings, normalizeFeelingEntries);
}

/**
 * Schweregrad-Verlauf EINES Symptoms über die Zeit (Phase 4b) - anders als
 * symptomFrequencyByPhase() (wie oft/wo im Zyklus) beantwortet das "wird es
 * schlimmer oder besser". Nur gradierte Vorkommen dieses einen Symptoms,
 * chronologisch; ungradierte Auswahl hat keinen Schweregrad zu plotten.
 * @param {Array<Object>} dayLogs
 * @param {string} symptomKey
 * @returns {Array<{date: string, intensity: number}>}
 */
export function symptomIntensityTrend(dayLogs, symptomKey) {
  const out = [];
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
 * Grenzen-Rekonstruktion (siehe classifyDayPhase()-Dokblock).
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
 * @param {Array<Object>} dayLogs
 * @param {Array<Object>} periods
 * @param {Object} settings - cycle_settings-Zeile (für luteal_length).
 * @param {string} symptomKey
 * @param {number} [maxCycles=6]
 * @returns {{cycles: Array<{cycleStart: string, cycleLength: number, occurredOnDays: number[], phaseByDay: string[]}>,
 *            occurredCount: number, totalCount: number, mostCommonPhase: string|null,
 *            typicalDaysBeforePeriod: number|null}}
 */
export function symptomCyclePattern(dayLogs, periods, settings = {}, symptomKey, maxCycles = 6) {
  const allCycles = reconstructCycles(periods, settings);
  if (!allCycles.length) return { cycles: [], occurredCount: 0, totalCount: 0, mostCommonPhase: null, typicalDaysBeforePeriod: null };

  // Juengster Zyklus zuerst, auf maxCycles gedeckelt.
  const recent = [...allCycles].reverse().slice(0, maxCycles);
  // Nach dem CYKLUS-OBJEKT selbst indiziert, nicht nach cycleStart: zwei
  // Perioden mit identischem Startdatum (entartete, aber vom Schema nicht
  // ausgeschlossene Eingabe) haetten sonst denselben String-Schluessel und
  // teilten sich dieselbe occurredOnDays-Liste.
  const occByCycle = new Map(recent.map((c) => [c, []]));
  const phaseCounts = { [PHASE.MENSTRUATION]: 0, [PHASE.LUTEAL]: 0, other: 0 };

  for (const log of (dayLogs || [])) {
    if (!log?.log_date) continue;
    const dateKey = dayKey(log.log_date);
    const cyc = recent.find((c) => daysBetween(c.cycleStart, dateKey) >= 0 && daysBetween(dateKey, c.nextStart) > 0);
    if (!cyc) continue;
    const hasSymptom = normalizeSymptomEntries(log.symptoms).some((e) => e.key === symptomKey);
    if (!hasSymptom) continue;
    occByCycle.get(cyc).push(daysBetween(cyc.cycleStart, dateKey) + 1);
    phaseCounts[classifyDayPhase(cyc, dateKey)] += 1;
  }

  const cycles = recent.map((c) => {
    const cycleLength = daysBetween(c.cycleStart, c.nextStart);
    const phaseByDay = Array.from({ length: cycleLength }, (_, i) => classifyDayPhase(c, addLocalDays(c.cycleStart, i)));
    return {
      cycleStart: c.cycleStart,
      cycleLength,
      occurredOnDays: occByCycle.get(c).sort((a, b) => a - b),
      phaseByDay,
    };
  });

  const occurredCount = cycles.filter((c) => c.occurredOnDays.length > 0).length;
  const maxPhaseCount = Math.max(...Object.values(phaseCounts));
  const mostCommonPhase = maxPhaseCount > 0
    ? [PHASE.MENSTRUATION, PHASE.LUTEAL, 'other'].find((k) => phaseCounts[k] === maxPhaseCount)
    : null;

  // Haeufigste "N Tage vor der Periode" unter den LUTEALEN Vorkommen - "vor
  // der Periode" ist nur dort eine natuerliche Bezugsgroesse (waehrend der
  // Menstruation oder in der Sammelkategorie "Sonstige" ergibt "davor" keinen
  // intuitiven Sinn). +1, weil der letzte Zyklustag selbst schon 1 Tag vor dem
  // naechsten Periodenbeginn liegt, nicht 0. Erst ab zwei Zyklen mit demselben
  // Wert gilt das als Muster statt Zufall; bei Gleichstand gewinnt der Wert
  // aus dem juengeren Zyklus (cycles ist bereits juengster-zuerst sortiert).
  const lutealDaysBeforeCounts = new Map();
  for (const c of cycles) {
    for (const day of c.occurredOnDays) {
      if (c.phaseByDay[day - 1] !== PHASE.LUTEAL) continue;
      const daysBefore = c.cycleLength - day + 1;
      lutealDaysBeforeCounts.set(daysBefore, (lutealDaysBeforeCounts.get(daysBefore) || 0) + 1);
    }
  }
  let typicalDaysBeforePeriod = null;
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
 * @param {Array<Object>} dayLogs
 * @param {Array<Object>} periods
 * @param {Object} settings - cycle_settings-Zeile.
 * @param {string} symptomKey
 * @param {string} [todayKey]
 * @returns {{likelyDates: string[], todayCycleDay: number, isLikelyToday: boolean,
 *            nextLikelyDate: string|null}}
 */
export function predictSymptomLikelihood(dayLogs, periods, settings = {}, symptomKey, todayKey = householdToday()) {
  const asc = sortPeriodsAsc(periods);
  if (!asc.length) return { likelyDates: [], todayCycleDay: 0, isLikelyToday: false, nextLikelyDate: null };

  const today = dayKey(todayKey);
  const lastStart = dayKey(asc[asc.length - 1].start_date);
  const todayCycleDay = daysBetween(lastStart, today) + 1;

  const pattern = symptomCyclePattern(dayLogs, periods, settings, symptomKey);
  if (pattern.totalCount < MIN_HISTORY_GAPS) {
    return { likelyDates: [], todayCycleDay, isLikelyToday: false, nextLikelyDate: null };
  }

  const maxDay = Math.max(...pattern.cycles.map((c) => c.cycleLength));
  const likelyDayNumbers = [];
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
