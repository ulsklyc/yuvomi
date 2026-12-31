/**
 * Cycle statistics: average cycle and period length, regularity, length trend, pregnancy week.
 * Imports are relative, not `/shared/...`: the server imports these files directly (one source of
 * truth for the prediction maths), and Node reads a root path as a file system path.
 */

import { todayKey as householdToday, addLocalDays } from '../date.ts';
import { TYPICAL_CYCLE_RANGE, MAX_HISTORY, DEFAULT_LUTEAL, DEFAULT_CYCLE, DEFAULT_PERIOD } from './vocabulary.ts';
import type { CyclePeriod, CycleSettingsInput } from './vocabulary.ts';

/** Kennzahlen aus der Perioden-Historie, Einstellungen zuerst. */
export interface CycleStats {
  count: number;
  avgCycle: number;
  avgPeriod: number;
  lutealLength: number;
  minCycle: number | null;
  maxCycle: number | null;
  variation: number | null;
  regular: boolean | null;
  trackFertility: boolean;
  excludedGaps: number;
  plausibleGapCount: number;
  source: 'settings' | 'history' | 'insufficient_history' | 'default';
}

/** Schwangerschafts-Status; die Zeitangaben gibt es nur mit Termin im aktiven Modus. */
export type PregnancyInfo =
  | {
    active: boolean; hasDue: boolean; dueDate: string | null;
    lmpDate?: undefined; daysUntilDue?: undefined; gestationalDays?: undefined; gestWeeks?: undefined;
    gestDays?: undefined; trimester?: undefined; overdue?: undefined; progress?: undefined;
  }
  | {
    active: true; hasDue: true; dueDate: string;
    lmpDate: string; daysUntilDue: number; gestationalDays: number; gestWeeks: number;
    gestDays: number; trimester: number; overdue: boolean; progress: number;
  };

interface CycleGaps {
  plausible: number[];
  long: number[];
  chronological: Array<{ gap: number; long: boolean }>;
  trulyExcludedCount: number;
  rawCount: number;
}

// erst ab 3 Lücken (4 geloggte Perioden) gilt der Mittelwert als belastbar; exportiert,
// damit die UI dieselbe Schwelle für die "noch X Perioden"-Hinweise nutzen kann.
export const MIN_HISTORY_GAPS = 3;

const GESTATION_DAYS = 280;    // Naegele-Regel: 40 Wochen von der letzten Periode

/** Liegt eine Zykluslaenge (Tage) im allgemein ueblichen Bereich? */
export function isTypicalCycleLength(days: number) {
  return Number.isFinite(days) && days >= TYPICAL_CYCLE_RANGE.min && days <= TYPICAL_CYCLE_RANGE.max;
}

// --------------------------------------------------------
// Datums-Helfer (YYYY-MM-DD, ohne UTC-Shift-Fallen)
// --------------------------------------------------------

export function dayKey(value: unknown): string {
  return String(value ?? '').slice(0, 10);
}

/** Fortlaufende Tagesnummer eines YYYY-MM-DD, NaN ohne lesbares Datum. */
export function dayNumber(key: unknown): number {
  return Math.round(Date.parse(`${dayKey(key)}T00:00:00Z`) / 86400000);
}

/** Ganzzahlige Tagesdifferenz b − a (beide YYYY-MM-DD). */
export function daysBetween(aKey: unknown, bKey: unknown): number {
  return dayNumber(bKey) - dayNumber(aKey);
}

function clampInt(n: number | null, lo: number, hi: number): number | null {
  if (!Number.isFinite(n)) return null;
  return Math.min(hi, Math.max(lo, Math.round(n!)));
}

/** Zahl oder null — behandelt null/undefined/'' als „nicht gesetzt" (nicht als 0). */
function numOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function mean(nums: ReadonlyArray<number | null | undefined>): number | null {
  const list = nums.filter((n): n is number => Number.isFinite(n));
  if (!list.length) return null;
  return list.reduce((s, n) => s + n, 0) / list.length;
}

// --------------------------------------------------------
// Historie: Sortierung & Kennzahlen
// --------------------------------------------------------

