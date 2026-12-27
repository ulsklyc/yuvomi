/**
 * Golden master page: the settings sheet /settings/personal/notifications (test/test-page-golden.js runs it)
 * Purpose: notifications: push on this device and the household channels (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing } from '../settings-golden.js';
import { DAILY_SUMMARY, NOTIFICATION_CHANNELS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 25;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/notifications', {
  ...widths(),
  // A member sees the push options and a hint instead of the channels.
  'member': { role: 'member' },
  // The own daily summary, switched on without a device (#3798).
  'daily-summary': { role: 'member', stubs: DAILY_SUMMARY },
  // Two household channels, one tested, one never tested.
  'admin-filled': { role: 'admin', stubs: NOTIFICATION_CHANNELS },
  'admin-error': { role: 'admin', stubs: failing('/notifications/channels') },
  // A new channel opens its form inline.
  'admin-channel-add': { role: 'admin', actions: ['#notification-channel-add'] },
});
