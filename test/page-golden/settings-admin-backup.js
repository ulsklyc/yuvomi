/**
 * Golden master page: the settings sheet /settings/admin/backup (test/test-page-golden.js runs it)
 * Purpose: backup and restore (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 31;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/backup', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', console: [/^\[Settings\] Failed to load backup scheduler status: ApiError: Internal server error\.$/], stubs: failing('/backup/status') },
  'admin-cli': { role: 'admin', actions: ['#backup-cli-trigger'] },
});
