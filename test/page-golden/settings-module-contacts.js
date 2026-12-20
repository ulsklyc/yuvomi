/**
 * Golden master page: the settings sheet /settings/modules/contacts (test/test-page-golden.js runs it)
 * Purpose: the contacts sheet: CardDAV accounts (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { CARDDAV_ACCOUNTS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 48;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/contacts', {
  ...widths(),
  'member': { role: 'member' },
  // One CardDAV account with an enabled and a disabled address book.
  'admin-filled': { role: 'admin', stubs: CARDDAV_ACCOUNTS },
  'admin-error': { role: 'admin', stubs: failing('/contacts/cardav/accounts') },
  'admin-account-add': { role: 'admin', actions: ['#cardav-add-account-btn'] },
});
