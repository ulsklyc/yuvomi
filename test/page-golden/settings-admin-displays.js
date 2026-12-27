/**
 * Golden master page: the settings sheet /settings/admin/displays (test/test-page-golden.js runs it)
 * Purpose: wall displays: the paired display of the seed, pairing and removal (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, answering } from '../settings-golden.js';
import { DISPLAYS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 29;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/displays', {
  ...widths(),
  'member': { role: 'member' },
  // Two different answers: a household without a wall tablet, and a list nobody could read (#3431).
  'admin-empty': { role: 'admin', stubs: answering('/displays', { data: [], area_modules: ['calendar', 'tasks', 'rewards', 'weather'] }) },
  'admin-error': { role: 'admin', stubs: failing('/displays') },
  'admin-revoke': { role: 'admin', actions: ['[data-display-revoke]'] },
  'admin-delete': { role: 'admin', actions: ['[data-display-delete]'] },
}, DISPLAYS);
