/**
 * The notes after the first load: fetched again after a conflict, a note that is gone dropped
 * from the state, and the page under the editor refreshed after a save over a foreign page.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { api } from '/api.js';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { state } from './state.ts';
import { hostedHere } from './common.ts';
import { renderNotesAndFilters } from './views/grid.ts';

/**
 * "GIBT ES NICHT MEHR" (#1909): ein anderes Haushaltsmitglied hat die Notiz
 * geloescht - oder, seit #1514, auf "Nur ich" gestellt. Fuer diese Person ist
 * beides dasselbe: es gibt sie nicht mehr. Sie faellt aus dem Stand, ohne die
 * Pinnwand neu zu holen - und zwar nur bei genau diesem Grund. Gibt true
 * zurueck, wenn sie gefallen ist.
 */
export function dropGoneNote(err: unknown, noteId: number) {
  if (!isAlreadyDeleted(err, 'notes_note_not_found')) return false;
  const before = state.notes.length;
  state.notes = state.notes.filter((n) => n.id !== noteId);
  if (state.notes.length !== before && state._container) renderNotesAndFilters();
  return true;
}

/**
 * Notizen frisch vom Server holen (#704).
 *
 * Der Weg nach einem Konflikt: der eigene Stand ist nachweislich veraltet,
 * also wird er ersetzt statt geflickt. Die Sortierung kommt vom Server mit,
 * damit sie nicht ein zweites Mal hier steht.
 */
export async function reloadNotes() {
  try {
    const res = await api.get('/notes');
    state.notes = res.data;
    renderNotesAndFilters();
  } catch (err) {
    console.error('[Notes] Neuladen fehlgeschlagen:', err);
  }
}

export async function notifyAwayChanged() {
  if (hostedHere() || !state._awayChanged) return;
  try { await state._awayChanged(); } catch (err) { console.warn('[Notes] Seite unter dem Editor nicht aufgefrischt:', err); }
}
