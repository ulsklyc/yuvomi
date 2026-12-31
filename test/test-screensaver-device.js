/**
 * Test: What the screensaver shows on this device (#1766)
 * Purpose: The clock and full-bleed photos are device-local choices next to the
 *          idle delay. Tested here: the clock is on and `cover` off unless
 *          chosen otherwise, the default is stored as "no key", a blocked
 *          storage changes nothing; the component shows the household's time
 *          diagonally opposite the caption, turns it on the full minute and
 *          stops it with the overlay, reads both choices at every start (so a
 *          change applies without a reload), and the switches under Appearance
 *          store and confirm. A start by hand (preview(), the wall footer
 *          button and the admin preview) is not dismissed by the mouse that
 *          started it: the cases at the end drive the gestures.
 * Run: npm run test:screensaver-device (needs test/test-browser-loader.mjs for
 *      the component's /api.js and /i18n.js)
 */

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, elementOf, sheet } from './css-cascade.js';
import { inMs, motionCss, moved, runOf, frames } from './css-motion.js';
import { readFileSync } from './read-source.js';

// The real Date, taken before anything else runs: page() mocks it, and the
// tests registered above a top-level await may already have started by the
// time a later line runs. The mock's constructor hands back a plain Date, so a
// subclass of the mock would lose its getHours() (the night-hours cases below).
const RealDate = Date;

const prefs = await import('../public/utils/screensaver-idle.ts');

function makeStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function withStorage(storage, fn) {
  const prev = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    return fn();
  } finally {
    globalThis.localStorage = prev;
  }
}

test('the clock is on and cover is off on a device that never chose', () => {
  withStorage(makeStorage(), () => {
    assert.equal(prefs.isScreensaverClockOn(), true);
    assert.equal(prefs.isScreensaverCoverOn(), false);
  });
});

test('each choice is stored on this device, and the default as no key', () => {
  const storage = makeStorage();
  withStorage(storage, () => {
    assert.equal(prefs.setScreensaverClockOn(false), false);
    assert.equal(storage.getItem(prefs.SCREENSAVER_CLOCK_KEY), '0');
    assert.equal(prefs.isScreensaverClockOn(), false);
    prefs.setScreensaverClockOn(true);
    assert.equal(storage.map.has(prefs.SCREENSAVER_CLOCK_KEY), false, 'back to the default leaves no key');

    assert.equal(prefs.setScreensaverCoverOn(true), true);
    assert.equal(storage.getItem(prefs.SCREENSAVER_COVER_KEY), '1');
    assert.equal(prefs.isScreensaverCoverOn(), true);
    prefs.setScreensaverCoverOn(false);
    assert.equal(storage.map.has(prefs.SCREENSAVER_COVER_KEY), false);
  });
  assert.equal(prefs.SCREENSAVER_CLOCK_KEY, 'yuvomi-screensaver-clock');
  assert.equal(prefs.SCREENSAVER_COVER_KEY, 'yuvomi-screensaver-cover');
});

test('a junk value and a blocked storage fall back to the defaults without throwing', () => {
  withStorage(makeStorage({ 'yuvomi-screensaver-clock': 'off', 'yuvomi-screensaver-cover': 'yes' }), () => {
    assert.equal(prefs.isScreensaverClockOn(), true, 'only "0" switches the clock off');
    assert.equal(prefs.isScreensaverCoverOn(), false, 'only "1" switches cover on');
  });
  const blocked = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('SecurityError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  withStorage(blocked, () => {
    assert.equal(prefs.isScreensaverClockOn(), true);
    assert.equal(prefs.isScreensaverCoverOn(), false);
    assert.doesNotThrow(() => prefs.setScreensaverClockOn(false));
    assert.doesNotThrow(() => prefs.setScreensaverCoverOn(true));
  });
});

// ---------------------------------------------------------------------------
// The component, driven. Same stubs as test:screensaver-idle: the module is a
// singleton that registers its listeners at load, so the stubs exist before
// the import and stay. `Date` is mocked as well, so the clock can be watched
// turning on the full minute. The loader's formatTime is `String(d)` unless a
// case sets globalThis.__formatTime: one case records the call, one plugs in
// the real formatTime with a display zone and the 12h preference.

const listeners = {};
const toasts = [];
/** @type {any[]} */
const requests = [];
const pageStorage = makeStorage();

function makeElement(tag) {
  const classes = new Set();
  /** @type {Array<() => void>} */
  const loadHandlers = [];
  return {
    tag,
    /** @param {string} name @param {() => void} handler */
    addEventListener(name, handler) { if (name === 'load') loadHandlers.push(handler); },
    onload: /** @type {(() => void) | null} */ (null),
    /** The image arrived: what the component registered, then `onload`, as a browser does. */
    load() { for (const handler of loadHandlers) handler(); this.onload?.(); },
    className: '',
    textContent: '',
    dataset: {},
    children: [],
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    setAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    remove() {},
  };
}

const body = {
  children: [],
  append(node) {
    this.children.push(node);
    node.remove = () => { this.children = this.children.filter((child) => child !== node); };
  },
};

