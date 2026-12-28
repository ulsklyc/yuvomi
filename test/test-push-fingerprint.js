/**
 * Der Push-Fingerabdruck an den Anfragen, die eine Anmeldung aendern (#3311,
 * `public/api.ts` und `public/utils/push-fingerprint.ts`), gefahren am echten
 * API-Client: gefragt wird nur bei einer Aenderung am eigenen Konto. Dass jede
 * Serverroute mit dem Header in SIGN_IN_CHANGE_PATH steht, haelt test:push.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-push-fingerprint.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** @type {(url: string, opts?: any) => Promise<any>} */
let mockFetch = async () => { throw new Error('kein fetch erwartet'); };
Object.assign(globalThis, {
  window: { dispatchEvent() {}, addEventListener() {} },
  document: { cookie: '', documentElement: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} } } },
  CustomEvent: class {},
  fetch: (/** @type {string} */ url, /** @type {any} */ opts) => mockFetch(url, opts),
});
/** @param {number} status @param {object} body */
const mockResponse = async (status, body) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => body });

const { api, auth } = await import('../public/api.js');

// #3311: der Fingerabdruck dieses Geraets nimmt es von der Meldung an das EIGENE
// Konto aus; bei einem fremden Konto liest der Server ihn nicht. Die Frage nach
// dem Abo wartet bis zu 250 ms - die zahlt eine Admin-Aenderung sonst umsonst.
test('#3311: nur eine Aenderung am eigenen Konto fragt nach dem Push-Abo', async () => {
  const HEADER = 'X-Push-Subscription-Fingerprint';
  const saved = Object.getOwnPropertyDescriptor(globalThis.navigator, 'serviceWorker');
  let lookups = 0;
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => { lookups += 1; return { pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example/1' }) } }; } },
  });
  /** @param {() => Promise<any>} call @returns {Promise<{ lookups: number, sent: boolean }>} */
  const probe = async (call) => {
    lookups = 0;
    let sent = false;
    mockFetch = (/** @type {string} */ _url, /** @type {any} */ opts) => { sent ||= Boolean(opts?.headers?.[HEADER]); return mockResponse(200, {}); };
    await call();
    return { lookups, sent };
  };
  const asks = { lookups: 1, sent: true };
  const quiet = { lookups: 0, sent: false };
  /** @param {number} id */
  const signedInAs = (id) => { mockFetch = () => mockResponse(200, { user: { id } }); };
  try {
    await probe(() => auth.logout());
    assert.deepEqual(await probe(() => api.patch('/auth/users/7', {})), asks, 'ohne bekanntes eigenes Konto bleibt die Frage');
    for (const [name, signIn] of /** @type {[string, () => Promise<any>][]} */ ([
      ['/auth/me', () => auth.me()],
      ['Passwort', () => auth.login('u', 'p')],
      ['zweiter Faktor', () => auth.verifyTwoFactor('123456')],
      ['Passkey', () => auth.loginWithPasskey({})],
    ])) {
      await probe(() => auth.logout());
      signedInAs(7);
      await signIn();
      assert.deepEqual(await probe(() => api.patch('/auth/users/7', {})), asks, `${name}: das eigene Konto`);
      assert.deepEqual(await probe(() => api.post('/auth/users/7/devices/sign-out', {})), asks, `${name}: die eigenen Geraete`);
      assert.deepEqual(await probe(() => api.patch('/auth/users/70', {})), quiet, `${name}: ein fremdes Konto`);
      assert.deepEqual(await probe(() => api.post('/auth/users/8/devices/sign-out', {})), quiet, `${name}: fremde Geraete`);
      assert.deepEqual(await probe(() => api.patch('/auth/me/password', {})), asks, `${name}: das eigene Passwort`);
    }
    // Die Antwort auf eine fremde Aenderung traegt auch ein `user` - es ist nicht das eigene.
    signedInAs(8);
    await api.patch('/auth/users/8', {});
    assert.deepEqual(await probe(() => api.patch('/auth/users/8', {})), quiet, 'eine fremde Antwort wird nicht zum eigenen Konto');
    // Sitzungsende: danach meldet sich vielleicht jemand anderes an.
    mockFetch = () => mockResponse(401, {});
    await assert.rejects(() => api.get('/tasks'));
    assert.deepEqual(await probe(() => api.patch('/auth/users/8', {})), asks, 'nach dem Sitzungsende ist kein Konto mehr bekannt');
  } finally {
    if (saved) Object.defineProperty(globalThis.navigator, 'serviceWorker', saved);
    else delete /** @type {any} */ (globalThis.navigator).serviceWorker;
  }
});
