/**
 * Golden master page: the settings sheet /settings/modules/kitchen (test/test-page-golden.js runs it)
 * Purpose: the kitchen sheet: meal types and recipe providers (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { RECIPE_PROVIDERS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 43;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/kitchen', {
  ...widths(),
  'member': { role: 'member' },
  // One connected recipe provider account.
  'admin-filled': { role: 'admin', stubs: RECIPE_PROVIDERS },
  'admin-error': { role: 'admin', stubs: failing('/recipe-providers/status') },
  'admin-provider-add': { role: 'admin', actions: ['#recipe-provider-add-account-btn'] },
});
