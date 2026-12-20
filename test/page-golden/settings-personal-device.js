/**
 * Golden master page: the settings sheet /settings/personal/device (test/test-page-golden.js runs it)
 * Purpose: this device: install state and the wall and screensaver options of the device.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 24;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/device', {
  ...widths(),
  // The wall-display links and the screensaver connection are the admin's.
  'member': { role: 'member' },
});
