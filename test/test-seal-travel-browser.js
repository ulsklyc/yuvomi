/**
 * Module: from an overview tile into its module (#1803) - browser probe
 * Purpose: the seal of the tapped tile and the seal in the module's page head share one
 *          `view-transition-name` for the page change. Held here in a real browser: one
 *          transition per navigation, never a second bearer of the name, none afterwards,
 *          the seal starts exactly on the tile, only `translate` and `scale` move, and
 *          nothing of it where the change should be today's.
 * Run: npm run test:seal-travel-browser (part of test:document-guards).
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1440, height: 900 };
const TILE_LINK = '.widget--birthdays .widget__link';

/** @typedef {import('puppeteer').Page} Page */
/** @typedef {{ x: number, y: number, width: number }} Box */
/** @typedef {{ old: string[], new?: string[], done?: boolean, from?: Box | null, start?: Box | null, moving?: string[] }} Change */
/** @typedef {typeof window & { __changes: Change[], __most: number, __bearers: () => Element[] }} ProbeWindow */

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
before(async () => { harness = await startHarness(); });
after(async () => { await harness?.close(); });

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The overview, drawn and at rest, with a recorder around startViewTransition.
 * @param {{ viewport?: typeof PHONE | typeof DESKTOP, locale?: string, reducedMotion?: boolean,
 *           intercept?: (request: import('puppeteer').HTTPRequest) => boolean, prepare?: (page: Page) => Promise<void> }} [options]
 */
async function open({ viewport = PHONE, locale = 'en', reducedMotion = false, intercept, prepare } = {}) {
  await harness.reset();
  const page = await openPage(harness, { device: viewport === PHONE ? 'mobile' : 'desktop', locale, requestInterceptor: intercept ?? null });
  await page.setViewport(viewport);
  if (reducedMotion) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await prepare?.(page);
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (/** @type {unknown} */ err) => errors.push(String(err)));
  await gotoRoute(page, '/');
  await page.waitForSelector(TILE_LINK);
  await sleep(800);
  await page.evaluate(() => {
    const probe = /** @type {ProbeWindow} */ (window);
    probe.__changes = [];
    probe.__most = 0;
    probe.__bearers = () => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).viewTransitionName === 'module-seal');
    const names = () => probe.__bearers().map((el) => el.closest('.widget, .metric-card--tile') ? 'tile' : 'head');
    new MutationObserver(() => { probe.__most = Math.max(probe.__most, probe.__bearers().length); })
      .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
    if (!document.startViewTransition) return;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (/** @type {any} */ arg) => {
      /** @type {Change} */
      const change = { old: names() };
      // Where the seal stands in the old picture; a pressed tile is a hair smaller than at rest.
      const [bearer] = probe.__bearers();
      const box = bearer?.getBoundingClientRect();
      change.from = box ? { x: box.x, y: box.y, width: box.width } : null;
      probe.__changes.push(change);
      const transition = start(arg);
      transition.updateCallbackDone.then(() => { change.new = names(); }, () => {});
      transition.finished.then(() => { change.done = true; }, () => { change.done = true; });
      transition.ready.then(() => {
        const own = document.getAnimations().filter((a) => /** @type {KeyframeEffect} */ (a.effect).pseudoElement?.includes('(module-seal)'));
        change.moving = own.flatMap((a) => {
          const effect = /** @type {KeyframeEffect} */ (a.effect);
          const props = new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)));
          for (const meta of ['offset', 'easing', 'composite', 'computedOffset']) props.delete(meta);
          return [...props].map((prop) => `${effect.pseudoElement} ${prop}`);
        }).sort();
        // Where the seal stands in the first frame: the group's own transform plus `translate`.
        const animations = document.getAnimations();
        for (const a of animations) { a.pause(); a.currentTime = 0; }
        const at = (/** @type {string} */ pseudo) => getComputedStyle(document.documentElement, pseudo);
        const group = at('::view-transition-group(module-seal)');
        if (own.length) {
          const matrix = new DOMMatrix(group.transform);
          const [x = 0, y = 0] = group.translate === 'none' ? [] : group.translate.split(' ').map(parseFloat);
          const scale = at('::view-transition-new(module-seal)').scale;
          change.start = { x: matrix.e + x, y: matrix.f + y, width: parseFloat(group.width) * (scale === 'none' ? 1 : parseFloat(scale)) };
        } else change.start = null;
        for (const a of animations) a.play();
      }, () => {});
      return transition;
    };
  });
  return { page, errors };
}

