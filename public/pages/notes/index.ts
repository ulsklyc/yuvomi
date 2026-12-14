/**
 * Page: Notes (Pinnwand)
 * Purpose: the household's board of coloured notes - pinned first, filtered by author and
 *          category, opened into a reading view and an editor with tappable checklists.
 *
 * Entry of the notes page: render(), openNewNote() (the overview's "+ Neu > Notiz"), noteName()
 * and __test. The parts are ordered from the bottom up (a part imports only parts before it):
 * types, state, common, views/read, views/card, views/filters, views/grid, data, checklist,
 * actions, the dialogs (access-fields, category-picker, read, note-editor, category-manager),
 * deep-link, shell, this entry. The filter row redraws row and grid through `notesHooks`
 * (state.ts), which this entry installs.
 */

import { api } from '/api.js';
import { lendPageStyle } from '/utils/component-style.js';
import { pruneMissingNoteCategoryIds } from '/utils/note-category-filter.js';
import { state, notesHooks } from './state.ts';
import { CHECKLIST_OPTS, readOnly } from './common.ts';
import { renderNoteCard, pinMarkup, renderAccessMarks } from './views/card.ts';
import { renderNoteReadHtml } from './views/read.ts';
import { notesEmptyStateHtml, renderNotesAndFilters } from './views/grid.ts';
import { togglePin, deleteNote } from './actions.ts';
import { renderAccessFields } from './dialogs/access-fields.ts';
import { openNoteModal } from './dialogs/note-editor.ts';
import { openNoteFromQuery } from './deep-link.ts';
import { renderPage, onGridClick, bindEvents } from './shell.ts';
import type { NotesUser } from './types.ts';

export { noteName } from './common.ts';

// The hook of state.ts (notesHooks): the filter row redraws row and grid through it.
notesHooks.renderNotesAndFilters = renderNotesAndFilters;

export async function render(container: HTMLElement, { user, signal }: { user: NotesUser | null; signal?: AbortSignal }) {
  if (signal?.aborted) return;
  state._container = container;
  state.user = user;

  renderPage(container);

  try {
    const [notesRes, categoriesRes] = await Promise.all([api.get('/notes'), api.get('/notes/categories')]);
    if (signal?.aborted || state._container !== container) return;
    state.notes = notesRes.data;
    state.categories = categoriesRes.data || [];
    state.filterCategoryIds = pruneMissingNoteCategoryIds(state.filterCategoryIds, state.categories);
    state.canManageHousehold = !!categoriesRes.meta?.can_manage_household;
  } catch (err) {
    console.error('[Notes] Laden fehlgeschlagen:', err);
    throw err;
  }
  container.querySelector('#notes-grid')!.addEventListener('click', onGridClick);

  renderNotesAndFilters();
  openNoteFromQuery();
  bindEvents(container, signal);
}

/**
 * EINE NEUE NOTIZ UEBER EINER FREMDEN SEITE (DW, Ulas U2). "+ Neu > Notiz"
 * auf der Uebersicht wechselte hierher und klickte den FAB; jetzt geht
 * derselbe Editor ueber der aufrufenden Seite auf, und nach dem Speichern
 * frischt `onChanged` sie auf (angepinnt steht die Notiz dort in ihrer
 * Kachel). Der Editor braucht die Kategorien des Haushalts und notes.css
 * (Schreibflaeche, Farbwahl) - geliehen fuer die Lebenszeit der Seite
 * darunter (`signal`, lendPageStyle). Scheitert das Laden, wirft der Aufruf,
 * und der Aufrufer nimmt den Weg ins Modul.
 */
export async function openNewNote({ user = null, onChanged = null, signal = null }: {
  user?: NotesUser | null;
  onChanged?: (() => void | Promise<void>) | null;
  signal?: AbortSignal | null;
} = {}) {
  if (readOnly() || signal?.aborted) return;
  const [categoriesRes] = await Promise.all([api.get('/notes/categories'), lendPageStyle('/styles/notes.css', signal)]);
  // DIE SEITE DARUNTER IST GEGANGEN, waehrend geladen wurde (Review p11):
  // der Editor ginge sonst ueber der neuen Seite auf, mit `onChanged` der
  // alten. Geprueft VOR dem ersten Schreiben in `state` - steht inzwischen die
  // Notizenseite selbst, gehoert er ihr.
  if (signal?.aborted) return;
  state.categories = categoriesRes?.data || [];
  state.canManageHousehold = !!categoriesRes?.meta?.can_manage_household;
  if (user) state.user = user;
  state._awayChanged = onChanged;
  openNoteModal({ mode: 'create' });
}

/**
 * Messflaeche: nur reine Funktionen, deren Vertrag ausserhalb dieser Seite
 * zaehlt. Die Nur-lesen-Regel (#1265 P1) ist eine Aussage ueber genau dieses
 * Markup - was verschwindet, und was als Zeichen stehen bleibt, das den
 * Zustand nennt. `state` steht mit darin, weil eine Karte ohne Notizen im
 * Speicher sich nicht stellen liesse.
 */
export const __test = {
  renderNoteCard, notesEmptyStateHtml, renderNoteReadHtml, pinMarkup,
  CHECKLIST_OPTS, readOnly, state,
  // Der Dialog kommt mit, weil seine Aussage KEIN Markup dieser Seite ist:
  // welchen Inhalt der Zettel bekommt, sieht nur der, der `openModal` die
  // Optionen abnimmt.
  openNoteModal,
  // #1821: der Tiefenlink `?open=<id>` wird am Programm gemessen.
  openNoteFromQuery,
  // #1909: Anpinnen und Loeschen einer Notiz, die es nicht mehr gibt.
  togglePin, deleteNote,
  // #1514, #1602: Sichtbarkeit und Sperre - Felder im Editor, Zeichen an der Karte.
  renderAccessFields, renderAccessMarks,
  setContainerForTest(container: HTMLElement | null) { state._container = container; },
};
