/**
 * Golden master page: the settings sheet /settings/admin/email (test/test-page-golden.js runs it)
 * Purpose: outgoing mail (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 30;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/email', {
  ...widths(),
  'member': { role: 'member' },
  // No error state: the read fails quietly and the form starts empty, byte for byte the
  // seed's unconfigured mail (measured, #3432).
});
