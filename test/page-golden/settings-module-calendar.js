/**
 * Golden master page: the settings sheet /settings/modules/calendar (test/test-page-golden.js runs it)
 * Purpose: the calendar sheet: own defaults, subscriptions, feeds, and the household calendar (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, answering } from '../settings-golden.js';
import { CALENDAR_FEED } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 38;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/calendar', {
  ...widths(),
  // A member draws the own sections only.
  'member': { role: 'member' },
  // Reads the module only (module right read): the sheet drops what a reader may not change.
  'member-read': { role: 'member_read' },
  'child': { role: 'child' },
  'admin-subscriptions-empty': { role: 'admin', stubs: answering('/calendar/subscriptions', { data: [] }) },
  'admin-feed-error': { role: 'admin', stubs: failing('/calendar/feed') },
  'admin-holidays-error': { role: 'admin', stubs: failing('/preferences/holidays/countries') },
  // A new subscription opens its form inline.
  'admin-subscription-add': { role: 'admin', actions: ['#ics-add-btn'] },
}, CALENDAR_FEED);
