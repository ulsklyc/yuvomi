/**
 * Module: auth facade - export list and route table (#2810, section G)
 * Purpose: section G cuts server/auth.js into modules under server/auth/. That
 *          is a plain move only if two things stay exactly as they are, and
 *          this suite pins both before the first line moves:
 *          (1) the export list of the facade: eleven importers under server/
 *              depend on exactly these 18 names, each with its type, and
 *              `requireAdmin` stays the re-export of
 *              server/middleware/require-admin.js, not a copy;
 *          (2) the route table of the auth router in registration order:
 *              Express answers in that order (`DELETE /devices/current` must
 *              stay before `DELETE /devices/:id`, the device gate
 *              `router.use(...)` must stay the first layer), and every route
 *              keeps its middleware chain (requireAuth, requireAdmin, csrf,
 *              the rate limiter, validateRequest) in its place.
 *          The table is read from `router.stack` of the loaded facade and
 *          compared line by line with test/auth-route-table.expected.json.
 *          Handlers are named by their function name; an anonymous handler
 *          is `<anon>`. A rate limiter (express-rate-limit attaches
 *          `resetKey`/`getKey`) has no stable name, so it is `rateLimit#N`,
 *          numbered by its first appearance in the router: a limiter taken
 *          away or swapped for another one changes the table. A `router.use`
 *          layer reads `USE *` only without a mount path; the device gate
 *          must see every path of the router.
 *          Each load of the facade owns its limiters: exhausting the login
 *          limiter of one load leaves the same client free at another load.
 *          A counter-check counts the registrations per method in the source
 *          of the auth layer (server/auth.js and server/auth/, read through
 *          test/helpers/auth-sources.js; routes register on `router` or, in a
 *          `build*Routes` builder, on `targetRouter`) against the table: a
 *          builder that is no longer called leaves its routes in the source
 *          and out of the table.
 *          A deliberate change rewrites the expected file with
 *          WRITE_AUTH_ROUTE_TABLE=1 and shows as its diff in the PR.
 * Run: npm run test:auth-facade
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'auth-facade-test-secret-0123456789';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { readAuthSources } from './helpers/auth-sources.js';

const EXPECTED_FILE = new URL('./auth-route-table.expected.json', import.meta.url);
const WRITE = process.env.WRITE_AUTH_ROUTE_TABLE === '1';

const EXPECTED_EXPORTS = {
  CURRENT_ONBOARDING_VERSION: 'number',
  findOrCreateOidcUser: 'function',
  linkOidcAccount: 'function',
  unlinkOidcAccount: 'function',
  isPasswordLoginEnabled: 'function',
  hasSplitExpenseGuests: 'function',
  buildResetRoutes: 'function',
  buildInviteRoutes: 'function',
  assertSsoOnlyAllowed: 'function',
  buildGravatarRoute: 'function',
  router: 'function',
  sessionMiddleware: 'function',
  requireAuth: 'function',
  requireAdmin: 'function',
  syncFamilyMemberArtifacts: 'function',
  normalizeAvatarData: 'function',
  SESSION_COOKIE: 'string',
  LEGACY_SESSION_COOKIE: 'string',
};

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** @param {Function} fn @param {Map<Function, number>} limiters */
function handlerName(fn, limiters) {
  const f = /** @type {any} */ (fn);
  if (typeof f.resetKey === 'function' && typeof f.getKey === 'function') {
    if (!limiters.has(fn)) limiters.set(fn, limiters.size + 1);
    return `rateLimit#${limiters.get(fn)}`;
  }
  return fn.name || '<anon>';
}

/**
 * One line per layer of the router, in registration order.
 * @param {any} router
 * @returns {string[]}
 */
function routeTable(router) {
  /** @type {Map<Function, number>} */
  const limiters = new Map();
  return router.stack.map((/** @type {any} */ layer) => {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]).map((m) => m.toUpperCase());
      const chain = layer.route.stack.map((/** @type {any} */ l) => handlerName(l.handle, limiters));
      return `${methods.join(',')} ${layer.route.path} | ${chain.join(' ')}`;
    }
    // `*` only for a layer without mount path (Express marks it `slash`); a
    // `router.use('/x', fn)` reads `USE <mount path>` and changes the table.
    return `USE ${layer.slash ? '*' : '<mount path>'} | ${handlerName(layer.handle, limiters)}`;
  });
}

