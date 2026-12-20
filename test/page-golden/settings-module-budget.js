/**
 * Golden master page: the settings sheet /settings/modules/budget (test/test-page-golden.js runs it)
 * Purpose: the budget sheet: the budget mode (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 50;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/budget', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: renderFailed('options-budget'), stubs: failing('/preferences') },
});
