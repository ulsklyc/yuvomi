/**
 * Test: a connection request survives the sign-in (#4166) - the rule and the router
 *
 * Only the id of the request travels, and both sides build the address themselves:
 * public/utils/connect-return.ts and server/auth/connect-return.ts, same pattern, run here with the
 * same manipulated values. The router runs as a program (test/router-navigate-harness.js): the ways
 * "cold start" and "session expired", the address after each step, and what stays as it was.
 *
 * The other ways: password, passkey, second factor and the SSO links in test:auth-pages-ui, the SSO
 * callback with and without a second factor in test:connect-return-sso, Home Assistant in
 * test:homeassistant-auth.
 *
 * Run: npm run test:connect-return
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigateHarness, HARNESS_ROUTES } from './router-navigate-harness.js';
import * as client from '../public/utils/connect-return.ts';
import * as server from '../server/auth/connect-return.ts';
import { buildOpenApiSpec } from '../server/openapi.js';
import { BAD_CONNECT_IDS, CONNECT_ID, OTHER_CONNECT_ID } from './connect-ids.js';

const ID = CONNECT_ID;
const USER = { id: 1, access_scope: 'family', role: 'admin' };
/** The page itself is a later step; the harness knows it already. */
const ROUTES = [...HARNESS_ROUTES, { path: '/connect', requiresAuth: true, module: null }];
const settle = () => new Promise((resolve) => { setTimeout(resolve, 10); });

/** The harness with an address bar that follows the history, opened at `address`. */
function browser(/** @type {string} */ address, /** @type {any} */ options = {}) {
  const at = (/** @type {string} */ url) => { const { pathname, search, hash } = new URL(url, 'http://localhost'); return { pathname, search, hash }; };
  const h = createNavigateHarness({ routes: ROUTES, location: at(address), ...options });
  /** @type {any} */
  const env = h.env;
  /** The entries of the history, the current one last. */
  const entries = [address];
  Object.assign(env.history, {
    pushState: (/** @type {unknown} */ _s, /** @type {string} */ _t, /** @type {string} */ url) => { entries.push(url); Object.assign(env.location, at(url)); },
    replaceState: (/** @type {unknown} */ _s, /** @type {string} */ _t, /** @type {string} */ url) => { entries[entries.length - 1] = url; Object.assign(env.location, at(url)); },
  });
  return {
    navigate: h.navigate, env, log: h.log, entries, expire: h.expire,
    /** As router.ts starts: the bare path, no history entry. */
    start: async () => { await h.navigate(env.location.pathname, false); await settle(); },
    address: () => `${env.location.pathname}${env.location.search}`,
  };
}

// ------------------------------------------------------------------ the rule

test('client and server take the same ids, and the documented pattern is that one', () => {
  assert.equal(String(client.CONNECT_ID), String(server.CONNECT_ID));
  const operation = /** @type {any} */ (buildOpenApiSpec()).paths['/api/v1/auth/oidc/start'].get;
  const parameter = operation.parameters.find((/** @type {any} */ p) => p.name === 'connect');
  assert.equal(parameter.schema.pattern, client.CONNECT_ID.source);
  for (const good of [ID, 'a'.repeat(16), 'a'.repeat(64), 'abc-DEF_0123456789']) {
    assert.equal(server.readConnectId(good), good);
    assert.equal(client.connectIdOfSignIn(`?connect=${good}`), good);
    assert.equal(client.pathAfterSignIn(good), `/connect?request=${good}`);
    assert.equal(server.pathAfterSignIn(good), client.pathAfterSignIn(good));
  }
});

test('a manipulated id is no id: the sign-in ends on the start page', () => {
  for (const [why, bad] of BAD_CONNECT_IDS) {
    const query = `?connect=${encodeURIComponent(bad)}`;
    assert.equal(client.pathAfterSignIn(client.connectIdOfSignIn(query)), '/', `client: ${why}`);
    assert.equal(client.signInPathFrom(`/connect?request=${encodeURIComponent(bad)}`), '/login', `client, request: ${why}`);
    assert.equal(server.pathAfterSignIn(server.readConnectId(bad)), '/', `server: ${why}`);
  }
  for (const query of [`?connect=${ID}&connect=${ID}`, `?connect=${ID}&connect=${OTHER_CONNECT_ID}`, `?connect[]=${ID}`, `?CONNECT=${ID}`, `?next=/connect`, '?connect', '']) {
    assert.equal(client.connectIdOfSignIn(query), null, query);
  }
  assert.equal(server.readConnectId([ID, ID]), null, 'server: given twice');
  assert.equal(server.readConnectId({ a: ID }), null);
  assert.equal(server.readConnectId(undefined), null);
  assert.equal(client.signInPathFrom(`/connect?request=${ID}?x`), '/login', 'the query ends at the fragment only');
});

