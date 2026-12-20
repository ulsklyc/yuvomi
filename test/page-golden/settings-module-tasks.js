/**
 * Golden master page: the settings sheet /settings/modules/tasks (test/test-page-golden.js runs it)
 * Purpose: the tasks sheet: own defaults, household options and reminder sync (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, renderFailed } from '../settings-golden.js';
import { CALDAV_REMINDER_LISTS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 40;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/modules/tasks', {
  ...widths(),
  'member': { role: 'member' },
  // Reads the module only (module right read): the sync-target read answers 403 and the
  // section draws a retry that cannot help (#3434); the master pins that until it is fixed.
  'member-read': { role: 'member_read', console: [/^\[Settings\] Reminder lists for tasks failed to load: ApiError: Write access to tasks is required\.$/] },
  // Reminder lists of two CalDAV accounts, one list routed to tasks, one to shopping.
  'admin-filled': { role: 'admin', stubs: CALDAV_REMINDER_LISTS },
  'admin-error': { role: 'admin', console: renderFailed('personal-tasks', 'options-tasks'), stubs: failing('/preferences') },
  'admin-targets-error': { role: 'admin', console: [/^\[Settings\] Reminder lists for tasks failed to load: ApiError: Internal server error\.$/], stubs: failing('/tasks/sync-targets') },
  'admin-reminders-error': { role: 'admin', stubs: failing('/calendar/caldav/accounts') },
});
