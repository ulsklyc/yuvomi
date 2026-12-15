/**
 * Golden master page: the calendar (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`); it reads no rows of its own.
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 2;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/calendar/index.js',
  style: '/styles/calendar.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'member': { role: 'member' },
    'child': { role: 'child' },
    'caregiver': { role: 'caregiver' },
    'member-none': {
      role: 'member_none',
      console: [/^\[Calendar\] loadRange Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'display': { role: 'display' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/calendar', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Calendar\] loadRange Fehler: ApiError: Internal server error\.$/],
    },
    // The other views (month is the desktop default).
    'admin-week': { role: 'admin', actions: ['#cal-view-tab-week'] },
    'admin-day': { role: 'admin', actions: ['#cal-view-tab-day'] },
    'admin-agenda': { role: 'admin', actions: ['#cal-view-tab-agenda'] },
    // The page's own dialogs (plan E3).
    'admin-new-event': { role: 'admin', actions: ['#fab-new-event'] },
    'admin-event-detail': { role: 'admin', actions: ['.month-day__event[data-id="1"]'] },
    'admin-filters': { role: 'admin', actions: ['#cal-filters'] },
    'admin-calendars': { role: 'admin', actions: ['#cal-calendars'] },
  },
};
