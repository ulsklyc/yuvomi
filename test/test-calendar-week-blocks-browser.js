/**
 * Module: the week as day blocks, laid out (#1757) - browser probe
 * Purpose: all seven days stand on one screen on a phone and on a wide screen,
 *          titles keep room to be read, and a full day shows the entries that
 *          fit whole and counts the rest behind "+N".
 * Run: npm run test:calendar-people-browser
 *
 * Why in a browser: only layout knows what fits. The probe needs no server: a
 * static page with the real stylesheets, the markup renderBlocksView() writes
 * and the fitDayBlock() of the page.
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
const FULL_DAY = '2026-12-22';
const PER_FULL_DAY = 30;

const event = (/** @type {number} */ id, /** @type {string} */ date) => ({
  id, title: `Parents evening ${id}`, start_datetime: `${date}T08:${String(id % 60).padStart(2, '0')}:00`,
  end_datetime: `${date}T21:00:00`, all_day: 0, assigned_users: [],
});

const STATE = {
  cursor: '2026-12-23', today: '2026-12-23', weekStart: 1, view: 'blocks', scheduleDisplay: 'blocks',
  assignedToMe: false, people: new Set(), hiddenSources: new Set(), tasks: [], holidays: [], scheduleEntries: [], wasteOccurrences: [],
  events: [...Array.from({ length: PER_FULL_DAY }, (_, i) => event(i + 1, FULL_DAY)), event(100, '2026-12-24'),
    { id: 101, title: 'Visit', start_datetime: '2026-12-25', end_datetime: '2026-12-26', all_day: 1, assigned_users: [] }],
};

/** The markup of the view and the source of its fitting, as the page has them. */
async function view() {
  const { __test } = await import('../public/pages/calendar/index.ts');
  let html = '';
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    replaceChildren() { html = ''; },
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html += chunk; },
    querySelector: () => ({ addEventListener() {}, querySelectorAll: () => [] }),
  }));
  globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: false }) });
  Object.assign(__test.state, STATE);
  __test.renderBlocksView(container);
  return { html, fit: __test.fitDayBlock.toString() };
}

/** @type {import('puppeteer').Browser} */
let browser;
/** @type {string} */
let dir;

before(async () => {
  dir = tempDir('yuvomi-calendar-week-blocks-');
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'] });
});

after(async () => {
  await browser?.close();
});

/**
 * The laid-out week. `room` is what the page leaves the calendar body under its head.
 * @param {number} width @param {number} room @param {boolean} [touch]
 */
async function measure(width, room, touch = false) {
  const { html, fit } = await view();
  const file = join(dir, `${width}.html`);
  writeFileSync(file, `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${styleTags(SHEETS)}</head><body><div class="calendar-page" style="height:${room}px"><div id="cal-body" style="flex:1;display:flex;flex-direction:column;overflow:hidden">${html}</div></div></body></html>`);
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: room + 100, hasTouch: touch, isMobile: touch });
    await page.goto(pathToFileURL(file).href);
    return await page.evaluate((/** @type {string} */ source) => {
      const fitDayBlock = new Function(`return (${source})`)();
      const body = /** @type {HTMLElement} */ (document.querySelector('#cal-body'));
      const bounds = body.getBoundingClientRect();
      return [...document.querySelectorAll('.cal-block')].map((block) => {
        fitDayBlock(block, (/** @type {number} */ n) => ({ text: `+${n}`, label: `+${n}` }));
        const box = block.getBoundingClientRect();
        const list = /** @type {HTMLElement} */ (block.querySelector('.cal-block__entries'));
        const entries = /** @type {HTMLElement[]} */ ([...block.querySelectorAll('.cal-block__event')]);
        const shown = entries.filter((el) => !el.hidden);
        const more = /** @type {HTMLElement} */ (block.querySelector('.cal-block__more'));
        const title = shown[0]?.querySelector('.cal-block__text');
        return {
          onScreen: box.left >= bounds.left - 1 && box.right <= bounds.right + 1 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1,
          width: box.width,
          targets: ['.cal-block__day', '.cal-block__add'].map((s) => {
            const target = /** @type {HTMLElement} */ (block.querySelector(s)).getBoundingClientRect();
            return [target.width, target.height];
          }),
          total: entries.length,
          shown: shown.length,
          whole: shown.every((el) => el.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1),
          titleWidth: title ? title.getBoundingClientRect().width : null,
          more: more.hidden ? null : more.textContent,
          edges: [...block.querySelectorAll('.cal-band')].map((el) => {
            const css = getComputedStyle(el);
            return [css.borderInlineStartWidth, css.borderStartStartRadius, css.borderStartEndRadius].map((v) => v !== '0px');
          }),
          moreInside: more.hidden || more.getBoundingClientRect().bottom <= box.bottom + 1,
        };
      });
    }, fit);
  } finally {
    await page.close();
  }
}

