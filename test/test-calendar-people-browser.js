/**
 * Module: the People view, laid out (#1062) - browser probe
 * Purpose: columns keep 150px and the grid scrolls sideways when they do not fit;
 *          the date column and the names stay put while it scrolls.
 * Run: npm run test:calendar-people-browser
 *
 * Why in a browser: only layout knows widths and sticky cells. No server: a static
 * page with the real style sheets and the markup renderPeopleView() writes.
 */

import { test, before, after } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { tempDir } from './tmp-dir.js';
import { styleTags } from './read-source.js';

register('./test-browser-loader.mjs', import.meta.url);

const SHEETS = ['tokens', 'reset', 'layout', 'typography', 'time-grid', 'calendar'];

/** The markup of a week with `members` household members. */
async function view(/** @type {number} */ members) {
  const { __test } = await import('../public/pages/calendar/index.ts');
  let html = '';
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    replaceChildren() { html = ''; },
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html += chunk; },
    querySelector: () => ({ addEventListener() {}, scrollTo() {} }),
  }));
  globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: false }) });
  const users = Array.from({ length: members }, (_, i) => ({ id: i + 1, display_name: `Member ${i + 1}` }));
  Object.assign(__test.state, {
    cursor: '2026-12-23', today: '2026-12-23', weekStart: 1, view: 'people', users, people: new Set(), assignedToMe: false,
    hiddenSources: new Map(), holidays: [], scheduleEntries: [], tasks: [], wasteOccurrences: [],
    events: [{ id: 1, title: 'A rather long title that has to be cut', start_datetime: '2026-12-22T08:00:00', end_datetime: '2026-12-22T09:00:00', all_day: 0, assigned_users: [users[0]] }],
  });
  __test.renderPeopleView(container);
  return html;
}

/** @type {import('puppeteer').Browser} */
let browser;
/** @type {string} */
let dir;

before(async () => {
  dir = tempDir('yuvomi-calendar-people-');
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'] });
});

after(async () => {
  await browser?.close();
});

/** The laid-out grid, before and after scrolling to the far corner. */
async function measure(/** @type {number} */ width, /** @type {number} */ members) {
  const file = join(dir, `${width}-${members}.html`);
  writeFileSync(file, `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${styleTags(SHEETS)}</head><body><div class="calendar-page" style="height:400px"><div id="cal-body" style="flex:1;display:flex;flex-direction:column;overflow:hidden">${await view(members)}</div></div></body></html>`);
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 500 });
    await page.goto(pathToFileURL(file).href);
    return await page.evaluate(() => {
      const root = /** @type {HTMLElement} */ (document.querySelector('.cal-people'));
      const box = (/** @type {string} */ sel) => /** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect();
      const at = () => ({ date: box('tbody th').left, head: box('thead th.cal-people__person').top });
      const before = at();
      root.scrollTo(10000, 10000);
      return {
        widths: [...document.querySelectorAll('.cal-people__person')].map((el) => el.getBoundingClientRect().width),
        overflow: root.scrollWidth - root.clientWidth,
        scrolled: [root.scrollLeft, root.scrollTop],
        before,
        after: at(),
      };
    });
  } finally {
    await page.close();
  }
}

test('six columns on a tablet: 150px each, the grid scrolls, date column and names stay', async () => {
  const grid = await measure(820, 5);
  assert.equal(grid.widths.length, 6);
  assert.ok(grid.widths.every((w) => w >= 149.5), `columns ${grid.widths}`);
  assert.ok(grid.overflow > 100, `no sideways scroll: ${grid.overflow}`);
  assert.ok(grid.scrolled[0] > 100 && grid.scrolled[1] > 50, `scrolled ${grid.scrolled}`);
  assert.deepEqual(grid.after, grid.before);
});

test('two columns on a desktop fill the width without scrolling sideways', async () => {
  const grid = await measure(1280, 1);
  assert.ok(grid.widths.every((w) => w > 400), `columns ${grid.widths}`);
  assert.equal(grid.overflow, 0);
});
