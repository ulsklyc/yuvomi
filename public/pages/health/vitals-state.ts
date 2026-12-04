/**
 * The vitals state.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { todayKey } from '/shared/date.js';
import type { VitalsState } from './types.ts';

// Vitalwerte-View-Zustand. Eine einzige Messungs-Liste (alle Typen) je Person;
// Karten und Chart werden clientseitig daraus abgeleitet.
export const vitals: VitalsState = {
  meId: null,
  personId: null,
  members: [],
  rows: [],
  range: 'month',
  anchor: todayKey(),
  selectedType: 'bp',
  loaded: false,
  error: false,
  root: null,
  sheetType: null,       // mobil: Metrik des offenen Detailblatts (openVitalSheet), sonst null
  moreExpanded: false,   // mobil: Zeile „Weitere Messwerte" aufgeklappt
};
