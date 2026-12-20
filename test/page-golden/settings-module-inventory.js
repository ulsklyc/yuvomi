/**
 * Golden master page: the settings sheet /settings/modules/inventory (test/test-page-golden.js runs it)
 * Purpose: the inventory sheet: the deadlines feed.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 47;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/inventory', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/inventory/deadlines-feed') },
});