/** Brings the tile link into the middle of the screen and says where the tile's seal is. */
const showTile = (/** @type {Page} */ page, link = TILE_LINK) => page.evaluate((/** @type {string} */ selector) => {
  const el = /** @type {HTMLElement} */ (document.querySelector(selector));
  el.scrollIntoView({ block: 'center' });
  const seal = /** @type {Element} */ (document.querySelector(`${selector.split(' ')[0]} .widget__header .module-seal`));
  const { x, y, width } = seal.getBoundingClientRect();
  return { x, y, width };
}, link);

/** @returns the path, what the page shows and what is left of the travel */
async function arrived(/** @type {Page} */ page, path = '/birthdays') {
  await page.waitForFunction((/** @type {string} */ p) => location.pathname === p && !document.documentElement.classList.contains('page-cut'), {}, path);
  await sleep(500);
  // Under load the swap may only start now; wait until every change has ended.
  await page.waitForFunction((/** @type {string} */ p) => {
    const probe = /** @type {ProbeWindow} */ (window);
    const started = p === '/' || !document.startViewTransition || probe.__changes.length > 0;
    return started && probe.__changes.every((change) => change.done) && !document.documentElement.classList.contains('page-cut');
  }, {}, path);
  return page.evaluate(() => {
    const probe = /** @type {ProbeWindow} */ (window);
    const root = document.documentElement;
    return {
      changes: probe.__changes.splice(0),
      most: probe.__most,
      left: probe.__bearers().length,
      marks: [root.classList.contains('seal-travel'), root.style.getPropertyValue('--seal-travel-x')],
    };
  });
}

const near = (/** @type {Box} */ a, /** @type {Box} */ b, /** @type {string} */ what, within = 1) => {
  for (const key of /** @type {const} */ (['x', 'y', 'width'])) assert.ok(Math.abs(a[key] - b[key]) < within, `${what}: ${key} ${a[key]} instead of ${b[key]}`);
};
const NOTHING_LEFT = [false, ''];
const MOVING = ['::view-transition-group(module-seal) translate', '::view-transition-new(module-seal) scale'];

/** One travelling change from the tile to the page head. */
function travelled(/** @type {Awaited<ReturnType<typeof arrived>>} */ result, /** @type {Box} */ tile) {
  assert.equal(result.changes.length, 1, 'one transition per navigation');
  const [change] = /** @type {[Change]} */ (result.changes);
  assert.deepEqual([change.old, change.new], [['tile'], ['head']]);
  assert.deepEqual(change.moving, MOVING);
  near(/** @type {Box} */ (change.start), /** @type {Box} */ (change.from), 'first frame');
  near(/** @type {Box} */ (change.from), tile, 'the tapped tile', 3);
  assert.deepEqual([result.most, result.left, result.marks], [1, 0, NOTHING_LEFT]);
}

/** Today's change: no bearer in either state, nothing moves. */
function plain(/** @type {Awaited<ReturnType<typeof arrived>>} */ result, changes = 1) {
  assert.equal(result.changes.length, changes);
  for (const change of result.changes) assert.deepEqual(change.moving, []);
  assert.deepEqual([result.left, result.marks], [0, NOTHING_LEFT]);
}

for (const { name, viewport, locale } of [
  { name: 'phone', viewport: PHONE, locale: 'en' },
  { name: 'desktop with sidebar', viewport: DESKTOP, locale: 'en' },
  { name: 'phone, right to left', viewport: PHONE, locale: 'ar' },
  { name: 'desktop, right to left', viewport: DESKTOP, locale: 'ar' },
]) {
  test(`${name}: the tile's seal travels into the page head, then back is today's change`, async () => {
    const { page, errors } = await open({ viewport, locale });
    const tile = await showTile(page);
    await page[viewport === PHONE ? 'tap' : 'click'](TILE_LINK);
    travelled(await arrived(page), tile);
    await page.goBack();
    plain(await arrived(page, '/'));
    assert.deepEqual(errors, []);
  });
}

test('a key figure tile travels the same way', async () => {
  for (const viewport of [PHONE, DESKTOP]) {
    const { page } = await open({ viewport });
    const link = 'a.metric-card--tile[data-route="/housekeeping"]';
    const tile = await page.evaluate((/** @type {string} */ selector) => {
      const el = /** @type {HTMLElement} */ (document.querySelector(selector));
      el.scrollIntoView({ block: 'center' });
      const { x, y, width } = /** @type {Element} */ (el.querySelector('.module-seal')).getBoundingClientRect();
      return { x, y, width };
    }, link);
    await page[viewport === PHONE ? 'tap' : 'click'](link);
    travelled(await arrived(page, '/housekeeping'), tile);
  }
});

