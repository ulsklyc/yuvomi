/**
 * Module: the gates of a request asked again at the write (#2947)
 * Purpose: requireAuth reads role and module rights once, when the request
 *          arrives; the module gate in server/index.js and requireAdmin answer
 *          on that snapshot. A route that awaits (an upload, a feed, a CalDAV
 *          query, a password hash) and writes afterwards asks here, in the same
 *          synchronous step as the write, whether the same gates still let the
 *          account through. Only narrowing: the verdict at entry stood, this
 *          adds the verdict from the account as it is now (`requestAsOfNow`).
 *
 * The answer on refusal is the one the gate gives at entry:
 *   - account no longer active: the 401 of requireAuth (sendNotAuthenticated);
 *     The same for a connected AI app (#4197) whose connection has ended, whose
 *     person lost the permission, or with the switch off;
 *   - scope gate, only for a connected AI app: its scopes can be narrowed while it
 *     is connected, those of an API token cannot;
 *   - module gate: `module_access_denied` / `module_read_only`
 *     (sendModuleGateRefusal, also used by server/index.js);
 *   - admin gate: refuseAdmin() from ./require-admin.js.
 *
 * The connection is handed in: like require-admin.js, this module loads no
 * database.
 */

import { sessionModuleAccessRequirement, tokenAccessRequirement, tokenAllows } from '../scopes.js';
import {
  MODULE_ACCESS_DENIED,
  MODULE_ACCESS_READ_ONLY,
  moduleAccessVerdict,
  requestAsOfNow,
} from '../authorize/index.ts';
import { isAdminRequest, mayAppoint, refuseAdmin, refuseAppoint, sendNotAuthenticated } from './require-admin.js';

/**
 * The module gate's refusal for a verdict, or null when it lets through.
 * @param {any} res
 * @param {unknown} verdict a result of moduleAccessVerdict()
 * @returns {boolean} true when the refusal was sent
 */
export function sendModuleGateRefusal(res, verdict) {
  if (verdict === MODULE_ACCESS_DENIED) {
    res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
    return true;
  }
  if (verdict === MODULE_ACCESS_READ_ONLY) {
    res.status(403).json({ error: 'You have read-only access to this module.', code: 403, reason: 'module_read_only' });
    return true;
  }
  return false;
}

/**
 * A refusal decided after an await: the route catches it, removes what it
 * staged and sends `respond(res)`.
 */
export class RefusedNowError extends Error {
  /** @param {(res: any) => unknown} respond */
  constructor(respond) {
    super('A gate of the request refuses at the write.');
    this.name = 'RefusedNowError';
    this.respond = respond;
  }
}

/**
 * Do the gates of this request still let it through? `null` if yes, else the
 * answer the refusing gate gives at entry.
 *
 * `admin`: the route sits behind requireAdmin. The module gate is asked for
 * the path and method of the request, as server/index.js asks it; a wall
 * display keeps its own two exceptions there and is not asked here (it never
 * reaches a route that awaits and writes).
 * @param {any} database
 * @param {any} req
 * @param {{ admin?: boolean }} [options]
 * @returns {((res: any) => unknown) | null}
 */
export function gateRefusalNow(database, req, { admin = false } = {}) {
  if (admin && !isAdminRequest(req)) return (res) => refuseAdmin(req, res);
  const now = requestAsOfNow(database, req);
  // Das Konto ist nicht mehr aktiv (deaktiviert oder geloescht): die 401, die
  // requireAuth am Eingang jetzt gaebe - die App meldet ab, kein 403.
  if (!now) return (res) => sendNotAuthenticated(res);
  if (admin && !isAdminRequest(now)) return (res) => refuseAdmin(req, res);
  if (req.authMethod === 'display') return null;
  const path = `${req.baseUrl || ''}${req.path || ''}`.replace(/^\/api\/v1(?=\/|$)/, '');
  if (req.authConnection) {
    const needed = tokenAccessRequirement(path, req.method);
    if (!tokenAllows(now.authScopes, needed.moduleKey, needed.access)) {
      return (res) => res.status(403).json({ error: 'Token scope does not permit this operation.', code: 403 });
    }
  }
  const { moduleKey, access } = sessionModuleAccessRequirement(path, req.method);
  const atEntry = moduleAccessVerdict(req.sessionModuleAccess, moduleKey, access);
  const verdict = atEntry === MODULE_ACCESS_DENIED || atEntry === MODULE_ACCESS_READ_ONLY
    ? atEntry
    : moduleAccessVerdict(now.sessionModuleAccess, moduleKey, access);
  if (verdict === MODULE_ACCESS_DENIED || verdict === MODULE_ACCESS_READ_ONLY) {
    return (res) => sendModuleGateRefusal(res, verdict);
  }
  return null;
}

/**
 * Throws RefusedNowError when a gate refuses now (see gateRefusalNow).
 * @param {any} database
 * @param {any} req
 * @param {{ admin?: boolean }} [options]
 */
export function assertGatesNow(database, req, options) {
  const respond = gateRefusalNow(database, req, options);
  if (respond) throw new RefusedNowError(respond);
}

/**
 * Does this write to an account need a browser sign-in (`appoint` in
 * server/authorize/modules.ts), and does the request lack it? `null` if it may
 * go on, else the answer.
 *
 * Asked in the transaction of the write, with the role the account has THERE:
 * the account can become an administrator while a password is hashed. The caller
 * says what really changes - a field sent back unchanged is no change:
 *   - `becomesAdmin`: the write leaves the account with the admin role;
 *   - `signInChanges`: password, SSO only, SSO binding or an email address (reset
 *     links and the SSO match go by it) differ from what is stored.
 * An administrator whose role the same request takes away still counts as one.
 * @param {any} database
 * @param {any} req
 * @param {{ userId?: number | null, becomesAdmin?: boolean, signInChanges?: boolean }} change
 *   `userId` is null for an account that does not exist yet
 * @returns {((res: any) => unknown) | null}
 */
export function appointRefusalNow(database, req, { userId = null, becomesAdmin = false, signInChanges = false }) {
  const isAdmin = userId != null
    && database.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role === 'admin';
  const appoints = isAdmin ? signInChanges : becomesAdmin;
  if (!appoints || mayAppoint(req)) return null;
  return (res) => refuseAppoint(req, res);
}
