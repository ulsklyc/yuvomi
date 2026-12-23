/**
 * Module: timed events stand next to the shift band in both directions (#3481) - browser probe
 * Purpose: a shift is a narrow band at the start of its day column, placed with
 *          `inset-inline-start`. The events of the same hours had a physical
 *          `left`, so in Arabic and Persian the free space for the band was on
 *          the other side and the event lay on the band.
 * Run: npm run test:calendar-shift-band-browser (part of test:document-guards)
 *
 * Why in a browser: only layout knows where the start of the line is. The probe
 * needs no server and no login: a static page with the real stylesheets and the
 * markup that renderWeekView() and renderDayView() write.
 */

import { test, before, after } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { tempDir } from './tmp-dir.js';

register('./test-browser-loader.mjs', import.meta.url);

/** @typedef {'week' | 'day'} View */
/** @typedef {'ltr' | 'rtl'} Direction */
/** @typedef {{ name: string, band: boolean, top: number, bottom: number, left: number, right: number, start: number, end: number }} Box */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHEETS = ['tokens', 'reset', 'layout', 'typography', 'time-grid', 'calendar'];
const DAY = '2026-09-07';
const WIDTHS = { desktop: 1280, phone: 375 };

const shift = (/** @type {number} */ id, /** @type {string} */ from, /** @type {string} */ to) => ({
  user_id: null, date_key: DAY, source: 'pattern', shift_type_id: id,
  shift_type: { id, name: `Shift ${id}`, short_code: null, start_time: from, end_time: to, color: '#3B82F6' },
});
const event = (/** @type {number} */ id, /** @type {string} */ from, /** @type {string} */ to) => ({
  id, title: `Event ${id}`, start_datetime: `${DAY}T${from}:00`, end_datetime: `${DAY}T${to}:00`, all_day: 0, assigned_users: [],
});

/* Two bands side by side, two events during them and two outside, each pair side by side too. */
const STATE = {
  cursor: DAY, today: DAY, weekStart: 1, scheduleDisplay: 'blocks', layerSchedule: true, assignedToMe: false,
  people: new Set(), tasks: [], holidays: [], users: [],
  scheduleEntries: [shift(1, '08:00', '12:00'), shift(2, '08:00', '13:00')],
  events: [event(1, '09:00', '10:00'), event(2, '09:00', '10:00'), event(3, '15:00', '16:00'), event(4, '15:00', '16:00')],
};

