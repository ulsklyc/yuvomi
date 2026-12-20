/**
 * Golden master page: the settings sheet /settings/personal/account (test/test-page-golden.js runs it)
 * Purpose: the account sheet: profile, password, two-factor, passkeys, sign-in changes and devices.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 22;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/account', {
  ...widths(),
  // A member draws the same cards for their own account.
  'member': { role: 'member' },
  // GET /auth/me is read by the router context too (test/page-golden.js prepareRouterContext);
  // the devices card fails on its own read.
  'admin-error': { role: 'admin', stubs: failing('/auth/devices') },
  // Sign out the other sessions asks first.
  'admin-logout-others': { role: 'admin', actions: ['#logout-others-btn'] },
});
