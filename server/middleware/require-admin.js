/**
 * Module: requireAdmin middleware
 * Purpose: the admin gate for routes that write configuration, and the request
 *          adapter for the admin question.
 *
 * The rule itself lives in server/authorize/ (phase 2, C1): authorize(actor,
 * 'manage', { household: true }) answers "may this actor manage the household",
 * and managesHousehold() in server/authorize/manage.ts is the one place that
 * compares a role with 'admin'. This file only turns a request into that
 * question - the name isAdminRequest() stays because about ninety call sites
 * ask it.
 *
 * Kept here on purpose and not in server/auth.js: this module has no side
 * effects. auth.js checks SESSION_SECRET on load and throws without it, so any
 * router that pulled only the admin gate from there would force a complete
 * environment on its tests although it needs none of it. server/authorize/
 * does not load server/db.js or server/auth.js either, not even transitively
 * (test:authorize-actor holds that in a child process). auth.js re-exports
 * requireAdmin unchanged - existing imports stay valid.
 */

import { actorFromRequest, authorize, requestActsAsMember } from '../authorize/index.ts';

/**
 * The admin verdict of a request. Call it only after requireAuth: the actor is
 * built once per request from the fields requireAuth set and remembered (see
 * actorFromRequest in server/authorize/actor.ts). requireAuth fixes the role of
 * a signed-in device and of a wall display to `member`.
 * @param {object} req
 */
function manageVerdict(req) {
  return authorize(actorFromRequest(req), 'manage', { household: true });
}

/**
 * Whether the request comes with the admin role - for session and API token
 * alike (requireAuth puts the role that counts into `req.authRole`).
 * @param {object} req
 * @returns {boolean}
 */
export function isAdminRequest(req) {
  return manageVerdict(req).allowed;
}

/**
 * THE refusal of an admin gate (phase 2, C2) - every route that answers "only
 * for administrators" sends it through here, so there is one text and one
 * reason: `403 { error: 'Admin access required.', code: 403, reason:
 * 'admin_required' }`. A signed-in device gets its own reason instead: the
 * person may be an admin, only not from this device (see requireAuth in
 * server/auth.js). Call it only where the admin question said no.
 * @param {object} req
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 */
export function refuseAdmin(req, res) {
  if (manageVerdict(req).reason === 'device_credential') {
    return res.status(403).json({ error: 'This is not available on a signed-in device.', code: 403, reason: 'device_credential' });
  }
  return res.status(403).json({ error: 'Admin access required.', code: 403, reason: 'admin_required' });
}

/**
 * THE 401 of requireAuth (server/auth.js): no valid sign-in, or an account
 * that is no longer active. Also the answer when the account was deactivated
 * while a request waited for an await and is asked again at the write (#2947,
 * server/middleware/gate-now.js) - the app signs out on it.
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 */
export function sendNotAuthenticated(res) {
  return res.status(401).json({ error: 'Not authenticated.', code: 401 });
}

/**
 * The credential is limited to modules: a scoped token or a paired display.
 * Asked where a route hands out an access of its own.
 * @param {{ authScopes?: readonly string[] | null }} req
 */
export function isScopedCredential(req) {
  return req.authScopes != null;
}

/**
 * The refusal of the scope gate in server/index.js, for the questions a path cannot answer.
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 */
export function sendScopeRefused(res) {
  return res.status(403).json({ error: 'Token scope does not permit this operation.', code: 403 });
}

/**
 * For routes that hand out or create an access of their own (feed addresses,
 * guest accounts): it would outlive the token and reach further than its
 * scopes. A sign-in and a token without scopes pass.
 * @param {{ authScopes?: readonly string[] | null }} req
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 * @param {() => void} next
 */
export function refuseScopedCredential(req, res, next) {
  if (isScopedCredential(req)) return sendScopeRefused(res);
  return next();
}

/**
 * Whether the request may change the settings of the household: the admin role
 * and a credential without scopes ('administer' in server/authorize/modules.ts).
 * @param {object} req
 */
function administerVerdict(req) {
  return authorize(actorFromRequest(req), 'administer', { household: true });
}

/**
 * @param {object} req
 * @returns {boolean}
 */
export function mayAdminister(req) {
  return administerVerdict(req).allowed;
}

/**
 * Lets only admins through; everyone else gets the one refusal (refuseAdmin).
 *
 * A SCOPED TOKEN NEVER PASSES, ALSO NOT AN ADMIN'S. Its scopes name modules and
 * are checked against the first path segment, so `health:write` reached
 * `/health/caregivers` as well - administration nobody ticked when the token was
 * issued. The data rules (isAdminRequest) are untouched: within its modules
 * the token acts with the role of its subject.
 */
export function requireAdmin(req, res, next) {
  const verdict = administerVerdict(req);
  if (verdict.allowed) return next();
  return verdict.reason === 'scope' ? sendScopeRefused(res) : refuseAdmin(req, res);
}

/**
 * May the request appoint an administrator, or reach what leads to one: the
 * admin role and a browser sign-in ('appoint' in server/authorize/modules.ts)?
 * @param {object} req
 */
function appointVerdict(req) {
  return authorize(actorFromRequest(req), 'appoint', { household: true });
}

/**
 * @param {object} req
 * @returns {boolean}
 */
export function mayAppoint(req) {
  return appointVerdict(req).allowed;
}

/**
 * The refusal where `appoint` said no: an administrator without a browser
 * sign-in hears that, everyone else what requireAdmin answers.
 * @param {object} req
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res
 */
export function refuseAppoint(req, res) {
  const { reason } = appointVerdict(req);
  if (reason === 'browser_session_required') {
    return res.status(403).json({ error: 'Only a signed-in browser session can do this.', code: 403, reason: 'browser_session_required' });
  }
  return reason === 'scope' ? sendScopeRefused(res) : refuseAdmin(req, res);
}

/**
 * For a route that is one such act as a whole (restore, database key). Behind
 * requireAdmin. Where it depends on the input - an account, the mail server -
 * the handler asks at the write (appointRefusalNow in ./gate-now.js).
 * @param {object} req
 * @param {any} res
 * @param {() => void} next
 */
export function requireAppoint(req, res, next) {
  return mayAppoint(req) ? next() : refuseAppoint(req, res);
}

/**
 * For a route that changes how the CALLING account signs in (own password, own
 * SSO link): an administrator needs a browser sign-in, and a request that acts as
 * a member (#4174, requestActsAsMember()) never passes, whatever role its account
 * has - it counts as a member here, so the admin question alone would let an
 * administrator's through. Everyone else passes. The account and its role come
 * from the credential, not from the body, so this stands before
 * validateRequest() - and before the current password is checked.
 * @param {object} req
 * @param {any} res
 * @param {() => void} next
 */
export function requireAppointForAdmin(req, res, next) {
  if (requestActsAsMember(req)) return refuseAppoint(req, res);
  return !isAdminRequest(req) || mayAppoint(req) ? next() : refuseAppoint(req, res);
}
