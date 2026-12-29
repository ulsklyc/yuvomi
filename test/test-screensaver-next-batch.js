/**
 * Test: the photo screensaver loads a new batch once the current one has been shown (#3865)
 * Purpose: The slide after the last photo of a batch asks /screensaver/photos again and goes on
 *          with the answer. A batch of fewer than 30 photos goes round until ten minutes have passed. A failed or empty answer keeps the current batch for another full
 *          round, a slow one keeps the current photo up, and one that arrives after the
 *          screensaver was closed changes nothing. Caption and clock keep moving across batches.
 * Run: npm run test:screensaver-idle
 */

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const SLIDE_MS = 20_000;
const IDLE_MS = 300_000;
/** @type {Record<string, Function[]>} */
const listeners = {};
/** @type {any[]} */
const requests = [];

/**
 * @param {string} tag
 * @returns {any}
 */
function makeElement(tag) {
  return {
    tag,
    className: '',
    dataset: {},
    children: [],
    classList: { add() {}, remove() {} },
    setAttribute() {},
    append(/** @type {any[]} */ ...nodes) { this.children.push(...nodes); },
    remove() {},
  };
}

const body = {
  children: /** @type {any[]} */ ([]),
  append(/** @type {any} */ node) {
    this.children.push(node);
    node.remove = () => { this.children = this.children.filter((child) => child !== node); };
  },
};

const flush = () => new Promise((resolve) => setImmediate(resolve));
const overlay = () => body.children.find((node) => node.className === 'photo-screensaver');
const shownId = () => decodeURIComponent(overlay().children.find((/** @type {any} */ node) => node.tag === 'img').src.split('/').pop());
const batch = (/** @type {string[]} */ ...ids) => ({ data: { enabled: true, photos: ids.map((id) => ({ id })) } });
const ids = (/** @type {string} */ name) => Array.from({ length: 30 }, (_, i) => `${name}${i}`);
const full = (/** @type {string} */ name) => batch(...ids(name));
const gesture = () => {
  for (const handler of listeners.pointerdown) handler({ preventDefault() {}, stopImmediatePropagation() {} });
};

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
mock.method(Math, 'random', () => 0);
globalThis.window = /** @type {any} */ ({
  addEventListener: (/** @type {string} */ name, /** @type {Function} */ handler) => { (listeners[name] ||= []).push(handler); },
  yuvomi: { showToast() {} },
});
const pageRoot = {
  dataset: {},
  hasAttribute: () => false,
  getAttribute: () => null,
  setAttribute() {},
};
globalThis.document = /** @type {any} */ ({
  documentElement: pageRoot,
  body,
  hidden: false,
  createElement: makeElement,
  addEventListener() {},
  querySelectorAll: () => [],
});
globalThis.localStorage = /** @type {any} */ ({ getItem: () => null, setItem() {}, removeItem() {} });
globalThis.MutationObserver = /** @type {any} */ (class { observe() {} });
/** @type {any} */ (globalThis).__apiStub = {
  get: (/** @type {string} */ path) => new Promise((resolve, reject) => { requests.push({ path, resolve, reject }); }),
};

const component = await import('../public/components/photo-screensaver.ts');
component.armScreensaver();

/** @param {any} photos */
async function openWith(photos) {
  gesture();
  requests.length = 0;
  mock.timers.tick(IDLE_MS);
  assert.equal(requests.length, 1, 'the idle start asks for the first batch');
  requests[0].resolve(photos);
  await flush();
  assert.ok(overlay(), 'the screensaver is showing');
}

async function nextSlide() {
  mock.timers.tick(SLIDE_MS);
  await flush();
}

/** The slides of a batch after its first. @param {number} count @returns {Promise<string[]>} */
async function slides(count) {
  const shown = [];
  for (let i = 0; i < count; i += 1) {
    await nextSlide();
    shown.push(shownId());
  }
  return shown;
}

