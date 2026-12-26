/**
 * Golden master page: the date picker the calendar's event form opens (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. The
 *          page masters drew `<yuvomi-datepicker>` only as its fields; its popover
 *          (month grid, month step, time list) stood in none. Drawn here through
 *          the event form of the calendar, which carries a date and a time field.
 *          It reads no rows of its own. A new page is a new file here plus its
 *          masters; see the head of test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 60;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/calendar/index.js',
  style: '/styles/calendar.css',
  navModule: 'calendar',
  states: {
    // The width state every page draws, here with the month grid open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', actions: ['#fab-new-event', '#modal-start-date .ydp__trigger'] },
    'admin-date-popover': { role: 'admin', actions: ['#fab-new-event', '#modal-start-date .ydp__trigger'] },
    'admin-date-next-month': { role: 'admin', actions: ['#fab-new-event', '#modal-start-date .ydp__trigger', '.ydp-popover .ydp-nav-next'] },
    'admin-time-popover': { role: 'admin', actions: ['#fab-new-event', '#modal-start-time .ydp__trigger'] },
  },
};
