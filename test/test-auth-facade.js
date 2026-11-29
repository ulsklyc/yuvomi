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
 *          away or swapped for another one changes the table.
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
    return `USE * | ${handlerName(layer.handle, limiters)}`;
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

test('the route table is stable across a second load of the facade', async () => {
  const again = await loadFacade();
  assert.notEqual(again.router, facade.router, 'the second load builds its own router');
  assert.deepEqual(routeTable(again.router), routeTable(facade.router));
});

test('registrations per method in the source match the route table', () => {
  assert.deepEqual(countsFromTable(routeTable(facade.router)), countsFromSource(),
    'every router.<method>( / targetRouter.<method>( call in the auth layer must reach the router exactly once');
});
