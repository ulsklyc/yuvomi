/**
 * What the cycle tab draws: the month grid with a phase per day, the ring segments and the
 * derived PMS window.
 */

import { todayKey as householdToday, startOfLocalWeekKey, addLocalDays } from '../date.ts';
import { loggedPeriodPhase } from './phases.ts';
import { projectFutureCycles, predictCycle } from './prediction.ts';
import { sortPeriodsAsc, cycleStats, dayKey, daysBetween, pregnancyInfo } from './stats.ts';
import { symptomCyclePatterns } from './symptoms.ts';
import { PHASE, FERTILE_WINDOW_DAYS, SYMPTOM_VALUES } from './vocabulary.ts';
import type { CyclePrediction } from './prediction.ts';
import type { SymptomPatternReader } from './symptoms.ts';
import type { CycleDayLog, CyclePeriod, CyclePhase, CycleSettingsInput } from './vocabulary.ts';

export interface CycleCalendarOptions {
  periods?: readonly CyclePeriod[];
  logs?: readonly CycleDayLog[] | null;
  settings?: CycleSettingsInput;
  todayKey?: string;
  weekStartsOn?: number;
}

export interface CalendarCell {
  dateKey: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  phase: CyclePhase | null;
  predicted: boolean;
  confirmed: boolean;
  flow: string | null;
  hasLog: boolean;
}

export interface CycleRingValues {
  total: number;
  segments: Array<{ phase: CyclePhase; start: number; end: number }>;
  ovulationFrac: number | null;
  currentFrac: number;
  ovulationConfirmed: boolean;
}

export interface PmsWindow {
  start: string;
  end: string;
  symptomKeys: string[];
}

/**
 * Baut das Monatsraster (6 Wochen) für den Monat um `anchorKey`. Jede Zelle trägt
 * ihre Phase (farbcodiert) und – sofern vorhanden – den Tages-Log (Flow).
 * Vorhergesagte Perioden/Eisprünge werden über bis zu drei Folgezyklen projiziert,
 * damit ein Monat vollständig eingefärbt ist.
 *
 * A-1: das Eisprung-/fruchtbare Fenster des AKTUELLEN Zyklus (des ersten, noch
 * offenen Fensters nach der letzten geloggten Periode) kommt NICHT mehr aus
 * der reinen Kalendermethode (projectFutureCycles()[0]), sondern aus
 * predictCycle() - derselben Rechnung, die auch Hero/Ring (cycleRing())
 * anzeigen, inklusive einer BBT-Bestätigung (detectTemperatureShift()). Ohne
 * diese Angleichung widersprachen sich Kalender und Ring, sobald ein
 * Temperaturanstieg den Eisprung bestätigte: beide Rechnungen liefern
 * zufällig dasselbe Datum, solange NICHTS bestätigt ist (beide nutzen
 * `nextStart − lutealLength`), aber predictCycle() ersetzt dieses Datum durch
 * den Messwert, projectFutureCycles() kann das nicht (sie kennt nur die
 * Kalendermethode). Cells des bestätigten Fensters tragen `confirmed: true,
 * predicted: false` - sie sind ein MESSWERT, keine Vorhersage mehr. Ab dem
 * ZWEITEN projizierten Zyklus (`k>=2`) bleibt es bei der reinen
 * Kalendermethode, da es für die Zukunft naturgemäß noch keine Messwerte
 * geben kann; die Periodenprojektion selbst (Blutung) bleibt für ALLE drei
 * Folgezyklen unverändert Kalendermethode - ein bestätigter Eisprung bestätigt
 * nur den Eisprung, nie den nächsten Periodenbeginn.
 *
 * Eine hormonelle Verhütungsmethode unterdrückt die Fruchtbarkeits-
 * Anzeige genauso wie im Ring/Hero (siehe predictCycle()) - dieselbe Prüfung
 * gilt hier auch für die reine Kalender-Projektion der Folgezyklen, sonst
 * widerspräche der Kalender dem Ring in genau demselben Fall.
 *
 * @param anchorKey - Datum im Zielmonat (YYYY-MM-DD).
 * @param opts.logs - cycle_day_logs (für Flow-Punkte + BBT).
 */
