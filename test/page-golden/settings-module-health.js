/**
 * Golden master page: the settings sheet /settings/modules/health (test/test-page-golden.js runs it)
 * Purpose: the health sheet: own visibility, household cycle option and prevention types (admin only), the cycle feed.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 49;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/health', {
  ...widths(),
  // A caregiver draws this master byte for byte (measured), so no state of its own.
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: renderFailed('modules-health'), stubs: failing('/health/prevention/types') },
  'admin-type-add': { role: 'admin', actions: ['#health-prevention-add-type'] },
  'admin-type-edit': { role: 'admin', actions: ['[data-edit-type]'] },
});
