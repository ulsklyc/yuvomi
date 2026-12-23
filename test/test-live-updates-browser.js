/**
 * Module: live updates in the browser (#2994)
 * Purpose: what another device writes shows on an open wall display, tasks page
 *          and calendar page within one poll - without taking away a half-typed
 *          form, the scroll position or the focus, and without loading a second
 *          time for the page's own tick. A second "device" is a plain API
 *          client; the page is the built app in Chromium.
 * Run: npm run test:live-updates-browser
 * Dependencies: puppeteer, test/document-guards-harness.js
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startHarness, openPage, gotoRoute, enterDashboardWall } from './document-guards-harness.js';

/** One poll (10 s) plus the load. */
const SOON = 14_000;
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** @type {any} */
let harness;
/** @type {(method: string, path: string, body?: unknown) => Promise<any>} */
let writer;

before(async () => {
  harness = await startHarness();
  const cookie = harness.cookies.map((/** @type {{ name: string, value: string }} */ c) => `${c.name}=${c.value}`).join('; ');
  const me = await (await fetch(`${harness.baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  writer = async (method, path, body) => {
    const res = await fetch(`${harness.baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': me.csrfToken },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.ok(res.ok, `${method} ${path}: ${res.status}`);
    return res.json();
  };
});

after(() => harness?.close());

const today = () => new Date().toLocaleDateString('sv-SE');
/** @typedef {import('puppeteer').Page} Page */
const shows = (/** @type {Page} */ page, /** @type {string} */ text) => page.waitForFunction(
  (needle) => /** @type {HTMLElement} */ (document.querySelector('.app-content')).textContent?.includes(needle), { timeout: SOON }, text);
const gone = (/** @type {Page} */ page, /** @type {string} */ text) => page.waitForFunction(
  (needle) => !document.querySelector('.app-content')?.textContent?.includes(needle), { timeout: SOON }, text);
const newTask = async (/** @type {string} */ title) => (await writer('POST', '/tasks', { title, due_date: today(), priority: 'urgent' })).data;

test('the wall display shows a task added and ticked off on another device', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await enterDashboardWall(page);
  await page.waitForSelector('#wall-surface .wall__stage');
  await sleep(1000);
  const task = await newTask('Zebrafutter holen');
  await shows(page, 'Zebrafutter holen');
  await writer('PATCH', `/tasks/${task.id}/status`, { status: 'done' });
  await page.waitForFunction(() => ![...document.querySelectorAll('#wall-surface *')].some((/** @type {Element} */ el) =>
    el.children.length === 0 && el.textContent.includes('Zebrafutter') && !el.closest('[class*="done"]')), { timeout: SOON });
  await page.close();
});

test('the tasks page updates, keeps scroll and focus, and leaves a half-typed form alone', async () => {
  const task = await newTask('Giraffe baden');
  const page = await openPage(harness, { device: 'mobile' });
  await gotoRoute(page, '/tasks');
  await shows(page, 'Giraffe baden');

  // Scrolled down, the focus on a row's control.
  const before = await page.evaluate(() => {
    const port = /** @type {HTMLElement} */ (document.querySelector('.app-content'));
    port.scrollTop = 300;
    const control = /** @type {HTMLElement} */ ([...document.querySelectorAll('#task-list [data-swipe-id] button')]
      .find((/** @type {Element} */ el) => el.getBoundingClientRect().top > 200));
    control.focus({ preventScroll: true });
    return { top: port.scrollTop, row: /** @type {HTMLElement} */ (control.closest('[data-swipe-id]')).dataset.swipeId };
  });
  assert.ok(before.top > 0, 'the page scrolls');
  await writer('PUT', `/tasks/${task.id}`, { title: 'Giraffe duschen' });
  await shows(page, 'Giraffe duschen');
  assert.deepEqual(await page.evaluate(() => ({
    top: document.querySelector('.app-content')?.scrollTop,
    row: /** @type {HTMLElement | null | undefined} */ (document.activeElement?.closest('[data-swipe-id]'))?.dataset.swipeId,
  })), before);

  // A form being filled: nothing is redrawn until it is closed.
  await page.click('.page-fab');
  await page.waitForSelector('#task-title');
  await sleep(500);
  await page.type('#task-title', 'halb getippt');
  await writer('PUT', `/tasks/${task.id}`, { title: 'Giraffe trocknen' });
  await sleep(SOON);
  assert.equal(await page.$eval('#task-title', (/** @type {any} */ el) => el.value), 'halb getippt');
  assert.ok(!(await page.$eval('#task-list', (/** @type {any} */ el) => String(el.textContent))).includes('Giraffe trocknen'), 'the list waits');
  // Close and discard, as a person would.
  await page.click('dialog[open] .modal-panel__close');
  await page.waitForSelector('#confirm-modal-ok', { visible: true });
  await sleep(500);
  await page.click('#confirm-modal-ok');
  await shows(page, 'Giraffe trocknen');
  await page.close();
});

test('the tasks page does not load a second time for its own tick', async () => {
  const task = await newTask('Nashorn kämmen');
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/tasks');
  await shows(page, 'Nashorn kämmen');
  await sleep(1000);
  let loads = 0;
  page.on('request', (/** @type {import('puppeteer').HTTPRequest} */ req) => { if (new URL(req.url()).pathname === '/api/v1/tasks') loads += 1; });
  await page.click(`[data-swipe-id="${task.id}"] [data-action="toggle-status"]`);
  await gone(page, 'Nashorn kämmen');
  await sleep(SOON);
  assert.equal(loads, 1, 'the reload after the tick, none from the poll');
  await page.close();
});

test('the calendar page shows an event added through the API', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/calendar');
  await sleep(1000);
  await writer('POST', '/calendar', { title: 'Elefantenparade', start_datetime: `${today()}T12:00`, end_datetime: `${today()}T13:00` });
  await shows(page, 'Elefantenparade');
  await page.close();
});