export function buildCycleCalendar(anchorKey: string, { periods = [], logs = [], settings = {}, todayKey = householdToday(), weekStartsOn = 1 }: CycleCalendarOptions = {}): { month: string; weeks: CalendarCell[][] } {
  const asc = sortPeriodsAsc(periods);
  const stats = cycleStats(asc, settings, todayKey);
  const { avgPeriod } = stats;
  const today = dayKey(todayKey);

  const logByDate = new Map<string, CycleDayLog>();
  for (const l of (logs || [])) {
    if (l && l.log_date) logByDate.set(dayKey(l.log_date), l);
  }

  // Projizierte Zyklen (nur zukünftige, ab dem letzten geloggten Start) -
  // dieselbe Projektion wie projectFutureCycles() (Phase 5 braucht denselben
  // Horizont fuer den ICS-Feed), hier nur aufgerufen statt inline wiederholt.
  // Für die BLUTUNG gelten weiterhin ALLE drei (Kalendermethode, s.o.).
  const projected = projectFutureCycles(asc, settings, today);
  // Eisprung/fruchtbares Fenster des ERSTEN (aktuellen) Fensters kommt aus
  // predictCycle() (s. Dokblock); die übrigen (k>=2) bleiben reine Projektion.
  const currentPrediction = predictCycle(asc, settings, today, logs);
  const futureFertileWindows = projected.slice(1);
  // predictCycle() liefert `trackFertility` bereits in
  // JEDEM Zweig korrekt (auch hasData=false und Schwangerschaft, siehe dessen
  // Dokblock/Rückgaben) - die vorige Ternary hier duplizierte dieselbe
  // Umschaltung (Einstellung UND Verhütungs-Unterdrückung) ein zweites Mal.
  const trackFertility = currentPrediction.trackFertility;

  const anchor = dayKey(anchorKey);
  const monthStr = anchor.slice(0, 7); // YYYY-MM
  const firstOfMonth = `${monthStr}-01`;
  const gridStart = startOfLocalWeekKey(firstOfMonth, weekStartsOn);

  const cell = (dateKey: string): CalendarCell => {
    const inMonth = dateKey.slice(0, 7) === monthStr;
    const log = logByDate.get(dateKey) || null;

    let phase: CyclePhase | null = null;
    let predicted = false;
    let confirmed = false;
    if (loggedPeriodPhase(dateKey, asc, avgPeriod)) {
      phase = PHASE.MENSTRUATION;
    } else {
      // Blutung: für ALLE projizierten Folgezyklen reine Kalendermethode - ein
      // bestätigter Eisprung sagt nichts über den nächsten Periodenbeginn aus.
      for (const c of projected) {
        if (daysBetween(c.start, dateKey) >= 0 && daysBetween(dateKey, c.end) >= 0) { phase = PHASE.MENSTRUATION; predicted = true; break; }
      }

      if (!phase && trackFertility) {
        if (
          currentPrediction.fertileStart
          && daysBetween(currentPrediction.fertileStart, dateKey) >= 0
          && daysBetween(dateKey, currentPrediction.fertileEnd) >= 0
        ) {
          // Aktuelles Fenster: bestätigt ODER kalendarisch, je nachdem, was
          // predictCycle() geliefert hat (siehe Dokblock oben).
          phase = daysBetween(currentPrediction.ovulationDate, dateKey) === 0 ? PHASE.OVULATION : PHASE.FERTILE;
          confirmed = !!currentPrediction.ovulationConfirmed;
          predicted = !confirmed;
        } else {
          // Folgezyklen (k>=2): reine Kalendermethode, nie "confirmed".
          for (const c of futureFertileWindows) {
            if (daysBetween(c.ovulation, dateKey) === 0) { phase = PHASE.OVULATION; predicted = true; break; }
            if (daysBetween(c.fertileStart, dateKey) >= 0 && daysBetween(dateKey, c.fertileEnd) >= 0) { phase = PHASE.FERTILE; predicted = true; break; }
          }
        }
      }
    }

    return {
      dateKey,
      day: Number(dateKey.slice(8, 10)),
      inMonth,
      isToday: dateKey === today,
      isFuture: daysBetween(today, dateKey) > 0,
      phase,
      predicted,
      // A-1: true nur für das per BBT bestätigte Fenster des aktuellen Zyklus -
      // eine Vorhersage (`predicted`) und eine Bestätigung (`confirmed`)
      // schließen sich für eine Zelle gegenseitig aus (siehe Dokblock oben).
      confirmed,
      flow: log?.flow || null,
      // symptoms und feelings sind seit Phase 2 Arrays ({key,...}[] bzw.
      // string[], vom Server zusammengesetzt) - ein LEERES Array ist in JS
      // wahr, `.length` ist die eigentliche Frage "gibt es welche". `mood`
      // bleibt als Legacy-Fallback für alte, noch nicht neu gespeicherte
      // Einträge relevant (R2: eine Speicherung ohne `feelings`/`mood`-Key
      // lässt `mood` unangetastet, ein Speichern mit diesen Keys löscht es
      // aber ohne Ersatz in `feelings` zu schreiben - ein reiner
      // Feelings/Zervixschleim/Test-Tag hätte sonst keinen Punkt im
      // Kalender, obwohl echte Daten geloggt wurden).
      hasLog: !!log && !!(
        log.flow
        || log.symptoms?.length
        || log.feelings?.length
        || log.mood
        || log.note
        || log.cervix_mucus
        || log.lh_test
        || log.pregnancy_test
        || log.basal_temp
      ),
    };
  };

  const weeks: CalendarCell[][] = [];
  for (let w = 0; w < 6; w += 1) {
    const row: CalendarCell[] = [];
    for (let d = 0; d < 7; d += 1) {
      row.push(cell(addLocalDays(gridStart, w * 7 + d)));
    }
    weeks.push(row);
  }
  return { month: monthStr, weeks };
}

