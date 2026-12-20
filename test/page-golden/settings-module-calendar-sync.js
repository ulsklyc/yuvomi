/**
 * Golden master page: the settings sheet /settings/modules/calendar-sync (test/test-page-golden.js runs it)
 * Purpose: calendar sync: CalDAV, Google, Apple and the Outlook account of the seed (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { CALDAV_ACCOUNTS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 39;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/calendar-sync', {
  ...widths(),
  'member': { role: 'member' },
  // Two CalDAV accounts the seed does not have: one synced, one never synced, each with its calendars.
  'admin-filled': { role: 'admin', stubs: CALDAV_ACCOUNTS },
  'admin-error': { role: 'admin', stubs: failing('/calendar/caldav/accounts') },
  'admin-caldav-add': { role: 'admin', actions: ['#caldav-add-account-btn'] },
  'admin-more-providers': { role: 'admin', actions: ['#sync-more-providers-trigger'] },
});