test('the slide after the last photo of a batch goes on with a new one', async () => {
  await openWith(full('a'));
  const first = [shownId(), ...await slides(29)];
  assert.deepEqual(first.sort(), ids('a').sort(), 'every photo is shown once');
  assert.equal(requests.length, 1, 'no new request while the batch is still running');

  const last = shownId();
  await nextSlide();
  assert.equal(requests.length, 2, 'the slide after the last photo asks for the next batch');
  assert.equal(requests[1].path, '/screensaver/photos');
  assert.equal(shownId(), last, 'the last photo stays up until the answer is there');
  requests[1].resolve(full('b'));
  await flush();
  const second = [shownId(), ...await slides(29)];
  assert.deepEqual(second.sort(), ids('b').sort(), 'every photo of the new batch is shown once');
  assert.equal(requests.length, 2);
  await nextSlide();
  assert.equal(requests.length, 3, 'and the new batch is followed by another');
  gesture();
});

test('a small batch goes round in full rounds for ten minutes before the next request', async () => {
  for (const [size, rounds] of [[1, 30], [7, 5], [20, 2], [30, 1], [45, 1]]) {
    await openWith(batch(...Array.from({ length: size }, (_, i) => `p${i}`)));
    const shown = [shownId(), ...await slides(size * rounds - 1)];
    assert.equal(requests.length, 1, `${size} photos: asked too early`);
    for (const id of new Set(shown)) assert.equal(shown.filter((one) => one === id).length, rounds, `${size} photos: ${id}`);
    await nextSlide();
    assert.equal(requests.length, 2, `${size} photos: asked after ${size * rounds} slides`);
    gesture();
  }
});

test('a failed or empty answer keeps the current batch and asks again after another round', async () => {
  await openWith(full('a'));
  await slides(30);
  assert.equal(requests.length, 2);
  requests[1].reject(new Error('Immich down'));
  await flush();
  const again = [shownId(), ...await slides(29)];
  assert.deepEqual(again.sort(), ids('a').sort(), 'the current batch keeps running');
  assert.equal(requests.length, 2, 'no retry before another full round');
  await nextSlide();
  assert.equal(requests.length, 3, 'one round later it asks again');
  requests[2].resolve(batch());
  await flush();
  assert.ok(ids('a').includes(shownId()), 'an empty answer keeps the current batch as well');
  gesture();
});

test('a start that gets no photos knocks again after the next idle period', async () => {
  gesture();
  requests.length = 0;
  mock.timers.tick(IDLE_MS);
  requests[0].resolve(batch());
  await flush();
  assert.equal(overlay(), undefined);
  mock.timers.tick(IDLE_MS);
  assert.equal(requests.length, 2, 'without waiting for a touch');
  requests[1].resolve({ data: { enabled: false, photos: [] } });
  await flush();
  mock.timers.tick(IDLE_MS * 3);
  assert.equal(requests.length, 2, 'not where no Immich is set up');
  gesture();
});

test('a slow answer does not stack requests', async () => {
  await openWith(full('a'));
  await slides(30);
  assert.equal(requests.length, 2);
  const waiting = shownId();
  await slides(3);
  assert.equal(requests.length, 2, 'no second request while the first is open');
  assert.equal(shownId(), waiting);
  requests[1].resolve(full('b'));
  await flush();
  assert.ok(ids('b').includes(shownId()));
  gesture();
});

test('an answer that arrives after the screensaver was dismissed changes nothing', async () => {
  await openWith(full('a'));
  await slides(30);
  assert.equal(requests.length, 2);
  gesture();
  assert.equal(overlay(), undefined, 'dismissed');
  requests[1].resolve(full('late'));
  await flush();
  assert.equal(overlay(), undefined, 'the late batch does not bring it back');

  await openWith(batch('n1', 'n2'));
  assert.equal(shownId(), 'n1', 'the next start begins with its own batch');
  gesture();
});

test('the caption keeps moving from one batch to the next', async () => {
  await openWith(batch('a1'));
  const position = () => overlay().children.find((/** @type {any} */ node) => node.tag === 'p').dataset.position;
  let before = position();
  for (let i = 1; i <= 61; i += 1) {
    await nextSlide();
    if (i % 30 === 0) {
      requests[i / 30].resolve(batch('a1'));
      await flush();
    }
    assert.notEqual(position(), before, `slide ${i} stayed in its corner`);
    before = position();
  }
  gesture();
});
