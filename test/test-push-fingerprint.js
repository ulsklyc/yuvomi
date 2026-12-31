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

// Der Server kann ein Abo verlieren (410 vom Push-Dienst, eingespielte Sicherung), das der Browser noch
// kennt. Dann bleibt das Geraet still, obwohl der Schalter "aktiv" zeigt.
/**
 * Ein Geraet mit Push; der Schluessel des Servers ist 1,2,3. `key`: der Schluessel, mit dem der Browser
 * sein Abo angelegt hat, `null` ohne Abo.
 * @param {{ permission?: string, key?: number[] | null }} device
 * @param {(push: typeof import('../public/push.ts'), log: string[]) => unknown} fn
 */
async function withDevice({ permission = 'granted', key = [1, 2, 3] }, fn) {
  /** @type {string[]} */
  const log = [];
  const subscription = (/** @type {string} */ endpoint, /** @type {number[]} */ bytes) => ({
    endpoint, options: { applicationServerKey: Uint8Array.from(bytes).buffer },
    toJSON: () => ({ endpoint }), unsubscribe: async () => { log.push(`Browser gibt ${endpoint} auf`); },
  });
  const pushManager = {
    getSubscription: async () => (key ? subscription('alt', key) : null),
    subscribe: async (/** @type {any} */ { applicationServerKey: bytes }) => { log.push(`Browser abonniert mit ${[...bytes]}`); return subscription('neu', [...bytes]); },
  };
  const g = /** @type {any} */ (globalThis);
  const saved = Object.getOwnPropertyDescriptor(g.navigator, 'serviceWorker');
  Object.defineProperty(g.navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }) } });
  g.Notification = { permission, requestPermission: () => { log.push('fragt nach der Erlaubnis'); return permission; } };
  Object.assign(g.window, { Notification: g.Notification, PushManager: class {} });
  g.__apiStub = {
    get: async () => ({ data: { key: 'AQID' } }),
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { log.push(`${path} ${body.endpoint}`); return { data: null }; },
  };
  try {
    await fn(await import('../public/push.ts'), log);
  } finally {
    if (saved) Object.defineProperty(g.navigator, 'serviceWorker', saved);
    else delete g.navigator.serviceWorker;
    delete g.__apiStub;
    delete g.Notification;
    delete g.window.Notification;
    delete g.window.PushManager;
  }
}

test('ein Abo, das der Browser kennt, wird bei jedem Start beim Server nachgemeldet', async () => {
  await withDevice({}, async ({ initPush, isPushSubscribed }, log) => {
    await initPush();
    assert.deepEqual(log, ['/push/subscribe alt']);
    assert.equal(isPushSubscribed(), true);
  });
  await withDevice({ key: null }, async ({ initPush }, log) => {
    await initPush();
    assert.deepEqual(log, [], 'ohne Abo wird keines angelegt: das bleibt der Schalter');
  });
  await withDevice({ permission: 'default' }, async ({ initPush }, log) => {
    await initPush();
    assert.deepEqual(log, [], 'ohne Erlaubnis meldet sich nichts nach');
  });
});

test('die Reparatur ersetzt ein Abo mit fremdem Schluessel, behaelt ein passendes und fragt nie nach der Erlaubnis', async () => {
  const cases = /** @type {[Parameters<typeof withDevice>[0], boolean, string[]][]} */ ([
    [{ key: [9, 9, 9] }, true, ['/push/unsubscribe alt', 'Browser gibt alt auf', 'Browser abonniert mit 1,2,3', '/push/subscribe neu']],
    [{}, true, ['/push/subscribe alt']],
    [{ key: null }, true, ['Browser abonniert mit 1,2,3', '/push/subscribe neu']],
    [{ permission: 'default' }, false, []],
  ]);
  for (const [device, repaired, calls] of cases) {
    await withDevice(device, async ({ repairPush }, log) => {
      assert.equal(await repairPush(), repaired);
      assert.deepEqual(log, calls, JSON.stringify(device));
    });
  }
});
