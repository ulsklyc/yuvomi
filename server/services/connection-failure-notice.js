/**
 * Module: Connection Failure Notice (#3663)
 * Purpose: tell the household's admins once a CalDAV account or an ICS subscription has
 *          failed CONSECUTIVE_FAILURE_THRESHOLD scheduled sync attempts in a row - not a
 *          one-off hiccup (a dropped connection, a server's brief maintenance window).
 *          The streak itself is counted where each connection's sync outcome is already
 *          recorded (server/services/caldav-outcome.js, server/services/ics-subscription.js);
 *          this module only scans for a streak that has crossed the line and tells nobody
 *          yet, the same notify-once / re-arm-on-recovery shape as calendar-reauth-notice.js.
 *          Unlike that notice there is no "which sign-in" to distinguish: resetting the
 *          streak on a clean run already re-arms the next one, so the "told" state is a
 *          plain flag, not a hash of anything.
 * Dependencies: server/services/admin-notices.js, caldav_accounts, ics_subscriptions
 */

import { notifyAdmins } from './admin-notices.js';
import { runExternalJob } from '../utils/restore-state.js';
import { createLogger } from '../logger.js';

const log = createLogger('ConnectionFailureNotice');

/**
 * No existing convention in this codebase ties a notice to a count of failures to match:
 * the closest, the nightly backup (notifyAdminsOfBackupFailure), tells admins on its very
 * first failure because it only runs once a night. A scheduled calendar sync runs every
 * SYNC_INTERVAL_MINUTES (15 by default) - far too often for that, a single dropped
 * connection would page the admins every tick. Three consecutive failed scheduled attempts
 * stays quiet through one blip or a short server outage, but still catches a feed that is
 * down for good within the day at the default interval.
 */
export const CONSECUTIVE_FAILURE_THRESHOLD = 3;

/** Notices on their way, so two overlapping checks send one. */
const sending = new Set();

/**
 * The connections whose streak has crossed the line.
 * @param {import('../authorize/index.ts').Database} db
 */
function failingConnections(db) {
  const caldav = /** @type {{ id: number, name: string, sync_failure_notified: number }[]} */ (db.prepare(`
    SELECT id, name, sync_failure_notified FROM caldav_accounts WHERE sync_consecutive_failures >= ?
  `).all(CONSECUTIVE_FAILURE_THRESHOLD));
  const ics = /** @type {{ id: number, name: string, failure_notified: number }[]} */ (db.prepare(`
    SELECT id, name, failure_notified FROM ics_subscriptions WHERE consecutive_failures >= ?
  `).all(CONSECUTIVE_FAILURE_THRESHOLD));
  return [
    ...caldav.map((a) => ({
      tag: `calendar-connection-failing-caldav-${a.id}`,
      name: a.name,
      notified: a.sync_failure_notified === 1,
      mark: () => db.prepare('UPDATE caldav_accounts SET sync_failure_notified = 1 WHERE id = ?').run(a.id),
    })),
    ...ics.map((s) => ({
      tag: `calendar-connection-failing-ics-${s.id}`,
      name: s.name,
      notified: s.failure_notified === 1,
      mark: () => db.prepare('UPDATE ics_subscriptions SET failure_notified = 1 WHERE id = ?').run(s.id),
    })),
  ];
}

/**
 * @param {import('../authorize/index.ts').Database} db
 * @param {ReturnType<typeof failingConnections>[number]} connection
 */
async function announce(db, { tag, name, notified, mark }) {
  if (notified || sending.has(tag)) return;

  sending.add(tag);
  try {
    const reached = await notifyAdmins(db, {
      titleKey: 'settings.calendarConnectionFailingPushTitle',
      bodyKey: 'settings.calendarConnectionFailingPushBody',
      params: () => ({ name }),
      pathKeys: ['settings.title', 'settings.domainModules', 'settings.pageSyncCalendar'],
      url: '/settings/modules/calendar-sync?section=sync-calendar',
      tag,
    });
    // Nobody reached is nobody told: the next check tries again.
    if (reached) mark();
  } finally {
    sending.delete(tag);
  }
}

/** @param {import('../authorize/index.ts').Database} db */
async function announceAllFailing(db) {
  try {
    // All started at once: what was just read is acted on before anything else can change it.
    await Promise.all(failingConnections(db).map((connection) => announce(db, connection)));
  } catch (err) {
    log.error('Could not notify the administrators about a failing calendar connection:', err);
  }
}

/**
 * Sends what has not been said yet. Never throws: a sync must not fail over its own notice.
 * A job of its own (#1532), like announceReauthNeeded: it writes after waiting on the push
 * service, so a restore waits for it.
 * @param {import('../authorize/index.ts').Database} db
 */
export function announceConnectionFailuresNeeded(db) {
  return runExternalJob(() => announceAllFailing(db));
}
