/**
 * Tests: shared resource store (public/utils/resource-store.ts) and its wiring
 * into public/api.ts.
 *
 * Covers Stage 1 of #1806:
 * - Instant cached hit with quiet background refresh
 * - Cached vs fresh distinction (including SW offline cache)
 * - Concurrent request deduplication (cold, warm, and { fresh: true })
 * - Central write invalidation (direct API writes, yuvomi:write, aliases, in-flight write race)
 * - Sign-out and account-change safety (epoch clearing + late pre-logout response ignored)
 * - Caller AbortSignal unsubscribing background callbacks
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

const store = await import('../public/utils/resource-store.ts');
const { api, auth, isAbortError } = await import('../public/api.ts');

const {
  readResource,
  invalidateResource,
  invalidateResourcePrefix,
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

test('cold read fetches once and marks result fresh; second read returns cached immediately and refreshes quietly', async () => {
  reset();
  let calls = 0;
  const secondFetch = deferred();
  const fetcher = () => {
    calls += 1;
    if (calls === 1) return Promise.resolve({ data: { data: [{ key: 'a' }] }, fromCache: false });
    return secondFetch.promise;
  };

  const first = await readResource('/contacts/categories', fetcher);
  assert.deepEqual(first, { data: { data: [{ key: 'a' }] }, fromCache: false });
  assert.equal(calls, 1);

  /** @type {any[]} */
  const refreshed = [];
  // Must resolve immediately with the cached entry before secondFetch settles.
  const second = await readResource('/contacts/categories', fetcher, {
    onFresh: (data) => refreshed.push(data),
  });
  assert.deepEqual(second, { data: { data: [{ key: 'a' }] }, fromCache: true });
  assert.equal(calls, 2, 'quiet background refresh starts immediately');
  assert.deepEqual(refreshed, [], 'onFresh has not fired while background fetch is pending');

  secondFetch.resolve({ data: { data: [{ key: 'a' }, { key: 'b' }] }, fromCache: false });
  await flush();
  assert.deepEqual(refreshed, [{ data: [{ key: 'a' }, { key: 'b' }] }]);

  const third = await readResource('/contacts/categories', () => Promise.resolve({ data: { data: [{ key: 'c' }] }, fromCache: false }));
  assert.deepEqual(third, { data: { data: [{ key: 'a' }, { key: 'b' }] }, fromCache: true });
  await flush();
});

test('SW offline cached answer stays marked fromCache, never overwrites fresh entry, and never fires onFresh', async () => {
  reset();
  const coldSw = await readResource('/contacts/categories', () => Promise.resolve({
    data: { data: [{ key: 'sw' }] },
    fromCache: true,
  }));
  assert.deepEqual(coldSw, { data: { data: [{ key: 'sw' }] }, fromCache: true });

  // A subsequent real fresh response upgrades the entry to fresh.
  const fresh = await readResource('/contacts/categories', () => Promise.resolve({
    data: { data: [{ key: 'fresh' }] },
    fromCache: false,
  }), { fresh: true });
  assert.deepEqual(fresh, { data: { data: [{ key: 'fresh' }] }, fromCache: false });

  // A later SW offline-cached response must not downgrade the fresh entry or call onFresh.
  /** @type {any[]} */
  const onFreshCalls = [];
  const warm = await readResource('/contacts/categories', () => Promise.resolve({
    data: { data: [{ key: 'stale-sw' }] },
    fromCache: true,
  }), { onFresh: (d) => onFreshCalls.push(d) });
  await flush();
  assert.deepEqual(warm, { data: { data: [{ key: 'fresh' }] }, fromCache: true });
  assert.deepEqual(onFreshCalls, [], 'SW cached answer must not fire onFresh');

  const after = await readResource('/contacts/categories', () => Promise.resolve({
    data: { data: [{ key: 'next' }] },
    fromCache: false,
  }));
  assert.deepEqual(after, { data: { data: [{ key: 'fresh' }] }, fromCache: true });
  await flush();
});

