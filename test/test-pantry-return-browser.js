/**
 * Pantry: a step that falls while the page is away (#3722, #3719) - browser probe
 * Purpose: test/test-pantry-parked.js fires pagehide and pageshow by hand. Here Chromium does it:
 *          the real page goes behind another tab, or is left for another document and comes back
 *          out of the back/forward cache, so the order of the listeners,
 *          `document.visibilityState` and the fate of a request in flight are the browser's own.
 *          Behind another tab the page runs on and reads the refusal unseen. In the cache it is
 *          frozen, and reads an answer that came meanwhile only once it is shown again.
 * Run: npm run test:pantry-return-browser (part of test:document-guards)
 *
 * The page is the real render() of public/pages/pantry/ on an own server with a free port. No
 * request interception: it switches the back/forward cache off. Every probe checks that the page
 * was really hidden, or really came out of that cache: a fresh load tells the step another way.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { packageFiles } from '../scripts/build/vite-plugins.ts';
import { serveTs, LIT_IMPORT_MAP } from './serve-public.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

// express has no types here: a computed name keeps the import untyped.
const expressName = 'express';
const { default: express } = /** @type {any} */ (await import(expressName));

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const OUTBOX = 'yuvomi:pantry:outbox';

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${LIT_IMPORT_MAP}
<script src="/lucide.min.js"></script></head><body><main id="c"></main>
<div id="toast-container-polite" class="toast-container" role="status"></div><div id="toast-container-assertive" class="toast-container" role="alert"></div></body></html>`;

/** The stock of the stub, and what it does with the next PATCH. */
const stub = { quantity: 250, version: 1, status: 200, patches: 0, release: /** @type {() => void} */ (() => {}) };

/** @type {import('puppeteer').Browser} */
let browser;
/** @type {import('puppeteer').Page} */
let page;
/** @type {import('node:http').Server} */
let server;
let origin = '';
/** @type {string[]} */
const pageErrors = [];

before(async () => {
  /** @typedef {(req: any, res: any) => unknown} Handler */
  /** @type {{ use(...args: any[]): void, get(path: string, fn: Handler): void, patch(path: string, fn: Handler): void, listen(port: number, host: string, fn: () => void): import('node:http').Server }} */
  const app = express();
  app.use(express.json());
  app.get('/probe.html', (_req, res) => { res.type('html').send(HTML); });
  app.get('/away.html', (_req, res) => { res.type('html').send('<!doctype html><title>away</title>'); });
  const batch = () => ({ id: 7, product_id: 1, name: 'Butter', quantity: stub.quantity, version: stub.version, unit: 'g', location_id: null, expires_on: null, note: null });
  app.get('/api/v1/pantry', (_req, res) => {
    res.json({ data: [batch()], products: [{ id: 1, name: 'Butter', min_quantity: null, unit: 'g' }], locations: [], categories: [] });
  });
  app.patch('/api/v1/pantry/7', async (req, res) => {
    stub.patches += 1;
    await new Promise((r) => { stub.release = () => r(undefined); });
    if (stub.status !== 200) { res.status(stub.status).json({ error: 'No.', code: stub.status }); return; }
    stub.quantity = req.body.quantity;
    stub.version += 1;
    res.json({ data: batch() });
  });
  app.use('/api', (/** @type {any} */ _req, /** @type {any} */ res) => { res.json({ data: [] }); });
  app.use(serveTs(PUB));
  for (const [name, file] of packageFiles(ROOT)) app.get(`/${name}`, (_req, res) => { res.sendFile(file, { dotfiles: 'allow' }); });
  app.use(express.static(PUB, { dotfiles: 'allow' }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => r(undefined)); });
  origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

/** The page as the shell mounts it, with the messages kept. */
beforeEach(async () => {
  Object.assign(stub, { quantity: 250, version: 1, status: 200, patches: 0, release: () => {} });
  pageErrors.length = 0;
  await page?.close();
  page = await browser.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.goto(`${origin}/probe.html`, { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem('yuvomi-locale', 'en');
    const w = /** @type {any} */ (window);
    w.told = [];
    w.shown = [];
    window.addEventListener('pageshow', (e) => w.shown.push(e.persisted));
    const paths = ['/i18n.js', '/shell/modules.ts', '/pages/pantry/index.ts'];
    const [i18n, modules, pantry] = await Promise.all(paths.map((p) => import(p)));
    await i18n.initI18n();
    modules.registerModules({ isModuleDisabled: () => false });
    new MutationObserver((records) => {
      for (const node of records.flatMap((r) => [...r.addedNodes])) {
        const el = /** @type {HTMLElement} */ (node);
        const toast = el.nodeType === 1 ? (el.matches('.toast') ? el : el.querySelector('.toast')) : null;
        if (toast) w.told.push(toast.textContent?.trim());
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
    await pantry.render(document.getElementById('c'), { user: { id: 4 } });
  });
});

/** @param {() => boolean | Promise<boolean>} pred @param {string} what */
async function until(pred, what) {
  const end = Date.now() + 5000;
  while (!(await pred())) {
    assert.ok(Date.now() < end, `timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const told = () => page.evaluate(() => /** @type {any} */ (window).told);
