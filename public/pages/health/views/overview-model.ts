/**
 * The overview state and the readers of its schedules and logs.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { medicationCountsToday, currentSchedules, courseLogs } from '/utils/health-meds.ts';
import type { OverviewState, MedicationLogRow } from '../types.ts';

// ========================================================
// ÜBERSICHT-TAB
// ========================================================

// Übersicht-View-Zustand. Konsumiert dieselben API-Daten wie die Detail-Tabs
// (Vitalwerte + Medikamente/Einnahmepläne/Logs) und leitet daraus rein
// clientseitig „Heute fällig", Adherence/Streak, letzte Vitalwerte und die
// nächsten Erinnerungen ab (bestehende Pure-Functions, keine neue API-Logik).
export const overview: OverviewState = {
  meId: null,
  personId: null,
  members: [],
  vitals: [],
  vitalUnits: null,
  meds: [],
  schedulesByMed: {},
  logsByMed: {},
  // Zyklus-Kachel - dieselben drei Ressourcen wie der Zyklus-Tab
  // (cycle.periods/logs/settings), nur unter eigenem Namen, weil Uebersicht
  // und Zyklus-Tab getrennte Personen-Umschalter/State fuehren.
  cyclePeriods: [],
  cycleLogs: [],
  cycleSettings: null,
  exportRange: { from: null, to: null },
  // Telefon: die Zeile "Alle Werte anzeigen" aufgeklappt (ueberlebt das
  // Neuzeichnen nach einer Einnahme).
  moreExpanded: false,
  loaded: false,
  error: false,
  root: null,
};

// Rückschau der Übersicht (Tage): so weit werden Einnahme-Logs geladen, und so
// weit zählt die Serie ("Tage in Folge") zurück.
export const OVERVIEW_ADHERENCE_DAYS = 30;
// Default-Zeitraum für den CSV-Export (Tage rückwärts ab heute).
export const OVERVIEW_EXPORT_DAYS = 90;
// Exportierbare Bereiche: Route-Segment + Locale-Key des Buttons + Icon.
export const EXPORT_AREAS = [
  { area: 'vitals', labelKey: 'health.export.vitals', icon: 'heart-pulse' },
  { area: 'activities', labelKey: 'health.export.activities', icon: 'dumbbell' },
  { area: 'labs', labelKey: 'health.export.labs', icon: 'flask-conical' },
  { area: 'meds-logs', labelKey: 'health.export.medsLogs', icon: 'pill' },
];

export function overviewAllSchedules() {
  return currentSchedules(overview.meds, overview.schedulesByMed);
}

export function overviewAllLogs() {
  return overview.meds.flatMap((m) => overview.logsByMed[m.id] || []);
}

/**
 * Nur die geplanten Dosen - dieselbe Grenze wie `allLogsInRange` im Meds-Tab.
 * Adhaerenz misst die Einhaltung eines Plans, und eine Bedarfsdosis hat keinen;
 * seit sie nicht mehr am Zeitraumfilter haengenbleibt (#700), muss sie hier
 * ausdruecklich draussen bleiben. Auch der Streak rechnet nur mit ihnen.
 *
 * Und nur die der Medikamente, die heute zaehlen (#1950) - dieselbe Menge wie
 * `overviewAllSchedules()`, damit Zaehler und Nenner dieselben Medikamente
 * meinen.
 */
export function overviewScheduledLogs(): MedicationLogRow[] {
  return overview.meds.filter(medicationCountsToday)
    .flatMap((m) => courseLogs(m, overview.logsByMed[m.id])) as MedicationLogRow[];
}

export function overviewFindLog(dose: { medicationId: number | null; scheduleId: number | null; scheduledAt: string }) {
  return (overview.logsByMed[dose.medicationId!] || []).find(
    (l) => l.schedule_id === dose.scheduleId && l.scheduled_at === dose.scheduledAt,
  ) || null;
}
