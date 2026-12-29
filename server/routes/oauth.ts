/**
 * Module: AI app connections, the routes of the app itself (#4196)
 * Purpose: what the consent page /connect reads and sends, the list of
 *          connected apps, and the apps an administrator registers by hand. The
 *          protocol itself is server/oauth/ under /oauth, not here.
 *
 * SEEING AND ENDING NEVER DEPEND ON THE SWITCH: the list, ending one or all, and
 * the state for administrators stand before the gate. Behind it, switched off
 * there is nothing: the request leaves the router and ends where every unknown
 * address ends, for administrators too.
 *
 * ONLY A BROWSER SESSION, for every route: an API token or a signed-in device
 * must not give itself a second key. CSRF, guests, wall displays and scoped
 * tokens are refused before, in server/index.js.
 *
 * THE SESSION IS WHO DECIDES: the id in the body is only compared. The page
 * sends the id of the person it showed, and an account that changed in between
 * is refused instead of deciding for the other one. The CSRF token alone does
 * not do that, public/api.js fetches a fresh one and repeats.
 *
 * Dependencies: server/oauth/, server/auth.js, server/db.js
 */

// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import { requireAdmin } from '../auth.js';
import { requireBrowserSession } from '../auth/require-auth.ts';
import { isSignedIn } from '../auth/session.ts';
import { aiConnectionsEnabled, mayUseAiConnection } from '../authorize/index.ts';
import * as db from '../db.js';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';
import { isAdminRequest } from '../middleware/require-admin.js';
import { createClient, listClients, revokeClient } from '../oauth/clients.ts';
import { connectionStatus, endAllConnections, endConnection, listConnections } from '../oauth/connections.ts';
import { decideRequest, readRequest } from '../oauth/http.ts';
import { mcpResource } from '../oauth/provider.ts';
import { rightsOf } from '../oauth/requests.ts';
import type { OAuthDatabase } from '../oauth/revoke.ts';
import { intersect } from '../oauth/scopes.ts';

const router = express.Router();
const database = () => db.get() as unknown as OAuthDatabase;

const REQUEST_GONE = { error: 'This request is not open in this browser.', code: 404, reason: 'ai_request_not_found' };
const NOT_ALLOWED = { error: 'This account may not connect AI apps.', code: 403, reason: 'ai_connect_not_allowed' };
const NO_CONNECTION = { error: 'Connection not found.', code: 404, reason: 'ai_connection_not_found' };
const NO_CLIENT = { error: 'App not found.', code: 404, reason: 'ai_client_not_found' };

const browserOnly = requireBrowserSession('aiConnections');

/** GET /api/v1/oauth/connections - one's own, and which apps the others connected. */
router.get('/connections', browserOnly, validateRequest(), (req: any, res: any) => {
  const enabled = aiConnectionsEnabled(db.get());
  res.json({
    data: {
      ...listConnections(database(), { userId: req.authUserId, administrator: isAdminRequest(req) }),
      may_connect: mayUseAiConnection(db.get(), req.authUserId),
      paused: !enabled,
      mcp_url: enabled ? mcpResource() : null,
    },
  });
});

/** DELETE /api/v1/oauth/connections/:id - one's own, or any as an administrator. */
router.delete('/connections/:id', browserOnly, validateRequest(), (req: any, res: any) => {
  const ended = endConnection(database(), { id: Number(req.params.id), userId: req.authUserId, administrator: isAdminRequest(req) });
  if (!ended) return res.status(404).json(NO_CONNECTION);
  return res.json({ data: { id: Number(req.params.id) } });
});

/** DELETE /api/v1/oauth/connections - every connection of the household; registered apps stay. */
router.delete('/connections', browserOnly, requireAdmin, validateRequest(), (_req: any, res: any) => {
  res.json({ data: { ended: endAllConnections(database()) } });
});

/** GET /api/v1/oauth/status - the switch, what keeps AI apps out, and how many connections act. */
router.get('/status', browserOnly, requireAdmin, validateRequest(), (_req: any, res: any) => {
  res.json({ data: connectionStatus(database()) });
});

router.use((_req: any, _res: any, next: (skip?: string) => void) => {
  if (aiConnectionsEnabled(db.get())) next();
  else next('router');
});
router.use(browserOnly);