test('concurrent cold and warm requests for the same key deduplicate into a single in-flight fetch', async () => {
  reset();
  const firstFetch = deferred();
  let calls = 0;
  const fetcher = () => {
    calls += 1;
    return firstFetch.promise;
  };

  const p1 = readResource('/contacts/meta', fetcher);
  const p2 = readResource('/contacts/meta', fetcher);
  assert.equal(calls, 1, 'concurrent cold callers share one request');

  firstFetch.resolve({ data: { data: { categoryColors: ['teal'] } }, fromCache: false });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { data: { data: { categoryColors: ['teal'] } }, fromCache: false });
  assert.deepEqual(r2, { data: { data: { categoryColors: ['teal'] } }, fromCache: false });

  // Concurrent warm refresh + { fresh: true } caller share one background fetch.
  const secondFetch = deferred();
  const warmFetcher = () => {
    calls += 1;
    return secondFetch.promise;
  };
  /** @type {any[]} */
  const freshA = [];
  /** @type {any[]} */
  const freshB = [];
  const w1 = await readResource('/contacts/meta', warmFetcher, { onFresh: (d) => freshA.push(d) });
  const w2 = await readResource('/contacts/meta', warmFetcher, { onFresh: (d) => freshB.push(d) });
  const forced = readResource('/contacts/meta', warmFetcher, { fresh: true });
  assert.equal(calls, 2, 'warm callers and fresh:true share the single in-flight request');
  assert.equal(w1.fromCache, true);
  assert.equal(w2.fromCache, true);

  secondFetch.resolve({ data: { data: { categoryColors: ['rose'] } }, fromCache: false });
  const forcedRes = await forced;
  await flush();
  assert.deepEqual(forcedRes, { data: { data: { categoryColors: ['rose'] } }, fromCache: false });
  assert.deepEqual(freshA, [{ data: { categoryColors: ['rose'] } }]);
  assert.deepEqual(freshB, [{ data: { categoryColors: ['rose'] } }]);
});

test('invalidation clears matching keys, respects prefix boundaries, and handles user/profile aliases', async () => {
  reset();
  const seed = async (/** @type {string} */ key, /** @type {unknown} */ value) => {
    await readResource(key, () => Promise.resolve({ data: value, fromCache: false }));
  };
  await seed('/contacts/categories', 'cats');
  await seed('/contacts/meta', 'meta');
  await seed('/preferences', 'prefs');
  await seed('/auth/users', 'users');
  await seed('/family/members', 'members');

  // Writing a single contact must NOT invalidate /contacts/categories or /contacts/meta.
  invalidateResourcesForWrite('/contacts/42');
  assert.equal((await readResource('/contacts/categories', () => Promise.resolve({ data: 'new-cats', fromCache: false }))).data, 'cats');
  assert.equal((await readResource('/contacts/meta', () => Promise.resolve({ data: 'new-meta', fromCache: false }))).data, 'meta');
  await flush();

  // Category mutation invalidates /contacts/categories only.
  // (/contacts/meta quietly refreshed to 'new-meta' during the flush above.)
  invalidateResourcesForWrite('/contacts/categories/reorder');
  const cats = await readResource('/contacts/categories', () => Promise.resolve({ data: 'reordered', fromCache: false }));
  assert.deepEqual(cats, { data: 'reordered', fromCache: false });
  assert.deepEqual(await readResource('/contacts/meta', () => Promise.resolve({ data: 'other-meta', fromCache: false })), { data: 'new-meta', fromCache: true });
  await flush();

  // Preferences mutation with query string invalidates /preferences.
  invalidateResourcesForWrite('/preferences?source=settings');
  const prefs = await readResource('/preferences', () => Promise.resolve({ data: 'prefs-v2', fromCache: false }));
  assert.deepEqual(prefs, { data: 'prefs-v2', fromCache: false });

  // Profile change invalidates both /auth/users and /family/members.
  invalidateResourcesForWrite('/auth/me/profile');
  assert.deepEqual(await readResource('/auth/users', () => Promise.resolve({ data: 'users-v2', fromCache: false })), { data: 'users-v2', fromCache: false });
  assert.deepEqual(await readResource('/family/members', () => Promise.resolve({ data: 'members-v2', fromCache: false })), { data: 'members-v2', fromCache: false });

  // Explicit single-key and prefix invalidation.
  invalidateResource('/contacts/meta');
  assert.equal((await readResource('/contacts/meta', () => Promise.resolve({ data: 'meta-v2', fromCache: false }))).fromCache, false);
  invalidateResourcePrefix('/contacts/');
  assert.equal((await readResource('/contacts/categories', () => Promise.resolve({ data: 'cats-v3', fromCache: false }))).fromCache, false);
  assert.equal((await readResource('/contacts/meta', () => Promise.resolve({ data: 'meta-v3', fromCache: false }))).fromCache, false);
});

