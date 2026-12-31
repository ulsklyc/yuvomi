/**
 * Module: the sign-in of /mcp (#4197)
 * Purpose: the one address that accepts a token of an AI app connection. In
 *          front of requireAuth and only here; what is no such token goes to
 *          requireAuth as before, so API tokens, signed-in devices and sessions
 *          keep their way.
 *
 * WHICH VALUE IS WHOSE: a value that stands in `api_tokens`, usable or not, is an
 * API token. Otherwise the form decides: 43 characters are what the OAuth server
 * issues. Such a value that is not good is a 401 right here, without a look at a
 * cookie that came along.
 *
 * EACH CONNECTION HAS A LIMIT OF ITS OWN, whatever address its calls come from.
 * The internal calls behind them do not count at /api (hasGoodInternalPass), so
 * this is what holds an app in a loop, and it holds nobody else. The limit per
 * address stays in front of all this: there a token is still a guess.
 *
 * SWITCHED OFF this is requireAuth and nothing else, header for header.
 *
 * Dependencies: access.ts, internal-pass.ts, server/auth/tokens.ts, server/db.js,
 * utils/restore-state.js
 */

import rateLimit from 'express-rate-limit';
import * as db from '../db.js';
import { bearerToken, hashApiToken, isKnownApiToken } from '../auth/tokens.ts';
import { aiConnectionsEnabled } from '../authorize/index.ts';
import { sendNotAuthenticated } from '../middleware/require-admin.js';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';
import { isRestoreRunning } from '../utils/restore-state.js';
import { accessOfToken, actAsConnection, bearerChallenge, noteUse } from './access.ts';
import { carriesInternalPass } from './internal-pass.ts';

type Next = (error?: unknown) => void;
type Middleware = (req: any, res: any, next: Next) => unknown;

const TOKEN_FORM = /^[A-Za-z0-9_-]{43}$/;

/** Far above what a conversation needs; each call is one or a few internal ones. */
const CALLS_PER_MINUTE = 120;

export function createMcpAccess(requireAuth: Middleware): Middleware {
  const connectionLimiter = rateLimit({
    windowMs: 60_000,
    max: CALLS_PER_MINUTE,
    keyGenerator: (req: any) => `connection:${req.authConnection.connectionId}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment.', code: 429 },
  }) as unknown as Middleware;

  return function mcpAccess(req, res, next) {
    // A request the restore gate let in can get here while the file is being swapped.
    if (isRestoreRunning() && !db.isDatabaseOpen()) return refuseWhileRestoring(req, res, next);
    const database = db.get();
    if (!aiConnectionsEnabled(database)) return requireAuth(req, res, next);

    const token = bearerToken(req);
    const challenge = bearerChallenge(token === null ? {} : { error: 'invalid_token' });
    if (token !== null && TOKEN_FORM.test(token) && !carriesInternalPass(req) && !isKnownApiToken(token)) {
      const access = accessOfToken(database, hashApiToken(token));
      if (!access) {
        res.setHeader('WWW-Authenticate', challenge);
        return sendNotAuthenticated(res);
      }
      if (!isRestoreRunning()) noteUse(database, access);
      actAsConnection(database, req, access);
      return connectionLimiter(req, res, next);
    }
    // Set before requireAuth answers, taken back when it lets the request through or fails.
    res.setHeader('WWW-Authenticate', challenge);
    try {
      return requireAuth(req, res, (error) => {
        res.removeHeader('WWW-Authenticate');
        next(error);
      });
    } catch (error) {
      if (!res.headersSent) res.removeHeader('WWW-Authenticate');
      throw error;
    }
  };
}
