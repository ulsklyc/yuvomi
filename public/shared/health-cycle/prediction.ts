/**
 * Prediction: today's cycle day and phase, next period, ovulation and fertile window (calendar
 * method, ovulation confirmed by temperature), and the future cycles for the calendar feed.
 */

import { todayKey as householdToday, addLocalDays } from '../date.ts';
import { daysBetween, dayKey, sortPeriodsAsc, cycleStats, pregnancyInfo, MIN_HISTORY_GAPS } from './stats.ts';
import { detectTemperatureShift } from './temperature.ts';
import { HORMONAL_CONTRACEPTION_VALUES, FERTILE_WINDOW_DAYS, PHASE } from './vocabulary.ts';
import type { CycleStats, PregnancyInfo } from './stats.ts';
import type { CycleDayLog, CyclePeriod, CyclePhase, CycleSettingsInput } from './vocabulary.ts';

interface PredictionBase {
  pregnancy: PregnancyInfo;
  stats: CycleStats;
  trackFertility: boolean;
  fertilitySuppressed: 'contraception' | null;
}

/** Die Felder, die es nur mit Historie und ausserhalb einer Schwangerschaft gibt. */
interface PredictionValues {
  lastStart: string;
  cycleDay: number;
  avgCycle: number;
  avgPeriod: number;
  lutealLength: number;
  nextStart: string;
  daysUntilNext: number;
  ovulationDate: string | null;
  ovulationConfirmed: boolean;
  fertileStart: string | null;
  fertileEnd: string | null;
  daysUntilOvulation: number | null;
  phase: CyclePhase;
  inLoggedPeriod: boolean;
  isPredictedOverdue: boolean;
  perimenopause: boolean;
  nextStartRange: { min: string; max: string } | null;
}

/** `hasData && !isPregnant` heisst: die Vorhersagefelder sind da. */
export type CyclePrediction =
  | (PredictionBase & { hasData: true; isPregnant: false } & PredictionValues)
  | (PredictionBase & { hasData: false; isPregnant: false } & { [K in keyof PredictionValues]?: undefined })
  | (PredictionBase & { hasData: boolean; isPregnant: true } & { [K in keyof PredictionValues]?: undefined });

export interface ProjectedCycle {
  start: string;
  end: string;
  ovulation: string;
  fertileStart: string;
  fertileEnd: string;
}

// --------------------------------------------------------
// Vorhersage
// --------------------------------------------------------

/** Unterdrückt die eingestellte Verhütungsmethode die Fruchtbarkeits-Vorhersage?
 * HORMONAL_CONTRACEPTION_VALUES (oben bei den Preset-Definitionen aus
 * CONTRACEPTION_TYPES abgeleitet) ist die einzige Quelle dieser Teilmenge.
 * Exportiert, damit server/services/cycle-ics.js dieselbe Regel anwendet wie
 * predictCycle() unten - der abonnierte Feed soll nicht weiter Eisprung-/
 * Fruchtbares-Fenster-Termine verschicken, waehrend der Zyklus-Tab selbst die
 * Vorhersage pausiert. */
export function suppressesFertility(settings: CycleSettingsInput | null = {}): boolean {
  return HORMONAL_CONTRACEPTION_VALUES.includes(settings?.contraception as string);
}

/**
 * EINE Regel für den Anker-Periodenstart, den sowohl
 * predictCycle() als auch projectFutureCycles() brauchen - der jüngste
 * Periodenstart, der NICHT in der Zukunft liegt (sonst, mangels eines
 * vergangenen Starts, der jüngste überhaupt). Vorher hatte projectFutureCycles()
 * eine zweite, einfachere Kopie (immer der allerletzte Eintrag, auch wenn er
 * in der Zukunft lag), die bei einer bereits im Voraus geloggten Periode ein
 * ANDERES Ankerdatum lieferte als predictCycle() - buildCycleCalendar()s
 * `projected.slice(1)` verwarf dadurch ein echtes Fenster und malte
 * stattdessen ein Fenster mit dem falschen (zukünftigen) Anker direkt neben
 * die geloggte künftige Periode. Mit einer einzigen Regel liefert
 * projectFutureCycles()[0] jetzt exakt denselben Start wie predictCycle()s
 * `nextStart`.
 * @param asc - aufsteigend sortierte Perioden (sortPeriodsAsc()).
 * @param today - Referenz-„heute" (YYYY-MM-DD, bereits normalisiert).
 * @returns YYYY-MM-DD
 */
function latestNonFutureStart(asc: readonly CyclePeriod[], today: string): string {
  const past = asc.filter((p) => daysBetween(p.start_date, today) >= 0);
  const anchor = past.length ? past[past.length - 1] : asc[asc.length - 1];
  return dayKey(anchor.start_date);
}