/** Asked before the id is looked at. Not for the decision: refusing is open to everybody. */
function mayConnect(req: any, res: any, next: () => void) {
  if (mayUseAiConnection(db.get(), req.authUserId)) next();
  else res.status(403).json(NOT_ALLOWED);
}

/** GET /api/v1/oauth/requests/:id - what an app asks for, for the person who is signed in. */
router.get('/requests/:id', refuseWhileRestoring, mayConnect, validateRequest(), async (req: any, res: any) => {
  const request = await readRequest(req, res, req.params.id);
  if (!request) return res.status(404).json(REQUEST_GONE);
  const userId: number = req.authUserId;
  const person = db.get().prepare('SELECT id, display_name AS name FROM users WHERE id = ?').get(userId);
  return res.json({
    data: {
      id: request.id,
      app: { name: request.clientName, host: request.clientHost },
      redirect_host: request.redirectHost,
      loopback: request.loopback,
      requested: request.modules,
      grantable: intersect(request.modules, rightsOf(database(), userId)),
      person,
    },
  });
});

/** POST /api/v1/oauth/requests/:id/decision - agree or refuse; the answer is a path under /oauth/. */
router.post('/requests/:id/decision', validateRequest(), async (req: any, res: any) => {
  const userId: number = req.authUserId;
  if (req.body.person_id !== userId) {
    return res.status(409).json({ error: 'Another account is signed in now.', code: 409, reason: 'ai_connect_account_changed' });
  }
  const modules = req.body.decision === 'approve' ? req.body.modules ?? {} : null;
  const result = await decideRequest(req, res, {
    id: req.params.id, userId, modules, stillSignedIn: () => isSignedIn(req.sessionID, userId),
  });
  switch (result.status) {
    case 'approved':
    case 'refused':
      return res.json({ data: { status: result.status, redirect_to: result.redirectTo } });
    case 'not_found':
      return res.status(404).json(REQUEST_GONE);
    case 'not_allowed':
      return res.status(403).json(NOT_ALLOWED);
    case 'signed_out':
      return res.status(401).json({ error: 'Not authenticated.', code: 401 });
    case 'nothing_granted':
      return res.status(409).json({ error: 'None of the chosen modules can be shared.', code: 409, reason: 'ai_connect_nothing_granted' });
    case 'app_unreachable':
      // No 502: a proxy in front may put a page of its own in place of that answer.
      return res.status(409).json({ error: 'The app cannot be reached at the moment.', code: 409, reason: 'ai_connect_app_unreachable' });
  }
});

/** GET /api/v1/oauth/clients - the apps registered by hand, revoked ones included. */
router.get('/clients', requireAdmin, validateRequest(), (_req: any, res: any) => {
  res.json({
    data: listClients(database()).map((client) => ({
      id: client.id,
      client_id: client.clientId,
      name: client.name,
      redirect_uris: client.redirectUris,
      auth_method: client.authMethod,
      created_by: client.createdBy,
      created_at: client.createdAt,
      revoked_at: client.revokedAt,
    })),
  });
});

/** POST /api/v1/oauth/clients - register an app. The secret is in this answer and nowhere else. */
router.post('/clients', requireAdmin, validateRequest(), (req: any, res: any) => {
  const { name, redirect_uris: redirectUris, auth_method: authMethod } = req.body;
  const created = createClient(database(), { name, redirectUris, authMethod, createdBy: req.authUserId });
  if (created.status === 'invalid') {
    return res.status(400).json(created.reason === 'redirect_uris'
      ? { error: 'A redirect address must be https, or http to this computer.', code: 400, reason: 'ai_client_redirect_uri_invalid' }
      : { error: 'The app needs a name.', code: 400, reason: 'ai_client_name_required' });
  }
  // NOT res.json(): middleware/idempotency.js keeps what goes through there for a day, and the
  // secret must not be stored. A repeated request registers a second app instead.
  return res.status(201).set('Cache-Control', 'no-store').type('json').send(JSON.stringify({
    data: { id: created.id, client_id: created.clientId, client_secret: created.clientSecret },
  }));
});

/** DELETE /api/v1/oauth/clients/:id - revoke an app and end every connection made with it. */
router.delete('/clients/:id', requireAdmin, validateRequest(), (req: any, res: any) => {
  if (!revokeClient(database(), Number(req.params.id))) return res.status(404).json(NO_CLIENT);
  return res.json({ data: { id: Number(req.params.id) } });
});

export default router;
