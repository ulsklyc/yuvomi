/**
 * Test: the router table of the running app stays as it is (strand 4S, S0)
 * Purpose: strand 4S cuts the large route files into folders of sub-routers
 *          (server/routes/tasks.js -> server/routes/tasks/index.ts + parts).
 *          Express takes the FIRST layer that matches, so a cut that moves
 *          `/:id` above `/meta/options`, drops a gate from a mount or loses a
 *          route changes behaviour while every module suite can stay green
 *          (they hit the paths they know, not the order). This guard reads the
 *          stack of the real app - `server/index.js` loaded as a program, not
 *          its text - and compares the ordered table with
 *          test/fixtures/router-table.json:
 *            - every middleware layer: `USE <mount path> <handler name>`, in
 *              order, so a gate (requireAuth, csrf, idempotency, a limiter)
 *              that moves, appears or disappears is a diff;
 *            - every route: `<METHOD> <full path> [<handler names>]`, with the
 *              names of its whole handler chain, so a lost validateRequest()
 *              or requireAdmin on one route is a diff as well;
 *            - mounted routers recursively, the path joined from the mounts.
 *          Express 5 (router 2.x) no longer keeps the mount path on a layer,
 *          only a matcher. The guard therefore wraps `Router.prototype.use`
 *          before the app loads and notes the path argument on each layer it
 *          adds - the same module instance express itself requires.
 *          A cut is a pure move: the table and its fixture stay byte for byte.
 *          A deliberate change rewrites the fixture in the same PR:
 *            UPDATE_ROUTER_TABLE=1 npm run test:router-table
 * Run: npm run test:router-table
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { startTestServer } from './server-ready.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/router-table.json', import.meta.url));
const UPDATE = process.env.UPDATE_ROUTER_TABLE === '1';

// express requires `router` by name; resolving it from express's own location
// gives the same instance even if a second copy were installed elsewhere.
const requireFromExpress = createRequire(createRequire(import.meta.url).resolve('express'));
const Router = requireFromExpress('router');

const MOUNT_PATH = Symbol('mountPath');
const originalUse = Router.prototype.use;
/**
 * @this {{ stack: any[] }}
 * @param {any} first
 * @param {...any} rest
 */
Router.prototype.use = function useNotingPath(first, ...rest) {
  const before = this.stack.length;
  const result = originalUse.call(this, first, ...rest);
  // Same disambiguation as router.use: a leading non-function (or an array whose
  // innermost first element is not a function) is the path.
  let probe = first;
  while (Array.isArray(probe) && probe.length !== 0) probe = probe[0];
  const path = typeof probe === 'function' ? '/' : first;
  for (let i = before; i < this.stack.length; i++) this.stack[i][MOUNT_PATH] = path;
  return result;
};

/**
 * Text form of a path argument (string, RegExp or array of both).
 * @param {unknown} path
 * @returns {string}
 */
function pathText(path) {
  if (Array.isArray(path)) return `[${path.map(pathText).join(', ')}]`;
  if (path instanceof RegExp) return String(path);
  return String(path);
}

/**
 * Joins a mount prefix and a path the way a request URL would read.
 * @param {string} prefix
 * @param {unknown} path
 */
function join(prefix, path) {
  const text = pathText(path);
  if (prefix === '' || prefix === '/') return text;
  if (text === '/') return prefix;
  return `${prefix}${text}`;
}

/** @param {Function} fn */
const handlerName = (fn) => fn.name || '<anonymous>';

/**
 * The ordered table of a router stack, mounted routers walked in place.
 * @param {any[]} stack
 * @param {string} prefix
 * @param {string[]} out
 */
function collect(stack, prefix, out) {
  for (const layer of stack) {
    if (layer.route) {
      const route = layer.route;
      const methods = Object.keys(route.methods).map((m) => (m === '_all' ? 'ALL' : m.toUpperCase()));
      const names = route.stack.map((/** @type {any} */ l) => handlerName(l.handle));
      out.push(`${methods.join(',')} ${join(prefix, route.path)} [${names.join(', ')}]`);
      continue;
    }
    if (!(MOUNT_PATH in layer)) {
      throw new Error(`a layer without a recorded mount path (${layer.name}) - was it added before the guard wrapped Router.prototype.use?`);
    }
    const mount = join(prefix, layer[MOUNT_PATH]);
    if (Array.isArray(layer.handle?.stack)) {
      out.push(`ROUTER ${mount} ${handlerName(layer.handle)}`);
      collect(layer.handle.stack, mount === '/' ? '' : mount, out);
    } else {
      out.push(`USE ${mount} ${handlerName(layer.handle)}`);
    }
  }
  return out;
}

// server/index.js picks the /docs chain by NODE_ENV and ENABLE_API_DOCS; pinned,
// so the table does not follow the environment the suite happens to run in.
const { app } = await startTestServer({ name: 'router-table', env: { NODE_ENV: 'test', ENABLE_API_DOCS: 'false' } });
Router.prototype.use = originalUse;

const table = collect(app.router.stack, '', []);

if (UPDATE) {
  writeFileSync(FIXTURE, `${JSON.stringify(table, null, 1)}\n`);
  console.log(`router-table: wrote ${table.length} lines to test/fixtures/router-table.json`);
}

test('the walk sees the mounts and routes it must see', () => {
  // A walk that went blind (no recursion, no mount path) would still produce a
  // table equal to a fixture written by the same blind walk. These anchors are
  // facts of server/index.js and the route files, independent of the fixture.
  assert.ok(table.length > 500, `only ${table.length} lines - the walk lost the mounted routers`);
  assert.ok(table.includes('ROUTER /api/v1/tasks router'), 'the tasks router is mounted at /api/v1/tasks');
  assert.ok(table.some((l) => l.startsWith('GET /api/v1/tasks/:id [')), 'a route inside a mounted router carries its full path');
  assert.ok(table.some((l) => /^USE \/api\/v1 requireAuth$/.test(l)), 'the gate requireAuth stands on /api/v1');
  // `/:id` matches one segment, so GET /categories must come first or the
  // single-task handler answers it.
  const categories = table.findIndex((l) => l.startsWith('GET /api/v1/tasks/categories ['));
  const byId = table.findIndex((l) => l.startsWith('GET /api/v1/tasks/:id ['));
  assert.ok(categories !== -1 && byId !== -1 && categories < byId, 'GET /api/v1/tasks/categories stands before GET /api/v1/tasks/:id');
});

test('the router table equals test/fixtures/router-table.json', { skip: UPDATE }, () => {
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  if (JSON.stringify(table) === JSON.stringify(expected)) return;
  const lines = [];
  const max = Math.max(table.length, expected.length);
  for (let i = 0; i < max && lines.length < 20; i++) {
    if (table[i] !== expected[i]) lines.push(`#${i}\n  - ${expected[i] ?? '(none)'}\n  + ${table[i] ?? '(none)'}`);
  }
  assert.fail(`the router table differs from the fixture (UPDATE_ROUTER_TABLE=1 rewrites it after a deliberate change):\n${lines.join('\n')}`);
});