/** Perioden aufsteigend nach Startdatum (älteste zuerst); tolerant ggü. Rohdaten. */
export function sortPeriodsAsc<T extends CyclePeriod>(periods: readonly T[] | null | undefined): T[] {
  return [...(periods || [])]
    .filter((p) => p && p.start_date)
    .sort((a, b) => {
      const ka = dayKey(a.start_date);
      const kb = dayKey(b.start_date);
      if (ka === kb) return (a.id || 0) - (b.id || 0);
      return ka < kb ? -1 : 1;
    });
}

// A-3: Grenzen einer PLAUSIBLEN Lücke zwischen zwei Periodenstarts. Unter 10
// Tagen ist es praktisch nie ein neuer Zyklus (eher eine Zwischenblutung/
// Doppel-Erfassung), über 90 Tagen sprengt es selbst großzügige Zyklen (siehe
// TYPICAL_CYCLE_RANGE, die enger gefasste "üblich"-Spanne, die das NICHT
// ersetzt). Eine einzelne solche Ausreißer-Lücke darf den gleitenden
// Mittelwert/die Schwankung nicht verzerren (siehe cycleStats()) - sie
// erscheint stattdessen in `excludedGaps`, damit die UI sie später erklären
// statt still verschlucken kann.
const PLAUSIBLE_GAP_MIN_DAYS = 10;

const PLAUSIBLE_GAP_MAX_DAYS = 90;

// Eine harte 90-Tage-Obergrenze schnitt bislang JEDE Lücke
// einer Person mit echten (PCOS-/oligomenorrhoe-typischen) ~95-100-Tage-
// Zyklen weg - der Mittelwert fiel dann trotz konsistenter Historie auf den
// 28-Tage-Default zurück (source 'insufficient_history' statt 'history'), und
// Erinnerungen feuerten rund dreimal zu oft. Zwischen PLAUSIBLE_GAP_MAX_DAYS
// (90) und dieser Obergrenze gilt eine Lücke als "lang, aber rettbar" (siehe
// cycleStats()) - jenseits von 365 Tagen ist selbst das keine sinnvolle
// Zyklusannahme mehr und bleibt IMMER ausgeschlossen, wie unter
// PLAUSIBLE_GAP_MIN_DAYS.
const LONG_GAP_MAX_DAYS = 365;

/**
 * Zerlegt die Perioden-Historie in Lücken (Tage zwischen aufeinanderfolgenden
 * Starts) und trennt drei Gruppen: PLAUSIBLE (10-90 Tage), LANG-ABER-RETTBAR
 * (>90 bis 365 Tage, Fix 4 - s.u. in cycleStats(), ob sie tatsächlich in den
 * Mittelwert einfließen) und TATSAECHLICH ausgeschlossen (<10 Tage, >365 Tage,
 * ODER einer der beiden beteiligten Starts liegt in der Zukunft relativ zu
 * `todayKey` - ein noch nicht begonnener Zyklus ist keine abgeschlossene
 * Lücke, weder die davor noch die danach; dieselbe Haltung wie predictCycle()s
 * Anker-Filter). `chronological` behaelt beide rettbaren Gruppen in der
 * urspruenglichen zeitlichen Reihenfolge (fuer MAX_HISTORY-Deckelung in
 * cycleStats(), die die zeitlich JUENGSTEN Lücken braucht, egal aus welcher
 * Gruppe). Gemeinsame Basis von cycleGaps() (nur `plausible`) und cycleStats()
 * (das zusätzlich `long` und die Ausschluss-Anzahl braucht) - eine zweite
 * Kopie derselben Iteration wäre die Alternative gewesen.
 */
function classifyCycleGaps(periods: readonly CyclePeriod[] | null | undefined, todayKey: string): CycleGaps {
  const asc = sortPeriodsAsc(periods);
  const today = dayKey(todayKey);
  const plausible: number[] = [];
  const long: number[] = [];
  const chronological: CycleGaps['chronological'] = [];
  let trulyExcludedCount = 0;
  let rawCount = 0;
  for (let i = 1; i < asc.length; i += 1) {
    const prevStart = dayKey(asc[i - 1].start_date);
    const curStart = dayKey(asc[i].start_date);
    const gap = daysBetween(prevStart, curStart);
    if (!Number.isFinite(gap) || gap <= 0) continue;
    rawCount += 1;
    const eitherFuture = daysBetween(today, prevStart) > 0 || daysBetween(today, curStart) > 0;
    if (eitherFuture || gap < PLAUSIBLE_GAP_MIN_DAYS || gap > LONG_GAP_MAX_DAYS) {
      trulyExcludedCount += 1;
      continue;
    }
    if (gap > PLAUSIBLE_GAP_MAX_DAYS) {
      long.push(gap);
      chronological.push({ gap, long: true });
    } else {
      plausible.push(gap);
      chronological.push({ gap, long: false });
    }
  }
  return { plausible, long, chronological, trulyExcludedCount, rawCount };
}

