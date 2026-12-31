/**
 * Test: the photo screensaver loads a new batch once the current one has been shown (#3865)
 * Purpose: The last photo of a batch asks /screensaver/photos again, and the next slide goes on
 *          with the answer. A batch of fewer than 30 photos goes round until ten minutes have
 *          passed. A failed or empty answer keeps the current batch for another full round, a slow
 *          one holds nothing up, and one that arrives after the screensaver was closed changes
 *          nothing.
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

test('the last photo of a batch asks for a new one, and the next slide goes on with it', async () => {
  await openWith(full('a'));
  const first = [shownId(), ...await slides(28)];
  assert.equal(requests.length, 1, 'no new request while the batch is still running');
  first.push(...await slides(1));
  assert.deepEqual(first.sort(), ids('a').sort(), 'every photo is shown once');
  assert.equal(requests.length, 2, 'the last photo asks for the next batch');
  assert.equal(requests[1].path, '/screensaver/photos');

  const last = shownId();
  requests[1].resolve(full('b'));
  await flush();
  assert.equal(shownId(), last, 'the answer does not cut the current photo short');
  const second = await slides(30);
  assert.deepEqual(second.sort(), ids('b').sort(), 'every photo of the new batch is shown once');
  assert.equal(requests.length, 3, 'and the new batch is followed by another');
  gesture();
});

test('a small batch goes round in full rounds for ten minutes before the next request', async () => {
  for (const [size, rounds] of [[1, 30], [7, 5], [20, 2], [30, 1], [45, 1]]) {
    await openWith(batch(...Array.from({ length: size }, (_, i) => `p${i}`)));
    const shown = [shownId(), ...await slides(size * rounds - 2)];
    assert.equal(requests.length, 1, `${size} photos: asked too early`);
    shown.push(...await slides(1));
    assert.equal(requests.length, 2, `${size} photos: not asked with slide ${size * rounds}`);
    for (const id of new Set(shown)) assert.equal(shown.filter((one) => one === id).length, rounds, `${size} photos: ${id}`);
    gesture();
  }
});

test('a failed or empty answer keeps the current batch and asks again after another round', async () => {
  await openWith(full('a'));
  await slides(29);
  assert.equal(requests.length, 2);
  requests[1].reject(new Error('Immich down'));
  await flush();
  const again = await slides(29);
  assert.equal(requests.length, 2, 'no retry before another full round');
  again.push(...await slides(1));
  assert.deepEqual(again.sort(), ids('a').sort(), 'the current batch keeps running');
  assert.equal(requests.length, 3, 'one round later it asks again');
  requests[2].resolve(batch());
  await flush();
  assert.ok(ids('a').includes((await slides(1))[0]), 'an empty answer keeps the current batch as well');
  gesture();
});

test('a slow answer holds nothing up and does not stack requests', async () => {
  await openWith(full('a'));
  await slides(29);
  const place = () => overlay().children.find((/** @type {any} */ node) => node.tag === 'p').dataset.position;
  for (let i = 0; i < 70; i += 1) {
    const before = [shownId(), place()];
    await nextSlide();
    assert.notEqual(shownId(), before[0], 'the photo stands still while the request is open');
    assert.notEqual(place(), before[1], 'the caption stands still while the request is open');
  }
  assert.equal(requests.length, 2, 'no second request while the first is open');
  requests[1].resolve(full('b'));
  await flush();
  assert.deepEqual((await slides(30)).sort(), ids('b').sort());
  gesture();
});

test('while a request is open the screensaver still ends on a device that was set to never', async () => {
  await openWith(full('a'));
  await slides(29);
  assert.equal(requests.length, 2);
  /** @type {any} */ (pageRoot.dataset).screensaverIdle = '0';
  await nextSlide();
  assert.equal(overlay(), undefined);
  delete (/** @type {any} */ (pageRoot.dataset).screensaverIdle);
  gesture();
});

test('an answer that arrives after the screensaver was dismissed changes nothing', async () => {
  await openWith(full('a'));
  await slides(29);
  assert.equal(requests.length, 2);
  const image = overlay().children.find((/** @type {any} */ node) => node.tag === 'img');
  const { src } = image;
  gesture();
  assert.equal(overlay(), undefined, 'dismissed');
  requests[1].resolve(full('late'));
  await flush();
  assert.equal(overlay(), undefined, 'the late batch does not bring it back');
  assert.equal(image.src, src, 'and no image is asked for any more');

  await openWith(batch('n1', 'n2'));
  assert.equal(shownId(), 'n1', 'the next start begins with its own batch');
  gesture();
});

test('a start that gets no photos knocks again, ten minutes later at the earliest', async () => {
  gesture();
  requests.length = 0;
  mock.timers.tick(IDLE_MS);
  requests[0].resolve(batch());
  await flush();
  assert.equal(overlay(), undefined);
  mock.timers.tick(30 * SLIDE_MS - 1);
  assert.equal(requests.length, 1, 'too early for Immich');
  mock.timers.tick(1);
  assert.equal(requests.length, 2, 'without waiting for a touch');
  requests[1].resolve({ data: { enabled: false, photos: [] } });
  await flush();
  mock.timers.tick(IDLE_MS * 5);
  assert.equal(requests.length, 2, 'not where no Immich is set up');
  gesture();
});

test('after an empty answer a longer delay of the device still counts, and never stays never', async () => {
  const device = /** @type {any} */ (pageRoot.dataset);
  for (const [idle, wait] of [['900', 900_000], ['0', Infinity]]) {
    gesture();
    requests.length = 0;
    mock.timers.tick(IDLE_MS);
    device.screensaverIdle = idle; // chosen while the request is open
    requests[0].resolve(batch());
    await flush();
    mock.timers.tick(Math.min(Number(wait), 3_600_000) - 1);
    assert.equal(requests.length, 1, `${idle}: too early`);
    mock.timers.tick(1);
    assert.equal(requests.length, wait === Infinity ? 1 : 2, `${idle}: after its own delay`);
    delete device.screensaverIdle;
  }
  gesture();
});
