/**
 * Golden master page: the category manager of the contacts (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. The
 *          contacts open the category manager from their tools menu and are the
 *          one caller that gives it a colour palette: its rows draw a colour mark,
 *          and the mark opens the colour strip (`cat-row__colors`). No page master
 *          drew either. It reads no rows of its own. A new page is a new
 *          file here plus its masters; see the head of test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 62;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/contacts/index.js',
  style: '/styles/contacts.css',
  navModule: 'contacts',
  states: {
    // The width state every page draws, here with the manager open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', actions: ['.popover-menu__item[data-action="manage-categories"]'] },
    'admin-category-manager': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-categories"]'] },
    'admin-category-colors': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-categories"]', '.cat-row__mark[data-action="color"]'] },
  },
};
