/**
 * Module: Calendar Reauth Notice (#3663)
 * Purpose: tell the household's admins once that Google or Outlook refuses the stored sign-in.
 *          It looks at the stored state instead of hooking the change, so a connection that was
 *          already broken (update, restart, nobody reachable) is picked up by the next check.
 * Dependencies: server/services/admin-notices.js, sync_config, outlook_accounts
 */

import { createHash } from 'node:crypto';
import { notifyAdmins } from './admin-notices.js';
import { runExternalJob } from '../utils/restore-state.js';
import { createLogger } from '../logger.js';

const log = createLogger('CalendarReauth');

/** Notices on their way, so two overlapping checks send one. */
const sending = new Set();

/**
 * The connections and whether each needs a reconnect. `key` is where "told" is remembered.
 * @param {import('../authorize/index.ts').Database} db
 */
function connections(db) {
  const value = (/** @type {string} */ key) => /** @type {{ value: string } | undefined} */ (
    db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key))?.value;
  const googleToken = value('google_refresh_token');
  const outlook = /** @type {{ id: number, refresh_token: string, needs_reauth: number }[]} */ (
    db.prepare('SELECT id, refresh_token, needs_reauth FROM outlook_accounts').all());
  return [
    {
      key: 'google_reauth_notified',
      provider: 'google',
      broken: Boolean(googleToken) && value('google_needs_reauth') === '1',
      token: googleToken,
    },
    ...outlook.map((account) => ({
      key: `outlook_reauth_notified:${account.id}`,
      provider: 'outlook',
      broken: account.needs_reauth === 1,
      token: account.refresh_token,
    })),
  ];
}

/** Names a sign-in without keeping its token. @param {string | undefined} token */
const signInOf = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);

/**
 * @param {import('../authorize/index.ts').Database} db
 * @param {ReturnType<typeof connections>[number]} connection
 */
async function announce(db, { key, provider, broken, token }) {
  if (!broken) {
    db.prepare('DELETE FROM sync_config WHERE key = ?').run(key);
    return;
  }
  // Which sign-in was told about: a reconnect stores a new token and so arms the notice again,
  // also when it breaks again before any check saw it healthy.
  const signIn = signInOf(token);
  const told = db.prepare('SELECT 1 FROM sync_config WHERE key = ? AND value = ?').get(key, signIn);
  if (told || sending.has(`${key}:${signIn}`)) return;

  sending.add(`${key}:${signIn}`);
  try {
    const reached = await notifyAdmins(db, {
      titleKey: 'settings.calendarReauthPushTitle',
      bodyKey: 'settings.calendarReauthPushBody',
      params: (t) => ({ provider: t(`settings.${provider}Calendar`) }),
      pathKeys: ['settings.title', 'settings.domainModules', 'settings.pageSyncCalendar'],
      url: '/settings/modules/calendar-sync?section=sync-calendar',
      tag: `calendar-reauth-${provider}`,
    });
    // Nobody reached is nobody told: the next check tries again.
    if (!reached) return;
    // Reconnected, removed or accepted again while the push was on its way: this refusal is history,
    // and its mark would hide the next one (#4115).
    const now = connections(db).find((connection) => connection.key === key);
    if (!now?.broken || signInOf(now.token) !== signIn) return;
    db.prepare(`
      INSERT INTO sync_config (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, signIn);
  } finally {
    sending.delete(`${key}:${signIn}`);
  }
}

/** @param {import('../authorize/index.ts').Database} db */
async function announceAll(db) {
  try {
    // All started at once: what was just read is acted on before anything else can change it.
    await Promise.all(connections(db).map((connection) => announce(db, connection)));
  } catch (err) {
    log.error('Could not notify the administrators about a calendar sign-in:', err);
  }
}

/**
 * Sends what has not been said yet. Never throws: a sync must not fail over its own notice.
 * A job of its own (#1532): it writes after waiting on the push service, so a restore waits for it.
 * @param {import('../authorize/index.ts').Database} db
 */
export function announceReauthNeeded(db) {
  return runExternalJob(() => announceAll(db));
}