/** @param {string[]} table @returns {Record<string, number>} */
function countsFromTable(table) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries([...METHODS, 'use'].map((m) => [m, 0]));
  for (const line of table) {
    const head = line.split(' ')[0];
    if (head === 'USE') counts.use += 1;
    else for (const m of head.split(',')) counts[m.toLowerCase()] += 1;
  }
  return counts;
}

/** @returns {Record<string, number>} */
function countsFromSource() {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries([...METHODS, 'use'].map((m) => [m, 0]));
  const call = /^\s*(?:router|targetRouter)\.(get|post|put|patch|delete|use)\(/gm;
  for (const { text } of readAuthSources()) {
    for (const match of text.matchAll(call)) counts[match[1]] += 1;
  }
  return counts;
}

/** Each load gets its own query, so the facade is evaluated afresh (own router, own limiters). */
let load = 0;
const loadFacade = () => import(`../server/auth.js?auth-facade=${++load}`);

const facade = await loadFacade();
const { requireAdmin: requireAdminOriginal } = await import('../server/middleware/require-admin.js');

test('the facade exports exactly the 18 names, each with its type', () => {
  assert.deepEqual(Object.keys(facade).sort(), Object.keys(EXPECTED_EXPORTS).sort(),
    'server/auth.js must export exactly these names: importers under server/ depend on them');
  for (const [name, type] of Object.entries(EXPECTED_EXPORTS)) {
    assert.equal(typeof facade[/** @type {keyof typeof facade} */ (name)], type, `${name} is a ${type}`);
  }
});

test('requireAdmin is the re-export of server/middleware/require-admin.js', () => {
  assert.equal(facade.requireAdmin, requireAdminOriginal,
    'requireAdmin must be the same function as in middleware/require-admin.js, not a copy');
});

test('requireAuth and requireAdmin in the routes are the exported functions', () => {
  for (const layer of /** @type {any[]} */ (facade.router.stack)) {
    if (!layer.route) continue;
    for (const l of layer.route.stack) {
      if (l.handle.name === 'requireAuth') assert.equal(l.handle, facade.requireAuth, `requireAuth at ${layer.route.path}`);
      if (l.handle.name === 'requireAdmin') assert.equal(l.handle, requireAdminOriginal, `requireAdmin at ${layer.route.path}`);
    }
  }
});

test('the route table matches test/auth-route-table.expected.json line by line', () => {
  const actual = routeTable(facade.router);
  if (WRITE) {
    writeFileSync(EXPECTED_FILE, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  const expected = JSON.parse(readFileSync(EXPECTED_FILE, 'utf8'));
  assert.deepEqual(actual, expected,
    'the auth route table changed (order, path or middleware chain); '
    + 'a deliberate change rewrites the file with WRITE_AUTH_ROUTE_TABLE=1 and shows as its diff');
});

test('the device gate is the first layer of the router', () => {
  const [first] = facade.router.stack;
  assert.ok(first && !first.route, 'the first layer is router.use(...), no route');
});

test('the device gate has no mount path: it sees every path of the router', () => {
  const [first] = facade.router.stack;
  assert.equal(first.handle.name, 'deviceRouteGate', 'the first layer is the device gate');
  const paths = ['/', '/x/y', ...facade.router.stack.filter((/** @type {any} */ l) => l.route).map((/** @type {any} */ l) => l.route.path)];
  for (const path of paths) {
    // match() writes params/path onto the layer: ask a throwaway copy.
    assert.ok(first.match.call(Object.create(first), path), `the device gate runs for ${path}`);
  }
});

test('the route table is stable across a second load of the facade', async () => {
  const again = await loadFacade();
  assert.notEqual(again.router, facade.router, 'the second load builds its own router');
  assert.deepEqual(routeTable(again.router), routeTable(facade.router));
});

/** The login limiter of a router: the rate limiter in front of POST /login. @param {any} router */
function loginLimiterOf(router) {
  const layer = router.stack.find((/** @type {any} */ l) => l.route?.path === '/login' && l.route.methods.post);
  const handle = layer?.route.stack.map((/** @type {any} */ l) => l.handle).find((/** @type {any} */ h) => typeof h.resetKey === 'function');
  assert.ok(handle, 'POST /login has a rate limiter');
  return handle;
}

/**
 * Sends `count` POSTs through `limiter` (a 401 behind it, so every attempt
 * counts) from 127.0.0.1 and returns the statuses.
 * @param {Function} limiter @param {number} count @returns {Promise<number[]>}
 */
async function statusesThrough(limiter, count) {
  const app = express();
  app.post('/probe', limiter, (/** @type {any} */ _req, /** @type {any} */ res) => res.status(401).json({ error: 'probe' }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const statuses = [];
    for (let i = 0; i < count; i++) {
      statuses.push((await fetch(`http://127.0.0.1:${port}/probe`, { method: 'POST' })).status);
    }
    return statuses;
  } finally {
    server.close();
  }
}

test('a second load of the facade does not share the login limiter', async () => {
  const first = loginLimiterOf(facade.router);
  const second = loginLimiterOf((await loadFacade()).router);
  assert.notEqual(first, second, 'each load creates its own limiters (createAuthLimiters per load)');
  const max = parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS ?? '', 10) || 5;
  const exhausted = await statusesThrough(first, max + 1);
  assert.equal(exhausted.at(-1), 429, `the first load's limiter is exhausted after ${max} attempts`);
  assert.deepEqual(await statusesThrough(second, 1), [401],
    'the same client still passes the limiter of the second load');
});

/**
 * Sends one POST per entry of `answers` through `limiter`; the handler behind
 * it answers with that status. Before the next request it waits for the
 * `finish` of the previous response and one turn of the event loop: the
 * limiter takes a successful attempt back only on `finish` (express-rate-limit,
 * `skipSuccessfulRequests`), and its listener sits in front of this one, so the
 * take-back has run by then. Without that wait the next request can overtake
 * it - the race behind #3268.
 * @param {Function} limiter @param {number[]} answers @returns {Promise<number[]>}
 */
async function settledStatusesThrough(limiter, answers) {
  const app = express();
  let finished = Promise.resolve();
  app.post('/probe', limiter, (/** @type {any} */ req, /** @type {any} */ res) => {
    finished = once(res, 'finish').then(() => new Promise((resolve) => setImmediate(resolve)));
    res.status(Number(req.query.status)).json({});
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const statuses = [];
    for (const answer of answers) {
      const res = await fetch(`http://127.0.0.1:${port}/probe?status=${answer}`, { method: 'POST' });
      await res.arrayBuffer();
      await finished;
      statuses.push(res.status);
    }
    return statuses;
  } finally {
    server.close();
  }
}

test('the login limiter takes successful attempts back and stops failed ones after max', async () => {
  // Until #3268 no suite pinned this: test-setup ran at exactly zero headroom
  // on this limit and relied on the take-back of its login having run already.
  // test-setup now raises the limit, and this case holds both sides: a success
  // does not count, a failed attempt does.
  const limiter = loginLimiterOf((await loadFacade()).router);
  const max = parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS ?? '', 10) || 5;
  const successes = Array(2 * max).fill(200);
  const failures = Array(max).fill(401);
  assert.deepEqual(await settledStatusesThrough(limiter, [...successes, ...failures, 401]),
    [...successes, ...failures, 429],
    `${2 * max} successful attempts pass and are not counted; after ${max} failed ones the next is refused`);
});

test('registrations per method in the source match the route table', () => {
  assert.deepEqual(countsFromTable(routeTable(facade.router)), countsFromSource(),
    'every router.<method>( / targetRouter.<method>( call in the auth layer must reach the router exactly once');
});
