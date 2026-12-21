/**
 * Golden master page: the category manager of the budget (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. The
 *          budget is the caller that gives the category manager a colour palette:
 *          its rows draw a colour mark, and the mark opens the colour strip
 *          (`cat-row__colors`), which no page master drew. It reads no rows of its
 *          own. A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 54;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/budget/index.js',
  style: '/styles/budget.css',
  navModule: 'budget',
  states: {
    // The width state every page draws, here with the manager open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', actions: ['#budget-manage-categories'] },
    'admin-category-manager': { role: 'admin', actions: ['#budget-manage-categories'] },
    'admin-category-colors': { role: 'admin', actions: ['#budget-manage-categories', '.cat-row__mark[data-action="color"]'] },
  },
};
