/**
 * The outbox of the pantry page (#3339/3, `public/pages/pantry/outbox.ts`)
 * where it stands without the page, measured as it runs:
 *   - the stock a parked step expects after its booking is the one the real
 *     take and undo routes store (against a :memory: database), at 0, the
 *     cap, amounts that round at .005, binary noise and a fixed sweep;
 *   - the end of a session takes the parked steps with it: auth.logout() and
 *     every 401 of a session (api.js), the two ways out before another user
 *     can sign in on the same device.
 * The parking and deciding themselves run in test-pantry-parked.js (test:pantry-parked).
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-outbox.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test } from 'node:test';
import assert from 'node:assert/strict';

/** localStorage of the page, a plain map. */
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    /** @param {string} k */
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    /** @param {string} k @param {string} v */
    setItem: (k, v) => { storage.set(k, String(v)); },
    /** @param {string} k */
    removeItem: (k) => { storage.delete(k); },
  },
});
const OUTBOX = 'yuvomi:pantry:outbox';

// api.js runs in a page: a window that takes its events, a document with a cookie, a fetch.
// The route calls below go out through the real fetch; api.js gets the mock while a case sets one.
const realFetch = globalThis.fetch;
/** @type {((url: string, opts?: any) => Promise<any>) | null} */
let mockFetch = null;
Object.assign(globalThis, {
  window: { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} },
  document: { cookie: '', documentElement: { classList: { remove() {}, toggle() {} } } },
  CustomEvent: class {
    /** @param {string} type */
    constructor(type) { this.type = type; }
  },
});
globalThis.fetch = /** @type {any} */ ((/** @type {any} */ url, /** @type {any} */ opts) => (mockFetch ? mockFetch(url, opts) : realFetch(url, opts)));
/** @param {number} status @param {object} [body] */
const answer = (status, body = {}) => Promise.resolve({
  status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: () => Promise.resolve(body),
});

const O = /** @type {any} */ (await import('../public/pages/pantry/outbox.ts'));
const { api, auth } = /** @type {any} */ (await import('../public/api.js'));

