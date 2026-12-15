/**
 * Golden master page: the overview (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`); it reads no rows of its own.
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 1;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/dashboard/index.js',
  style: '/styles/dashboard.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'member': { role: 'member' },
    'child': { role: 'child' },
    'caregiver': { role: 'caregiver' },
    'member-none': { role: 'member_none' },
    'display': { role: 'display' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/dashboard', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Dashboard\] Ladefehler: ApiError: Internal server error\. Status: 500$/],
    },
    // The page's own dialogs (plan E3).
    'admin-availability': { role: 'admin', actions: ['[data-avail-set][role="button"]'] },
    'admin-customize': { role: 'admin', actions: ['#dashboard-customize-btn'] },
    'admin-mobile-customize': { role: 'admin', device: 'mobile', actions: ['#dashboard-customize-btn'] },
    'admin-options-tasks': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="tasks"]'] },
    'admin-options-calendar': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="calendar"]'] },
    'admin-options-notes': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="notes"]'] },
    'admin-customize-publish': { role: 'admin', actions: ['#dashboard-customize-btn', '#dashboard-customize-publish'] },
  },
};
