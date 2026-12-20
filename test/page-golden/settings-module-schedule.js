/**
 * Golden master page: the settings sheet /settings/modules/schedule (test/test-page-golden.js runs it)
 * Purpose: the schedule sheet: own reminders and hours, household templates (admin only), the feed.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 42;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/schedule', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: renderFailed('options-schedule'), stubs: failing('/preferences') },
  'admin-feed-error': { role: 'admin', stubs: failing('/schedule/feed') },
});