const parked = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]'), OUTBOX);
const quiet = () => new Promise((r) => setTimeout(r, 400));

const tapMinus = () => page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.pantry-stepper [data-action="decrease"]')).click());

/** One tap on minus, and away before the debounce ends: the pagehide sends the step. */
async function tapAndLeave() {
  await tapMinus();
  await page.goto(`${origin}/away.html`);
  await until(() => stub.patches === 1, 'the step to be sent by the pagehide');
}

async function comeBack() {
  await page.goBack();
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).shown), [true], 'out of the back/forward cache, not a new load');
}

test('#3722: a step refused behind another tab is told once the pantry is in view again, by its name', async () => {
  const other = await browser.newPage();
  try {
    await page.bringToFront();
    await until(() => page.evaluate(() => document.visibilityState === 'visible'), 'the pantry to be in front');
    await tapMinus();
    await until(() => stub.patches === 1, 'the step to be sent');
    await other.bringToFront();
    await until(() => page.evaluate(() => document.visibilityState === 'hidden'), 'the pantry to be hidden');
    stub.status = 500;
    stub.release();
    await until(async () => (await parked()).some((/** @type {any} */ e) => e.fell), 'the step to fall unseen');
    await quiet();
    const unseen = (await told()).length;
    await page.bringToFront();
    await until(async () => (await told()).length > unseen, 'the step to be told');
    await quiet();
    const messages = (await told()).slice(unseen);
    assert.equal(messages.length, 1, JSON.stringify(messages));
    assert.match(messages[0], /Butter/);
    assert.deepEqual(await parked(), []);
    assert.deepEqual(pageErrors, []);
  } finally {
    await other.close();
  }
});

test('#3719: a step refused while the page lies in the back/forward cache is told once when it is back', async () => {
  await tapAndLeave();
  assert.equal((await parked()).length, 1, 'the pagehide left a notice');
  stub.status = 500;
  stub.release();
  await quiet();
  await comeBack();
  await until(async () => (await told()).length > 0, 'the step to be told');
  await quiet();
  assert.equal((await told()).length, 1, JSON.stringify(await told()));
  assert.deepEqual(await parked(), []);
  assert.deepEqual(pageErrors, []);
});

test('#3722: a step that landed while the page was away is not told', async () => {
  await tapAndLeave();
  stub.release();
  await until(() => stub.quantity !== 250, 'the step to land');
  await quiet();
  await comeBack();
  await until(async () => (await parked()).length === 0, 'the notice to go');
  await quiet();
  assert.deepEqual(await told(), []);
  assert.deepEqual(pageErrors, []);
});

test('#3719: a step refused once the page is back is told in its own message, and not again on the next return', async () => {
  await tapAndLeave();
  stub.status = 500;
  await comeBack();
  stub.release();
  await until(async () => (await told()).length > 0, 'the failure to be told');
  await quiet();
  assert.equal((await told()).length, 1, JSON.stringify(await told()));
  assert.deepEqual(await parked(), []);
  await page.goto(`${origin}/away.html`);
  await page.goBack();
  await quiet();
  assert.equal((await told()).length, 1);
  assert.deepEqual(pageErrors, []);
});
