/**
 * Golden master page: the settings sheet /settings/modules/active (test/test-page-golden.js runs it)
 * Purpose: the active modules, built in and installed (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 35;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/active', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/modules') },
  'admin-kitchen-open': { role: 'admin', actions: ['[data-kitchen-expand]'] },
});
