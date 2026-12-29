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
const newTask = async (/** @type {string} */ title, /** @type {object} */ more = {}) =>
  (await writer('POST', '/tasks', { title, due_date: today(), priority: 'urgent', ...more })).data;

test('the wall display shows a task added and ticked off on another device', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await enterDashboardWall(page);
  await page.waitForSelector('#wall-surface .wall__stage');
  await sleep(1000);
  // Assigned: the wall lists a task in its person's column, and Emma's has room.
  const { data: members } = await writer('GET', '/family/members');
  const emma = members.find((/** @type {{ display_name: string }} */ m) => m.display_name.startsWith('Emma')).id;
  const task = await newTask('Zebrafutter holen', { assigned_to: [emma] });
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

test('a history grown with "load more" is not cut back to its first page', async () => {
  for (let i = 0; i < 55; i += 1) {
    const task = await newTask(`Schritt ${i}`);
    await writer('PATCH', `/tasks/${task.id}/status`, { status: 'done' });
  }
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/tasks?view=history');
  await page.click('#history-more');
  await page.waitForFunction(() => document.querySelector('.app-content')?.textContent?.includes('Schritt 0'));
  await sleep(500);
  const task = await newTask('Schritt zuletzt');
  await writer('PATCH', `/tasks/${task.id}/status`, { status: 'done' });
  await sleep(SOON);
  assert.ok(await page.evaluate(() => document.querySelector('.app-content')?.textContent?.includes('Schritt 0')), 'the older entries stay');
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

/** A second device with a browser and a sign-in of its own. */
async function secondSession() {
  const res = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'linda', password: 'demo1234' }),
  });
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie().map((line) => {
    const [name, ...value] = line.split(';')[0].split('=');
    return { name, value: value.join('='), url: harness.baseUrl };
  });
  const context = await harness.browser.createBrowserContext();
  return { context, cookies, own: { ...harness, context, cookies } };
}

/** Counts the requests of `page` for one API path. */
function requests(/** @type {Page} */ page, /** @type {string} */ path) {
  const count = { n: 0 };
  page.on('request', (/** @type {import('puppeteer').HTTPRequest} */ req) => {
    if (new URL(req.url()).pathname === `/api/v1${path}`) count.n += 1;
  });
  return count;
}

test('a tick in one browser shows in another, signed in on its own', async () => {
  const task = await newTask('Pinguin füttern');
  const other = await secondSession();
  const phone = await openPage(other.own, { device: 'mobile' });
  const wall = await openPage(harness, { device: 'desktop' });
  await gotoRoute(wall, '/tasks');
  await gotoRoute(phone, '/tasks');
  await shows(wall, 'Pinguin füttern');
  await shows(phone, 'Pinguin füttern');
  await phone.click(`[data-swipe-id="${task.id}"] [data-action="toggle-status"]`);
  await gone(wall, 'Pinguin füttern');
  await wall.close();
  await other.context.close();
});

test('after the network was away the page catches up', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/tasks');
  await sleep(1000);
  await page.setOfflineMode(true);
  await newTask('Robbe wiegen');
  await sleep(SOON);
  await page.setOfflineMode(false);
  await shows(page, 'Robbe wiegen');
  await page.close();
});

test('many writes at once cost the open page one or two loads', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/tasks');
  await sleep(1000);
  const loads = requests(page, '/tasks');
  for (let i = 0; i < 20; i += 1) await newTask(`Ameise ${i}`);
  await shows(page, 'Ameise 19');
  await sleep(SOON);
  assert.ok(loads.n >= 1 && loads.n <= 2, `${loads.n} loads`);
  await page.close();
});

test('leaving the page ends its polling, and so does the end of the session', async () => {
  const other = await secondSession();
  const page = await openPage(other.own, { device: 'desktop' });
  await gotoRoute(page, '/tasks');
  const polls = requests(page, '/dashboard/versions');
  await sleep(SOON);
  assert.ok(polls.n >= 1, 'the tasks page asks');

  // Within the app, to a page that does not listen.
  await page.click('a[data-route="/notes"]');
  await page.waitForFunction(() => window.location.pathname === '/notes');
  await sleep(1000);
  polls.n = 0;
  await sleep(SOON);
  assert.equal(polls.n, 0, 'none after leaving');

  await page.click('a[data-route="/tasks"]');
  await page.waitForFunction(() => window.location.pathname === '/tasks');
  await sleep(2000);
  // Signed out elsewhere: the next poll is refused and the sign-in page stands.
  await page.deleteCookie(...other.cookies.map((c) => ({ name: c.name, url: c.url })));
  await page.waitForFunction(() => window.location.pathname === '/login', { timeout: SOON });
  await sleep(1000);
  polls.n = 0;
  await sleep(SOON);
  assert.equal(polls.n, 0, 'none on the sign-in page');
  await other.context.close();
});
