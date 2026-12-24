/**
 * Test: shared/account-scoped-storage.ts (#3588).
 *
 * The per-account localStorage key and the migration of a value left under
 * the old, un-namespaced key when a module moves to this scheme - used by
 * tasks/filters-store.ts, calendar/filters-sheet.ts, calendar/overlays.ts and
 * schedule/state.ts for the personal choices a shared device must not hand
 * from one signed-in account to the next.
 *
 * Run: npm run test:account-scoped-storage
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountScopedKey, migrateLegacyAccountKey } from '../public/shared/account-scoped-storage.ts';

/** @returns {Storage} */
function fakeStorage() {
  const store = new Map();
  return /** @type {Storage} */ (/** @type {unknown} */ ({
    getItem: (/** @type {string} */ k) => (store.has(k) ? store.get(k) : null),
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => { store.set(k, String(v)); },
    removeItem: (/** @type {string} */ k) => { store.delete(k); },
  }));
}

test('accountScopedKey: null/undefined userId stays un-namespaced (no account signed in)', () => {
  assert.equal(accountScopedKey('yuvomi:thing', null), null);
  assert.equal(accountScopedKey('yuvomi:thing', undefined), null);
});

test('accountScopedKey: a real id is appended to the base key', () => {
  assert.equal(accountScopedKey('yuvomi:thing', 7), 'yuvomi:thing:7');
  assert.equal(accountScopedKey('yuvomi:thing', '7'), 'yuvomi:thing:7');
});

test('accountScopedKey: two different accounts never collide', () => {
  assert.notEqual(accountScopedKey('yuvomi:thing', 1), accountScopedKey('yuvomi:thing', 2));
});

test('migrateLegacyAccountKey: a value left by a previous account moves to the signed-in one, once', () => {
  globalThis.localStorage = fakeStorage();
  localStorage.setItem('yuvomi:thing', 'left-behind-by-whoever-used-this-device-before');
  migrateLegacyAccountKey('yuvomi:thing', 'yuvomi:thing:7');
  assert.equal(localStorage.getItem('yuvomi:thing:7'), 'left-behind-by-whoever-used-this-device-before');
  assert.equal(localStorage.getItem('yuvomi:thing'), null, 'the legacy key is consumed, not just copied - it must not also apply to the next account');
});

test('migrateLegacyAccountKey: the account\'s own value wins over an old legacy one', () => {
  globalThis.localStorage = fakeStorage();
  localStorage.setItem('yuvomi:thing', 'legacy-value');
  localStorage.setItem('yuvomi:thing:7', 'already-has-its-own-value');
  migrateLegacyAccountKey('yuvomi:thing', 'yuvomi:thing:7');
  assert.equal(localStorage.getItem('yuvomi:thing:7'), 'already-has-its-own-value');
  assert.equal(localStorage.getItem('yuvomi:thing'), null, 'the legacy key is dropped either way, so it cannot leak to a different account next');
});

test('migrateLegacyAccountKey: nothing to migrate is a no-op', () => {
  globalThis.localStorage = fakeStorage();
  migrateLegacyAccountKey('yuvomi:thing', 'yuvomi:thing:7');
  assert.equal(localStorage.getItem('yuvomi:thing:7'), null);
});

test('migrateLegacyAccountKey: without a signed-in account (ownKey null), the legacy value is left alone', () => {
  globalThis.localStorage = fakeStorage();
  localStorage.setItem('yuvomi:thing', 'legacy-value');
  migrateLegacyAccountKey('yuvomi:thing', null);
  assert.equal(localStorage.getItem('yuvomi:thing'), 'legacy-value');
});
