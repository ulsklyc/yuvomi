/**
 * The cycle state and the readers of its settings and periods.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { todayKey } from '/shared/date.ts';
import { symptomCyclePatterns } from '/shared/health-cycle/symptoms.ts';
import { PHASE } from '/shared/health-cycle/vocabulary.ts';
import type { CycleState, HealthMember } from '../types.ts';

// ========================================================
// ZYKLUS-TAB (Menstruation)
// ========================================================
//
// Ein Personen-gescopter Tab wie Vitalwerte/Aktivität: Personen-Umschalter,
// Hero-„Zyklus-Ring" (SVG), Vorhersage-Statistik, Schnellerfassung, Monatskalender
// und Perioden-Verlauf. Vorhersagen (nächste Periode, Eisprung, fruchtbares
// Fenster) sind rein clientseitig (health-cycle/). Zyklusdaten sind sensibel →
// Default-Sichtbarkeit privat; Fremd-Person-Ansicht ist read-only.

export const cycle: CycleState = {
  meId: null,
  personId: null,
  members: [],
  periods: [],
  logs: [],
  settings: null,
  anchor: todayKey(),
  loaded: false,
  error: false,
  root: null,
  // Im Trends-Abschnitt gewaehltes Symptom fuer das Wahrscheinlichkeits-Overlay
  // (Phase 4e) - null heisst "kein Overlay", derselbe Monatskalender bleibt
  // sonst unveraendert. Personen-/Monatswechsel setzen es zurueck (setzt
  // sich sonst leise auf einer fremden Person/einem falschen Symptom fort).
  likelihoodSymptom: null,
};

// Wochentags-/Phasen-Label-Keys als vollständige Konstanten (Frontend-Audit:
// niemals Präfix + Variable konkatenieren).
const CYCLE_WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const CYCLE_WEEKDAY_LABEL_KEYS = CYCLE_WEEKDAY_KEYS.map((k) => `health.cycle.weekday.${k}`);
export const CYCLE_PHASE_LABEL_KEYS: Record<string, string> = {
  [PHASE.MENSTRUATION]: 'health.cycle.phase.menstruation',
  [PHASE.FOLLICULAR]:   'health.cycle.phase.follicular',
  [PHASE.FERTILE]:      'health.cycle.phase.fertile',
  [PHASE.OVULATION]:    'health.cycle.phase.ovulation',
  [PHASE.LUTEAL]:       'health.cycle.phase.luteal',
};
// Bogenfarben je Phase (Token-Referenzen, keine Hardcodes).
export const CYCLE_PHASE_COLOR: Record<string, string> = {
  [PHASE.MENSTRUATION]: 'var(--cycle-period)',
  [PHASE.FERTILE]:      'var(--cycle-fertile)',
  [PHASE.OVULATION]:    'var(--cycle-ovulation)',
};

/**
 * Die Einstellungen, die die Zyklus-Ansicht liest: die Zeile aus cycle_settings plus
 * die Felder, die die Routen mitliefern. Jedes Feld optional - der leere `{}` einer
 * fremden Person (cycleSettings()) ist genauso ein gültiger Satz wie die volle Zeile.
 */
export interface CycleSettingsValues {
  cycle_length_avg?: number | null;
  period_length_avg?: number | null;
  luteal_length?: number | null;
  track_fertility?: 0 | 1 | boolean;
  default_visibility?: string | null;
  contraception?: string | null;
  perimenopause_mode?: 0 | 1 | boolean | null;
  show_pms?: 0 | 1;
  notify_partner_user_id?: number | null;
  notify_partner_days_before?: number | null;
  remind_period_days_before?: number | null;
  remind_log_daily?: 0 | 1;
  pregnancy_mode?: 0 | 1 | boolean | null;
  pregnancy_due_date?: string | null;
  eligible_partners?: HealthMember[];
}

/** Was cycleStats() antwortet (health-cycle/). */
export interface CycleStatsValues {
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
  source: string;
}

/** Der Schwangerschafts-Status, den predictCycle() als `pregnancy` mitgibt. */
export interface CyclePregnancyValues {
  active: boolean;
  hasDue: boolean;
  dueDate: string | null;
  lmpDate?: string;
  daysUntilDue: number;
  gestationalDays?: number;
  gestWeeks: number;
  gestDays: number;
  trimester: number;
  overdue: boolean;
  progress: number;
}

/** Die Vorhersage aus predictCycle() - die Felder, die die Ansicht liest. */
export interface CyclePrediction {
  hasData: boolean;
  isPregnant: boolean;
  pregnancy: CyclePregnancyValues;
  stats: CycleStatsValues;
  trackFertility: boolean;
  fertilitySuppressed: string | null;
  phase: string;
  cycleDay: number;
  daysUntilNext: number;
  ovulationDate: string | null;
  ovulationConfirmed: boolean;
  fertileStart: string | null;
  fertileEnd: string | null;
  perimenopause: boolean;
  nextStart: string;
  nextStartRange: { min: string; max: string } | null;
}

/** Das PMS-Fenster aus pmsWindow() (health-cycle/). */
export interface CyclePmsWindow {
  start: string;
  end: string;
  symptomKeys?: string[];
}

/** Eine Tageszelle aus buildCycleCalendar() (health-cycle/). */
export interface CycleCalendarCell {
  dateKey: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  phase: string | null;
  predicted: boolean;
  confirmed: boolean;
  flow: string | null;
  hasLog: boolean;
}

export function isOwnCycleView() {
  return cycle.personId != null && cycle.personId === cycle.meId;
}

export function cycleSettings(): CycleSettingsValues {
  return (isOwnCycleView() && cycle.settings) ? cycle.settings : {};
}

/**
 * Die Symptom-Muster des jetzigen Stands. renderCycleShell() holt sie EINMAL und
 * reicht sie allen Teilen weiter; nie aufheben, der naechste Stand rechnet neu.
 */
export function cyclePatterns() {
  return symptomCyclePatterns(cycle.logs, cycle.periods, cycleSettings());
}

// --------------------------------------------------------
// Schnellerfassung „Heute"
// --------------------------------------------------------

export function cycleOpenPeriod() {
  // Jüngste laufende Periode (kein Enddatum), deren Start nicht in der Zukunft liegt.
  const today = todayKey();
  return [...cycle.periods]
    .filter((p) => !p.end_date && String(p.start_date).slice(0, 10) <= today)
    .sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0] || null;
}