/**
 * Leitet den aktuellen Zyklusstand + die Vorhersagen ab.
 * Kalendermethode: Eisprung = nächster Periodenstart − Lutealphase; fruchtbares
 * Fenster = Eisprungtag und die 5 Tage davor. Rein statistische Schätzung -
 * bestätigt ein Temperaturanstieg (detectTemperatureShift()) den Eisprung des
 * LAUFENDEN Zyklus, ersetzt dessen Datum das kalendarische (`ovulationConfirmed:
 * true`); künftige Zyklen bleiben Kalendermethode, da es für sie noch keine
 * Messwerte geben kann.
 *
 * Verhütung: eine HORMONELLE Verhütungsmethode (siehe
 * HORMONAL_CONTRACEPTION_VALUES) schaltet Eisprung/fruchtbares Fenster genauso
 * ab wie `track_fertility: 0` - `trackFertility` bleibt der EINE Schalter, den
 * cycleRing()/buildCycleCalendar() schon abfragen, `fertilitySuppressed`
 * dokumentiert zusätzlich WARUM ('contraception' oder `null`), damit das UI
 * das nicht einfach kommentarlos verschwinden lässt.
 *
 * Perimenopause: ist `settings.perimenopause_mode` gesetzt UND liegen
 * mindestens MIN_HISTORY_GAPS plausible Lücken vor (cycleStats().
 * plausibleGapCount - siehe dort), kommt zusätzlich `nextStartRange` dazu:
 * eine Spanne aus dem TATSÄCHLICHEN Min/Max der jüngsten plausiblen Lücken
 * (cycleStats().minCycle/maxCycle, keine zweite Berechnung) auf den Anker-
 * Start angewendet. `nextStart` bleibt UNVERÄNDERT der Mittelwert-basierte Wert
 * (Abwärtskompatibilität für bestehende Aufrufer). Die Typisch/Atypisch-Badge-
 * Entscheidung aus dieser Spanne ist bewusst Sache des UI, nicht dieser Funktion.
 *
 * @param periods - Perioden-Historie (start_date/end_date).
 * @param settings - cycle_settings-Zeile (kann leer sein).
 * @param todayKey - Referenz-„heute" (YYYY-MM-DD), Default: heute.
 * @param dayLogs - Tages-Logs (fuer die BBT-Bestätigung; ohne sie bleibt es Kalendermethode).
 * @returns { hasData, ..., fertilitySuppressed, perimenopause, nextStartRange }
 */
