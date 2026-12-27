/**
 * Module: the CSV recipe import dialog in a real browser (#2882)
 * Purpose: what only the running dialog can show - a second tap on Import sends
 *          nothing, a dialog closed while the import runs still says how it
 *          ended, and a cell that looks like HTML is drawn as text.
 *
 * Run: npm run test:recipe-import-browser (builds the browser-test layout first)
 * Dependencies: test/document-guards-harness.js
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';
import { tempDir } from './tmp-dir.js';

// The page-side fetches are browser URLs; test:db-isolation cannot tell.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {import('puppeteer').Page} */
let page;
/** @type {import('puppeteer').HTTPRequest[]} imports held back before they reach the server */
const held = [];

before(async () => {
  harness = await startHarness();
  page = await openPage(harness, {
    device: 'desktop',
    locale: 'en',
    requestInterceptor: (req) => {
      if (!req.url().endsWith('/recipes/import') || !req.postData()?.includes('"dry_run":false')) return false;
      held.push(req);
      return true;
    },
  });
}, { timeout: 120_000 });

after(async () => { await harness?.close(); }, { timeout: 60_000 });

/** Opens the dialog, chooses a file of these names and waits for the preview. @param {string[]} names */
async function preview(names) {
  held.length = 0;
  await gotoRoute(page, '/recipes');
  const file = join(tempDir('recipe-import'), 'recipes.csv');
  writeFileSync(file, `name\n${names.map((n) => `"${n.replace(/"/g, '""')}"`).join('\n')}\n`);
  await page.click('#recipes-import');
  const input = await page.waitForSelector('#recipe-import-file');
  await /** @type {import('puppeteer').ElementHandle<HTMLInputElement>} */ (input).uploadFile(file);
  await page.waitForSelector('#recipe-import-commit:not([disabled])');
}

const tapImport = () => page.$eval('#recipe-import-commit', (el) => { /** @type {HTMLElement} */ (el).click(); /** @type {HTMLElement} */ (el).click(); });

async function heldImport() {
  for (let i = 0; i < 100 && !held.length; i++) await new Promise((r) => setTimeout(r, 50));
  // Time for a second request to show up, if one were sent.
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(held.length, 1, 'one import request');
  return held[0];
}

const stored = () => page.evaluate(async () => (await (await fetch('/api/v1/recipes')).json()).data.map((/** @type {any} */ r) => r.title));

const toastSays = (/** @type {string} */ type) => page.waitForSelector(`.toast--${type}`, { timeout: 8000 });

test('a second tap imports nothing twice', async () => {
  await preview(['Tapped twice']);
  await tapImport();
  const request = await heldImport();
  assert.equal(await page.$eval('#recipe-import-file', (el) => /** @type {HTMLInputElement} */ (el).disabled), true);
  await request.continue();
  await page.waitForSelector('#recipe-import-commit', { hidden: true });
  assert.equal((await stored()).filter((/** @type {string} */ t) => t === 'Tapped twice').length, 1);
});

test('a dialog closed during the import still reports success, and the list shows the recipes', async () => {
  await preview(['Closed early']);
  await tapImport();
  const request = await heldImport();
  await page.keyboard.press('Escape');
  // A chosen column may make the dialog ask before it goes.
  await page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('#confirm-modal-ok'))?.click());
  await page.waitForSelector('#recipe-import-commit', { hidden: true });
  await request.continue();
  await toastSays('success');
  await page.waitForFunction(() => document.querySelector('#recipes-list')?.textContent?.includes('Closed early'));
});

test('a dialog closed during a failing import says that it failed', async () => {
  await preview(['Never arrives']);
  await tapImport();
  const request = await heldImport();
  await page.keyboard.press('Escape');
  await page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('#confirm-modal-ok'))?.click());
  await page.waitForSelector('#recipe-import-commit', { hidden: true });
  await request.respond({ status: 500, contentType: 'application/json', body: '{"error":"x","code":500}' });
  await toastSays('danger');
  assert.ok(!(await stored()).includes('Never arrives'));
});

test('a cell that looks like HTML is shown as text', async () => {
  const name = '<img src=x onerror="window.__pwned=1">';
  await preview([name]);
  assert.equal(await page.$eval('#recipe-import-rows .recipe-import__name', (el) => el.textContent), name);
  assert.equal(await page.$('#recipe-import-rows img'), null);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pwned), undefined);
});
