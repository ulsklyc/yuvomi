/**
 * The two actions of a card: pin or unpin a note, and delete it behind the undo toast.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { closeModal } from '/components/modal/index.ts';
import { vibrate } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from './state.ts';
import { mayChange, noteById } from './common.ts';
import { dropGoneNote } from './data.ts';
import { renderGrid, renderNotesAndFilters } from './views/grid.ts';

export async function togglePin(id: number) {
  if (!mayChange(noteById(id))) return;
  try {
    const res  = await api.patch(`/notes/${id}/pin`, {});
    const note = state.notes.find((n) => n.id === id);
    if (note) note.pinned = res.data.pinned;
    state.notes.sort((a, b) => b.pinned - a.pinned);
    renderGrid({ motion: true });
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    dropGoneNote(err, id);
  }
}

export async function deleteNote(id: number) {
  if (!mayChange(noteById(id))) return;
  closeModal({ force: true });
  const note = state.notes.find((n) => n.id === id);
  state.notes = state.notes.filter((n) => n.id !== id);
  renderNotesAndFilters({ motion: true });
  vibrate([30, 50, 30]);

  // Der Toast nennt die Notiz (Critique R23, D6): "Notiz geloescht" sagte nach
  // zwei schnellen Loeschungen nicht, welche zurueckkaeme. Ohne Titel bleibt
  // der allgemeine Satz.
  const name = String(note?.title ?? '').trim();
  scheduleUndoableDelete({
    message: name ? t('common.deletedNamed', { name }) : t('notes.deletedToast'),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/notes/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Kein Toast, die Notiz kommt nicht zurueck.
        if (!isAlreadyDeleted(err, 'notes_note_not_found')) throw err;
      }
    },
    restore: (err) => {
      if (note) {
        state.notes = [...state.notes, note].sort((a, b) => b.pinned - a.pinned);
        renderNotesAndFilters({ motion: true });
      }
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}
