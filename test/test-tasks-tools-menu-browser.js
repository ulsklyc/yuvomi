/**
 * Module: the "..." menu in the head of the tasks page on a wall tablet (#3143) - browser probe
 * Purpose: a paired display reads tasks and may not write them. From 768px on, view and filter
 *          stand in the head as buttons of their own, so the menu had no entry left: it opened
 *          as an empty strip under the head. The button stands only where the menu has something.
 * Run: npm run test:tasks-tools-menu-browser (hangs in test:document-guards)
 *
 * WHY IN A BROWSER. Which entry is left is decided by the rights (markup) and by a media and a
 * container query (stylesheet) together; only the drawn page knows the answer.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {import('puppeteer').BrowserContext} */
let context;
/** @type {import('puppeteer').Page} */
let display;

before(async () => {
  harness = await startHarness();
  // The signed-in admin of the seed sets up a display and fetches its pairing code.
  const { cookies } = /** @type {{ cookies: { name: string, value: string }[] }} */ (/** @type {unknown} */ (harness));
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const csrf = cookies.find((c) => c.name === 'csrf-token')?.value ?? '';
  const post = async (/** @type {string} */ path, /** @type {object} */ body) => {
    const res = await fetch(`${harness.baseUrl}/api/v1${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie, 'X-CSRF-Token': csrf },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 201, path);
    return (await res.json()).data;
  };
  const { id } = await post('/displays', { display_name: 'Kitchen' });
  const { code } = await post(`/displays/${id}/pairing-code`, {});

  // A browser context of its own: the tablet carries the display cookie and no session.
  context = await harness.browser.createBrowserContext();
  display = await context.newPage();
  await display.setBypassServiceWorker(true);
  await display.goto(`${harness.baseUrl}/login`, { waitUntil: 'domcontentloaded' });
  const paired = await display.evaluate(async (/** @type {string} */ c) => (await fetch('/api/v1/displays/pair', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }),
  })).status, code);
  assert.equal(paired, 201, 'the display is paired');
});

after(async () => {
  await context?.close();
  await harness?.close();
});

/**
 * Loads the tasks page at one size; says whether "..." stands, and what its menu shows.
 * @param {import('puppeteer').Page} page @param {number} width @param {number} height
 * @param {() => Promise<unknown>} load
 */
async function openTools(page, width, height, load) {
  await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await load();
  await page.waitForSelector('#tasks-tools-menu', { timeout: 15000 });
  await page.waitForSelector('.tasks-toolbar .page-tools-btn i, .tasks-toolbar .page-tools-btn svg', { timeout: 15000 });
  const button = await page.$('.tasks-toolbar .page-tools-btn');
  if (!button) throw new Error('no tools button in the tasks head');
  if (!(await button.evaluate((el) => el.checkVisibility()))) return { button: false, reachable: 0 };
  await button.click();
  await page.waitForFunction(() => {
    const panel = /** @type {HTMLElement} */ (document.getElementById('tasks-tools-menu'));
    return panel.matches(':popover-open') && getComputedStyle(panel).opacity === '1' && !panel.getAnimations().length;
  }, { timeout: 15000 });
  // Reachable: the entry itself is what lies at its middle.
  const reachable = await page.evaluate(() => [...document.querySelectorAll('#tasks-tools-menu .popover-menu__item')]
    .filter((item) => {
      const box = item.getBoundingClientRect();
      return box.height > 0 && item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }).length);
  return { button: true, reachable };
}

const onDisplay = (/** @type {number} */ width, /** @type {number} */ height) => openTools(display, width, height,
  () => display.goto(`${harness.baseUrl}/tasks`, { waitUntil: 'domcontentloaded' }));

/** @type {[name: string, width: number, height: number][]} */
const IPAD = [['landscape', 1180, 820], ['portrait', 820, 1180]];
for (const [name, width, height] of IPAD) {
  test(`#3143: wall tablet, iPad ${name}: no "..." that opens an empty menu`, async () => {
    assert.deepEqual(await onDisplay(width, height), { button: false, reachable: 0 });
    // The same head still offers what the menu would have held.
    for (const selector of ['.tasks-toolbar__filter', '.tasks-toolbar [data-view="kanban"]']) {
      assert.ok(await display.$eval(selector, (el) => el.checkVisibility()), selector);
    }
  });
}

test('#3143: wall tablet below 768px: the menu holds the views, so "..." stands', async () => {
  const tools = await onDisplay(600, 960);
  assert.equal(tools.button, true);
  assert.equal(tools.reachable, 3, 'the three views');
});

test('#3143: whoever may write keeps "..." on the iPad', async () => {
  const page = await openPage(harness, { device: 'tablet' });
  const tools = await openTools(page, 1180, 820, () => gotoRoute(page, '/tasks'));
  assert.equal(tools.button, true);
  assert.ok(tools.reachable >= 3, `entries within reach: ${tools.reachable}`);
  await page.close();
});