/** The markup of the view as the page writes it. @param {View} view @param {boolean} phone */
async function viewMarkup(view, phone) {
  const { __test } = await import('../public/pages/calendar/index.ts');
  const element = { addEventListener() {}, getBoundingClientRect: () => ({ height: 1440 }), scrollTop: 0 };
  let html = '';
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    replaceChildren() { html = ''; },
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html += chunk; },
    querySelector: () => element,
  }));
  const savedState = { ...__test.state };
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { matchMedia: () => ({ matches: phone }) } });
  try {
    Object.assign(__test.state, STATE);
    if (view === 'week') __test.renderWeekView(container);
    else __test.renderDayView(container);
    return html;
  } finally {
    Object.assign(__test.state, savedState);
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

/** @type {import('puppeteer').Browser} */
let browser;
/** @type {string} */
let dir;

before(async () => {
  dir = tempDir('yuvomi-calendar-shift-band-');
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'] });
});

after(async () => {
  await browser?.close();
});

/**
 * The bands and events of the day, with their distance to the start and end of the column.
 * @param {View} view @param {keyof typeof WIDTHS} device @param {Direction} direction @param {string} [css]
 * @returns {Promise<Box[]>}
 */
async function measure(view, device, direction, css = '') {
  const file = join(dir, `${view}-${device}-${direction}.html`);
  writeFileSync(file, `<!doctype html><html lang="${direction === 'rtl' ? 'ar' : 'de'}" dir="${direction}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${SHEETS.map((name) => `<link rel="stylesheet" href="${pathToFileURL(join(ROOT, 'public/styles', `${name}.css`)).href}">`).join('\n')}
<style>${css}</style></head><body>${await viewMarkup(view, device === 'phone')}</body></html>`);
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: WIDTHS[device], height: 900 });
    await page.goto(pathToFileURL(file).href);
    const boxes = await page.evaluate((/** @type {string} */ day) => {
      const column = /** @type {HTMLElement} */ (document.querySelector(`:is(.week-view__col, .day-view__col)[data-date="${day}"]`));
      const rtl = getComputedStyle(column).direction === 'rtl';
      const from = column.getBoundingClientRect().left + column.clientLeft;
      const to = from + column.clientWidth;
      return [.../** @type {NodeListOf<HTMLElement>} */ (column.querySelectorAll('.schedule-time-block, .week-event, .day-event'))].map((el) => {
        const { top, bottom, left, right } = el.getBoundingClientRect();
        const band = el.matches('.schedule-time-block');
        return {
          name: band ? `band ${el.style.getPropertyValue('--band-lane')}` : `event ${el.dataset.id}`,
          band, top, bottom, left, right,
          start: rtl ? to - right : left - from,
          end: rtl ? left - from : to - right,
        };
      });
    }, DAY);
    // A probe that finds no box, or one without a size, would be green for nothing.
    assert.deepEqual(boxes.map((box) => box.name).sort(), ['band 0', 'band 1', 'event 1', 'event 2', 'event 3', 'event 4']);
    for (const box of boxes) assert.ok(box.right - box.left > 10 && box.bottom - box.top > 10, `${view}, ${device}, ${direction}: ${box.name} has no size`);
    return boxes;
  } finally {
    await page.close();
  }
}

/** How far events lie on bands of the same hours, in px. @param {Box[]} boxes */
const covered = (boxes) => boxes.filter((box) => !box.band).flatMap((ev) => boxes
  .filter((band) => band.band && band.top < ev.bottom && ev.top < band.bottom)
  .map((band) => ({ pair: `${ev.name} on ${band.name}`, px: Math.round(Math.min(ev.right, band.right) - Math.max(ev.left, band.left)) }))
  .filter(({ px }) => px > 0));

for (const view of /** @type {View[]} */ (['week', 'day'])) {
  test(`${view}: an event during a shift stands next to its band, in LTR and RTL`, async () => {
    for (const device of /** @type {Array<keyof typeof WIDTHS>} */ (['desktop', 'phone'])) {
      for (const direction of /** @type {Direction[]} */ (['ltr', 'rtl'])) {
        assert.deepEqual(covered(await measure(view, device, direction)), [], `${device}, ${direction}`);
      }
    }
  });

  test(`${view}: RTL is the mirror image of LTR, margins and order of the events included`, async () => {
    for (const device of /** @type {Array<keyof typeof WIDTHS>} */ (['desktop', 'phone'])) {
      const ltr = await measure(view, device, 'ltr');
      const rtl = await measure(view, device, 'rtl');
      const moved = rtl.filter((box, i) => Math.abs(box.start - ltr[i].start) >= 1 || Math.abs(box.end - ltr[i].end) >= 1)
        .map(({ name, start, end }) => `${name}: ${Math.round(start)}px from the start, ${Math.round(end)}px from the end`);
      assert.deepEqual(moved, [], device);
      // Outside the shifts the first event starts at the margin and the second ends at it.
      const [first, second] = [3, 4].map((id) => /** @type {Box} */ (rtl.find((box) => box.name === `event ${id}`)));
      assert.deepEqual([Math.round(first.start), Math.round(second.end)], view === 'week' ? [2, 2] : [4, 10], device);
    }
  });
}

test('the probe sees an event that lies on a band', async () => {
  const boxes = await measure('week', 'desktop', 'ltr', '.week-event { --band-inset: 0px !important; }');
  assert.ok(covered(boxes).length > 0, 'without the free space for the bands the event covers them');
});