const pageRoot = {
  dataset: {},
  attrs: new Map(),
  hasAttribute(name) { return this.attrs.has(name); },
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; },
  setAttribute(name, value) { this.attrs.set(name, String(value)); },
};

const overlay = () => body.children.find((node) => node.className === 'photo-screensaver');
const caption = (node) => node.children.find((child) => child.tag === 'p' && !child.className);
const clockOf = (node) => node.children.find((child) => child.className === 'photo-screensaver__clock');
const gesture = () => {
  for (const handler of listeners.pointerdown) handler({ preventDefault() {}, stopImmediatePropagation() {} });
};
const flush = () => new Promise((resolve) => setImmediate(resolve));
const PHOTOS = { data: { enabled: true, photos: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] } };

let component;
async function page() {
  if (component) return component;
  // 03:43:20 UTC, which is 09:13:20 in Kolkata (+05:30, no daylight saving):
  // twenty seconds into a minute, so the first turn is 40 s away, and an hour
  // that differs between the zone and UTC.
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.UTC(2026, 9, 8, 3, 43, 20) });
  globalThis.window = {
    addEventListener: (name, handler) => { (listeners[name] ||= []).push(handler); },
    yuvomi: { showToast: (message, type) => toasts.push({ message, type }) },
  };
  globalThis.document = {
    documentElement: pageRoot,
    body,
    hidden: false,
    createElement: makeElement,
    addEventListener() {},
    querySelectorAll: () => [],
  };
  globalThis.localStorage = pageStorage;
  globalThis.MutationObserver = class { observe() {} };
  globalThis.__apiStub = {
    get: (path) => new Promise((resolve) => { requests.push({ path, resolve }); }),
  };
  component = await import('../public/components/photo-screensaver.ts');
  // The timer is armed by a session, not by loading (#1919; the session cases
  // are in test-screensaver-idle.js). Every case here is a signed-in device.
  component.armScreensaver();
  return component;
}

/** Opens the real screensaver the way the idle timer does, and returns it. */
async function openScreensaver() {
  await page();
  gesture();
  requests.length = 0;
  mock.timers.tick(300_000);
  assert.equal(requests.length, 1, 'the idle timer asked for photos');
  requests[0].resolve(PHOTOS);
  await flush();
  const node = overlay();
  assert.ok(node, 'the screensaver is open');
  return node;
}

