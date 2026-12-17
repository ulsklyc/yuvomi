/**
 * Golden master page: the notes page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`). It seeds no rows of its own: the
 *          overview seed already fills what it reads (test/overview-golden-seed.js and
 *          the matrix seed of test/golden-server.js): the matrix notes of admin, member
 *          and child (one private each), seven pinned `goldkiwi` notes, an unpinned one,
 *          a stale pinned one, the member's private pinned note, the note with 49
 *          household categories and 51 categories in all. A row added here would move
 *          the overview's notes card. What the seed lacks (a checklist, the note colours,
 *          a locked note, a note without a title, a personal category) comes as a
 *          stubbed answer of GET /api/v1/notes, shaped like the measured one.
 *          No GET route of the page writes (measured: /notes and /notes/categories only
 *          read; server/routes/notes.js).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 14;

const STAMP = '2026-03-09T09:30:00Z';

/**
 * One note as GET /api/v1/notes answers (measured on the golden server): the row, its
 * creator and its categories.
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const note = (fields) => ({
  title: null, color: '#FFEB3B', pinned: 0, created_at: STAMP, updated_at: STAMP, visibility: 'all', locked: 0,
  creator_avatar: null, categories: [], ...fields,
});
const BY_ADMIN = { created_by: 1, creator_name: 'Admin', creator_color: '#DB2777' };
const BY_MEMBER = { created_by: 2, creator_name: 'member', creator_color: '#059669' };
/** A household category of the seed (GET /api/v1/notes/categories still answers from it). */
const HOUSEHOLD = { id: 1, name: 'golden.category.01', scope: 'household', owner_user_id: null, sort_order: 1 };
/** A personal category: only a stubbed note carries one (no seeded row has the scope). */
const PERSONAL = { id: 900, name: 'golden.category.personal', scope: 'personal', owner_user_id: 2, sort_order: 0 };
const CHECKLIST = '- [ ] golden.item.open\n- [x] golden.item.done\n\n**golden.bold** golden.text';

/**
 * What the seed lacks, seen by the member: none pinned (one group, no group heads, the
 * card titles one level up), two creators (the person filter), the colours of the
 * palette, a checklist on the member's own note (boxes to tick) and on the admin's
 * locked note (boxes as signs, no menu), a private note without a title (named from its
 * first line) with a personal category.
 */
const KINDS = {
  data: [
    note({ id: 101, ...BY_MEMBER, title: 'golden.note.checklist', content: CHECKLIST, color: '#D2DEC6', categories: [HOUSEHOLD] }),
    note({ id: 102, ...BY_ADMIN, title: 'golden.note.locked', content: CHECKLIST, color: '#CAD8E4', locked: 1 }),
    note({ id: 103, ...BY_MEMBER, content: '# golden.note.untitled\ngolden.text', color: '#EBD1C2', visibility: 'private', categories: [PERSONAL] }),
    note({ id: 104, ...BY_ADMIN, title: 'golden.note.plain', content: 'golden.text', color: '#FBFAF7' }),
  ],
};

/** The empty list: the first note and its call to add one. */
const NONE = { data: [] };

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/notes/index.js',
  style: '/styles/notes.css',
  states: {
    // Pinned and others as two groups, the person and category filters (three creators,
    // the categories in use), the private mark on the admin's own note, a menu on every
    // card (the admin changes every note).
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the grid steps by its container, 2 columns from
    // 520 px, 3 from 720, 4 from 1200 (notes.css). The tablet (820) draws 3, the short
    // window (640, a laptop at 200 % zoom) draws 2; desktop and phone draw 4 and 1.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'admin-short': { role: 'admin', device: 'short' },
    // Sees their own private notes; changes other people's notes too (no
    // `notes_edit_others` refusal in the seed).
    'member': { role: 'member' },
    'child': { role: 'child' },
    // Reads only (readOnly(), #467): no tools menu, the pin as a sign, no card menu.
    'member-read': { role: 'member_read' },
    // No notes right: both reads answer 403, render() logs and rejects (the router then
    // draws its error card).
    'member-none': {
      role: 'member_none',
      console: [/^\[Notes\] Laden fehlgeschlagen: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
      rejects: /Du hast keinen Zugriff auf dieses Modul/,
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/notes', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Notes\] Laden fehlgeschlagen: ApiError: Internal server error\.$/],
      rejects: /Internal server error/,
    },
    'admin-empty': { role: 'admin', stubs: [['GET', '/api/v1/notes', NONE, 200]] },
    // The same empty list read only: no description, hint or call to add one (#1348).
    'member-read-empty': { role: 'member_read', stubs: [['GET', '/api/v1/notes', NONE, 200]] },
    // Checklists, colours, lock, private mark, a note without a title (see KINDS).
    'member-kinds': { role: 'member', stubs: [['GET', '/api/v1/notes', KINDS, 200]] },
    // Category 50 hangs on `goldkiwi note a` alone: the grid narrows to that note.
    'admin-category-filter': { role: 'admin', actions: ['.notes-filters [data-category-id="50"]'] },
    // The page's own dialogs (plan E3).
    'admin-new': { role: 'admin', actions: ['#fab-new-note'] },
    'admin-edit': { role: 'admin', actions: ['.note-card[data-id="14"] .note-card__open'] },
    // The admin's locked note opens as a read view with the reason (R23, D5).
    'member-locked': {
      role: 'member',
      stubs: [['GET', '/api/v1/notes', KINDS, 200]],
      actions: ['.note-card[data-id="102"] .note-card__open'],
    },
    'admin-categories': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-categories"]'] },
    // 16 states: member-category (#3300) covers the household category in the selection,
    // no existing state draws it.
    // The member's own note with a household category opens: the editor pane (hidden
    // behind the read view, in the master all the same) carries the chosen category as
    // a chip with its name and its remove button (#3300; no other state showed one).
    'member-category': {
      role: 'member',
      stubs: [['GET', '/api/v1/notes', KINDS, 200]],
      actions: ['.note-card[data-id="101"] .note-card__open'],
    },
    // Not drawn (the cap of 15 states): the delete confirmation from a card's menu (the
    // shared confirm dialog) and the address `/notes?open=<id>`, which opens the same
    // dialog as a click on the card (admin-edit).
  },
};
