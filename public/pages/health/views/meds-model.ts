/**
 * The medication state and the readers of its schedules and logs.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { medicationCountsToday, currentSchedules, scheduledLogs } from '/utils/health-meds.js';
import type { MedsState, MedicationLogRow, MedLogHistory } from '../types.ts';

// ========================================================
// MEDIKAMENTE-TAB
// ========================================================

// Medikamente-View-Zustand. Je Person: Medikamentenliste + Einnahmepläne + Logs
// (Zeitraum für Adherence). „Heute fällig", Adherence und Bestand werden
// clientseitig aus computeDueDoses/computeAdherence/refillState abgeleitet.
/**
 * DER EINE ZEITRAUM DER EINNAHMETREUE (Critique 2026-10-05, R16). Die Übersicht
 * rechnete über 30 Tage, die Medikamenten-Seite über 7 - dieselbe Kennzahl mit
 * demselben Namen zeigte 21 % hier und 86 % dort. Beide Flächen rechnen jetzt
 * über dieses Fenster und nennen es im Label ("Letzte 7 Tage"). Sieben, nicht
 * dreißig: die Quote soll sagen, wie es GERADE läuft; ein vergessenes
 * Wochenende vor drei Wochen ist dafür keine Auskunft, und die Serie daneben
 * erzählt die längere Geschichte.
 */
export const ADHERENCE_WINDOW_DAYS = 7;

export function emptyHistory(personId: number | null): MedLogHistory {
  return { personId, rows: [], next: null, loaded: false, loading: false, error: false, open: false };
}

export const meds: MedsState = {
  meId: null,
  personId: null,
  members: [],
  list: [],
  schedulesByMed: {},
  logsByMed: {},
  loaded: false,
  error: false,
  root: null,
  adherenceDays: ADHERENCE_WINDOW_DAYS,
  history: emptyHistory(null),
};

export const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// Vollständige i18n-Keys als Konstante — der Frontend-Audit extrahiert String-
// Literale direkt aus Übersetzungsaufrufen; ein konkatenierter Präfix würde als
// fehlender Key beanstandet, daher hier die kompletten Keys vorberechnen.
export const WEEKDAY_LABEL_KEYS = WEEKDAY_KEYS.map((k) => `health.meds.weekday.${k}`);

// Nur die Plaene der Medikamente, die heute zaehlen (#1950): die Regel selbst
// steht in `utils/health-meds.js`, die Uebersicht liest sie ueber
// `overviewAllSchedules()` genauso.
export function allSchedules() {
  return currentSchedules(meds.list, meds.schedulesByMed);
}

/**
 * Die Dosen, gegen die sich die Adhaerenz messen laesst - also die GEPLANTEN.
 *
 * `planned` zaehlt Eintraege aus den Einnahmeplaenen; eine Bedarfsdosis gehoert
 * zu keinem und darf deshalb nicht im Zaehler stehen. Sichtbar wurde das erst
 * mit #700: vorher fielen Bedarfsdosen schon am Zeitraumfilter der Route heraus,
 * seit dem Fix kommen sie mit - und drei von sieben geplanten Dosen plus acht
 * Kopfschmerztabletten haetten „100 %, 11 von 11" ergeben.
 *
 * Und nur die Dosen der Medikamente, deren Plaene im Nenner stehen (#1950):
 * `allSchedules()` laesst ein abgeschaltetes Medikament aus, also darf seine
 * frueher genommene Dosis nicht im Zaehler stehen - sonst deckt sie eine
 * ausgelassene Dosis eines anderen Medikaments. Das Einnahmeprotokoll
 * (`medLogHistoryMarkup`) zeigt sie weiter.
 */
export function allLogsInRange(from: string, to: string) {
  const out: MedicationLogRow[] = [];
  for (const m of meds.list.filter(medicationCountsToday)) {
    for (const l of scheduledLogs(meds.logsByMed[m.id]) as MedicationLogRow[]) {
      const key = String(l.scheduled_at || l.taken_at || l.created_at || '').slice(0, 10);
      if (key >= from && key <= to) out.push(l);
    }
  }
  return out;
}

export function findLogForDose(dose: { medicationId: number | null; scheduleId: number | null; scheduledAt: string }) {
  return (meds.logsByMed[dose.medicationId!] || []).find(
    (l) => l.schedule_id === dose.scheduleId && l.scheduled_at === dose.scheduledAt
  ) || null;
}

/** Ein Log-Eintrag aus dem geladenen Bestand, samt Medikamentenname. */
export function findMedLog(logId: number) {
  for (const m of meds.list) {
    // Auch die zurueckgeblaetterten Eintraege sind korrigierbar (#2879).
    const hit = (meds.logsByMed[m.id] || []).find((l) => l.id === logId)
      ?? meds.history.rows.find((l) => l.id === logId && l.medication_id === m.id);
    if (hit) return { ...hit, medName: m.name };
  }
  return null;
}