const read = (/** @type {string} */ path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const CSS = sheet('screensaver.css');
/**
 * The open screensaver as a tree the cascade can measure: the same tags, classes and data-*.
 * @param {any} node
 */
function drawn(node) {
  /** @param {any} el @returns {string} */
  const markup = (el) => {
    const classes = [el.className, ...['photo-screensaver--cover', 'photo-screensaver--zoom', 'photo-screensaver__visible', 'photo-screensaver__zoom'].filter((name) => el.classList.contains(name))].filter(Boolean);
    const data = Object.entries(el.dataset).map(([key, value]) => ` data-${key}="${value}"`).join('');
    return `<${el.tag} class="${classes.join(' ')}"${data}>${el.tag === 'img' ? '' : `${el.children.map(markup).join('')}</${el.tag}>`}`;
  };
  const root = elementOf(markup(node), '.photo-screensaver');
  const clock = elementOf(root, '.photo-screensaver__clock');
  return { root, image: elementOf(root, 'img'), caption: root.querySelectorAll('p').filter((/** @type {any} */ p) => p !== clock)[0], clock };
}
/** The corner an element is pinned to: its offsets, `null` where it has none. @param {any} el */
const corner = (el) => Object.fromEntries(['left', 'right', 'top', 'bottom'].map((side) => [side, CSS.value(el, side, { env: DESKTOP })]));
/** Everything that can place an element, in every spelling. @param {any} el */
const placing = (el) => Object.fromEntries(['position', 'left', 'right', 'top', 'bottom', ...['inset', 'inset-block', 'inset-inline'].flatMap((name) => (name === 'inset' ? [name] : [name, `${name}-start`, `${name}-end`]))]
  .map((prop) => [prop, CSS.value(el, prop, { env: DESKTOP })]));

test('the clock shows formatTime of now, diagonally opposite the caption', async () => {
  const calls = [];
  globalThis.__formatTime = (date) => { calls.push(date); return `formatted-${calls.length}`; };
  let node;
  try {
    node = await openScreensaver();
  } finally {
    delete globalThis.__formatTime;
  }
  const clock = clockOf(node);
  assert.ok(clock, 'on by default');
  // It takes its corner from the caption's `p[data-position]` rules (checked
  // against the stylesheet below) only because it is a `p` too.
  assert.equal(clock.tag, 'p', 'the clock is a p, so the four corner rules reach it');
  assert.equal(calls.length, 1, 'formatTime is what the clock shows');
  assert.ok(calls[0] instanceof Date, 'called with a Date, not a string');
  assert.equal(calls[0].getTime(), Date.now(), 'and with now');
  assert.equal(clock.textContent, 'formatted-1');
  const opposite = (position) => String((Number(position) + 2) % 4);
  assert.equal(clock.dataset.position, opposite(caption(node).dataset.position));

  mock.timers.tick(20_000);
  assert.equal(clock.dataset.position, opposite(caption(node).dataset.position),
    'the next photo moves the caption, and the clock moves with it');
  assert.equal(node.classList.contains('photo-screensaver--cover'), false, 'cover stays off by default');
  gesture();
  assert.equal(overlay(), undefined);
});

test('the clock is the household time: the display zone and the 12h preference', async () => {
  await page();
  // The real formatTime, not the loader's: same module graph as the page, so
  // setDisplayTimeZone() below is the zone it reads.
  const { formatTime } = await import('../public/i18n.js');
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  setDisplayTimeZone('Asia/Kolkata');
  pageStorage.setItem('yuvomi-time-format', '12h');
  globalThis.__formatTime = formatTime;
  try {
    const node = await openScreensaver();
    const clock = clockOf(node);
    const now = new Date();
    assert.equal(now.getUTCHours() === 9, false, 'the case only measures the zone while UTC is another hour');
    const kolkata = new Date(now.getTime() + 5.5 * 3_600_000);
    const hour = kolkata.getUTCHours();
    const expected = `${hour % 12 || 12}:${String(kolkata.getUTCMinutes()).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
    assert.equal(clock.textContent, expected, 'Kolkata wall time, written in 12h');
    gesture();
  } finally {
    delete globalThis.__formatTime;
    setDisplayTimeZone(null);
    pageStorage.removeItem('yuvomi-time-format');
  }
});

test('the clock turns on the full minute and stops with the screensaver', async () => {
  const node = await openScreensaver();
  const clock = clockOf(node);
  const shown = clock.textContent;
  const msToMinute = 60_000 - (new Date().getSeconds() * 1000 + new Date().getMilliseconds());
  mock.timers.tick(msToMinute - 1);
  assert.equal(clock.textContent, shown, 'not before the minute turns');
  mock.timers.tick(1);
  assert.notEqual(clock.textContent, shown);
  assert.equal(new Date().getSeconds(), 0, 'on the full minute');
  assert.equal(clock.textContent, String(new Date()));
  mock.timers.tick(60_000);
  assert.equal(clock.textContent, String(new Date()), 'and every minute after');

  gesture();
  const last = clock.textContent;
  mock.timers.tick(5 * 60_000 - 1);
  assert.equal(clock.textContent, last, 'a dismissed screensaver keeps no clock running');
});

test('both choices are read at every start, so a change needs no reload', async () => {
  await page();
  prefs.setScreensaverClockOn(false);
  prefs.setScreensaverCoverOn(true);
  let node = await openScreensaver();
  assert.equal(clockOf(node), undefined, 'clock switched off on this device');
  assert.equal(node.classList.contains('photo-screensaver--cover'), true, 'full-bleed chosen on this device');
  gesture();

  prefs.setScreensaverClockOn(true);
  prefs.setScreensaverCoverOn(false);
  node = await openScreensaver();
  assert.ok(clockOf(node));
  assert.equal(node.classList.contains('photo-screensaver--cover'), false);
  gesture();
});

test('caption and clock sit in opposite corners, whatever photo is shown', async () => {
  // The component puts the clock at (caption + 2) % 4. Whether that is really
  // the opposite corner is decided by the four corner rules.
  const node = await openScreensaver();
  const seen = new Set();
  for (let photo = 0; photo < 8; photo++) {
    const { caption: text, clock } = drawn(node);
    const [here, there] = [corner(text), corner(clock)];
    const sides = (/** @type {Record<string, string | null>} */ at) => Object.keys(at).filter((side) => at[side] !== null);
    assert.equal(sides(here).length, 2, `position ${text.dataset.position} is a corner: ${sides(here)}`);
    assert.deepEqual([...sides(here), ...sides(there)].sort(), ['bottom', 'left', 'right', 'top'], `positions ${text.dataset.position} and ${clock.dataset.position}`);
    // The clock adds size, never a place of its own: pinned to one corner it would be a fixed
    // bright area again, the burn-in the moving caption exists to avoid.
    // On a second tree: the cascade remembers what it measured per element.
    const placed = placing(clock);
    const plain = drawn(node).clock;
    plain.className = '';
    assert.deepEqual(placing(plain), placed, 'the clock takes its corner from the caption rules');
    assert.deepEqual([placed.position, CSS.value(text, 'position', { env: DESKTOP })], ['absolute', 'absolute']);
    seen.add(sides(here).join());
    mock.timers.tick(20_000);
  }
  gesture();
  assert.equal(seen.size, 4, 'the caption moves through all four corners');
});

test('photos are shown whole by default and cropped only with the choice; the clock digits keep their width', async () => {
  await page();
  for (const cover of [false, true]) {
    prefs.setScreensaverCoverOn(cover);
    const { image, clock } = drawn(await openScreensaver());
    gesture();
    assert.equal(CSS.value(image, 'object-fit', { env: DESKTOP }), cover ? 'cover' : 'contain');
    assert.equal(CSS.value(clock, 'font-variant-numeric', { env: DESKTOP }), 'tabular-nums');
  }
  prefs.setScreensaverCoverOn(false);
});

// ---------------------------------------------------------------------------
// A start by hand (#1766: "the gesture that starts it does not dismiss it
// again"). preview() is what the wall footer button and the admin preview
// call. A mouse that rested before the click, then moves: that first counted
// pointermove used to dismiss the screensaver, or to retire a start still
// waiting for its photos (preview() answered false and the caller said "not
// available"). Fixed times throughout, on the mocked clock.

const fire = (name) => {
  const event = { preventDefault() {}, stopImmediatePropagation() {} };
  for (const handler of listeners[name] ?? []) handler(event);
};
const settle = async () => { for (let i = 0; i < 5; i += 1) await flush(); };

/**
 * A click on the start control, as the component sees it: the pointer comes to
 * rest on the button (its last counted move), waits `rested` ms, presses - the
 * pointerdown reaches the component BEFORE the click handler calls preview() -
 * and 80 ms later the click calls preview(). A tap sends touchstart as well and
 * no move at all.
 */
async function startByHand({ rested = 5000, touch = false } = {}) {
  const { preview } = await page();
  // Clean slate: nothing showing, nothing pending, the throttle long expired.
  fire('pointerdown');
  for (const request of requests) request.resolve({ data: { enabled: false, photos: [] } });
  await settle();
  mock.timers.tick(2000);
  requests.length = 0;
  if (!touch) fire('pointermove');
  mock.timers.tick(rested);
  fire('pointerdown');
  if (touch) fire('touchstart');
  mock.timers.tick(80);
  assert.equal(overlay(), undefined, 'the press itself opens nothing');
  const state = { result: 'pending' };
  state.done = preview().then((value) => { state.result = value; });
  assert.equal(requests.length, 1, 'preview() asked for photos');
  state.answer = async (payload = PHOTOS) => { requests[0].resolve(payload); await settle(); };
  return state;
}

test('by hand, mouse rested: a move 50 ms after it opened does not dismiss it', async () => {
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(30);
  await start.answer();
  assert.equal(start.result, true);
  assert.ok(overlay(), 'open');
  mock.timers.tick(50);
  fire('pointermove');
  await settle();
  assert.ok(overlay(), 'the hand leaving the button does not close what it just opened');
  mock.timers.tick(10_000);
  assert.ok(overlay(), 'and it stays');
  fire('pointerdown');
});

test('by hand, photos still loading: a move 50 ms after the click does not retire the start', async () => {
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(50);
  fire('pointermove');
  await settle();
  mock.timers.tick(250);
  await start.answer();
  assert.equal(start.result, true, 'preview() answers true, so no caller says "not available"');
  assert.ok(overlay(), 'and the screensaver is open');
  assert.equal(requests.length, 1, 'one request, no second start');
  fire('pointerdown');
});

test('by hand, photos slower than the throttle: a move while waiting still retires nothing', async () => {
  // 1200 ms after the click is past the 1 s throttle: a grace period counted
  // from the click alone would have run out before the photos arrived.
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(1200);
  fire('pointermove');
  await settle();
  mock.timers.tick(300);
  await start.answer();
  assert.equal(start.result, true);
  assert.ok(overlay(), 'open after 1500 ms of loading');
  // The grace period counts from the opening, not from the click.
  mock.timers.tick(50);
  fire('pointermove');
  await settle();
  assert.ok(overlay(), 'and a move 50 ms after it opened does not dismiss it either');
  fire('pointerdown');
});

test('by hand: a move 1500 ms after it opened dismisses it, as before', async () => {
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(30);
  await start.answer();
  assert.ok(overlay());
  mock.timers.tick(1500);
  fire('pointermove');
  await settle();
  assert.equal(overlay(), undefined, 'the grace period is the 1 s throttle, not longer');
  // And the dismissal armed the idle timer like any other.
  requests.length = 0;
  mock.timers.tick(300_000);
  assert.equal(requests.length, 1, 'the idle timer runs again');
});

test('by hand: a key, a press, a touch and the wheel dismiss it at once, grace period or not', async () => {
  for (const name of ['keydown', 'pointerdown', 'touchstart', 'wheel']) {
    const start = await startByHand({ rested: 5000 });
    mock.timers.tick(30);
    await start.answer();
    assert.ok(overlay(), `open before ${name}`);
    mock.timers.tick(50);
    fire(name);
    assert.equal(overlay(), undefined, `${name} 50 ms after it opened closes it`);
  }
});

test('by hand: a press while the photos load still retires the start', async () => {
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(100);
  fire('pointerdown');
  mock.timers.tick(200);
  await start.answer();
  assert.equal(start.result, false, 'a deliberate gesture wins over a start that has not shown yet');
  assert.equal(overlay(), undefined);
});

test('by hand: a press while the photos load and never arrive leaves moves counting', async () => {
  // The request is retired by the press but still open - it may stall for as
  // long as it likes. Moves must count again from the press on, not from the
  // answer: a hand on the mouse keeps the idle screensaver away.
  await startByHand({ rested: 5000 });
  mock.timers.tick(100);
  fire('pointerdown');
  requests.length = 0;
  mock.timers.tick(200_000);
  fire('pointermove');
  mock.timers.tick(100_000);
  assert.equal(requests.length, 0, 'the move 200 s after the press pushed the idle timer back');
  mock.timers.tick(200_000);
  assert.equal(requests.length, 1, 'and it runs out one idle period after that move');
});

test('by hand, no photos: the start fails, and the next idle screensaver is dismissed by its first move', async () => {
  // A failed start must not leave moves uncounted: the screensaver the idle
  // timer opens afterwards closes on the first move, like every idle start.
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(30);
  await start.answer({ data: { enabled: true, photos: [] } });
  assert.equal(start.result, false);
  assert.equal(overlay(), undefined);
  requests.length = 0;
  mock.timers.tick(300_000);
  assert.equal(requests.length, 1, 'the idle timer asked');
  requests[0].resolve(PHOTOS);
  await settle();
  assert.ok(overlay(), 'idle screensaver open');
  mock.timers.tick(50);
  fire('pointermove');
  assert.equal(overlay(), undefined, 'first move closes it');
});

test('started by the idle timer: the first move dismisses it, exactly as before', async () => {
  await openScreensaver();
  mock.timers.tick(50);
  fire('pointermove');
  assert.equal(overlay(), undefined, 'no grace period for a screensaver nobody started by hand');
});

test('started by the idle timer after one by hand: still no grace period', async () => {
  const start = await startByHand({ rested: 5000 });
  mock.timers.tick(30);
  await start.answer();
  assert.ok(overlay());
  await openScreensaver();
  mock.timers.tick(50);
  fire('pointermove');
  assert.equal(overlay(), undefined);
});

test('by hand, a tap: no move follows, it stays open until the next tap', async () => {
  const start = await startByHand({ rested: 5000, touch: true });
  mock.timers.tick(300);
  await start.answer();
  assert.equal(start.result, true);
  assert.ok(overlay());
  mock.timers.tick(10_000);
  assert.ok(overlay(), 'still open ten seconds later');
  fire('pointerdown');
  fire('touchstart');
  assert.equal(overlay(), undefined, 'the next tap closes it');
});

// ---------------------------------------------------------------------------
// Night hours (#1901, #2234). ONE window for wall and screensaver, chosen on
// this device, read on the household's clock - by theme-init.js for the first
// paint and by the modules afterwards, through the same function.

const night = await import('../public/utils/night-hours.ts');
const { setDisplayTimeZone: setZone } = await import('../public/shared/timezone.ts');

/** A `Date` whose `new Date()` is `iso` and whose DEVICE hour is always `deviceHour`. */
function deviceClock(iso, deviceHour) {
  const Base = RealDate;
  const fixed = Base.parse(iso);
  return class extends Base {
    constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
    getHours() { return deviceHour; }
  };
}

/** The root element after the real theme-init.js ran, as the page head runs it. */
function themeInit(entries, { pathname = '/', DateImpl = Date } = {}) {
  const attrs = new Map();
  const root = {
    setAttribute: (k, v) => { attrs.set(k, String(v)); },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => { attrs.delete(k); },
    hasAttribute: (k) => attrs.has(k),
  };
  const doc = { documentElement: root, querySelectorAll: () => [], querySelector: () => null };
  new Function('localStorage', 'sessionStorage', 'document', 'location', 'Date', read('../public/theme-init.js'))(
    makeStorage(entries), makeStorage(), doc, { pathname }, DateImpl,
  );
  return root;
}

/** Whether the first paint of the wall on `/` is a night. */
const themeInitNight = (entries, DateImpl) => themeInit({ 'yuvomi-wall-mode': '1', ...entries }, { DateImpl }).hasAttribute('data-wall-night');

test('night hours: 22 to 6 unless chosen, stored on this device, the default as no key', async () => {
  await page();
  assert.equal(night.NIGHT_HOURS_KEY, 'yuvomi-night-hours');
  assert.deepEqual(night.getNightHours(), { from: 22, to: 6 });
  assert.deepEqual(night.setNightHours(23, 5), { from: 23, to: 5 });
  assert.equal(pageStorage.getItem(night.NIGHT_HOURS_KEY), '23-5');
  assert.deepEqual(night.getNightHours(), { from: 23, to: 5 });
  night.setNightHours(22, 6);
  assert.equal(pageStorage.map.has(night.NIGHT_HOURS_KEY), false, 'back to the default leaves no key');
  for (const junk of ['', 'abc', '22', '24-6', '7-7', '-1-5']) {
    pageStorage.setItem(night.NIGHT_HOURS_KEY, junk);
    assert.deepEqual(night.getNightHours(), { from: 22, to: 6 }, `${junk} falls back to the default`);
  }
  pageStorage.removeItem(night.NIGHT_HOURS_KEY);
});

test('night hours: across midnight and within one day, on the household clock', async () => {
  await page();
  const at = (iso) => new Date(Date.parse(iso));
  setZone('Asia/Kolkata'); // +05:30
  try {
    // 16:45 UTC = 22:15 Kolkata; 00:15 UTC = 05:45 Kolkata; 01:00 UTC = 06:30 Kolkata
    assert.equal(night.isNightHours(at('2026-10-08T16:45:00Z')), true);
    assert.equal(night.isNightHours(at('2026-10-09T00:15:00Z')), true);
    assert.equal(night.isNightHours(at('2026-10-09T01:00:00Z')), false);
    night.setNightHours(1, 5); // the same day: an AND, not an OR
    assert.equal(night.isNightHours(at('2026-10-08T16:45:00Z')), false, '22:15 is not in 1-5');
    assert.equal(night.isNightHours(at('2026-10-08T21:00:00Z')), true, '02:30 is');
  } finally {
    night.setNightHours(22, 6);
    setZone(null);
  }
});

test('the wall dims in the hours chosen on this device (#2234)', async () => {
  await page();
  const { isWallNight } = await import('../public/utils/wall-mode.ts');
  const at = new Date(Date.parse('2026-10-08T14:30:00Z')); // 20:00 in Kolkata
  setZone('Asia/Kolkata');
  try {
    assert.equal(isWallNight(at), false, '20:00 is day by default');
    night.setNightHours(19, 7);
    assert.equal(isWallNight(at), true, 'and night once the device dims from 19:00');
  } finally {
    night.setNightHours(22, 6);
    setZone(null);
  }
});

test('theme-init.js paints the night on the household clock and the hours of this device (#2234)', async () => {
  await page(); // the module above has put the shared function on globalThis
  // 17:30 UTC is 23:00 in Kolkata, while the device's own clock says noon.
  const noonOnDevice = deviceClock('2026-10-08T17:30:00Z', 12);
  assert.equal(themeInitNight({ 'yuvomi-timezone': 'Asia/Kolkata' }, noonOnDevice), true,
    'the household is at 23:00 - the device clock (noon) does not decide');
  assert.equal(themeInitNight({ 'yuvomi-timezone': 'Asia/Kolkata', 'yuvomi-night-hours': '1-5' }, noonOnDevice), false,
    '23:00 is outside 1-5, chosen on this device');
  assert.equal(themeInitNight({}, deviceClock('2026-10-08T17:30:00Z', 11)), false,
    'without a household zone the device hour applies: 11:00 is day');
  assert.equal(themeInitNight({ 'yuvomi-night-hours': '10-14' }, deviceClock('2026-10-08T17:30:00Z', 11)), true,
    'and the chosen hours too');
  // And the module agrees with the first paint at that instant: theme-init reads what the module wrote.
  const written = makeStorage();
  withStorage(written, () => setZone('Asia/Kolkata'));
  try {
    assert.equal(themeInitNight(Object.fromEntries(written.map), noonOnDevice), true, 'both name the same storage key');
    assert.equal(night.isNightHours(new noonOnDevice()), true);
  } finally {
    setZone(null);
  }
});

test('theme-init.js starts the wall exactly where the module shows it (utils/wall-mode.ts)', async () => {
  await page();
  const { setWallModeEnabled, wallShowsOn } = await import('../public/utils/wall-mode.ts');
  for (const enabled of [true, false]) {
    const storage = makeStorage();
    withStorage(storage, () => setWallModeEnabled(enabled));
    for (const pathname of ['/', '/tasks', '/settings']) {
      const root = themeInit(Object.fromEntries(storage.map), { pathname });
      assert.equal(root.hasAttribute('data-wall-mode'), withStorage(storage, () => wallShowsOn(pathname)),
        `${pathname}, wall mode ${enabled ? 'on' : 'off'}: the first paint and the page disagree`);
    }
    assert.equal(withStorage(storage, () => wallShowsOn('/')), enabled, 'precondition: the wall shows on the overview only');
  }
});

test('the screensaver dims at night without wall mode, and the hour turns it while it shows (#1901)', async () => {
  await page();
  assert.equal(pageRoot.hasAttribute('data-wall-mode'), false, 'no wall mode on this page');
  setZone('UTC');
  try {
    const hour = new Date().getUTCHours();
    // A window that holds the current hour, and then one that does not.
    night.setNightHours(hour, (hour + 2) % 24);
    const node = await openScreensaver();
    assert.equal(node.dataset.night, '', 'dimmed from the first photo');
    night.setNightHours((hour + 3) % 24, (hour + 5) % 24);
    mock.timers.tick(20_000);
    assert.equal('night' in node.dataset, false, 'the next photo is back to full brightness, without a touch');
    night.setNightHours(hour, (hour + 2) % 24);
    mock.timers.tick(20_000);
    assert.equal(node.dataset.night, '', 'and dims again on the next photo');
    gesture();
  } finally {
    night.setNightHours(22, 6);
    setZone(null);
  }
});

/** Night at the mocked hour, or not. @param {boolean} on */
const nightNow = (on) => {
  const hour = new Date().getUTCHours();
  if (on) night.setNightHours(hour, (hour + 2) % 24);
  else night.setNightHours((hour + 3) % 24, (hour + 5) % 24);
};

test('only during the night hours: by day the idle timer starts nothing, at night it does, untouched (#2590)', async () => {
  await page();
  setZone('UTC');
  assert.equal(prefs.isScreensaverNightOnly(), false, 'off unless chosen');
  prefs.setScreensaverNightOnly(true);
  try {
    assert.equal(pageStorage.getItem('yuvomi-screensaver-night-only'), '1');
    nightNow(false);
    gesture();
    requests.length = 0;
    mock.timers.tick(300_000);
    mock.timers.tick(300_000);
    assert.equal(requests.length, 0, 'day');
    nightNow(true);
    mock.timers.tick(300_000);
    assert.equal(requests.length, 1, 'the night begins without a touch');
    requests[0].resolve(PHOTOS);
    await flush();
    assert.ok(overlay());
    mock.timers.tick(20_000);
    assert.ok(overlay(), 'the night goes on');
    nightNow(false);
    mock.timers.tick(20_000);
    assert.equal(overlay(), undefined, 'the night is over: gone at the next photo change');
    mock.timers.tick(300_000);
    assert.equal(requests.length, 1, 'and it does not come back by day');
    nightNow(true);
    mock.timers.tick(300_000);
    assert.equal(requests.length, 2, 'the next night it does');
  } finally {
    gesture();
    prefs.setScreensaverNightOnly(false);
    night.setNightHours(22, 6);
    setZone(null);
  }
  assert.equal(pageStorage.map.has('yuvomi-screensaver-night-only'), false, 'the default leaves no key');
});

test('only during the night hours: a start by hand works by day and stays, and ends with a night it has seen (#2590)', async () => {
  await page();
  setZone('UTC');
  prefs.setScreensaverNightOnly(true);
  try {
    nightNow(false);
    const start = /** @type {any} */ (await startByHand());
    await start.answer();
    assert.equal(start.result, true);
    mock.timers.tick(60_000);
    assert.ok(overlay(), 'by day it was asked for');
    nightNow(true);
    mock.timers.tick(20_000);
    assert.ok(overlay());
    nightNow(false);
    mock.timers.tick(20_000);
    assert.equal(overlay(), undefined);
  } finally {
    gesture();
    prefs.setScreensaverNightOnly(false);
    night.setNightHours(22, 6);
    setZone(null);
  }
});

test('the caption names the day the photo was taken, in a household east and west of UTC (#4117)', async () => {
  await page();
  // What the route hands out: a local clock time comes with its day, plain UTC without one.
  const local = (/** @type {string} */ time) => ({ id: 'p1', takenAt: `${time}.000Z`, takenOn: time.slice(0, 10) });
  const utc = (/** @type {string} */ time) => ({ id: 'p1', takenAt: `${time}.000Z`, takenOn: null });
  const text = async (/** @type {any} */ photo) => {
    gesture();
    requests.length = 0;
    mock.timers.tick(300_000);
    requests[0].resolve({ data: { enabled: true, photos: [photo] } });
    await flush();
    return caption(overlay()).textContent;
  };
  try {
    for (const [zone, late, early] of [['Europe/Berlin', '2026-02-01', '2026-01-31'], ['America/New_York', '2026-01-31', '2026-01-30']]) {
      setZone(zone);
      assert.equal(await text(local('2026-01-31T23:30:00')), '2026-01-31', `${zone}, late in the evening`);
      assert.equal(await text(local('2026-01-31T03:00:00')), '2026-01-31', `${zone}, at night`);
      assert.equal(await text(utc('2026-01-31T23:30:00')), late, `${zone}, UTC is read in the household's zone`);
      assert.equal(await text(utc('2026-01-31T03:00:00')), early, `${zone}, UTC is read in the household's zone`);
    }
    assert.equal(await text({ id: 'p1', takenAt: 'yesterday', city: 'Oslo' }), 'Oslo');
    assert.equal(await text({ id: 'p1', city: 'Oslo' }), 'Oslo');
  } finally {
    gesture();
    setZone(null);
  }
});