test('a write invalidation while a GET is in flight prevents the pre-write response from caching or firing onFresh', async () => {
  reset();
  await readResource('/contacts/categories', () => Promise.resolve({ data: ['old'], fromCache: false }));

  const preWrite = deferred();
  /** @type {any[]} */
  const refreshed = [];
  const cached = await readResource('/contacts/categories', () => preWrite.promise, {
    onFresh: (d) => refreshed.push(d),
  });
  assert.deepEqual(cached, { data: ['old'], fromCache: true });

  // Write happens BEFORE the in-flight GET returns.
  invalidateResourcesForWrite('/contacts/categories');
  preWrite.resolve({ data: ['stale-pre-write'], fromCache: false });
  await flush();

  assert.deepEqual(refreshed, [], 'stale pre-write refresh must not call onFresh');
  const next = await readResource('/contacts/categories', () => Promise.resolve({ data: ['post-write'], fromCache: false }));
  assert.deepEqual(next, { data: ['post-write'], fromCache: false });
});

test('a write invalidation while a cold GET is in flight does not cache the pre-write answer', async () => {
  reset();
  const cold = deferred();
  const pending = readResource('/contacts/categories', () => cold.promise);
  invalidateResourcesForWrite('/contacts/categories');
  cold.resolve({ data: ['pre-write'], fromCache: false });

  const result = await pending;
  assert.equal(result.fromCache, true, 'pre-write cold answer must not claim freshness');

  const next = await readResource('/contacts/categories', () => Promise.resolve({ data: ['post-write'], fromCache: false }));
  assert.deepEqual(next, { data: ['post-write'], fromCache: false });
});

test('sign-out clears cached data and ignores late pre-logout responses (epoch guard)', async () => {
  reset();
  setResourceStoreAccount('1');
  await readResource('/preferences', () => Promise.resolve({ data: { region: 'DE', owner: 'user1' }, fromCache: false }));

  const lateWarm = deferred();
  /** @type {any[]} */
  const lateFresh = [];
  await readResource('/preferences', () => lateWarm.promise, {
    onFresh: (d) => lateFresh.push(d),
  });

  const lateCold = deferred();
  const coldPromise = readResource('/auth/users', () => lateCold.promise);

  // Sign out while both requests are still in flight.
  clearResourceStore();

  lateWarm.resolve({ data: { region: 'DE', owner: 'user1-late' }, fromCache: false });
  lateCold.resolve({ data: [{ id: 1, name: 'User 1' }], fromCache: false });
  await assert.rejects(() => coldPromise, (err) => isAbortError(err));
  await flush();

  assert.deepEqual(lateFresh, [], 'late pre-logout refresh must not call onFresh');

  // Next user must start completely cold.
  setResourceStoreAccount('2');
  const nextPrefs = await readResource('/preferences', () => Promise.resolve({ data: { region: 'US', owner: 'user2' }, fromCache: false }));
  assert.deepEqual(nextPrefs, { data: { region: 'US', owner: 'user2' }, fromCache: false });
  const nextUsers = await readResource('/auth/users', () => Promise.resolve({ data: [{ id: 2, name: 'User 2' }], fromCache: false }));
  assert.deepEqual(nextUsers, { data: [{ id: 2, name: 'User 2' }], fromCache: false });
});

