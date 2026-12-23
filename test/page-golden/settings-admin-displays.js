/**
 * Golden master page: the settings sheet /settings/admin/displays (test/test-page-golden.js runs it)
 * Purpose: wall displays: the paired display of the seed, pairing and removal (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { DISPLAYS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 29;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/displays', {
  ...widths(),
  'member': { role: 'member' },
  // A failed read draws the empty list (admin-displays.ts render): the empty state and
  // the failure are one master (measured: an `admin-empty` state with `{ data: [] }` was
  // byte for byte this one), so only the failure stands here (#3431).
  'admin-error': { role: 'admin', stubs: failing('/displays') },
  'admin-revoke': { role: 'admin', actions: ['[data-display-revoke]'] },
  'admin-delete': { role: 'admin', actions: ['[data-display-delete]'] },
}, DISPLAYS);