/**
 * Abstände (in Tagen) zwischen aufeinanderfolgenden Periodenstarts - NUR die
 * plausiblen (siehe classifyCycleGaps()). cycleLengthTrend() (Trend-Ansicht)
 * nutzt bewusst NICHT diese gefilterte Liste, sondern rekonstruiert ihre
 * eigenen Rohwerte: ein Trend-Chart soll einen Ausreißer SEHEN, nicht
 * verschwinden lassen - nur der gleitende Mittelwert (cycleStats()) braucht
 * den Schutz vor einer einzelnen verzerrenden Lücke.
 * @param todayKey - Referenz-„heute" für die Zukunfts-Prüfung.
 */
export function cycleGaps(periods: readonly CyclePeriod[] | null | undefined, todayKey: string = householdToday()): number[] {
  return classifyCycleGaps(periods, todayKey).plausible;
}

/**
 * Zykluslängen-Verlauf für die Trend-Ansicht (Phase 4) - dieselben Abstände
 * wie cycleGaps(), aber mit dem Datum des jeweils NEUEN Zyklus statt einer
 * nackten Zahl, und über die GESAMTE Historie statt der letzten MAX_HISTORY:
 * cycleStats() begrenzt den gleitenden Mittelwert bewusst, ein Trend-Chart
 * soll dagegen genau zeigen, ob/wie sich der Rhythmus über die Zeit verändert.
 */
export function cycleLengthTrend(periods: readonly CyclePeriod[] | null | undefined): Array<{ date: string; days: number }> {
  const asc = sortPeriodsAsc(periods);
  const trend: Array<{ date: string; days: number }> = [];
  for (let i = 1; i < asc.length; i += 1) {
    const days = daysBetween(asc[i - 1].start_date, asc[i].start_date);
    if (Number.isFinite(days) && days > 0) trend.push({ date: dayKey(asc[i].start_date), days });
  }
  return trend;
}

/** Periodenlängen (Ende − Start + 1) abgeschlossener Episoden. */
export function periodLengths(periods: readonly CyclePeriod[] | null | undefined): number[] {
  return sortPeriodsAsc(periods)
    .filter((p) => p.end_date)
    .map((p) => daysBetween(p.start_date, p.end_date) + 1)
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 15);
}

/**
 * Kennzahlen aus der Perioden-Historie. Nutzer-Einstellungen (settings) haben
 * Vorrang vor den abgeleiteten Mittelwerten; der abgeleitete Mittelwert greift
 * erst ab MIN_HISTORY_GAPS Lücken, sonst (und ganz ohne Historie) greift der
 * Default. `source` unterscheidet die vier Fälle: 'settings' | 'history' |
 * 'insufficient_history' (Historie vorhanden, aber noch unter der Schwelle) |
 * 'default'.
 * @param todayKey - Referenz-„heute" für die Zukunfts-Prüfung der
 *        Lücken (siehe classifyCycleGaps()); Default wie im Rest des Moduls.
 */
