/**
 * Tests: Fingerabdruck des Push-Abos an users/:id (public/api.js, #3311)
 * `users/:id` liest den Header nur am eigenen Konto. Ein Admin, der ein anderes
 * Mitglied speichert, wartet darum nicht auf den Service Worker.
 * Ausfuehren: npm run test:api-fingerprint
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Abmelden raeumt auch die Haushaltsgroesse an der Wurzel ab.
globalThis.window = /** @type {any} */ ({ dispatchEvent() {}, addEventListener() {} });
globalThis.document = /** @type {any} */ ({ cookie: '', documentElement: { classList: { toggle() {}, remove() {} } } });

/** @type {(url: string, options: any) => Promise<any>} */
let _mockFetch;
globalThis.fetch = /** @type {any} */ ((/** @type {string} */ url, /** @type {any} */ options) => _mockFetch(url, options));

/** @param {number} status @param {object} body */
function mockResponse(status, body) {
  return Promise.resolve({ status, ok: status < 300, headers: { get: () => null }, json: async () => body });
}

const { api, auth } = await import('../public/api.js');

test('#3311: an users/:id geht der Fingerabdruck nur beim eigenen Konto', async () => {
  let lookups = 0;
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: { getRegistration: async () => {
      lookups += 1;
      return { pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example.com/own' }) } };
    } } },
  });
  let me = 1;
  /** @type {string | null} */
  let sent = null;
  _mockFetch = (url, options) => {
    sent = options.headers['X-Push-Subscription-Fingerprint'] ?? null;
    return mockResponse(200, /\/auth\/(me|login)$/.test(url) ? { user: { id: me } } : { user: { id: 7 } });
  };
  const carries = async (/** @type {() => Promise<unknown>} */ request) => {
    const earlier = lookups;
    sent = null;
    await request();
    assert.equal(lookups > earlier, sent !== null, 'ohne Header wird auch nicht gesucht');
    return sent !== null;
  };
  const edit = (/** @type {number} */ id) => () => api.patch(`/auth/users/${id}`, {});
  const signOut = (/** @type {number} */ id) => () => api.post(`/auth/users/${id}/devices/sign-out`, {});
  try {
    await auth.logout();
    assert.equal(await carries(edit(7)), true, 'eigenes Konto unbekannt: wie bisher');

    await auth.me();
    // Die Antwort ueber ein anderes Konto aendert nicht, wer ich bin.
    await api.post('/auth/users', {});
    assert.equal(await carries(edit(7)), false, 'fremdes Konto');
    assert.equal(await carries(signOut(7)), false, 'fremdes Konto abmelden');
    assert.equal(await carries(edit(1)), true, 'eigenes Konto');
    assert.equal(await carries(signOut(1)), true, 'eigene Geraete abmelden');
    assert.equal(await carries(() => api.patch('/auth/me/password', {})), true, 'andere Wege unveraendert');

    me = 7;
    await auth.login('other', 'pw');
    assert.equal(await carries(edit(7)), true, 'nach dem Anmelden gilt das neue Konto');
    assert.equal(await carries(edit(1)), false);

    _mockFetch = () => mockResponse(401, {});
    await assert.rejects(() => api.get('/tasks'));
    _mockFetch = (url, options) => {
      sent = options.headers['X-Push-Subscription-Fingerprint'] ?? null;
      return mockResponse(200, {});
    };
    assert.equal(await carries(edit(1)), true, 'Sitzung vorbei: wieder unbekannt');
  } finally {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
    else delete /** @type {any} */ (globalThis).navigator;
  }
});
