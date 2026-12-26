/**
 * The rows the notes API answers with and the state of the notes page. Types only: every part
 * imports them with `import type`, which leaves nothing at run time.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import type { wirePageSearch } from '/utils/page-search.ts';

/** A note category as GET /notes/categories answers it, and as a note carries it. */
export interface NoteCategory {
  id: number;
  name: string;
  scope: 'personal' | 'household' | string;
}

/** A note as GET /notes answers it (server/routes/notes.js). */
export interface Note {
  id: number;
  title?: string | null;
  content: string;
  color: string;
  pinned: number;
  created_by?: number | null;
  creator_name?: string | null;
  creator_color?: string | null;
  creator_avatar?: string | null;
  categories?: NoteCategory[];
  visibility?: 'all' | 'private' | string;
  locked?: number | boolean;
  updated_at?: string;
}

/** The user the page renders for (`render(container, { user })`). */
export interface NotesUser {
  id: number;
  role?: string;
}

/** The search field of the page head (utils/page-search.ts). */
type PageSearch = ReturnType<typeof wirePageSearch>;

/** The one state of the page: the data the grid shows, the filters and the module state of its parts. */
export interface NotesState {
  notes: Note[];
  categories: NoteCategory[];
  canManageHousehold: boolean;
  user: NotesUser | null;
  filterQuery: string;
  filterCreator: string;
  filterCategoryIds: number[];
  /** The page container while the page stands; the editor over a foreign page reads it (hostedHere). */
  _container: HTMLElement | null;
  /** Who refreshes after a save over a foreign page (openNewNote). */
  _awayChanged: (() => void | Promise<void>) | null;
  /** The search field (wirePageSearch): the empty state of an empty search clears it. */
  _search: PageSearch | null;
}

/** How the editor opens: a new note, or an existing one. */
export interface NoteModalOptions {
  mode: 'create' | 'edit';
  note?: Note | null;
}

/** Functions of a higher part that a lower part calls (state.ts). */
export interface NotesHooks {
  renderNotesAndFilters: (options?: { motion?: boolean }) => void;
}
