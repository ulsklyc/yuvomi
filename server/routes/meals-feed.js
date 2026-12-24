/**
 * Module: meal plan feed - management (#1759)
 * Purpose: status/regenerate/revoke of the caller's own feed token. The ICS
 *          content is served unauthenticated outside /api/v1
 *          (server/routes/ics-feeds.js). Its own file and mount, in front of
 *          routes/meals.js, whose `/:id` routes would otherwise read `feed` as
 *          a meal. No admin check: the token hangs off the caller's own users
 *          row; the module gate of `/meals` applies as to every meals path.
 */

// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { refuseScopedCredential } from '../middleware/require-admin.js';
import * as mealsIcs from '../services/meals-ics.js';

const router = express.Router();
// The address reads without the token that asked for it.
router.use(refuseScopedCredential);

const currentUserId = (/** @type {any} */ req) => req.authUserId || req.session.userId;

function feedStatus(/** @type {any} */ req) {
  const token = mealsIcs.getFeedToken(db.get(), currentUserId(req));
  if (!token) return null;
  const base = process.env.BASE_URL?.replace(/\/+$/, '')
    || `${req.protocol}://${req.get('host')}`;
  return { token, url: `${base}/feed/meals/${token}.ics` };
}

// GET /api/v1/meals/feed -> own feed status (null if never enabled)
router.get('/', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  res.json({ data: feedStatus(req) });
});

// POST /api/v1/meals/feed/regenerate -> issue a new token
router.post('/regenerate', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  mealsIcs.regenerateFeedToken(db.get(), currentUserId(req));
  res.json({ data: feedStatus(req) });
});

// DELETE /api/v1/meals/feed -> revoke own subscription
router.delete('/', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  mealsIcs.clearFeedToken(db.get(), currentUserId(req));
  res.json({ data: null });
});

export default router;