test('direct account change without logout clears cache and rejects late previous-account response', async () => {
  reset();
  setResourceStoreAccount('1');
  await readResource('/preferences', () => Promise.resolve({ data: { user: 'alice' }, fromCache: false }));

  // Same account keeps cache.
  setResourceStoreAccount('1');
  const stillAlice = await readResource('/preferences', () => deferred().promise);
  assert.deepEqual(stillAlice, { data: { user: 'alice' }, fromCache: true });

  const aliceLate = deferred();
  const aliceCold = readResource('/contacts/categories', () => aliceLate.promise);

  // Switch directly to account 2 (e.g., wall tablet sign-in without prior logout).
  setResourceStoreAccount('2');
  aliceLate.resolve({ data: ['alice-secret'], fromCache: false });
  await assert.rejects(() => aliceCold, (err) => isAbortError(err));

  const bobPrefs = await readResource('/preferences', () => Promise.resolve({ data: { user: 'bob' }, fromCache: false }));
  assert.deepEqual(bobPrefs, { data: { user: 'bob' }, fromCache: false });
  const bobCats = await readResource('/contacts/categories', () => Promise.resolve({ data: ['bob-cat'], fromCache: false }));
  assert.deepEqual(bobCats, { data: ['bob-cat'], fromCache: false });
});

test('unowned cached entries are cleared when an account id becomes known', async () => {
  reset();
  await readResource('/preferences', () => Promise.resolve({ data: { user: 'anon' }, fromCache: false }));
  setResourceStoreAccount('7');
  const next = await readResource('/preferences', () => Promise.resolve({ data: { user: 'member7' }, fromCache: false }));
  assert.deepEqual(next, { data: { user: 'member7' }, fromCache: false });
});

test('background refresh error keeps cached entry and notifies onError; cold error is not cached', async () => {
  reset();
  let shouldFail = true;
  await assert.rejects(() => readResource('/contacts/meta', () => (shouldFail ? Promise.reject(new Error('boom')) : Promise.resolve({ data: 'ok', fromCache: false }))));
  shouldFail = false;
  const recovered = await readResource('/contacts/meta', () => Promise.resolve({ data: 'ok', fromCache: false }));
  assert.deepEqual(recovered, { data: 'ok', fromCache: false });

  /** @type {unknown[]} */
  const errors = [];
  const cached = await readResource('/contacts/meta', () => Promise.reject(new Error('offline')), {
    onError: (err) => errors.push(err),
  });
  await flush();
  assert.deepEqual(cached, { data: 'ok', fromCache: true });
  assert.equal(errors.length, 1);

  const stillCached = await readResource('/contacts/meta', () => Promise.resolve({ data: 'later', fromCache: false }));
  assert.deepEqual(stillCached, { data: 'ok', fromCache: true });
  await flush();
});

test('aborted caller signal skips its background callbacks without cancelling shared refresh', async () => {
  reset();
  await readResource('/contacts/categories', () => Promise.resolve({ data: ['v1'], fromCache: false }));

  const bg = deferred();
  const ac = new AbortController();
  /** @type {any[]} */
  const abortedCalls = [];
  /** @type {any[]} */
  const liveCalls = [];
  await readResource('/contacts/categories', () => bg.promise, {
    signal: ac.signal,
    onFresh: (d) => abortedCalls.push(d),
  });
  await readResource('/contacts/categories', () => bg.promise, {
    onFresh: (d) => liveCalls.push(d),
  });
  ac.abort();
  bg.resolve({ data: ['v2'], fromCache: false });
  await flush();

  assert.deepEqual(abortedCalls, []);
  assert.deepEqual(liveCalls, [['v2']]);
});

