/**
 * Test: the photo screensaver loads a new batch once the current one has been shown (#3865)
 * Purpose: The slide after the last photo of a batch asks /screensaver/photos again and goes on
 *          with the answer. A failed or empty answer keeps the current batch for another full
 *          round, a slow one keeps the current photo up, and one that arrives after the
 *          screensaver was closed changes nothing. Caption and clock keep moving across batches.
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-screensaver-next-batch.js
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

test('the slide after the last photo of a batch goes on with a new one', async () => {
  await openWith(batch('a1', 'a2', 'a3'));
  assert.equal(shownId(), 'a1');
  await nextSlide();
  assert.equal(shownId(), 'a2');
  await nextSlide();
  assert.equal(shownId(), 'a3');
  assert.equal(requests.length, 1, 'no new request while the batch is still running');

  await nextSlide();
  assert.equal(requests.length, 2, 'the slide after the last photo asks for the next batch');
  assert.equal(requests[1].path, '/screensaver/photos');
  assert.equal(shownId(), 'a3', 'the last photo stays up until the answer is there');
  requests[1].resolve(batch('b1', 'b2', 'b3'));
  await flush();
  const shown = [shownId()];
  await nextSlide();
  shown.push(shownId());
  await nextSlide();
  shown.push(shownId());
  assert.deepEqual(shown.sort(), ['b1', 'b2', 'b3'], 'every photo of the new batch is shown once');
  assert.equal(requests.length, 2);
  await nextSlide();
  assert.equal(requests.length, 3, 'and the new batch is followed by another');
  requests[2].resolve(batch('c1'));
  await flush();
  assert.equal(shownId(), 'c1');
  gesture();
});

test('a failed or empty answer keeps the current batch and asks again after another round', async () => {
  await openWith(batch('a1', 'a2'));
  await nextSlide();
  assert.equal(shownId(), 'a2');
  await nextSlide();
  assert.equal(requests.length, 2);
  requests[1].reject(new Error('Immich down'));
  await flush();
  assert.equal(shownId(), 'a1', 'the current batch keeps running');

  await nextSlide();
  assert.equal(shownId(), 'a2');
  assert.equal(requests.length, 2, 'no retry before another full round');
  await nextSlide();
  assert.equal(requests.length, 3, 'one round later it asks again');
  requests[2].resolve({ data: { enabled: true, photos: [] } });
  await flush();
  assert.equal(shownId(), 'a1', 'an empty answer keeps the current batch as well');
  gesture();
});

test('a slow answer does not stack requests', async () => {
  await openWith(batch('a1'));
  assert.equal(requests.length, 1, 'opening asks only once');
  await nextSlide();
  assert.equal(requests.length, 2);
  await nextSlide();
  await nextSlide();
  assert.equal(requests.length, 2, 'no second request while the first is open');
  assert.equal(shownId(), 'a1');
  requests[1].resolve(batch('b1'));
  await flush();
  assert.equal(shownId(), 'b1');
  gesture();
});

test('an answer that arrives after the screensaver was dismissed changes nothing', async () => {
  await openWith(batch('a1', 'a2'));
  await nextSlide();
  await nextSlide();
  assert.equal(requests.length, 2);
  gesture();
  assert.equal(overlay(), undefined, 'dismissed');
  requests[1].resolve(batch('late'));
  await flush();
  assert.equal(overlay(), undefined, 'the late batch does not bring it back');

  await openWith(batch('n1', 'n2'));
  assert.equal(shownId(), 'n1', 'the next start begins with its own batch');
  gesture();
});

test('the caption keeps moving when every batch holds a single photo', async () => {
  await openWith(batch('a1'));
  const position = () => overlay().children.find((/** @type {any} */ node) => node.tag === 'p').dataset.position;
  const seen = [position()];
  for (let i = 1; i < 4; i += 1) {
    await nextSlide();
    requests[i].resolve(batch('a1'));
    await flush();
    seen.push(position());
  }
  assert.equal(new Set(seen).size, 4, `the caption stayed in a corner: ${seen}`);
  gesture();
});