export function cycleStats(periods: readonly CyclePeriod[] | null | undefined, settings: CycleSettingsInput = {}, todayKey: string = householdToday()): CycleStats {
  const asc = sortPeriodsAsc(periods);
  const {
    plausible: allPlausible, long: allLong, chronological, trulyExcludedCount, rawCount,
  } = classifyCycleGaps(asc, todayKey);

  // Reichen die PLAUSIBLEN (10-90 Tage) Luecken allein
  // schon fuer MIN_HISTORY_GAPS, bleibt es dabei - eine einzelne lange Luecke
  // bei sonst normalen Zyklen ist weiterhin ein Ausreisser, kein Signal fuer
  // einen generell langen Zyklus (Beispiel: drei 28-Tage-Luecken + eine
  // 200-Tage-Luecke -> Mittel bleibt 28, die lange Luecke bleibt ausgeschlossen).
  // Reicht die plausible Menge NICHT, aber PLAUSIBEL+LANG zusammen erreichen
  // die Schwelle, werden auch die langen Luecken fuer den Mittelwert gerettet
  // (konsistente ~95-100-Tage-Zyklen/PCOS-Oligomenorrhoe, deren Historie sonst
  // komplett unter den 90-Tage-Deckel gefallen waere und faelschlich auf den
  // 28-Tage-Default zurueckfiel). `chronological` haelt beide Gruppen in der
  // urspruenglichen zeitlichen Reihenfolge, damit die MAX_HISTORY-Deckelung
  // unten weiterhin die zeitlich JUENGSTEN Luecken waehlt. Das bestehende
  // clampInt(...,15,60) weiter unten deckelt das Ergebnis ohnehin auf
  // hoechstens 60 - reproduziert also denselben Wert, den ein solcher Zyklus
  // schon vor Einfuehrung der 90-Tage-Obergrenze bekommen haette.
  const rescueLong = allPlausible.length < MIN_HISTORY_GAPS
    && (allPlausible.length + allLong.length) >= MIN_HISTORY_GAPS;
  const allGaps = rescueLong ? chronological.map((c) => c.gap) : allPlausible;
  const gaps = allGaps.slice(-MAX_HISTORY);
  const lengths = periodLengths(asc).slice(-MAX_HISTORY);

  // Ein einzelner (oder zweiter) Zyklus kann ein Ausreißer sein - der abgeleitete
  // Mittelwert gilt erst ab MIN_HISTORY_GAPS Lücken als belastbar genug, um den
  // DEFAULT_CYCLE-Fallback zu ersetzen. Darunter bleibt es beim Default, auch wenn
  // schon (wenige) Perioden geloggt sind - das unterscheidet 'insufficient_history'
  // von einem echten Kaltstart ohne jede Historie.
  const derivedCycle = gaps.length >= MIN_HISTORY_GAPS ? clampInt(mean(gaps), 15, 60) : null;
  const derivedPeriod = lengths.length >= MIN_HISTORY_GAPS ? clampInt(mean(lengths), 1, 15) : null;

  // Achtung: Number(null) === 0 (nicht NaN) — NULL/'' erst zu null normalisieren,
  // sonst würde eine leere Einstellung fälschlich auf die Clamp-Untergrenze fallen.
  const settingCycle = clampInt(numOrNull(settings.cycle_length_avg), 15, 60);
  const settingPeriod = clampInt(numOrNull(settings.period_length_avg), 1, 15);
  const luteal = clampInt(numOrNull(settings.luteal_length), 8, 18) ?? DEFAULT_LUTEAL;

  const avgCycle = settingCycle ?? derivedCycle ?? DEFAULT_CYCLE;
  const avgPeriod = settingPeriod ?? derivedPeriod ?? DEFAULT_PERIOD;

  const minCycle = gaps.length ? Math.min(...gaps) : null;
  const maxCycle = gaps.length ? Math.max(...gaps) : null;
  const variation = minCycle != null ? maxCycle! - minCycle : null;
  // „Regelmäßig", wenn die Schwankung der letzten (plausiblen) Zyklen ≤ 7 Tage liegt.
  const regularFromGaps = gaps.length >= 2 ? variation! <= 7 : null;
  // Im Perimenopause-Modus ist Unregelmäßigkeit ERWARTET - das
  // Regelmäßig/Unregelmäßig-Urteil wäre hier keine falsche Berechnung, aber
  // eine irreführende Aussage, deshalb explizit unterdrückt (null) statt eines
  // vermeidbaren "unregelmäßig"-Alarms. Ob/wie die UI stattdessen ein
  // Typisch/Atypisch-Badge aus `nextStartRange` (predictCycle()) ableitet, ist
  // bewusst NICHT Sache dieser Funktion.
  const perimenopauseMode = !!(settings.perimenopause_mode === 1 || settings.perimenopause_mode === true);
  const regular = perimenopauseMode ? null : regularFromGaps;

  return {
    count: asc.length,
    avgCycle,
    avgPeriod,
    lutealLength: luteal,
    minCycle,
    maxCycle,
    variation,
    regular,
    trackFertility: settings.track_fertility === undefined ? true : !!settings.track_fertility,
    // A-3/Fix 4: wie viele Lücken TATSAECHLICH ausgeschlossen blieben - immer
    // die < 10 Tage/> 365 Tage/zukunftsbeteiligten (trulyExcludedCount), PLUS
    // die langen (90-365 Tage) NUR, wenn sie NICHT gerettet wurden (siehe
    // rescueLong oben) - eine gerettete lange Lücke ist Teil des Mittelwerts,
    // keine ausgeschlossene mehr.
    excludedGaps: trulyExcludedCount + (rescueLong ? 0 : allLong.length),
    // Anzahl der tatsächlich fürs Mittel verwendeten (auf MAX_HISTORY
    // gedeckelten) Lücken - plausibel allein, oder plausibel+lang, wenn Fix 4s
    // Rettung gegriffen hat (siehe rescueLong oben). predictCycle() braucht
    // denselben Wert für die MIN_HISTORY_GAPS-Schwelle des Perimenopause-
    // Bereichs, ohne ihn ein zweites Mal zu berechnen.
    plausibleGapCount: gaps.length,
    // 'insufficient_history' bleibt an der ROHEN Lückenzahl (rawCount) hängen,
    // nicht an der plausiblen: eine Historie aus lauter unplausiblen Lücken
    // ("Historie vorhanden, aber Datenmüll") ist etwas anderes als ein echter
    // Kaltstart ganz ohne geloggte zweite Periode.
    source: settingCycle ? 'settings' : (derivedCycle ? 'history' : (rawCount > 0 ? 'insufficient_history' : 'default')),
  };
}

