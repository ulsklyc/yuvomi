/**
 * Module: switching areas in Health on a narrow screen (#2361) - browser probe
 * Purpose: below the split width an area is a level of its own. Going there and
 *          back must not move anything that was already on screen (layout shift 0,
 *          measured by Chrome, no frame time involved), runs through the shared
 *          drill-down swap (utils/content-swap.ts swapRegion) and ends on the
 *          last requested area, also when the next tap comes before the swap ran.
 * Run: npm run test:health-area-switch-browser (part of test:document-guards).
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const TABLET = { width: 768, height: 1024, isMobile: true, hasTouch: true };

/** @typedef {import('puppeteer').Page} Page */
/** @typedef {typeof window & { __shifts: unknown[], __swaps: string[], yuvomi: { navigate: (path: string) => void } }} ProbeWindow */

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
before(async () => { harness = await startHarness(); });
after(async () => { await harness?.close(); });

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {{ viewport?: typeof PHONE | null, device?: string, reducedMotion?: boolean }} [options] */
async function open({ viewport = PHONE, device = 'mobile', reducedMotion = false } = {}) {
  await harness.reset();
  const page = await openPage(harness, { device, locale: 'en' });
  if (viewport) await page.setViewport(viewport);
  if (reducedMotion) {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  }
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (/** @type {unknown} */ err) => errors.push(String(err)));
  await gotoRoute(page, '/health');
  await rest(page);
  await page.evaluate(() => {
    const probe = /** @type {ProbeWindow} */ (window);
    probe.__shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of /** @type {any[]} */ (list.getEntries())) {
        probe.__shifts.push({
          value: entry.value,
          sources: (entry.sources ?? []).map((/** @type {any} */ s) => `${s.node?.className || s.node?.nodeName} `
            + `${Math.round(s.previousRect.x)},${Math.round(s.previousRect.y)} -> ${Math.round(s.currentRect.x)},${Math.round(s.currentRect.y)}`),
        });
      }
    }).observe({ type: 'layout-shift' });
    probe.__swaps = [];
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (/** @type {any} */ arg) => {
      probe.__swaps.push([...(arg?.types ?? [])].join());
      return start(arg);
    };
  });
  return { page, errors };
}