test('two tiles of the same module: only the tapped one is named', async () => {
  const { page } = await open({ viewport: DESKTOP });
  await page.evaluate(() => {
    const tile = /** @type {HTMLElement} */ (document.querySelector('.widget--birthdays'));
    tile.parentElement?.append(tile.cloneNode(true));
  });
  const tile = await showTile(page);
  await page.click(TILE_LINK);
  travelled(await arrived(page), tile);
});

test('keyboard: Enter travels too, and focus ends where it does without the travel', async () => {
  const focus = [];
  for (const reducedMotion of [false, true]) {
    const { page } = await open({ viewport: DESKTOP, reducedMotion });
    const tile = await showTile(page);
    await page.focus(TILE_LINK);
    await page.keyboard.press('Enter');
    const result = await arrived(page);
    if (reducedMotion) plain(result);
    else travelled(result, tile);
    focus.push(await page.evaluate(() => `${document.activeElement?.tagName}#${document.activeElement?.id}.${document.activeElement?.className}`));
  }
  assert.equal(focus[0], focus[1]);
});

test('reduced motion: no name at any moment', async () => {
  const { page } = await open({ reducedMotion: true });
  await showTile(page);
  await page.tap(TILE_LINK);
  const result = await arrived(page);
  plain(result);
  assert.equal(result.most, 0);
});

test('a browser without view transitions: the page changes and nothing is named', async () => {
  const { page, errors } = await open({
    prepare: async (p) => { await p.evaluateOnNewDocument(() => { Object.defineProperty(Document.prototype, 'startViewTransition', { value: undefined, configurable: true }); }); },
  });
  await showTile(page);
  await page.tap(TILE_LINK);
  const result = await arrived(page);
  plain(result, 0);
  assert.equal(result.most, 0);
  assert.deepEqual(errors, []);
});

test('a page head without a seal: the tile seal does not fade out on its own', async () => {
  const { page } = await open();
  await page.addStyleTag({ content: '.module-seal--head { display: none !important; }' });
  await showTile(page);
  await page.tap(TILE_LINK);
  const result = await arrived(page);
  assert.equal(result.changes.length, 1);
  assert.deepEqual([result.changes[0]?.old, result.changes[0]?.new, result.changes[0]?.moving], [['tile'], [], []]);
  assert.deepEqual([result.left, result.marks], [0, NOTHING_LEFT]);
});

test('a module that is switched off lands on the overview, with no travel', async () => {
  const { page, errors } = await open({
    prepare: async () => {
      const { cookies } = /** @type {{ cookies: { name: string, value: string }[] }} */ (/** @type {unknown} */ (harness));
      const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const res = await fetch(`${harness.baseUrl}/api/v1/preferences`, {
        method: 'PUT',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': cookies.find((c) => c.name === 'csrf-token')?.value ?? '' },
        body: JSON.stringify({ disabled_modules: ['rewards'] }),
      });
      assert.equal(res.status, 200);
    },
  });
  // A tile the client still shows for a module that is off by now.
  await page.evaluate(() => {
    const link = /** @type {HTMLElement} */ (document.querySelector('.widget--birthdays .widget__link'));
    link.dataset.route = '/rewards';
    link.closest('.widget')?.querySelector('.widget__header .module-seal')?.setAttribute('style', '--seal-accent: var(--module-rewards, var(--color-accent))');
  });
  await showTile(page);
  await page.tap(TILE_LINK);
  await sleep(1500);
  const result = await arrived(page, '/');
  for (const change of result.changes) assert.deepEqual(change.moving, []);
  assert.deepEqual([result.most, result.left, result.marks], [0, 0, NOTHING_LEFT]);
  assert.deepEqual(errors, []);
});

test('a second tap during the change: never two bearers, none left', async () => {
  const { page, errors } = await open({ viewport: DESKTOP });
  await showTile(page);
  await page.evaluate((/** @type {string} */ selector) => {
    const start = document.startViewTransition.bind(document);
    let first = true;
    document.startViewTransition = (/** @type {any} */ arg) => {
      const transition = start(arg);
      if (first) {
        first = false;
        transition.ready.then(() => { /** @type {HTMLElement} */ (document.querySelector('.nav-sidebar [data-route="/tasks"]')).click(); });
      }
      return transition;
    };
    /** @type {HTMLElement} */ (document.querySelector(selector)).click();
  }, TILE_LINK);
  const result = await arrived(page, '/tasks');
  assert.equal(result.changes.length, 2);
  assert.deepEqual(result.changes[1]?.moving, []);
  assert.deepEqual([result.most, result.left, result.marks], [1, 0, NOTHING_LEFT]);
  assert.deepEqual(errors, []);
});

