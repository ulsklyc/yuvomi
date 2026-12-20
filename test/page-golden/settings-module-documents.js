/**
 * Golden master page: the settings sheet /settings/modules/documents (test/test-page-golden.js runs it)
 * Purpose: the documents sheet: storage and DMS (admin only), live folders.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { DMS_ACCOUNTS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 46;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/documents', {
  ...widths(),
  'member': { role: 'member' },
  // A Paperless and a Papra account.
  'admin-filled': { role: 'admin', stubs: DMS_ACCOUNTS },
  'admin-error': { role: 'admin', stubs: failing('/documents/storage/config') },
  'admin-dms-error': { role: 'admin', stubs: failing('/documents/dms/accounts') },
  'admin-connection': { role: 'admin', actions: ['#document-storage-connection-trigger'] },
});