// --------------------------------------------------------
// Ring-Widget (Segment-Brüche 0..1 des Zyklus)
// --------------------------------------------------------

/**
 * Wandelt die Vorhersage in Segment-Brüche (0..1 des Zyklus) für das SVG-Ring-
 * Widget. Tag 1 des Zyklus liegt bei Bruch 0; ein voller Zyklus füllt den Kreis.
 * Das UI mappt Bruch → Winkel (frac × 360°, Start oben).
 *
 * @param prediction - Rückgabe von predictCycle (hasData=true).
 */
export function cycleRing(prediction: CyclePrediction | null | undefined): CycleRingValues | null {
  if (!prediction || !prediction.hasData) return null;
  // Kein Zyklus-Ring während der Schwangerschaft (keine avgCycle-Basis).
  if (prediction.isPregnant) return null;
  const total = prediction.avgCycle;
  const seg = (fromDay: number, toDay: number) => ({
    start: Math.max(0, (fromDay - 1) / total),
    end: Math.min(1, toDay / total),
  });

  const segments: CycleRingValues['segments'] = [];
  // Menstruation: Tag 1..avgPeriod.
  const m = seg(1, prediction.avgPeriod);
  segments.push({ phase: PHASE.MENSTRUATION, start: m.start, end: m.end });

  let ovulationFrac: number | null = null;
  if (prediction.trackFertility) {
    // Kalendermethode: Zyklustag des Eisprungs = Zykluslänge − Lutealphase.
    // Bei bestätigtem Anstieg (Phase 3) zählt stattdessen der TATSÄCHLICHE
    // Zyklustag des bestätigten Datums - sonst zeigte der Ring weiter die
    // kalendarische Position, obwohl ein Messwert etwas anderes belegt.
    let ovDay = total - prediction.lutealLength;
    if (prediction.ovulationConfirmed && prediction.lastStart && prediction.ovulationDate) {
      ovDay = daysBetween(prediction.lastStart, prediction.ovulationDate) + 1;
    }
    const fStart = ovDay - (FERTILE_WINDOW_DAYS - 1);
    const f = seg(fStart, ovDay);
    if (f.end > f.start) segments.push({ phase: PHASE.FERTILE, start: f.start, end: f.end });
    const o = seg(ovDay, ovDay);
    segments.push({ phase: PHASE.OVULATION, start: o.start, end: o.end });
    ovulationFrac = (ovDay - 0.5) / total;
  }

  const clampedDay = Math.min(Math.max(prediction.cycleDay, 1), total);
  const currentFrac = (clampedDay - 0.5) / total;

  return { total, segments, ovulationFrac, currentFrac, ovulationConfirmed: !!prediction.ovulationConfirmed };
}

// --------------------------------------------------------
// PMS-Fenster
// --------------------------------------------------------

