/**
 * The prevention state and its types.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import type { PreventionState } from '../types.ts';

// ========================================================
// VORSORGE & IMPFUNGEN-TAB
// ========================================================

// Vorsorge-View-Zustand. EIN Modell fuer Impfung und Vorsorgeuntersuchung (D1):
// ein Datensatz je Ereignis, gruppiert nach Typ. `types` ist das
// haushaltsweite Register (nicht personengebunden), `due` die abgeleitete
// Liste aus GET /prevention/due (dieselbe Rechnung wie der Erinnerungs-Sync,
// server/services/prevention-due.js - hier nur gelesen, nie zweimal gerechnet).
export const prevention: PreventionState = {
  meId: null,
  personId: null,
  members: [],
  types: [],
  records: [],
  due: [],
  loaded: false,
  error: false,
  root: null,
};

export async function loadPreventionTypes() {
  const res = await api.get('/health/prevention/types');
  prevention.types = res.data || [];
}