export function predictCycle(periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, todayKey: string = householdToday(), dayLogs: readonly CycleDayLog[] | null | undefined = []): CyclePrediction {
  const asc = sortPeriodsAsc(periods);
  const today = dayKey(todayKey);
  const stats = cycleStats(asc, settings, today);
  const pregnancy = pregnancyInfo(settings, today);
  const contraceptionSuppresses = suppressesFertility(settings);
  const fertilitySuppressed = contraceptionSuppresses ? 'contraception' : null;

  // Schwangerschafts-Modus hält alle Vorhersagen an — es gibt keinen „nächsten
  // Periodenstart", keinen Eisprung und kein fruchtbares Fenster. Die Historie
  // bleibt erhalten (hasData spiegelt vorhandene Perioden), damit das UI nach
  // der Schwangerschaft nahtlos weiterrechnet.
  if (pregnancy.active) {
    return { hasData: !!asc.length, isPregnant: true, pregnancy, stats, trackFertility: false, fertilitySuppressed };
  }

  if (!asc.length) {
    return {
      hasData: false, isPregnant: false, pregnancy, stats,
      trackFertility: stats.trackFertility && !contraceptionSuppresses,
      fertilitySuppressed,
    };
  }

  // Jüngster Periodenstart, der nicht in der Zukunft liegt (sonst der jüngste)
  // - latestNonFutureStart() (Fix 5), dieselbe Regel wie projectFutureCycles().
  const lastStart = latestNonFutureStart(asc, today);

  const { avgCycle, avgPeriod, lutealLength } = stats;
  const cycleDay = daysBetween(lastStart, today) + 1; // Tag 1 = Starttag

  const nextStart = addLocalDays(lastStart, avgCycle);
  const daysUntilNext = daysBetween(today, nextStart);

  // Aktuelle Blutungsphase: laufende (end offen → avgPeriod) oder abgeschlossene
  // Episode, die „heute" abdeckt.
  const inLoggedPeriod = asc.some((p) => {
    const s = dayKey(p.start_date);
    const e = p.end_date ? dayKey(p.end_date) : addLocalDays(s, avgPeriod - 1);
    return daysBetween(s, today) >= 0 && daysBetween(today, e) >= 0;
  });

  // Hormonelle Verhütung schaltet die Fruchtbarkeits-Ausgabe genauso ab
  // wie track_fertility=0 - beide fließen in DENSELBEN Schalter ein, den
  // cycleRing()/buildCycleCalendar() bereits abfragen (siehe HORMONAL_
  // CONTRACEPTION_VALUES-Dokblock oben).
  const trackFertility = stats.trackFertility && !contraceptionSuppresses;
  let ovulationDate = addLocalDays(nextStart, -lutealLength);
  let ovulationConfirmed = false;
  if (trackFertility) {
    const confirmed = detectTemperatureShift(dayLogs, lastStart);
    if (confirmed) { ovulationDate = confirmed; ovulationConfirmed = true; }
  }
  const fertileStart = addLocalDays(ovulationDate, -(FERTILE_WINDOW_DAYS - 1));
  const fertileEnd = ovulationDate;

  // Phasen-Bestimmung für „heute".
  let phase: CyclePhase = PHASE.FOLLICULAR;
  if (inLoggedPeriod || (cycleDay >= 1 && cycleDay <= avgPeriod)) {
    phase = PHASE.MENSTRUATION;
  } else if (trackFertility && daysBetween(today, ovulationDate) === 0) {
    phase = PHASE.OVULATION;
  } else if (trackFertility && daysBetween(fertileStart, today) >= 0 && daysBetween(today, fertileEnd) >= 0) {
    phase = PHASE.FERTILE;
  } else if (daysBetween(ovulationDate, today) > 0) {
    phase = PHASE.LUTEAL;
  } else {
    phase = PHASE.FOLLICULAR;
  }

  // Perimenopause-Bereich - zusätzlich zum mittelwert-basierten
  // `nextStart` (unverändert, Abwärtskompatibilität) eine Spanne aus dem
  // TATSÄCHLICHEN Min/Max der jüngsten plausiblen Lücken (cycleStats(), keine
  // zweite Berechnung), erst ab MIN_HISTORY_GAPS plausiblen Lücken - sonst
  // wäre die Spanne aus zu wenigen Datenpunkten geraten statt abgeleitet.
  // `perimenopause` spiegelt dagegen NUR die Einstellung (auch ohne
  // ausreichende Historie schon "an", damit das UI z.B. "sammle noch Daten"
  // anzeigen kann statt den Modus fälschlich als aus zu behandeln).
  const perimenopauseMode = !!(settings.perimenopause_mode === 1 || settings.perimenopause_mode === true);
  const nextStartRange = (perimenopauseMode && stats.plausibleGapCount >= MIN_HISTORY_GAPS)
    ? { min: addLocalDays(lastStart, stats.minCycle!), max: addLocalDays(lastStart, stats.maxCycle!) }
    : null;

  return {
    hasData: true,
    isPregnant: false,
    pregnancy,
    stats,
    trackFertility,
    fertilitySuppressed,
    lastStart,
    cycleDay,
    avgCycle,
    avgPeriod,
    lutealLength,
    nextStart,
    daysUntilNext,
    ovulationDate: trackFertility ? ovulationDate : null,
    ovulationConfirmed: trackFertility ? ovulationConfirmed : false,
    fertileStart: trackFertility ? fertileStart : null,
    fertileEnd: trackFertility ? fertileEnd : null,
    daysUntilOvulation: trackFertility ? daysBetween(today, ovulationDate) : null,
    phase,
    inLoggedPeriod,
    isPredictedOverdue: daysUntilNext < 0,
    perimenopause: perimenopauseMode,
    nextStartRange,
  };
}

/**
 * Projiziert die nächsten drei Zyklen (Periode, Eisprung, fruchtbares Fenster)
 * rein nach der Kalendermethode - die Formel stand bisher inline in
 * buildCycleCalendar() (die sie jetzt von hier aufruft) und braucht der
 * ICS-Feed (Phase 5, server/services/cycle-ics.js) für denselben Horizont.
 * Eine dritte Kopie derselben Rechnung wäre die Alternative gewesen.
 *
 * Leer im Schwangerschafts-Modus oder ganz ohne Historie - keine Projektion
 * ohne Basis, dieselbe Regel wie predictCycle()/buildCycleCalendar() schon
 * immer befolgt haben.
 */
export function projectFutureCycles(periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, todayKey: string = householdToday()): ProjectedCycle[] {
  const asc = sortPeriodsAsc(periods);
  if (!asc.length || pregnancyInfo(settings, todayKey).active) return [];

  const stats = cycleStats(asc, settings, todayKey);
  // Fix 5: derselbe Anker wie predictCycle() (latestNonFutureStart(), s.o.) -
  // vorher war es hier immer der allerletzte Eintrag, auch wenn dessen Start
  // in der Zukunft lag (siehe Dokblock dort für den dadurch entstandenen
  // Kalender-Bug).
  const lastStart = latestNonFutureStart(asc, dayKey(todayKey));
  const projected: ProjectedCycle[] = [];
  for (let k = 1; k <= 3; k += 1) {
    const start = addLocalDays(lastStart, stats.avgCycle * k);
    const ovulation = addLocalDays(start, -stats.lutealLength);
    projected.push({
      start,
      end: addLocalDays(start, stats.avgPeriod - 1),
      ovulation,
      fertileStart: addLocalDays(ovulation, -(FERTILE_WINDOW_DAYS - 1)),
      fertileEnd: ovulation,
    });
  }
  return projected;
}
