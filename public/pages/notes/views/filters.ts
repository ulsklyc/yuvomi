/**
 * The filter row above the board (author and category chips) and the notes it lets through.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { personChipsHtml } from '/utils/filter-sheet.ts';
import { noteMatchesCategories, occupiedNoteCategoryIds } from '/utils/note-category-filter.ts';
import { state, notesHooks } from '../state.ts';
import { categoryScopeLabel, hostedHere } from '../common.ts';
import type { Note, NoteCategory } from '../types.ts';

/** The category chips: "Alle" first, then every category in use or chosen. */
function categoryGroupMarkup(filterCategories: NoteCategory[]) {
  const none = state.filterCategoryIds.length === 0;
  return html`<div class="notes-filter-group notes-filter-group--categories" role="group" aria-label="${t('noteCategories.filterLabel')}"><button type="button" class="filter-chip filter-chip--sm${none ? ' filter-chip--active' : ''}" data-clear-categories aria-pressed="${String(none)}">${t('common.all')}</button>${filterCategories.map((category) => {
    const active = state.filterCategoryIds.includes(Number(category.id));
    return html`<button type="button" class="filter-chip filter-chip--sm${active ? ' filter-chip--active' : ''}" data-category-id="${String(category.id)}" aria-pressed="${String(active)}"><i data-lucide="${category.scope === 'personal' ? 'user' : 'home'}" class="icon-sm" aria-hidden="true"></i>${category.name}<span class="sr-only"> (${categoryScopeLabel(category)})</span></button>`;
  })}</div>`;
}

/**
 * Ersteller-Filterzeile. Erst ab zwei Autorinnen/Autoren sinnvoll — in einem
 * Ein-Personen-Haushalt wäre sie ein Chip ohne Alternative. Nutzt dieselben
 * Button-Chips wie Dokumente/Aufgaben (Tastatur + aria-pressed).
 */
export function renderFilters() {
  // Ueber einer fremden Seite gibt es keine Reihe (openNewNote).
  if (!hostedHere()) return;
  const row = state._container!.querySelector<HTMLElement>('#notes-filters');
  if (!row) return;

  const creators = [...new Map(
    state.notes
      .filter((n) => n.creator_name)
      .map((n) => [n.creator_name, n])
  ).values()];

  const assignedCategoryIds = occupiedNoteCategoryIds(state.notes);
  const filterCategories = state.categories.filter((category) => (
    assignedCategoryIds.has(Number(category.id))
    || state.filterCategoryIds.includes(Number(category.id))
  ));

  row.hidden = creators.length < 2 && filterCategories.length === 0;
  row.removeAttribute('aria-hidden');
  delete row.dataset.pending;
  const focused = row.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  const focusKey = (['value', 'categoryId', 'clearCategories'] as const).find((key) => focused && Object.hasOwn(focused.dataset, key));
  const focusValue = focusKey ? focused!.dataset[focusKey] : null;
  const scrollLeft = row.scrollLeft;
  if (row.hidden) {
    row.replaceChildren();
    return;
  }

  /* DIE PERSONEN WIE UEBERALL (Critique R24 G4-Notizen-P3-2): der Baustein
   * der Personenzeile (`personChipsHtml`, S3) - Scheibe in der Farbe der
   * Person mit Initialen, der Vorname, solange alle denselben Nachnamen
   * tragen. Hier standen Namen-Chips ohne Scheibe, die vierte Form derselben
   * Zeile. Der Wert ist der Name, nach dem `visibleNotes()` filtert. */
  draw(row, html`${creators.length >= 2 ? foreign(personChipsHtml({
    filter: 'creator',
    label: t('notes.filterCreatorLabel'),
    people: creators.map((n) => ({
      id: n.creator_name!,
      display_name: n.creator_name!,
      avatar_color: n.creator_color || AVATAR_FALLBACK_COLOR,
    })),
    isActive: (person) => state.filterCreator === person.id,
    all: { label: t('common.all'), active: !state.filterCreator },
    className: 'notes-filter-group',
  })) : nothing}${filterCategories.length ? categoryGroupMarkup(filterCategories) : nothing}`);

  row.querySelectorAll<HTMLElement>('[data-filter="creator"]').forEach((chip) => {
    chip.addEventListener('click', () => {
      // Erneuter Klick auf den aktiven Chip hebt den Filter auf.
      state.filterCreator = state.filterCreator === chip.dataset.value ? '' : chip.dataset.value ?? '';
      notesHooks.renderNotesAndFilters();
    });
  });
  row.querySelectorAll<HTMLElement>('[data-category-id]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const id = Number(chip.dataset.categoryId);
      state.filterCategoryIds = state.filterCategoryIds.includes(id)
        ? state.filterCategoryIds.filter((item) => item !== id)
        : [...state.filterCategoryIds, id];
      notesHooks.renderNotesAndFilters();
    });
  });
  row.querySelector('[data-clear-categories]')?.addEventListener('click', () => {
    state.filterCategoryIds = [];
    notesHooks.renderNotesAndFilters();
  });
  window.lucide?.createIcons({ el: row });
  if (focusKey) {
    [...row.querySelectorAll('button')].find((chip) => chip.dataset[focusKey] === focusValue)?.focus({ preventScroll: true });
  }
  row.scrollLeft = scrollLeft;
}

export function visibleNotes(): Note[] {
  const q = state.filterQuery.trim().toLowerCase();
  return state.notes.filter((n) => {
    if (state.filterCreator && n.creator_name !== state.filterCreator) return false;
    if (!noteMatchesCategories(n, state.filterCategoryIds)) return false;
    if (!q) return true;
    return (n.title   || '').toLowerCase().includes(q)
        || (n.content || '').toLowerCase().includes(q);
  });
}
