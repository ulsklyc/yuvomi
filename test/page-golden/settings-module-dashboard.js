/**
 * Golden master page: the settings sheet /settings/modules/overview (test/test-page-golden.js runs it)
 * Purpose: the overview sheet: countdowns (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 37;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/overview', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: renderFailed('modules-countdowns'), stubs: failing('/preferences') },
});