for (const [name, width, room] of /** @type {const} */ ([['phone', 390, 600], ['tablet', 820, 900], ['wide desktop', 1920, 850]])) {
  test(`${name}: seven days on one screen, a full day counts what it cannot show`, async () => {
    const blocks = await measure(width, room);
    assert.equal(blocks.length, 7);
    assert.ok(blocks.every((b) => b.onScreen), `a block is off screen: ${JSON.stringify(blocks)}`);
    const full = blocks[1];
    assert.equal(full.total, PER_FULL_DAY);
    assert.ok(full.shown >= 2, `only ${full.shown} entries fit: ${JSON.stringify(blocks)}`);
    assert.equal(full.more, `+${PER_FULL_DAY - full.shown}`);
    assert.ok(full.whole && full.moreInside, 'an entry or the control is cut off');
    assert.ok((full.titleWidth ?? 0) >= 100, `titles get ${full.titleWidth}px`);
    assert.equal(blocks[3].more, null);
    assert.equal(blocks[3].shown, 1);
    // A multi-day entry has no edge where it goes on: start edge, start corner, end corner.
    assert.deepEqual(blocks[4].edges, [[true, true, false]]);
    assert.deepEqual(blocks[5].edges, [[false, false, true]]);
  });
}

// The rule for targets that stand alone (DESIGN.md): full size on one axis, 24px on the other.
test('phone, by finger: day name and "+" are full-size targets on one axis, and two entries stay', async () => {
  const full = (await measure(390, 600, true))[1];
  for (const [width, height] of full.targets) assert.ok(width >= 48 && height >= 24, `${width}x${height}`);
  assert.ok(full.shown >= 2, `${full.shown} entries`);
});

test('phone held sideways: a full day still shows an entry, not only the count', async () => {
  const full = (await measure(667, 220))[1];
  assert.ok(full.shown >= 1 && full.whole, `${full.shown} entries: ${JSON.stringify(full)}`);
});

// The page keeps a strip free under the view for the bottom bar (--page-scroll-clearance).
for (const [name, width, room] of /** @type {const} */ ([['low phone', 390, 440], ['low landscape', 667, 220]])) {
  test(`${name}: the end of the week scrolls clear of the strip kept under it`, async () => {
    const { html } = await view();
    const file = join(dir, `low-${width}.html`);
    writeFileSync(file, `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${styleTags(SHEETS)}</head><body><div class="calendar-page" style="height:${room}px"><div id="cal-body" style="flex:1;display:flex;flex-direction:column;overflow:hidden">${html.replace('class="cal-blocks page-scrollport"', 'class="cal-blocks page-scrollport" style="padding-bottom:80px"')}</div></div></body></html>`);
    const page = await browser.newPage();
    try {
      await page.setViewport({ width, height: room + 100 });
      await page.goto(pathToFileURL(file).href);
      const { free, scrolls } = await page.evaluate(() => {
        const port = /** @type {HTMLElement} */ (document.querySelector('.cal-blocks'));
        port.scrollTop = port.scrollHeight;
        const last = /** @type {Element} */ ([...port.querySelectorAll('.cal-block')].at(-1));
        return { free: port.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom, scrolls: port.scrollTop > 0 };
      });
      assert.ok(scrolls, 'the week fits, so nothing is measured');
      assert.ok(free >= 79, `the last block ends ${free}px above the bottom, 80px are kept`);
    } finally {
      await page.close();
    }
  });
}