test('the sign-in page keeps the id only from the two addresses that carry one', () => {
  assert.equal(client.signInPathFrom(`/connect?request=${ID}`), `/login?connect=${ID}`);
  assert.equal(client.signInPathFrom(`/login?connect=${ID}`), `/login?connect=${ID}`);
  for (const other of ['/', '/connect', `/connect?connect=${ID}`, `/login?request=${ID}`, `/tasks?request=${ID}`, `/tasks?connect=${ID}`, `/connect/x?request=${ID}`, `//connect?request=${ID}`]) {
    assert.equal(client.signInPathFrom(other), '/login', other);
  }
  assert.equal(client.ssoStartPath(ID), `/api/v1/auth/oidc/start?connect=${ID}`);
  assert.equal(client.ssoStartPath(null), '/api/v1/auth/oidc/start');
  assert.equal(server.signInPath({ error: 'oidc_failed' }, null), '/login?error=oidc_failed');
  assert.equal(server.signInPath({ error: 'oidc_failed' }, ID), `/login?error=oidc_failed&connect=${ID}`);
});

// ---------------------------------------------------------------- cold start

test('cold start without a session: the sign-in carries the id and ends at the request', async () => {
  const b = browser(`/connect?request=${ID}`);
  await b.start();
  assert.deepEqual(b.log.rendered, ['/login']);
  assert.equal(b.address(), `/login?connect=${ID}`);

  await b.navigate(client.pathAfterSignIn(client.connectIdOfSignIn(b.env.location.search)), USER);
  assert.deepEqual(b.log.rendered, ['/login', '/connect']);
  assert.equal(b.address(), `/connect?request=${ID}`);
});

test('cold start with a session draws the request and leaves its address alone', async () => {
  const b = browser(`/connect?request=${ID}`, { sessionUser: USER });
  await b.start();
  assert.deepEqual([b.log.rendered, b.entries, b.log.authCalls], [['/connect'], [`/connect?request=${ID}`], 1]);
});

test('cold start with a manipulated id, or on another page, leads to the plain sign-in', async () => {
  for (const address of [
    ...BAD_CONNECT_IDS.map(([, bad]) => `/connect?request=${encodeURIComponent(bad)}`),
    `/connect?request=${ID}&request=${ID}`, '/connect', '/', `/tasks?request=${ID}`, `/tasks?connect=${ID}`,
  ]) {
    const b = browser(address);
    await b.start();
    assert.deepEqual([b.log.rendered, b.address()], [['/login'], '/login'], address);
  }
});

test('a tap in the app never takes the id from the page it leaves', async () => {
  // The session is gone, the address bar still shows the request: the tap goes elsewhere.
  const b = browser(`/connect?request=${ID}`);
  await b.navigate('/connect');
  assert.equal(b.address(), '/login', 'the tapped address carried no id');
});

test('an unreachable server is no sign-out: the retry still knows the request', async () => {
  for (const address of [`/connect?request=${ID}`, `/login?connect=${ID}`]) {
    const b = browser(address, { sessionUser: USER, sessionError: Object.assign(new Error('x'), { status: 503 }) });
    await b.start();
    assert.deepEqual([b.log.rendered, b.log.unreachable.length], [[], 1], address);
    b.env.sessionError = null;
    await /** @type {any} */ (b.log.unreachable[0]).retry();
    assert.deepEqual([b.log.rendered, b.address()], [['/connect'], `/connect?request=${ID}`], address);
  }
});

test('the setup and another account keep their way', async () => {
  const setup = browser(`/connect?request=${ID}`, { setupRequired: true });
  await setup.start();
  assert.deepEqual([setup.log.rendered, setup.address()], [['/setup'], '/setup']);

  // Another account took over in the meantime: the full load opens the request, not the bare page.
  const other = browser(`/connect?request=${ID}`, { user: USER, sessionUser: { ...USER, id: 2 } });
  other.env.currentUser = null;
  await other.start();
  assert.deepEqual([other.log.rendered, other.log.loaded], [[], [`/connect?request=${ID}`]]);
});

// ------------------------------------------------------------ session expired

test('the session expires on the request: the sign-in carries the id', async () => {
  const b = browser('/', { user: USER });
  await b.navigate(`/connect?request=${ID}`);
  b.expire();
  await settle();
  assert.deepEqual(b.log.rendered, ['/connect', '/login']);
  assert.equal(b.address(), `/login?connect=${ID}`);
  assert.deepEqual(b.entries, ['/', `/connect?request=${ID}`, `/login?connect=${ID}`]);
});

test('the session expires while the request loads: made up for once, with the id', async () => {
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  const b = browser('/', { user: USER, onRender: (/** @type {any} */ r) => (r.path === '/connect' ? held : undefined) });
  const running = b.navigate(`/connect?request=${ID}`);
  await settle();
  b.expire();
  release();
  await running;
  await settle();
  assert.deepEqual(b.log.rendered, ['/connect', '/login']);
  assert.equal(b.address(), `/login?connect=${ID}`);
});

