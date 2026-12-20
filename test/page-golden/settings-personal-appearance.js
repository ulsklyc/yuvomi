/**
 * Golden master page: the settings sheet /settings/personal/appearance (test/test-page-golden.js runs it)
 * Purpose: appearance and region: theme, module colours, language, formats, region (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 23;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/appearance', {
  ...widths(),
  // Language, region, currency and zone are the admin's; a member reads them.
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/preferences') },
  // A module colour unfolds its swatches.
  'admin-color-open': { role: 'admin', actions: ['[id^="module-color-"][id$="-toggle"]'] },
});