/** Until the DOM holds still and no skeleton is on screen. */
async function rest(/** @type {Page} */ page) {
  await page.evaluate(() => new Promise((/** @type {(value?: unknown) => void} */ resolve) => {
    const started = performance.now();
    let last = started;
    const observer = new MutationObserver(() => { last = performance.now(); });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const tick = () => {
      const busy = [...document.querySelectorAll('.skeleton, [data-health-status-pending], [data-health-priority-pending]')]
        .some((el) => el.checkVisibility());
      const now = performance.now();
      if ((!busy && now - last > 500) || now - started > 15000) {
        observer.disconnect();
        resolve();
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

const state = (/** @type {Page} */ page) => page.evaluate(() => ({
  path: location.pathname,
  title: document.querySelector('.health-toolbar .page-toolbar__title')?.textContent?.trim(),
  panels: [...document.querySelectorAll('[data-health-panel]')].filter((p) => p.checkVisibility()).map((p) => p.getAttribute('data-health-panel')),
  list: document.querySelector('.health-areas')?.checkVisibility(),
}));

const takeShifts = (/** @type {Page} */ page) => page.evaluate(() => /** @type {ProbeWindow} */ (window).__shifts.splice(0));
const takeSwaps = (/** @type {Page} */ page) => page.evaluate(() => /** @type {ProbeWindow} */ (window).__swaps.splice(0));
const row = (/** @type {string} */ area) => `.health-area-row[data-md-id="${area}"]`;

async function goAndReturn(/** @type {Page} */ page, /** @type {string} */ area) {
  await page.tap(row(area));
  await rest(page);
  assert.deepEqual((await state(page)).panels, [`/health/${area}`]);
  assert.deepEqual(await takeShifts(page), [], `layout shift on the way into ${area}`);
  assert.deepEqual(await takeSwaps(page), ['region-forward']);

  await page.tap('.health-toolbar__back');
  await page.waitForFunction(() => location.pathname === '/health');
  await rest(page);
  assert.deepEqual(await state(page), { path: '/health', title: 'Health', panels: ['/health'], list: true });
  assert.deepEqual(await takeShifts(page), [], `layout shift on the way back from ${area}`);
  assert.deepEqual(await takeSwaps(page), ['region-back']);
}

for (const { name, viewport } of [{ name: 'phone', viewport: PHONE }, { name: 'tablet', viewport: TABLET }]) {
  test(`${name}: into an area and back moves nothing and runs the drill-down swap`, async () => {
    const { page, errors } = await open({ viewport });
    for (const area of ['cycle', 'vitals']) await goAndReturn(page, area);
    assert.deepEqual(errors, []);
  });
}

test('phone: the overview comes back at the scroll position it was left at', async () => {
  const { page } = await open();
  const scrollTop = () => page.evaluate(() => Math.round(document.querySelector('.health-browse')?.scrollTop ?? -1));
  await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('.health-browse')).scrollTop = 150; });
  await rest(page);
  const left = await scrollTop();
  assert.ok(left > 0, 'the overview has to scroll for this case');

  // Not page.tap: it may scroll the row into view first.
  await page.evaluate((/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector)).click(), row('vitals'));
  await rest(page);
  assert.equal(await scrollTop(), 0);
  await page.tap('.health-toolbar__back');
  await page.waitForFunction(() => location.pathname === '/health');
  await rest(page);
  assert.equal(await scrollTop(), left);
});

test('reduced motion: the same swap, nothing moves', async () => {
  const { page } = await open({ reducedMotion: true });
  await goAndReturn(page, 'cycle');
});

test('a second tap before the swap has run wins, and Back and Forward stay true', async () => {
  const { page, errors } = await open();
  await page.evaluate((/** @type {string[]} */ selectors) => {
    for (const selector of selectors) /** @type {HTMLElement} */ (document.querySelector(selector)).click();
  }, [row('vitals'), row('cycle')]);
  await rest(page);
  assert.deepEqual((await state(page)).panels, ['/health/cycle']);
  assert.equal((await state(page)).path, '/health/cycle');

  await page.goBack();
  await page.goBack();
  await page.waitForFunction(() => location.pathname === '/health');
  await rest(page);
  assert.deepEqual((await state(page)).panels, ['/health']);
  await page.goForward();
  await rest(page);
  assert.deepEqual((await state(page)).panels, ['/health/vitals']);
  assert.deepEqual(errors, []);
});

test('into an area and straight back ends on the overview', async () => {
  const { page, errors } = await open();
  await page.evaluate((/** @type {string} */ selector) => {
    /** @type {HTMLElement} */ (document.querySelector(selector)).click();
    window.history.back();
  }, row('vitals'));
  await sleep(500);
  await rest(page);
  assert.deepEqual(await state(page), { path: '/health', title: 'Health', panels: ['/health'], list: true });
  assert.deepEqual(errors, []);
});

test('leaving the page during a switch raises nothing', async () => {
  const { page, errors } = await open();
  await page.evaluate((/** @type {string} */ selector) => {
    /** @type {HTMLElement} */ (document.querySelector(selector)).click();
    /** @type {ProbeWindow} */ (window).yuvomi.navigate('/tasks');
  }, row('cycle'));
  await sleep(1500);
  assert.equal(await page.evaluate(() => location.pathname), '/tasks');
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('.health-page'))), false);
  assert.deepEqual(errors, []);
});

test('desktop: the area changes in the column beside the list, without a region swap', async () => {
  const { page } = await open({ viewport: null, device: 'desktop' });
  await page.click(row('vitals'));
  await rest(page);
  assert.deepEqual((await state(page)).panels, ['/health/vitals']);
  assert.deepEqual(await takeSwaps(page), []);
});