/**
 * Leitet ein PMS-Fenster (praemenstruelle Tage) aus dem bisherigen Symptom-
 * Zyklustag-Muster ab - dieselbe symptomCyclePattern()-Maschinerie
 * (`typicalDaysBeforePeriod`) wie predictSymptomLikelihood(), hier aber über
 * ALLE SYMPTOM_TYPES statt eines einzelnen Schlüssels, um die insgesamt
 * beobachtete prämenstruelle Spanne zu finden statt nur die eines Symptoms.
 *
 * BEWUSST NUR SYMPTOME, KEINE GEFÜHLE: Tages-Logs tragen zusätzlich
 * `feelings` (Array, dieselben Werte wie MOOD_VALUES) - negative Gefühle
 * ('sad', 'irritable', 'anxious', 'sensitive') wären inhaltlich ein
 * naheliegendes zweites Signal. symptomCyclePattern() prüft `normalize
 * SymptomEntries(log.symptoms)` aber fest verdrahtet gegen EINEN Schlüssel;
 * `feelings` dort einzubeziehen bräuchte entweder einen zweiten Parameter,
 * der eine andere Log-Eigenschaft und ein anderes Matching abfragt (die
 * Funktion ist bereits an mehreren Stellen getestet und referenziert - siehe
 * predictSymptomLikelihood()), oder eine zweite, im Wesentlichen identische
 * Kopie der Zyklustag-Rekonstruktion nur für Gefühle. Beides ist die
 * Testdopplung, die dieses Modul an anderer Stelle (siehe reconstructCycles()-
 * Dokblock) bewusst vermeidet - deshalb bleibt es hier bei Symptomen; eine
 * spätere Erweiterung von symptomCyclePattern() um einen generischen
 * "occurredOn(log)"-Prädikat-Parameter wäre der sauberere Ort dafür.
 *
 * Fensterberechnung: unter allen Symptomen mit einem echten Muster
 * (`typicalDaysBeforePeriod != null`) die kleinste ("näher an der Periode")
 * und größte ("am weitesten davor") Tageszahl - das Fenster deckt die ganze
 * beobachtete Spanne ab, nicht nur den häufigsten Einzelwert. Die dem
 * nächsten Periodenbeginn nähere Grenze wird auf mindestens 2 Tage davor
 * geklemmt - ein "PMS-Fenster" von 0-1 Tagen vor der Periode wäre von der
 * Menstruation selbst kaum unterscheidbar.
 *
 * `null`, wenn: Schwangerschafts-Modus aktiv, `settings.show_pms === 0`, keine
 * Historie/Vorhersage möglich, oder kein einziges Symptom ein Muster zeigt.
 *
 * @param settings - cycle_settings-Zeile.
 * @param todayKey - optionale Erweiterung über die Kern-Signatur
 *        hinaus, für deterministische Aufrufe/Tests; Default wie im Rest des
 *        Moduls das echte "heute" (predictCycle()s `nextStart` hängt bei
 *        einer bereits vergangenen letzten Periode ohnehin nicht davon ab).
 * @param patterns - schon gerechnete Muster DERSELBEN Daten.
 */
export function pmsWindow(dayLogs: readonly CycleDayLog[] | null | undefined, periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, todayKey: string = householdToday(), patterns: SymptomPatternReader = symptomCyclePatterns(dayLogs, periods, settings)): PmsWindow | null {
  if (settings.show_pms === 0) return null;
  if (pregnancyInfo(settings, todayKey).active) return null;

  const prediction = predictCycle(periods, settings, todayKey, dayLogs);
  if (!prediction.hasData || !prediction.nextStart) return null;

  const daysBeforeBySymptom = new Map<string, number>();
  for (const key of SYMPTOM_VALUES) {
    const pattern = patterns(key);
    if (pattern.typicalDaysBeforePeriod != null) daysBeforeBySymptom.set(key, pattern.typicalDaysBeforePeriod);
  }
  if (!daysBeforeBySymptom.size) return null;

  const values = [...daysBeforeBySymptom.values()];
  const minDaysBefore = Math.max(2, Math.min(...values));
  const maxDaysBefore = Math.max(...values, minDaysBefore);

  return {
    start: addLocalDays(prediction.nextStart, -maxDaysBefore),
    end: addLocalDays(prediction.nextStart, -minDaysBefore),
    symptomKeys: [...daysBeforeBySymptom.keys()],
  };
}
