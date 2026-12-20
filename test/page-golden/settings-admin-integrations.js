/**
 * Golden master page: the settings sheet /settings/admin/integrations (test/test-page-golden.js runs it)
 * Purpose: integrations: the screensaver photos (Immich) and the household weather (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 34;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/integrations', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/screensaver/config') },
  'admin-weather-manual': { role: 'admin', actions: ['#weather-manual-trigger'] },
});
