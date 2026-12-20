/**
 * Golden master page: the settings sheet /settings/admin/system (test/test-page-golden.js runs it)
 * Purpose: system: version and diagnostics (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { SYSTEM } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 32;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/system', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/version') },
  'admin-diagnostics-error': { role: 'admin', stubs: failing('/system/diagnostics') },
}, SYSTEM);
