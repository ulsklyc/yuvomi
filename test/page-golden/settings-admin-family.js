/**
 * Golden master page: the settings sheet /settings/admin/family (test/test-page-golden.js runs it)
 * Purpose: family and roles: members, invites, two-factor for the household (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { INVITES } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 27;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/family', {
  ...widths(),
  // Only admins see the sheet: a member is sent to the account sheet.
  'member': { role: 'member' },
  // One open invitation.
  'admin-filled': { role: 'admin', stubs: INVITES },
  'admin-error': { role: 'admin', stubs: failing('/auth/users') },
  'admin-invites-error': { role: 'admin', stubs: failing('/auth/invites') },
  // The sheet's own dialogs.
  'admin-new-member': { role: 'admin', actions: ['#add-member-btn'] },
  'admin-new-invite': { role: 'admin', actions: ['#add-invite-btn'] },
  'admin-edit-member': { role: 'admin', actions: ['[data-edit-user]'] },
  'admin-remove-member': { role: 'admin', actions: ['[data-delete-user]'] },
});
