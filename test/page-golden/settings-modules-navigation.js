/**
 * Golden master page: the settings sheet /settings/modules/navigation (test/test-page-golden.js runs it)
 * Purpose: the navigation: order, hidden modules, the phone bar.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 36;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/navigation', {
  ...widths(),
  // A member gets the enabled third-party modules (#3781); none is installed here.
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/preferences') },
  'admin-kitchen-open': { role: 'admin', actions: ['[data-kitchen-expand]'] },
});
