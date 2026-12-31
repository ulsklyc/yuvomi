/**
 * Tests: shared resource store (public/utils/resource-store.ts) and its wiring
 * into public/api.ts.
 *
 * Covers Stage 1 of #1806:
 * - The last answer at once (peek), a new one on request (read)
 * - Cached vs fresh distinction (SW offline copy)
 * - Concurrent request deduplication
 * - Central write invalidation (direct API writes, yuvomi:write, aliases, in-flight write race)
 * - Sign-out and account-change safety (epoch clearing + late pre-logout response ignored)
 * - Real public/api.ts integration
 *
 * Run: npm run test:resource-store
 */
import test from 'node:test';
import assert from 'node:assert/strict';

class FakeCustomEvent {
  /**
   * @param {string} type
   * @param {{ detail?: unknown }} [init]
   */
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
}

/** @type {Map<string, Set<(e: any) => void>>} */
const listeners = new Map();
/** @type {any[]} */
let dispatchedEvents = [];

globalThis.CustomEvent = /** @type {any} */ (FakeCustomEvent);
globalThis.window = /** @type {any} */ ({
  addEventListener(/** @type {string} */ type, /** @type {(e: any) => void} */ fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)?.add(fn);
  },
  removeEventListener(/** @type {string} */ type, /** @type {(e: any) => void} */ fn) {
    listeners.get(type)?.delete(fn);
  },
  dispatchEvent(/** @type {any} */ event) {
    dispatchedEvents.push(event);
    for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
    return true;
  },
});
globalThis.document = /** @type {any} */ ({
  cookie: '',
  documentElement: {
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {},
    removeAttribute() {},
  },
});

/** @type {((url: string, opts?: any) => Promise<any>) | null} */
let mockFetch = null;
globalThis.fetch = /** @type {any} */ ((/** @type {any} */ url, /** @type {any} */ opts) => {
  if (!mockFetch) throw new Error(`unexpected fetch: ${url}`);
  return mockFetch(String(url), opts);
});

/**
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function mockResponse(status, body = {}, headers = {}) {
  return Promise.resolve({
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(/** @type {string} */ name) {
        return headers[name] ?? headers[name.toLowerCase()] ?? null;
      },
      has(/** @type {string} */ name) {
        return name in headers || name.toLowerCase() in headers;
      },
    },
    json: () => Promise.resolve(body),
  });
}

