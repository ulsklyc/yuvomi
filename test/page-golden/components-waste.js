/**
 * Golden master page: the icon picker the waste types open (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. The
 *          icon picker (public/components/icon-picker.ts) stood in no page master;
 *          the waste page opens it from the type dialog with its own suggestions.
 *          It opens only when Lucide is there (`openIconPicker` shows a toast and
 *          gives up otherwise), so its states load the icons (`lucide`).
 *          It reads no rows of its own. A new page is a new file here plus its
 *          masters; see the head of test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 65;

/** The type dialog of the waste seed, then its icon button. */
const ICON_PICKER = ['[data-action="edit-type"][data-id="11"]', '[data-action="pick-type-icon"]'];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/waste/index.js',
  style: '/styles/waste.css',
  navModule: 'waste',
  states: {
    // The width state every page draws, here with the picker open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', lucide: true, actions: ICON_PICKER },
    'admin-icon-picker': { role: 'admin', lucide: true, actions: ICON_PICKER },
  },
};
