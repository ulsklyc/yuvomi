/**
 * The cycle state and the readers of its settings and periods.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { todayKey } from '/shared/date.js';
import { PHASE } from '/shared/health-cycle.js';
import type { CycleState } from '../types.ts';

// ========================================================
// ZYKLUS-TAB (Menstruation)
// ========================================================
//
// Ein Personen-gescopter Tab wie Vitalwerte/Aktivität: Personen-Umschalter,
// Hero-„Zyklus-Ring" (SVG), Vorhersage-Statistik, Schnellerfassung, Monatskalender
// und Perioden-Verlauf. Vorhersagen (nächste Periode, Eisprung, fruchtbares
// Fenster) sind rein clientseitig (health-cycle.js). Zyklusdaten sind sensibel →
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
export const CYCLE_PHASE_LABEL_KEYS = {
  [PHASE.MENSTRUATION]: 'health.cycle.phase.menstruation',
  [PHASE.FOLLICULAR]:   'health.cycle.phase.follicular',
  [PHASE.FERTILE]:      'health.cycle.phase.fertile',
  [PHASE.OVULATION]:    'health.cycle.phase.ovulation',
  [PHASE.LUTEAL]:       'health.cycle.phase.luteal',
};
// Bogenfarben je Phase (Token-Referenzen, keine Hardcodes).
export const CYCLE_PHASE_COLOR = {
  [PHASE.MENSTRUATION]: 'var(--cycle-period)',
  [PHASE.FERTILE]:      'var(--cycle-fertile)',
  [PHASE.OVULATION]:    'var(--cycle-ovulation)',
};

export function isOwnCycleView() {
  return cycle.personId != null && cycle.personId === cycle.meId;
}

export function cycleSettings() {
  return (isOwnCycleView() && cycle.settings) ? cycle.settings : {};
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