test('the session expires right after a sign-in, before the request is drawn: back to the sign-in with the id', async () => {
  /** @type {ReturnType<typeof browser>} */
  let b;
  b = browser(`/login?connect=${ID}`, { me: async () => { b.expire(); throw Object.assign(new Error('x'), { status: 401 }); } });
  await b.navigate(`/connect?request=${ID}`, USER);
  await settle();
  assert.deepEqual([b.log.rendered, b.address()], [['/login'], `/login?connect=${ID}`]);
  assert.equal(b.env._pendingLoginRedirect, false);
  assert.equal(b.env.isNavigating, false);
});

test('the session expires while somebody leaves the request, or on another page: the plain sign-in', async () => {
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  const b = browser('/', { user: USER, onRender: (/** @type {any} */ r) => (r.path === '/tasks' ? held : undefined) });
  await b.navigate(`/connect?request=${ID}`);
  const leaving = b.navigate('/tasks');
  await settle();
  b.expire();
  release();
  await leaving;
  await settle();
  assert.deepEqual([b.log.rendered, b.address()], [['/connect', '/tasks', '/login'], '/login']);

  const elsewhere = browser('/', { user: USER });
  await elsewhere.navigate(`/tasks?connect=${ID}`);
  elsewhere.expire();
  await settle();
  assert.equal(elsewhere.address(), '/login');
});

test('a second expiry on the sign-in with an id does not draw it again', async () => {
  const b = browser(`/login?connect=${ID}`);
  await b.start();
  const before = b.log.rendered.length;
  b.expire();
  await settle();
  assert.equal(b.log.rendered.length, before);
  assert.equal(b.address(), `/login?connect=${ID}`);
});

// ------------------------------------------------- already signed in at /login

test('already signed in at /login?connect=<id>: the request, not the form', async () => {
  const cold = browser(`/login?connect=${ID}`, { sessionUser: USER });
  await cold.start();
  assert.deepEqual([cold.log.rendered, cold.entries], [['/connect'], [`/connect?request=${ID}`]], 'cold start');

  const back = browser(`/login?connect=${ID}`, { user: USER });
  await back.navigate('/login', false);
  assert.deepEqual([back.log.rendered, back.entries], [['/connect'], [`/connect?request=${ID}`]], 'Back');

  const tap = browser('/', { user: USER });
  await tap.navigate(`/login?connect=${ID}`);
  assert.deepEqual([tap.log.rendered, tap.entries], [['/connect'], ['/', `/connect?request=${ID}`]], 'in the app');
});

test('nobody signed in at /login?connect=<id>: the form, once, in the same history entry', async () => {
  /** @type {ReturnType<typeof browser>} */
  let b;
  // As api.ts does: the event fires before the 401 is thrown.
  b = browser(`/login?connect=${ID}`, { me: async () => { b.expire(); throw Object.assign(new Error('x'), { status: 401 }); } });
  await b.start();
  assert.deepEqual([b.log.rendered, b.entries, b.log.authCalls], [['/login'], [`/login?connect=${ID}`], 1]);
  assert.deepEqual([b.env.isNavigating, b.env._pendingLoginRedirect], [false, false]);
});

test('an address the SSO way came back with shows its message or its code step, without asking for a session', async () => {
  for (const mark of ['error=oidc_failed', 'two_factor=1']) {
    const b = browser(`/login?${mark}&connect=${ID}`, { sessionUser: USER });
    await b.start();
    assert.deepEqual([b.log.rendered, b.entries, b.log.authCalls], [['/login'], [`/login?${mark}&connect=${ID}`], 0], mark);
  }
});

test('without a valid id /login is what it was: no question for the session, and / for somebody signed in', async () => {
  for (const query of ['', '?error=oidc_failed', '?connect=short', `?connect=${ID}&connect=${ID}`, '?connect=%2F%2Fevil.example%2Faaaaaaaaaaaa']) {
    const b = browser(`/login${query}`, { sessionUser: USER });
    await b.start();
    assert.deepEqual([b.log.rendered, b.entries, b.log.authCalls], [['/login'], [`/login${query}`], 0], query);

    const signedIn = browser('/tasks', { user: USER });
    await signedIn.navigate(`/login${query}`);
    assert.deepEqual([signedIn.log.rendered, signedIn.address()], [['/'], '/'], `signed in: ${query}`);
  }
});

test('until the page exists: signed in the request ends on the start page, signed out at the sign-in with its id', async () => {
  const signedIn = browser(`/connect?request=${ID}`, { sessionUser: USER, routes: HARNESS_ROUTES });
  await signedIn.start();
  assert.deepEqual([signedIn.log.rendered, signedIn.address(), signedIn.log.toasts.length], [['/'], '/', 1]);

  const signedOut = browser(`/connect?request=${ID}`, { routes: HARNESS_ROUTES });
  await signedOut.start();
  assert.deepEqual([signedOut.log.rendered, signedOut.address()], [['/login'], `/login?connect=${ID}`]);
});
