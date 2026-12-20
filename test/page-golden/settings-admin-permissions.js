/**
 * Golden master page: the settings sheet /settings/admin/permissions (test/test-page-golden.js runs it)
 * Purpose: permissions per role and per member (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 28;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/permissions', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/permissions/catalog') },
  // Per member instead of per role.
  'admin-per-member': { role: 'admin', actions: ['[data-mode="user"]'] },
  // A module unfolds its finer rights.
  'admin-expand': { role: 'admin', actions: ['[data-perm-expand]'] },
});