function deferred() {
  /** @type {(value: any) => void} */
  let resolve = () => {};
  /** @type {(reason?: any) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}


const store = await import('../public/utils/resource-store.ts');
const { api, auth, isAbortError } = await import('../public/api.ts');

const {
  readResource,
  peekResource,
  resourceVersion,
  invalidateResource,
  invalidateResourcesForWrite,
  clearResourceStore,
  setResourceStoreAccount,
} = store;

function reset() {
  dispatchedEvents = [];
  document.cookie = '';
  mockFetch = null;
  clearResourceStore();
}

/** @param {unknown} data */
const fresh = (data) => () => Promise.resolve({ data, fromCache: false });
/** @param {unknown} data */
const offlineCopy = (data) => () => Promise.resolve({ data, fromCache: true });
/** @param {string} key @param {unknown} data */
const seed = (key, data) => readResource(key, fresh(data));

test('an answer is remembered for the next visit, and every read asks again', async () => {
  reset();
  assert.equal(peekResource('/contacts'), undefined);
  assert.deepEqual(await seed('/contacts', ['a']), { data: ['a'], fromCache: false });
  assert.deepEqual(peekResource('/contacts'), ['a']);
  assert.deepEqual(await seed('/contacts', ['b']), { data: ['b'], fromCache: false });
  assert.deepEqual(peekResource('/contacts'), ['b']);
});

test('the offline copy of the service worker is marked and never replaces a remembered answer', async () => {
  reset();
  assert.deepEqual(await readResource('/contacts', offlineCopy(['sw'])), { data: ['sw'], fromCache: true });
  assert.deepEqual(peekResource('/contacts'), ['sw']);
  await seed('/contacts', ['server']);
  assert.deepEqual(await readResource('/contacts', offlineCopy(['older'])), { data: ['older'], fromCache: true });
  assert.deepEqual(peekResource('/contacts'), ['server']);
});

test('concurrent reads of one key share a single request', async () => {
  reset();
  const answer = deferred();
  let calls = 0;
  const fetcher = () => { calls += 1; return answer.promise; };
  const first = readResource('/contacts/meta', fetcher);
  const second = readResource('/contacts/meta', fetcher);
  assert.equal(calls, 1);
  answer.resolve({ data: 'teal', fromCache: false });
  assert.deepEqual(await Promise.all([first, second]), [{ data: 'teal', fromCache: false }, { data: 'teal', fromCache: false }]);
});

test('a failed read is not remembered and leaves the last answer standing', async () => {
  reset();
  const boom = () => Promise.reject(new Error('boom'));
  await assert.rejects(() => readResource('/contacts', boom));
  assert.equal(peekResource('/contacts'), undefined);
  await seed('/contacts', ['ok']);
  await assert.rejects(() => readResource('/contacts', boom));
  assert.deepEqual(peekResource('/contacts'), ['ok']);
});

test('a write drops the keys on its path and the aliases, the contact list also when another route writes contacts', async () => {
  reset();
  const keys = ['/contacts', '/contacts/categories', '/contacts/meta', '/preferences', '/auth/users', '/family/members'];
  for (const key of keys) await seed(key, key);
  const held = () => keys.filter((key) => peekResource(key) !== undefined);

  // Unrelated writes keep everything.
  invalidateResourcesForWrite('/shopping/items/4');
  invalidateResourcesForWrite('/auth/onboarding-seen');
  assert.deepEqual(held(), keys);

  invalidateResourcesForWrite('/contacts/42');
  assert.deepEqual(held(), ['/contacts/categories', '/contacts/meta', '/preferences', '/auth/users', '/family/members']);

  invalidateResourcesForWrite('/contacts/categories/reorder');
  assert.deepEqual(held(), ['/contacts/meta', '/preferences', '/auth/users', '/family/members']);

  for (const path of ['/birthdays/3', '/split-expenses/groups', '/housekeeping/workers', '/backup/restore', '/preferences?source=settings']) {
    await seed('/contacts', 'again');
    invalidateResourcesForWrite(path);
    assert.equal(peekResource('/contacts'), undefined, path);
  }
  assert.deepEqual(held(), ['/contacts/meta', '/auth/users', '/family/members']);

  await seed('/contacts', 'again');
  invalidateResourcesForWrite('/auth/me/profile');
  assert.deepEqual(held(), ['/contacts/meta']);

  invalidateResource('/contacts/meta');
  assert.deepEqual(held(), []);
});

test('an answer asked for before a write is not remembered, and the version says so', async () => {
  reset();
  await seed('/contacts', ['old']);
  const preWrite = deferred();
  const pending = readResource('/contacts', () => preWrite.promise);
  const before = resourceVersion('/contacts');
  invalidateResourcesForWrite('/contacts/1');
  assert.notEqual(resourceVersion('/contacts'), before);
  // A read after the write does not join the older request.
  const after = readResource('/contacts', fresh(['post-write']));
  preWrite.resolve({ data: ['pre-write'], fromCache: false });
  await Promise.all([pending, after]);
  assert.deepEqual(peekResource('/contacts'), ['post-write']);
});

test('sign-out clears remembered data and rejects a response still on its way', async () => {
  reset();
  setResourceStoreAccount('1');
  await seed('/contacts', ['user1']);
  const late = deferred();
  const pending = readResource('/contacts/categories', () => late.promise);
  clearResourceStore();
  late.resolve({ data: ['user1-late'], fromCache: false });
  await assert.rejects(() => pending, (err) => isAbortError(err));
  setResourceStoreAccount('2');
  assert.equal(peekResource('/contacts'), undefined);
  assert.equal(peekResource('/contacts/categories'), undefined);
});

test('a direct account change drops the previous account, the same account keeps its data', async () => {
  reset();
  setResourceStoreAccount('1');
  await seed('/contacts', ['alice']);
  setResourceStoreAccount('1');
  assert.deepEqual(peekResource('/contacts'), ['alice']);
  const late = deferred();
  const pending = readResource('/contacts/categories', () => late.promise);
  setResourceStoreAccount('2');
  late.resolve({ data: ['alice-secret'], fromCache: false });
  await assert.rejects(() => pending, (err) => isAbortError(err));
  assert.equal(peekResource('/contacts'), undefined);
  assert.equal(peekResource('/contacts/categories'), undefined);
});

test('entries without an owner are cleared when an account id becomes known', async () => {
  reset();
  await seed('/contacts', ['anon']);
  setResourceStoreAccount('7');
  assert.equal(peekResource('/contacts'), undefined);
});

test('a sign-out or another account in a second tab hides what this tab remembers', async () => {
  reset();
  /** @type {Map<string, string>} */
  const shared = new Map();
  const before = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
    getItem: (/** @type {string} */ k) => shared.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => shared.set(k, v),
    removeItem: (/** @type {string} */ k) => shared.delete(k),
  } });
  try {
    setResourceStoreAccount('1');
    await seed('/contacts', ['one']);
    assert.deepEqual(peekResource('/contacts'), ['one']);
    shared.clear(); // the other tab signed out
    assert.equal(peekResource('/contacts'), undefined);
    shared.set('yuvomi:account', '2'); // and someone else signed in there
    assert.equal(peekResource('/contacts'), undefined);

    // The session cookie is shared: what this tab reads now belongs to account 2.
    await seed('/contacts', ['two']);
    /** @type {(value: any) => void} */
    let answer = () => {};
    const late = readResource('/preferences', () => new Promise((resolve) => { answer = resolve; }));
    shared.set('yuvomi:account', '1'); // account 1 signs in again over there
    answer({ data: 'of two', fromCache: false });
    await late;
    assert.deepEqual(peekResource('/contacts'), ['one'], 'not the list of account 2');
    assert.equal(peekResource('/preferences'), undefined, 'nor an answer asked for while account 2 was signed in');
  } finally {
    clearResourceStore();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: before });
  }
});

