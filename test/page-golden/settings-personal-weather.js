/**
 * Golden master page: the settings sheet /settings/personal/weather (test/test-page-golden.js runs it)
 * Purpose: the own weather place over the household one.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 26;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/weather', {
  ...widths(),
  // The link to the household's place is the admin's.
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: renderFailed('personal-weather'), stubs: failing('/preferences') },
  'admin-manual': { role: 'admin', actions: ['#pweather-manual-trigger'] },
});
