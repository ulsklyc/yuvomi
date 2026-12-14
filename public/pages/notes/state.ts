/**
 * The one state of the notes page (`state`, the name the tests reach): the data the grid shows,
 * the filters, the module state that more than one part reads or writes, and the hook through
 * which the filter row redraws the grid.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import type { NotesHooks, NotesState } from './types.ts';

export const state: NotesState = {
  notes: [],
  categories: [],
  canManageHousehold: false,
  user: null,
  filterQuery: '',
  filterCreator: '',
  filterCategoryIds: [],
  _container: null,
  _awayChanged: null,
  _search: null,
};

/**
 * The function of a higher part that a lower part calls; index.ts installs it when it loads,
 * before render() can run. Until then it does nothing. The filter row (views/filters.ts) redraws
 * row and grid together, and the grid (views/grid.ts) draws the row: without the hook the two
 * would import each other.
 */
export const notesHooks: NotesHooks = {
  renderNotesAndFilters: () => {},
};