test('real api.ts wires writes, logout (even offline), 401 expiry and account switch into the resource store', async () => {
  reset();
  mockFetch = (url) => {
    if (url === '/api/v1/auth/me') return mockResponse(200, { user: { id: 10 }, csrfToken: 'tok1' });
    return mockResponse(200, { data: { ok: true } });
  };
  await auth.me();
  await readResource('/preferences', () => Promise.resolve({ data: { region: 'DE' }, fromCache: false }));
  await readResource('/contacts/categories', () => Promise.resolve({ data: [{ key: 'family' }], fromCache: false }));

  // Successful api.put('/preferences') invalidates /preferences only.
  await api.put('/preferences', { region: 'AT' });
  assert.equal((await readResource('/preferences', () => Promise.resolve({ data: { region: 'AT' }, fromCache: false }))).fromCache, false);
  assert.equal((await readResource('/contacts/categories', () => Promise.resolve({ data: [{ key: 'other' }], fromCache: false }))).fromCache, true);
  await flush();

  // Offline logout failure still clears the store.
  mockFetch = () => Promise.reject(new TypeError('offline'));
  await assert.rejects(() => auth.logout(), (/** @type {any} */ err) => err?.name === 'ApiError' && err?.status === 0);
  assert.equal((await readResource('/contacts/categories', () => Promise.resolve({ data: [{ key: 'fresh-after-logout' }], fromCache: false }))).fromCache, false);

  // 401 on a session endpoint clears the store.
  mockFetch = () => mockResponse(401, { error: 'expired' });
  await assert.rejects(() => api.get('/contacts'));
  assert.equal((await readResource('/contacts/categories', () => Promise.resolve({ data: [{ key: 'fresh-after-401' }], fromCache: false }))).fromCache, false);

  // Direct account switch via /auth/me clears the store and rejects late pre-switch request.
  mockFetch = () => mockResponse(200, { user: { id: 10 } });
  await auth.me();
  const late = deferred();
  const pending = readResource('/auth/users', () => late.promise);
  mockFetch = () => mockResponse(200, { user: { id: 20 } });
  await auth.me();
  late.resolve({ data: [{ id: 10 }], fromCache: false });
  await assert.rejects(() => pending, (err) => isAbortError(err));
  assert.deepEqual(
    await readResource('/auth/users', () => Promise.resolve({ data: [{ id: 20 }], fromCache: false })),
    { data: [{ id: 20 }], fromCache: false },
  );
});

test('yuvomi:write window event invalidates matching resource keys', async () => {
  reset();
  await readResource('/contacts/categories', () => Promise.resolve({ data: ['v1'], fromCache: false }));
  window.dispatchEvent(/** @type {any} */ (new FakeCustomEvent('yuvomi:write', { detail: { path: '/contacts/categories/family' } })));
  const next = await readResource('/contacts/categories', () => Promise.resolve({ data: ['v2'], fromCache: false }));
  assert.deepEqual(next, { data: ['v2'], fromCache: false });
});

test('the auth:expired window event clears the store, whoever dispatches it', async () => {
  reset();
  await readResource('/preferences', () => Promise.resolve({ data: 'old', fromCache: false }));
  window.dispatchEvent(/** @type {any} */ (new FakeCustomEvent('auth:expired')));
  const next = await readResource('/preferences', () => Promise.resolve({ data: 'new', fromCache: false }));
  assert.deepEqual(next, { data: 'new', fromCache: false });
});

test('real api.ts: a session found expired while renewing the CSRF token clears the store', async () => {
  reset();
  await readResource('/preferences', () => Promise.resolve({ data: 'old', fromCache: false }));
  mockFetch = (url) => (url === '/api/v1/auth/me'
    ? mockResponse(401, {})
    : mockResponse(403, { reason: 'csrf_invalid' }));
  await assert.rejects(() => api.put('/contacts/1', {}), (/** @type {any} */ err) => err?.status === 401);
  const next = await readResource('/preferences', () => Promise.resolve({ data: 'new', fromCache: false }));
  assert.deepEqual(next, { data: 'new', fromCache: false });
});