// The real pantry routes on a :memory: database, mounted as in test-pantry-routes.js.
// express ships no types: loaded by a name the type check does not follow.
const expressName = 'express';
const { default: express } = /** @type {any} */ (await import(expressName));
const dbmod = await import('../server/db.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { MAX_PANTRY_QUANTITY } = await import('../public/shared/pantry-units.ts');
const db = dbmod.get();
const USER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'member')").run().lastInsertRowid;
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  if (/^\/pantry(\/|\?|$)/.test(req.url)) req.url = `/api/v1${req.url}`;
  next();
});
app.use('/api/v1/pantry', pantryRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolve) => server.on('listening', () => resolve(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {object} body */
async function call(method, path, body) {
  const res = await realFetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

test('#3339/3: the stock a booking leaves, as the client reckons it, is the one the take and undo routes store', async () => {
  const created = await call('POST', '/pantry', { name: 'Butter', quantity: 1, unit: 'g' });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  /** @param {number} start @param {'take' | 'undo'} kind @param {number} amount */
  const check = async (start, kind, amount) => {
    // The stock as the server stores it: what the state, and so a parked step's base, holds.
    const set = await call('PATCH', `/pantry/${id}`, { quantity: start });
    assert.equal(set.status, 200);
    const base = set.body.data.quantity;
    const booked = await call('POST', `/pantry/${id}/${kind === 'take' ? 'take' : 'take/undo'}`, { amount });
    assert.equal(booked.status, 200, `${start} ${kind} ${amount}`);
    const stored = db.prepare('SELECT quantity FROM pantry_items WHERE id = ?').get(id).quantity;
    const client = O.stockAfterBooking({ batch: id, base, net: 0, booking: { kind, amount }, at: 0, user: null });
    assert.equal(client, stored, `${start} ${kind} ${amount}`);
  };
  // 0, the cap, rounding at .005 (in the amount, where it can arrive), binary noise.
  for (const [start, kind, amount] of /** @type {Array<[number, 'take' | 'undo', number]>} */ ([
    [0, 'take', 5], [3, 'take', 3], [2, 'take', 2.5], [0, 'undo', 0.01], [MAX_PANTRY_QUANTITY, 'undo', 1],
    [MAX_PANTRY_QUANTITY - 0.5, 'undo', 2], [MAX_PANTRY_QUANTITY - 0.01, 'undo', 0.015], [1, 'take', 1.005],
    [2.68, 'undo', 2.675], [0.02, 'take', 0.015], [10.01, 'undo', 0.335], [0.1, 'undo', 0.2],
    [0.3, 'take', 0.1], [1.1, 'take', 1.09], [250, 'take', 30], [100, 'take', 99.995], [1.005, 'take', 0.01],
  ])) await check(start, kind, amount);
  // A deterministic sweep over the grid.
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let k = 0; k < 5000; k++) {
    const start = Math.round(next() * (k % 2 ? 1000 : 3) * 100) / 100;
    const amount = Math.max(0.01, Math.round(next() * (k % 3 ? 300 : 3) * 1000) / 1000);
    await check(start, k % 2 ? 'take' : 'undo', amount);
  }
});

test('#3339/3: signing out takes the parked steps with it, also when the logout request fails', async () => {
  for (const status of [200, 500]) {
    storage.set(OUTBOX, JSON.stringify([{ batch: 7, notice: true, at: 1, user: 4 }]));
    storage.set('yuvomi:other', 'stays');
    mockFetch = () => answer(status);
    try {
      await auth.logout().catch(() => {});
    } finally {
      mockFetch = null;
    }
    assert.equal(storage.has(OUTBOX), false, String(status));
    assert.equal(storage.get('yuvomi:other'), 'stays');
  }
});

test('#3339/3: a session that ends (a 401, also the quiet one of the start) takes the parked steps with it; a wrong password does not', async () => {
  for (const [run, gone] of /** @type {Array<[() => Promise<unknown>, boolean]>} */ ([
    [() => api.get('/pantry'), true],
    [() => auth.me({ quietExpiry: true }), true],
    [() => auth.login('owner', 'wrong'), false],
  ])) {
    storage.set(OUTBOX, JSON.stringify([{ batch: 7, notice: true, at: 1, user: 4 }]));
    mockFetch = () => answer(401, { error: 'Not authenticated.' });
    try {
      await run().catch(() => {});
    } finally {
      mockFetch = null;
    }
    assert.equal(storage.has(OUTBOX), !gone, String(run));
  }
  storage.clear();
});

test('#3729: a session that ends on the CSRF retry (403 without token, /auth/me answers 401) takes the parked steps with it', async () => {
  const { sessionNumber } = await import('../public/utils/pantry-outbox.ts');
  const before = sessionNumber();
  storage.set(OUTBOX, JSON.stringify([{ batch: 7, notice: true, at: 1, user: 4 }]));
  storage.set('yuvomi:other', 'stays');
  mockFetch = (url) => (String(url).endsWith('/auth/me')
    ? answer(401, { error: 'Not authenticated.' })
    : answer(403, { error: 'Invalid CSRF token.', code: 403, reason: 'csrf_invalid' }));
  try {
    await assert.rejects(() => api.patch('/pantry/7', { quantity: 150 }), (/** @type {any} */ err) => err.status === 401);
  } finally {
    mockFetch = null;
  }
  assert.equal(storage.has(OUTBOX), false, 'parked steps belong to the ended session');
  assert.equal(sessionNumber(), before + 1, 'in-flight steps from the ended session will not park afterwards');
  assert.equal(storage.get('yuvomi:other'), 'stays');
  storage.clear();
});

test('#3388: bookingLanded enforces baseVersion + 1 when baseVersion is set, closing ABA', () => {
  const versioned = {
    batch: 7, base: 220, baseVersion: 2, net: -100,
    booking: { kind: 'undo', amount: 30 }, unit: 'g', at: 1000, user: 4, page: 'p1',
  };
  assert.equal(O.expectedVersionAfterBooking(versioned), 3);
  assert.equal(O.bookingLanded(versioned, 250, 3), true, 'exact stock and single version bump match');
  assert.equal(O.bookingLanded(versioned, 250, 5), false, 'ABA (same stock, higher version) is rejected');
  assert.equal(O.bookingLanded(versioned, 250, 2), false, 'unchanged version is rejected');
  assert.equal(O.bookingLanded(versioned, 250, undefined), false, 'missing version is rejected when baseVersion is set');
  assert.equal(O.bookingLanded(versioned, 220, 3), false, 'wrong stock is rejected even with matching version');

  const legacy = {
    batch: 7, base: 220, net: -100,
    booking: { kind: 'undo', amount: 30 }, unit: 'g', at: 1000, user: 4, page: 'p1',
  };
  assert.equal(O.expectedVersionAfterBooking(legacy), null);
  assert.equal(O.bookingLanded(legacy, 250, 5), true, 'legacy entry without baseVersion falls back to stock comparison');
});

/** @param {object} body @param {Record<string, string>} [headers] @param {number} [status] */
const answerWith = (body, headers = {}, status = 200) => Promise.resolve({
  status, ok: status < 300, headers: { get: (/** @type {string} */ name) => headers[name] ?? null }, json: () => Promise.resolve(body),
});

test('#3339/6: withReplay says whether the answer is a stored one; without the option the body is the answer', async () => {
  /** @type {any[]} */
  const seen = [];
  const body = { data: { id: 7 }, taken: 30 };
  /** @type {Record<string, string>} */
  let headers = {};
  mockFetch = (_url, opts) => { seen.push(opts); return answerWith(body, headers); };
  const ask = (/** @type {any} */ opts) => api.post('/pantry/7/take', { amount: 30 }, { headers: { 'Idempotency-Key': 'k' }, ...opts });
  try {
    assert.deepEqual(await ask({ withReplay: true }), { data: body, replayed: false });
    headers = { 'Idempotent-Replayed': 'true' };
    assert.deepEqual(await ask({ withReplay: true }), { data: body, replayed: true });
    assert.deepEqual(await ask({}), body);
  } finally {
    mockFetch = null;
  }
  assert.equal(seen.some((opts) => 'withReplay' in opts), false, 'no option for fetch()');
  assert.equal(seen[0].headers['Idempotency-Key'], 'k');
});

test('#3339/6: withReplay survives the retry after an expired CSRF token', async () => {
  let posts = 0;
  mockFetch = () => {
    posts += 1;
    return posts === 1
      ? answerWith({ error: 'Invalid CSRF token.', code: 403, reason: 'csrf_invalid' }, { 'X-CSRF-Token': 'fresh' }, 403)
      : answerWith({ taken: 30 }, { 'Idempotent-Replayed': 'true' });
  };
  try {
    assert.deepEqual(await api.post('/pantry/7/take', { amount: 30 }, { withReplay: true }), { data: { taken: 30 }, replayed: true });
  } finally {
    mockFetch = null;
  }
  assert.equal(posts, 2);
});