test('at night photo, clock and caption dim alike, and glide only with motion allowed', async () => {
  await page();
  setZone('UTC');
  const css = motionCss('screensaver.css');
  /** @param {any} el @param {string} prop @param {string} [motion] */
  const value = (el, prop, motion = 'no-preference') => css.value(el, prop, { env: { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': motion } } });
  try {
    for (const dark of [false, true]) {
      nightNow(dark);
      const { image, caption: text, clock } = drawn(await openScreensaver());
      gesture();
      const filters = [image, text, clock].map((el) => value(el, 'filter'));
      assert.equal(new Set(filters).size, 1, `night ${dark}: ${filters.join(' | ')}`);
      const level = Number(/^brightness\(([\d.]+)\)$/.exec(String(filters[0]))?.[1] ?? 1);
      assert.ok(dark ? level > 0 && level < 1 : level === 1, `night ${dark}: darker, not black: ${level}`);
      for (const el of [image, text, clock]) {
        const names = String(value(el, 'transition-property')).split(', ');
        const times = String(value(el, 'transition-duration')).split(', ').map(inMs);
        assert.ok(times[names.indexOf('filter')] >= 1000, `the change glides: ${names} ${times}`);
        assert.equal(value(el, 'transition-property', 'reduce'), 'none');
      }
    }
  } finally {
    gesture();
    night.setNightHours(22, 6);
    setZone(null);
  }
});

// ---------------------------------------------------------------------------
// The slow zoom (#2126): off unless chosen on this device, a `transform` and
// nothing else, only while motion is allowed, and every photo from the start.

const imageOf = (/** @type {any} */ node) => node.children.find((/** @type {any} */ child) => child.tag === 'img');
const REDUCED = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': 'reduce' } };

/** The open screensaver with its photo arrived. @param {boolean} zoom @returns {Promise<any>} */
async function loaded(zoom, { cover = false } = {}) {
  await page();
  prefs.setScreensaverZoomOn(zoom);
  prefs.setScreensaverCoverOn(cover);
  const node = await openScreensaver();
  imageOf(node).load();
  return node;
}

test('the slow zoom is off unless chosen on this device, and off is stored as no key', async () => {
  const storage = makeStorage();
  withStorage(storage, () => {
    assert.equal(prefs.isScreensaverZoomOn(), false);
    assert.equal(prefs.setScreensaverZoomOn(true), true);
    assert.equal(storage.getItem('yuvomi-screensaver-zoom'), '1');
    assert.equal(prefs.isScreensaverZoomOn(), true);
    prefs.setScreensaverZoomOn(false);
    assert.equal(storage.map.size, 0);
  });
  const css = motionCss('screensaver.css');
  const node = await loaded(false);
  assert.equal(runOf(css, drawn(node).image, { env: DESKTOP }), null, 'nothing moves');
  gesture();
});

test('chosen, a photo grows while it is shown: transform only, cropped or whole, for at least its whole time', async () => {
  const css = motionCss('screensaver.css');
  for (const cover of [false, true]) {
    const node = await loaded(true, { cover });
    const run = runOf(css, drawn(node).image, { env: DESKTOP });
    assert.ok(run, `cover ${cover}: an animation runs`);
    assert.ok(run.ms >= 20_000, `still moving or holding when the next photo comes: ${run.ms} ms`);
    assert.equal(run.fill, 'both', 'no jump back while the old photo fades out');
    assert.equal(run.count, '1');
    assert.deepEqual(moved(String(run.name)), ['transform'], 'no filter, no size: the compositor does it');
    // Never smaller than the screen, so no edge of a full-bleed photo can show.
    const scales = [...frames(String(run.name)).values()].map((stop) => Number(/^scale\(([\d.]+)\)$/.exec(stop.get('transform'))?.[1]));
    assert.ok(scales.every((scale) => scale >= 1 && scale <= 1.15), `scales ${scales}`);
    assert.equal(CSS.value(drawn(node).root, 'overflow', { env: DESKTOP }), 'hidden');
    gesture();
  }
  prefs.setScreensaverZoomOn(false);
  prefs.setScreensaverCoverOn(false);
});

test('no motion at all under prefers-reduced-motion: the rule itself asks, so a change applies while it shows', async () => {
  const css = motionCss('screensaver.css');
  const node = await loaded(true);
  assert.ok(runOf(css, drawn(node).image, { env: DESKTOP }), 'precondition: it moves with motion allowed');
  assert.equal(runOf(css, drawn(node).image, { env: REDUCED }), null, 'the same open screensaver, motion reduced');
  gesture();
  prefs.setScreensaverZoomOn(false);
});

test('every photo starts its zoom afresh, and the old one is not reset while it fades out', async () => {
  const node = await loaded(true);
  const image = imageOf(node);
  /** @type {string[]} */
  const calls = [];
  const { add, remove } = image.classList;
  image.classList.add = (/** @type {string} */ name) => { calls.push(`+${name}`); add(name); };
  image.classList.remove = (/** @type {string} */ name) => { calls.push(`-${name}`); remove(name); };
  mock.timers.tick(20_000);
  assert.equal(image.classList.contains('photo-screensaver__zoom'), true, 'the outgoing photo keeps its size');
  assert.equal(calls.includes('-photo-screensaver__zoom'), false);
  calls.length = 0;
  image.load();
  assert.deepEqual(calls.filter((call) => call.endsWith('__zoom')), ['-photo-screensaver__zoom', '+photo-screensaver__zoom'],
    'taken off and put on again: the animation starts over');
  gesture();
  prefs.setScreensaverZoomOn(false);
});

test('zooming at night dims with a plate over the photo, not with a filter on the moving image (#716)', async () => {
  await page();
  setZone('UTC');
  try {
    nightNow(true);
    const node = await loaded(true);
    assert.equal(node.dataset.night, '', 'precondition: night');
    const { root, image, caption: text } = drawn(node);
    assert.equal(CSS.value(image, 'filter', { env: DESKTOP }), 'none');
    const veil = (/** @type {string} */ prop) => CSS.value(root, prop, { env: DESKTOP, pseudo: 'after' });
    assert.equal(veil('background'), '#000');
    assert.equal(veil('opacity'), 'calc(1 - 0.5)', 'the same half as brightness(0.5)');
    assert.equal(veil('pointer-events'), 'none');
    assert.equal(CSS.value(text, 'z-index', { env: DESKTOP }), '1', 'the plate lies under the text');
    assert.match(String(CSS.value(text, 'filter', { env: DESKTOP })), /brightness/, 'the text dims as before');
    gesture();
  } finally {
    night.setNightHours(22, 6);
    setZone(null);
    prefs.setScreensaverZoomOn(false);
  }
});