test('real api.ts wires writes, logout (even offline), 401 expiry and account switch into the resource store', async () => {
  reset();
  mockFetch = (url) => {
    if (url === '/api/v1/auth/me') return mockResponse(200, { user: { id: 10 }, csrfToken: 'tok1' });
    return mockResponse(200, { data: { ok: true } });
  };
  await auth.me();
  await seed('/preferences', 'DE');
  await seed('/contacts/categories', 'cats');

  // Successful api.put('/preferences') drops /preferences only.
  await api.put('/preferences', { region: 'AT' });
  assert.equal(peekResource('/preferences'), undefined);
  assert.equal(peekResource('/contacts/categories'), 'cats');

  // Offline logout failure still clears the store.
  mockFetch = () => Promise.reject(new TypeError('offline'));
  await assert.rejects(() => auth.logout(), (/** @type {any} */ err) => err?.name === 'ApiError' && err?.status === 0);
  assert.equal(peekResource('/contacts/categories'), undefined);

  // 401 on a session endpoint clears the store.
  await seed('/contacts/categories', 'cats');
  mockFetch = () => mockResponse(401, { error: 'expired' });
  await assert.rejects(() => api.get('/contacts'));
  assert.equal(peekResource('/contacts/categories'), undefined);

  // Direct account switch via /auth/me clears the store and rejects the pre-switch request.
  mockFetch = () => mockResponse(200, { user: { id: 10 } });
  await auth.me();
  const late = deferred();
  const pending = readResource('/auth/users', () => late.promise);
  mockFetch = () => mockResponse(200, { user: { id: 20 } });
  await auth.me();
  late.resolve({ data: [{ id: 10 }], fromCache: false });
  await assert.rejects(() => pending, (err) => isAbortError(err));
  assert.equal(peekResource('/auth/users'), undefined);
});

test('yuvomi:write window event invalidates matching resource keys', async () => {
  reset();
  await seed('/contacts/categories', 'v1');
  window.dispatchEvent(/** @type {any} */ (new FakeCustomEvent('yuvomi:write', { detail: { path: '/contacts/categories/family' } })));
  assert.equal(peekResource('/contacts/categories'), undefined);
});

test('the auth:expired window event clears the store, whoever dispatches it', async () => {
  reset();
  await seed('/preferences', 'old');
  window.dispatchEvent(/** @type {any} */ (new FakeCustomEvent('auth:expired')));
  assert.equal(peekResource('/preferences'), undefined);
});

test('real api.ts: a session found expired while renewing the CSRF token clears the store', async () => {
  reset();
  await seed('/preferences', 'old');
  mockFetch = (url) => (url === '/api/v1/auth/me'
    ? mockResponse(401, {})
    : mockResponse(403, { reason: 'csrf_invalid' }));
  await assert.rejects(() => api.put('/contacts/1', {}), (/** @type {any} */ err) => err?.status === 401);
  assert.equal(peekResource('/preferences'), undefined);
});
