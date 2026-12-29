/**
 * Module: Apple credentials
 * Purpose: The one answer to "is there an iCloud connection, and with what".
 *          The sync run (apple-calendar.js) and the queue of outbound changes
 *          (calendar-outbound/queue.js) ask it here. They asked separately, and
 *          the address had a default in neither place, so a setup with only name
 *          and password in .env stayed unconfigured (#3743).
 * Dependencies: none - the queue runs in the route handler and imports no provider.
 */

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

const DEFAULT_APPLE_CALDAV_URL = 'https://caldav.icloud.com';

/** @param {Connection} conn @param {string} key @returns {string | null} */
function stored(conn, key) {
  const row = /** @type {{ value: string } | undefined} */ (conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(key));
  return row?.value ?? null;
}

/**
 * Stored values win over the environment; the address falls back to iCloud.
 * Name and password have no default: without them there is no connection, and
 * nothing may wait for one.
 * @param {Connection} conn
 * @returns {{ url: string, username: string, password: string } | null}
 */
export function appleCredentials(conn) {
  const url      = stored(conn, 'apple_caldav_url')   || process.env.APPLE_CALDAV_URL || DEFAULT_APPLE_CALDAV_URL;
  const username = stored(conn, 'apple_username')     || process.env.APPLE_USERNAME;
  const password = stored(conn, 'apple_app_password') || process.env.APPLE_APP_SPECIFIC_PASSWORD;
  if (!username || !password) return null;
  return { url, username, password };
}