// --------------------------------------------------------
// Schwangerschaft
// --------------------------------------------------------

/**
 * Schwangerschafts-Status aus den Einstellungen. Ist der Schwangerschafts-Modus
 * aktiv, werden alle Zyklus-Vorhersagen angehalten und stattdessen dieser Status
 * angezeigt. Bei gesetztem Entbindungstermin (errechneter Termin, ET) werden SSW
 * (Schwangerschaftswoche), Trimester und Countdown per Naegele-Regel abgeleitet:
 * die letzte Periode (LMP) liegt 280 Tage vor dem ET.
 *
 * @param settings - cycle_settings-Zeile.
 * @param todayKey - Referenz-„heute" (YYYY-MM-DD).
 */
export function pregnancyInfo(settings: CycleSettingsInput = {}, todayKey: string = householdToday()): PregnancyInfo {
  const active = !!(settings.pregnancy_mode === 1 || settings.pregnancy_mode === true);
  const dueRaw = settings.pregnancy_due_date ? dayKey(settings.pregnancy_due_date) : null;
  const hasDue = !!dueRaw && !Number.isNaN(Date.parse(`${dueRaw}T00:00:00Z`));
  const today = dayKey(todayKey);

  if (!active || !hasDue) {
    return { active, dueDate: hasDue ? dueRaw : null, hasDue };
  }

  const lmpDate = addLocalDays(dueRaw, -GESTATION_DAYS);
  const daysUntilDue = daysBetween(today, dueRaw);
  // Gestationsalter: Tage seit LMP (auf [0, GESTATION_DAYS] geklemmt für die Anzeige).
  const gestationalDays = Math.max(0, Math.min(GESTATION_DAYS, GESTATION_DAYS - daysUntilDue));
  const gestWeeks = Math.floor(gestationalDays / 7);
  const gestDays = gestationalDays % 7;
  // Trimester: 1 = SSW 0–13, 2 = SSW 14–27, 3 = ab SSW 28.
  const trimester = gestWeeks < 14 ? 1 : (gestWeeks < 28 ? 2 : 3);
  const overdue = daysUntilDue < 0;

  return {
    active,
    dueDate: dueRaw,
    hasDue,
    lmpDate,
    daysUntilDue,
    gestationalDays,
    gestWeeks,
    gestDays,
    trimester,
    overdue,
    progress: Math.max(0, Math.min(1, gestationalDays / GESTATION_DAYS)),
  };
}
