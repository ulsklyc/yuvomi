/**
 * The outbox of the pantry page (#3339/3, `public/pages/pantry/outbox.ts`)
 * where it stands without the page: the stock a parked step expects after its
 * booking is the one the server books (shiftQuantity, measured against its own
 * SQL expression), and the end of a session takes the parked steps with it.
 * The parking and deciding themselves run in test-pantry-take.js, section 6.
 */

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
const BUTTER_ID = 7;
const O = /** @type {any} */ (await import('../public/pages/pantry/outbox.ts'));

test('#3339/3: the end of the session (logout, expiry, the next user) takes the parked steps with it', async () => {
  const util = await import('../public/utils/pantry-outbox.js').catch(() => null);
  assert.ok(util && typeof util.forgetParkedSteps === 'function', 'utils/pantry-outbox.js forgets the outbox');
  storage.set(OUTBOX, JSON.stringify([{ batch: BUTTER_ID, notice: true, at: 1, user: 4 }]));
  storage.set('yuvomi:other', 'stays');
  util.forgetParkedSteps();
  assert.equal(storage.has(OUTBOX), false);
  assert.equal(storage.get('yuvomi:other'), 'stays');
  // Both ways out of a session run through forgetSessionState() (router.js).
  const { readFileSync } = await import('node:fs');
  const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  const body = router.slice(router.indexOf('function forgetSessionState() {'));
  assert.match(body.slice(0, body.indexOf('\n}\n')), /\bforgetParkedSteps\(\);/, 'forgetSessionState() forgets the parked steps');
  storage.clear();
});

test('#3339/3: the stock a booking leaves, as the client reckons it, is the one the server books (shiftQuantity)', async () => {
  const { readFileSync } = await import('node:fs');
  const route = readFileSync(new URL('../server/routes/pantry.js', import.meta.url), 'utf8');
  const shift = route.slice(route.indexOf('function shiftQuantity('));
  const sql = /UPDATE pantry_items SET quantity = (.+?) WHERE id = \?/.exec(shift.slice(0, shift.indexOf('\n}\n')));
  assert.ok(sql, 'the booking expression of shiftQuantity is found');
  // The route normalizes the amount with the shared function before it books.
  assert.equal(route.match(/shiftQuantity\([^\n]*normalizePantryQuantity\(req\.body\.amount, \{ fallback: 0 \}\)\)/g)?.length, 2, 'take and undo normalize the amount');
  // The server's own driver (its SQLite rounds); the package ships no types.
  const driver = 'better-sqlite3-multiple-ciphers';
  const { default: Database } = /** @type {any} */ (await import(driver));
  const { MAX_PANTRY_QUANTITY, normalizePantryQuantity } = await import('../public/shared/pantry-units.js');
  const db = new Database(':memory:');
  const book = db.prepare(`SELECT ${sql[1]} AS q FROM (SELECT ? AS quantity)`);
  /** @param {number} base @param {'take' | 'undo'} kind @param {number} amount */
  const check = (base, kind, amount) => {
    // What the route does: the amount through normalizePantryQuantity, the stock as stored (on the grid).
    const n = normalizePantryQuantity(amount, { fallback: 0 });
    const server = book.get(MAX_PANTRY_QUANTITY, kind === 'take' ? -n : n, base).q;
    const client = O.stockAfterBooking({ batch: 1, base, net: 0, booking: { kind, amount }, at: 0, user: null });
    assert.equal(client, server, `${base} ${kind} ${amount}`);
  };
  try {
    // 0, the cap, rounding at .005 (in the amount, where it can arrive), binary noise.
    for (const [base, kind, amount] of /** @type {Array<[number, 'take' | 'undo', number]>} */ ([
      [0, 'take', 5], [3, 'take', 3], [2, 'take', 2.5], [0, 'undo', 0.01], [MAX_PANTRY_QUANTITY, 'undo', 1],
      [MAX_PANTRY_QUANTITY - 0.5, 'undo', 2], [MAX_PANTRY_QUANTITY - 0.01, 'undo', 0.005], [1, 'take', 1.005],
      [2.68, 'undo', 2.675], [0.01, 'take', 0.005], [0.02, 'take', 0.015], [10.01, 'undo', 0.335],
      [0.1, 'undo', 0.2], [0.3, 'take', 0.1], [1.1, 'take', 1.09], [250, 'take', 30], [100, 'take', 99.995],
    ])) check(base, kind, amount);
    // A deterministic sweep over the grid: every base and amount of two decimals the store can hold.
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let k = 0; k < 5000; k++) {
      const base = Math.round(next() * (k % 2 ? 1000 : 3) * 100) / 100;
      const amount = Math.round(next() * (k % 3 ? 300 : 3) * 1000) / 1000;
      check(base, k % 2 ? 'take' : 'undo', amount);
    }
  } finally {
    db.close();
  }
});
