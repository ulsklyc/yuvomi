/**
 * The vitals state.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { todayKey } from '/shared/date.ts';
import { spanCovered, vitalSpan } from '/utils/health-vitals-window.ts';
import type { VitalsState } from './types.ts';

// Vitalwerte-View-Zustand. Eine einzige Messungs-Liste (alle Typen) je Person;
// Karten und Chart werden clientseitig daraus abgeleitet.
export const vitals: VitalsState = {
  meId: null,
  personId: null,
  members: [],
  rows: [],
  unitCounts: null,
  spans: null,
  loadedPerson: null,
  periodError: null,
  gen: 0,
  deletedSince: 0,
  range: 'month',
  anchor: todayKey(),
  selectedType: 'bp',
  loaded: false,
  error: false,
  root: null,
  sheetType: null,       // mobil: Metrik des offenen Detailblatts (openVitalSheet), sonst null
  moreExpanded: false,   // mobil: Zeile „Weitere Messwerte" aufgeklappt
};

/** Names the days the shown period needs. */
export function vitalPeriodKey() {
  const { from, to } = vitalSpan(vitals.range, vitals.anchor);
  return `${from}..${to ?? ''}`;
}

/** Whether the shown period could not be loaded (its own error, not that of the page). */
export function vitalPeriodFailed() {
  return !vitalPeriodReady() && vitals.periodError?.key === vitalPeriodKey();
}

/** Whether `rows` holds every reading of the shown period, for the shown person. */
export function vitalPeriodReady() {
  if (!vitals.spans) return true;
  return vitals.loadedPerson === vitals.personId && spanCovered(vitals.spans, vitalSpan(vitals.range, vitals.anchor));
}
