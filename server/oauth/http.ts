/**
 * Module: the addresses of the OAuth server (#4175)
 * Purpose: the one way in. Exactly the addresses below reach the library, in
 *          exactly this spelling; it knows more (a logout form, a second
 *          discovery document) and matches them in any letter case.
 *
 * ORDER, per request: the switch (`aiConnectionsEnabled()`; off takes the way of
 * an unknown address, loads nothing and shows in no header), then the rate
 * limit, then the restore gate, then the library. The gate is the one for GETs that write: opening
 * /oauth/authorize writes a row, and so does the first request of all (the key).
 *
 * ADDRESSES COME FROM BASE_URL, NEVER FROM THE REQUEST: the library builds its
 * metadata from Host and X-Forwarded-*, so it gets a request that names ours.
 * That is a second object with the first as its prototype; the request itself
 * stays as it is for everything behind.
 *
 * Dependencies: provider.ts, requests.ts, middleware/restore-gate.js, server/db.js
 */

import rateLimit from 'express-rate-limit';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as db from '../db.js';
import { aiConnectionsEnabled } from '../authorize/index.ts';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';
import { errorPage, wantsPage } from './own-page.ts';
import { DISCOVERY, ROUTES, createProviderCache, mcpResource, publicOrigin } from './provider.ts';
import { createRequestService } from './requests.ts';
import type { OAuthDatabase } from './revoke.ts';
import { MODULE_SCOPES, normalizeScope } from './scopes.ts';

type Request = IncomingMessage & { originalUrl: string; body?: unknown };
type Response = ServerResponse & { status(code: number): Response; json(body: unknown): unknown };
type Next = (error?: unknown) => void;

const RESOURCE_METADATA = '/.well-known/oauth-protected-resource';
const RESUME = /^\/oauth\/authorize\/[A-Za-z0-9_-]{16,64}$/;
/** Longer than any app needs; what is asked for is stored until it is answered. */
const MAX_QUERY = 4096;

/** The methods of an address, or nothing. Case, slashes and escapes count. */
function methodsOf(path: string): readonly string[] | null {
  if (path === ROUTES.authorization || RESUME.test(path)) return ['GET'];
  if (path === ROUTES.token || path === ROUTES.revocation) return ['POST', 'OPTIONS'];
  if (path === ROUTES.jwks || path === DISCOVERY) return ['GET', 'OPTIONS'];
  if (path === RESOURCE_METADATA || path === `${RESOURCE_METADATA}/mcp`) return ['GET', 'OPTIONS'];
  return null;
}

/** Parameters that only mean something for an ID token, which is not issued. */
const OPENID_ONLY = ['nonce', 'max_age', 'claims', 'claims_locales', 'id_token_hint', 'acr_values', 'display', 'ui_locales', 'login_hint'];

/** The query of /oauth/authorize as the library gets it, or nothing if it is refused. */
function authorizationQuery(raw: string): string | null {
  if (raw.length > MAX_QUERY) return null;
  const query = new URLSearchParams(raw);
  const mode = query.getAll('response_mode');
  if (mode.some((value) => value !== 'query')) return null;
  for (const name of OPENID_ONLY) query.delete(name);
  // Repeated parameters stay repeated: the library refuses them.
  if (query.getAll('scope').length < 2) query.set('scope', normalizeScope(query.get('scope')));
  // A person is always asked, whatever the app prefers. `none` stays and is refused.
  if (query.getAll('prompt').length < 2 && query.get('prompt') !== 'none') query.set('prompt', 'consent');
  return query.toString();
}

/** The request as if it had been sent to BASE_URL. */
function asPublicRequest(req: Request, url: string): Request {
  const { host: _host, forwarded: _forwarded, 'x-forwarded-host': _forwardedHost, ...headers } = req.headers;
  const origin = new URL(publicOrigin());
  return Object.create(req, {
    url: { value: url, writable: true, enumerable: true, configurable: true },
    originalUrl: { value: url, enumerable: true },
    baseUrl: { value: '', enumerable: true }, // the mount point of Express would be put in front of every address
    headers: {
      value: { ...headers, host: origin.host, 'x-forwarded-proto': 'https' },
      enumerable: true,
    },
  }) as Request;
}

const notFound = (res: Response) => res.status(404).json({ error: 'Not found.', code: 404 });

function resourceMetadata(req: Request, res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET');
    res.setHeader('Access-Control-Allow-Headers', 'MCP-Protocol-Version');
    res.statusCode = 204;
    res.end();
    return;
  }
  res.json({
    resource: mcpResource(),
    authorization_servers: [publicOrigin()],
    scopes_supported: MODULE_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'Yuvomi',
  });
}

export function createOAuthServer({ connection }: { connection: () => OAuthDatabase }) {
  const currentProvider = createProviderCache({ connection });

  async function passToLibrary(req: Request, res: Response): Promise<void> {
    const [path, query = ''] = req.originalUrl.split(/\?(.*)/s, 2);
    if (path.startsWith(RESOURCE_METADATA)) {
      resourceMetadata(req, res);
      return;
    }
    let url = path;
    if (path === ROUTES.authorization) {
      const rewritten = authorizationQuery(query);
      if (rewritten === null) {
        if (wantsPage(req)) {
          res.writeHead(303, { Location: errorPage('error-bad-request') });
          res.end();
          return;
        }
        res.status(400).json({ error: 'invalid_request', error_description: 'The request is too long or names a response_mode other than query.' });
        return;
      }
      url = `${path}?${rewritten}`;
    }
    const provider = await currentProvider();
    await provider.callback()(asPublicRequest(req, url), res);
  }

  const limiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment.', code: 429 },
  });

  /** Mounted under `/oauth` and `/.well-known`; the latter has a 404 rule of its own behind. */
  function oauthHandler(req: Request, res: Response, next: Next) {
    const path = req.originalUrl.split('?')[0];
    const methods = methodsOf(path);
    if (!methods || !aiConnectionsEnabled(connection())) {
      if (path.toLowerCase().startsWith('/.well-known')) next();
      else notFound(res);
      return;
    }
    limiter(req as never, res as never, (limited?: unknown) => {
      if (limited) return next(limited);
      res.setHeader('Cache-Control', 'no-store');
      if (!methods.includes(String(req.method))) {
        res.setHeader('Allow', methods.join(', '));
        return res.status(405).json({ error: 'Method not allowed.', code: 405 });
      }
      return refuseWhileRestoring(req as never, res as never, async () => {
        try {
          await passToLibrary(req, res);
        } catch (error) {
          // The central handler logs what it gets: the name alone, no message of the library.
          next(new Error(`OAuth request failed: ${(error as Error | null)?.name ?? 'Error'}`));
        }
      });
    });
  }

  const requests = createRequestService({ database: connection, provider: currentProvider });
  /** The cookies of our own page are read as the library sets them. */
  const browser = (req: Request, res: Response) => ({ req: asPublicRequest(req, req.originalUrl), res });
  return {
    oauthHandler,
    currentProvider,
    readRequest: (req: Request, res: Response, id: string) => requests.readRequest(browser(req, res), id),
    decideRequest: (req: Request, res: Response, decision: Parameters<typeof requests.decideRequest>[1]) => requests.decideRequest(browser(req, res), decision),
  };
}

const server = createOAuthServer({ connection: () => db.get() });
export const { oauthHandler, readRequest, decideRequest } = server;