/** Holds the requests that match for `ms`. */
const slow = (/** @type {RegExp} */ url, ms = 900) => (/** @type {import('puppeteer').HTTPRequest} */ request) => {
  if (!url.test(request.url())) return false;
  setTimeout(() => request.continue(), ms);
  return true;
};

test('a page whose data loads slowly still receives the seal in its skeleton', async () => {
  const { page } = await open({ intercept: slow(/\/api\/v1\/birthdays(\?|$)/) });
  const tile = await showTile(page);
  await page.tap(TILE_LINK);
  await sleep(1200);
  travelled(await arrived(page), tile);
});

test('a page whose code loads slowly: it travels, unless the user did something else meanwhile', async () => {
  for (const again of [false, true]) {
    let hold = false;
    const later = slow(/birthdays.*\.js/);
    const { page } = await open({ intercept: (request) => hold && later(request) });
    const tile = await showTile(page);
    hold = true;
    await page.tap(TILE_LINK);
    await sleep(100);
    if (again) await page.keyboard.press('Shift');
    await sleep(1200);
    const result = await arrived(page);
    if (again) plain(result);
    else travelled(result, tile);
  }
});

test('a page that fails to load leaves no name behind', async () => {
  let fail = false;
  const { page } = await open({
    intercept: (request) => {
      if (!fail || !/birthdays.*\.js/.test(request.url())) return false;
      request.abort();
      return true;
    },
  });
  await showTile(page);
  fail = true;
  await page.tap(TILE_LINK);
  await sleep(2000);
  // The router may show its error card or reload the document; either way nothing is named.
  const left = await page.evaluate(() => ({
    bearers: [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).viewTransitionName === 'module-seal').length,
    travelling: document.documentElement.classList.contains('seal-travel'),
  }));
  assert.deepEqual(left, { bearers: 0, travelling: false });
});

// The group keeps the place it had in the old page's paint order, so the new page head
// would be drawn over the arriving seal. Only the pixels can tell.
test('the arriving seal is drawn over the page head, not behind it', async () => {
  for (const viewport of [PHONE, DESKTOP]) {
    const { page } = await open({ viewport });
    await showTile(page);
    // Slowed to minutes and jumped close to the end, never paused (Chrome may end a
    // paused transition): the seal stands just short of its place, over the page head.
    await page.evaluate((/** @type {string} */ selector) => {
      const root = document.documentElement;
      root.style.setProperty('--duration-md', '600s');
      root.style.setProperty('--ease-out', 'linear');
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (/** @type {any} */ arg) => {
        const transition = start(arg);
        transition.ready.then(() => {
          for (const a of document.getAnimations()) {
            if (!(/** @type {KeyframeEffect} */ (a.effect).pseudoElement?.includes('(module-seal)'))) continue;
            a.currentTime = 0.97 * Number(a.effect?.getComputedTiming().duration);
          }
          root.dataset.held = '';
        });
        return transition;
      };
      /** @type {HTMLElement} */ (document.querySelector(selector)).click();
    }, TILE_LINK);
    await page.waitForSelector('html[data-held]');
    await sleep(300);
    // The middle of the disc, where it is now and where it will rest.
    const { now, rest } = await page.evaluate(() => {
      const to = /** @type {Element} */ (document.querySelector('.module-seal--head')).getBoundingClientRect();
      const offset = (/** @type {string} */ name) => parseFloat(document.documentElement.style.getPropertyValue(name));
      const rest = { x: to.x + to.width / 4, y: to.y + to.height / 4, width: to.width / 2, height: to.height / 2 };
      return { rest, now: { ...rest, x: rest.x + 0.03 * offset('--seal-travel-x'), y: rest.y + 0.03 * offset('--seal-travel-y') } };
    });
    const held = await page.screenshot({ clip: now, encoding: 'base64' });
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('seal-travel')), 'still under way');
    await page.evaluate(() => { for (const a of document.getAnimations()) if (/** @type {KeyframeEffect} */ (a.effect).pseudoElement) a.finish(); });
    await arrived(page);
    const atRest = await page.screenshot({ clip: rest, encoding: 'base64' });
    // Mean colour of each crop, then their largest distance.
    const difference = await page.evaluate(async (/** @type {string[]} */ shots) => {
      const [a = [], b = []] = await Promise.all(shots.map(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(1, 1);
        const context = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
        context.drawImage(image, 0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      }));
      return Math.max(...a.map((value, i) => Math.abs(value - Number(b[i]))));
    }, [held, atRest]);
    assert.ok(difference < 20, `${viewport.width}px: the arriving seal differs from the resting one by ${difference}`);
  }
});
