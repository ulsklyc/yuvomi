import { createLogger } from '../logger.js';
import { resolveHouseholdLocale, translate } from '../utils/i18n.js';
import { runExternalJob } from '../utils/restore-state.js';
import { pushService } from './push.js';

const log = createLogger('SignInChanges');
const HISTORY_LIMIT = 50;
/** @type {Array<[RegExp, string]>} */
const platforms = [
  [/iPhone/i, 'iPhone'],
  [/iPad/i, 'iPad'],
  [/Android/i, 'Android'],
  [/CrOS/i, 'ChromeOS'],
  [/Windows/i, 'Windows'],
  // iPadOS Safari sends the same "Macintosh" user agent as a Mac (#3311). Only an
  // engine that iPadOS does not run proves the Mac.
  [/Macintosh.*(?:Chrome|Firefox)\//i, 'macOS'],
  [/Macintosh/i, 'Apple'],
  [/Linux/i, 'Linux'],
];

/** @typedef {import('../authorize/index.ts').Database} Database */
/**
 * Every way a sign-in method of an account changes (#3002 takeover: complete,
 * a notice with gaps gives false comfort). `passkeys_removed` is all passkeys
 * at once (admin emergency sign-out, a new password, SSO-only);
 * `password_set` is a first password for an SSO-only account (an admin sets
 * it: a new way in, not a changed one), `password_removed` is the switch to
 * SSO-only.
 * @typedef {'passkey_added'|'passkey_removed'|'passkeys_removed'|'password_changed'|'password_set'|'password_removed'
 *   |'two_factor_enabled'|'two_factor_disabled'|'recovery_codes_regenerated'|'oidc_linked'|'oidc_unlinked'} ChangeKind
 */
/**
 * Who made the change: the account holder or an administrator. An admin's
 * change shows as "by an administrator" and stores no device: in a household
 * with several admins, "iPhone" could tell the member which admin it was, and
 * the API sends nothing the page would have to hide.
 * @typedef {'self'|'admin'} ChangeActor
 */
/** @typedef {{kind: ChangeKind, actor: ChangeActor, device: string|null, changed_at: string}} SignInChange */

/**
 * The actor of a change made through a request for `userId`.
 * @param {number} userId the account that changes
 * @param {number|undefined} authUserId who is signed in
 * @returns {ChangeActor}
 */
export function actorFor(userId, authUserId) {
  return userId === authUserId ? 'self' : 'admin';
}

/**
 * Store only a broad device label inferred from the request. Call inside the
 * transaction that changes the credential, so failures leave no history entry.
 * @param {Database} database
 * @param {number} userId
 * @param {ChangeKind} kind
 * @param {string|undefined} userAgent
 * @param {ChangeActor} [actor]
 */
export function recordSignInChange(database, userId, kind, userAgent, actor = 'self') {
  const device = actor === 'self' ? platforms.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1] ?? null : null;
  database.prepare('INSERT INTO sign_in_changes (user_id, kind, actor, device) VALUES (?, ?, ?, ?)').run(userId, kind, actor, device);
  database.prepare(`
    DELETE FROM sign_in_changes WHERE user_id = ? AND id IN (
      SELECT id FROM sign_in_changes WHERE user_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?
    )
  `).run(userId, userId, HISTORY_LIMIT);
}

/**
 * @param {Database} database
 * @param {number} userId
 * @returns {SignInChange[]}
 */
export function listSignInChanges(database, userId) {
  return /** @type {SignInChange[]} */ (database.prepare(`
    SELECT kind, actor, device, changed_at FROM sign_in_changes WHERE user_id = ? ORDER BY id DESC LIMIT ?
  `).all(userId, HISTORY_LIMIT));
}

/**
 * Send only to subscriptions owned by the affected account. The push is
 * best-effort after commit. The account history is available without push.
 * @param {Database} database
 * @param {number} userId
 * @param {ChangeKind} kind
 * @param {string|undefined} originFingerprint
 */
export function sendSignInChangePush(database, userId, kind, originFingerprint) {
  void runExternalJob(async () => {
    const locale = resolveHouseholdLocale(database);
    const excludeFingerprint = /^[a-f0-9]{64}$/.test(originFingerprint ?? '') ? originFingerprint : undefined;
    await pushService.sendPushToUser(database, userId, {
      title: translate(locale, 'signInChanges.title'),
      body: translate(locale, `signInChanges.${kind}`),
      url: '/settings/personal/account',
      tag: `sign-in-change-${kind}`,
    }, { excludeFingerprint });
  }).catch(() => log.warn('Could not send sign-in change push'));
}
