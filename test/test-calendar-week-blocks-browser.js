/**
 * Module: the week as day blocks, laid out (#1757) - browser probe
 * Purpose: all seven days stand on one screen on a phone and on a wide screen,
 *          titles keep room to be read, and a full day shows the entries that
 *          fit whole and counts the rest behind "+N".
 *          On a low phone, a swipe to another week keeps the scroll height (#3976).
 * Run: npm run test:calendar-people-browser
 *
 * Why in a browser: only layout knows what fits. The probe needs no server: a
 * static page with the real stylesheets, the markup renderBlocksView() writes
 * and the fitDayBlock() of the page. The swipe runs on the real calendar page
 * with stubbed answers, without the app shell: its head does not fold here.
 */

import { test, before, after } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { tempDir } from './tmp-dir.js';
import { styleTags } from './read-source.js';
import { publicFileResponse, LIT_IMPORT_MAP } from './serve-public.js';
import { packageFiles } from '../scripts/build/vite-plugins.ts';
import { addLocalDays } from '../public/shared/date.ts';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

register('./test-browser-loader.mjs', import.meta.url);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const PACKAGE_FILES = packageFiles(ROOT);
const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml',
};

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

/**
 * The all-day row as the view draws it: per bar its height and how many pixels of it a click hits.
 * @param {string} which @param {number} width @param {boolean} phone @param {any[]} events @param {boolean} [open]
 */
async function allDayRow(which, width, phone, events, open = false) {
  const { __test } = await import('../public/pages/calendar/index.ts');
  Object.assign(__test.state, STATE, { view: which === 'renderDayView' ? 'day' : 'week', events, alldayExpanded: open });
  globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: phone }) });
  let html = '';
  const drawn = new Error('drawn');
  const container = /** @type {any} */ ({
    replaceChildren() {},
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html = chunk; throw drawn; },
  });
  assert.throws(() => /** @type {any} */ (__test)[which](container), drawn);
  const file = join(dir, 'all-day-row.html');
  writeFileSync(file, `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${styleTags(SHEETS)}</head><body><div class="calendar-page" style="height:700px"><div id="cal-body" style="flex:1;display:flex;flex-direction:column;overflow:hidden">${html}</div></div></body></html>`);
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 800, hasTouch: phone, isMobile: phone });
    await page.goto(pathToFileURL(file).href);
    // Without a dictionary the label is its long key and would set the height of the row.
    await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('.calendar-all-day-label')).textContent = ''; });
    return await page.evaluate(() => ({
      row: /** @type {HTMLElement} */ (document.querySelector('.allday-row')).getBoundingClientRect().height,
      bars: [...document.querySelectorAll('.allday-event')].filter((el) => el.getClientRects().length).map((el) => {
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2;
        let hit = 0;
        for (let y = box.top - 30; y < box.bottom + 30; y += 0.25) if (document.elementFromPoint(x, y)?.closest('.allday-event') === el) hit += 0.25;
        return { id: el.getAttribute('data-id'), marker: el.classList.contains('allday-event--marker'), height: box.height, hit };
      }),
    }));
  } finally {
    await page.close();
  }
}

const allDay = (/** @type {number} */ id, /** @type {string} */ from, /** @type {string} */ to, marker = 0) => (
  { id, title: `Entry ${id}`, start_datetime: from, end_datetime: to, all_day: 1, is_marker: marker, assigned_users: [] });
const DAY = STATE.cursor;

// 24px to hit (WCAG 2.5.8) for every entry of the all-day row, also where several
// stand on one day. A marker (#2501) is drawn thinner, but is a button like the others.
for (const [name, width, phone] of /** @type {const} */ ([['wide', 1440, false], ['phone', 390, true]])) {
  for (const which of /** @type {const} */ (['renderWeekView', 'renderDayView'])) {
    test(`${name}, ${which}: a marker is a thin band with 24px to hit`, async () => {
      const events = [allDay(1, '2026-12-22', '2026-12-25', 1), allDay(2, DAY, '2026-12-24', 1), allDay(3, DAY, DAY, 1), allDay(4, DAY, DAY)];
      if (phone && which === 'renderWeekView') {
        // Folded, a day shows one entry, and a marker only where it has nothing else (#4098).
        const folded = await allDayRow(which, width, phone, events);
        assert.deepEqual(folded.bars.map((bar) => bar.id), ['4', '1', '1'], JSON.stringify(folded));
        for (const bar of folded.bars) assert.ok(bar.hit >= 23.75, `${bar.hit}px to hit: ${JSON.stringify(folded)}`);
      }
      const { bars } = await allDayRow(which, width, phone, events, true);
      const markers = bars.filter((bar) => bar.marker);
      const plain = bars.filter((bar) => !bar.marker);
      assert.equal(markers.length, 3, JSON.stringify(bars));
      assert.equal(plain.length, 1, JSON.stringify(bars));
      for (const bar of bars) assert.ok(bar.hit >= 23.75, `${bar.hit}px to hit: ${JSON.stringify(bars)}`);
      for (const bar of markers) assert.ok(bar.height < plain[0].height, `not thinner than a bar: ${JSON.stringify(bars)}`);
    });

    test(`${name}, ${which}: one and several all-day entries have 24px to hit each, the row stays low (#4087)`, async () => {
      const one = await allDayRow(which, width, phone, [allDay(1, DAY, DAY)]);
      assert.equal(one.bars.length, 1);
      const many = [allDay(1, '2026-12-22', '2026-12-25'), allDay(2, DAY, '2026-12-24'), allDay(3, DAY, DAY),
        allDay(4, DAY, DAY), allDay(5, DAY, DAY, 1), allDay(6, DAY, DAY)];
      const several = await allDayRow(which, width, phone, many, true);
      assert.equal(several.bars.length, 6, JSON.stringify(several));
      for (const bar of [...one.bars, ...several.bars]) assert.ok(bar.hit >= 23.75, `${bar.hit}px to hit: ${JSON.stringify(several)}`);
      // One entry fits the height the row has anyway; each further one adds its 24px and no more.
      // (28px in the week; the day view pads its cell.)
      assert.ok(one.row <= (which === 'renderDayView' ? 37.5 : 29.5), `${one.row}px for one entry`);
      const plain = await allDayRow(which, width, phone, [1, 2, 3, 4].map((id) => allDay(id, DAY, DAY)), true);
      assert.ok(plain.row <= one.row + 3 * 24 + 1, `${plain.row}px for four entries, ${one.row}px for one`);
      if (phone && which === 'renderWeekView') {
        const folded = await allDayRow(which, width, phone, [1, 2, 3, 4].map((id) => allDay(id, DAY, DAY)));
        assert.equal(folded.bars.length, 1);
        assert.ok(folded.bars[0].hit >= 23.75, JSON.stringify(folded));
        assert.ok(folded.row <= one.row + 4, `${folded.row}px folded, ${one.row}px with one entry`);
      }
    });
  }
}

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

// Swiping a scrolled Blocks week (#3976 / #3886): real calendar render(),
// real stylesheets, real touch input through CDP. The neighbour must match
// the scroll height while the finger is down and after the redraw.
test('low phone: swiping to the next and previous week keeps the scroll height', async () => {
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${LIT_IMPORT_MAP}
${SHEETS.map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('\n')}
<script src="/lucide.min.js"></script>
</head><body style="margin:0"><main id="c" class="app-content" style="height:100dvh;display:flex;flex-direction:column"></main></body></html>`;

  const pageErrors = /** @type {string[]} */ ([]);
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 390, height: 380, hasTouch: true, isMobile: true });
    // With reduced motion there is no neighbour under the finger, whatever the machine is set to.
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('yuvomi-locale', 'de');
      localStorage.setItem('yuvomi:calendar:view', 'blocks');
    });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/probe.html') return req.respond({ status: 200, contentType: 'text/html', body: html });
      if (url.pathname.startsWith('/api/')) {
        const path = url.pathname.replace(/^\/api\/v1/, '');
        if (path === '/preferences') return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { week_start: 'monday' } }) });
        if (path === '/documents/meta/options') return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: {} }) });
        if (path === '/schedule/entries') return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { entries: [], warnings: [] } }) });
        if (path === '/calendar') {
          const from = url.searchParams.get('from') ?? '2026-12-01';
          const events = Array.from({ length: 12 }, (_, i) => ({
            id: i + 1,
            title: `Entry ${i + 1}`,
            start_datetime: `${addLocalDays(from, (i % 7) + 1)}T09:00:00`,
            end_datetime: `${addLocalDays(from, (i % 7) + 1)}T10:00:00`,
            all_day: 0,
            assigned_users: [],
          }));
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: events }) });
        }
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
      }
      const file = url.pathname.startsWith('/node_modules/lit-html/') ? join(ROOT, url.pathname)
        : PACKAGE_FILES.get(url.pathname.slice(1)) ?? join(PUB, url.pathname);
      if (!existsSync(file) || statSync(file).isDirectory()) return req.respond({ status: 404, body: '' });
      return req.respond({ status: 200, ...publicFileResponse(file, MIME) });
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.goto('http://probe.local/probe.html', { waitUntil: 'load' });

    await page.evaluate(async () => {
      const i18nMod = '/i18n.js';
      const modulesMod = '/shell/modules.ts';
      const calMod = '/pages/calendar/index.ts';
      const { initI18n } = await import(i18nMod);
      await initI18n();
      const { registerModules } = await import(modulesMod);
      registerModules({
        isModuleDisabled: () => false,
        moduleOrder: () => [],
        setDisabledModules: () => {},
        setHiddenModules: () => {},
        setModuleOrder: () => {},
        setMobileNavOrder: () => {},
        refreshThirdPartyModules: async () => {},
        invalidateModuleCounts: () => {},
        primeModuleCountsFrom: () => {},
      });
      const { render } = await import(calMod);
      await render(/** @type {HTMLElement} */ (document.querySelector('#c')), { user: { id: 1 } });
    });

    await page.waitForSelector('#cal-body .cal-blocks.page-scrollport');
    await page.waitForFunction(() => document.querySelectorAll('#cal-body .period-swipe-ghost--parked').length === 2, { timeout: 5000 });

    const initial = await page.evaluate(() => {
      const port = /** @type {HTMLElement} */ (document.querySelector('#cal-body .cal-blocks.page-scrollport'));
      const box = /** @type {HTMLElement} */ (document.querySelector('#cal-body')).getBoundingClientRect();
      port.scrollTop = 100;
      return {
        maxTouchPoints: navigator.maxTouchPoints,
        scrollHeight: port.scrollHeight,
        clientHeight: port.clientHeight,
        scrollTop: port.scrollTop,
        firstDate: /** @type {HTMLElement} */ (port.querySelector('.cal-block')).dataset.date ?? '',
        touchY: Math.round(box.top + box.height / 2),
      };
    });
    assert.ok(initial.maxTouchPoints > 0, `expected touch device emulation, got maxTouchPoints=${initial.maxTouchPoints}`);
    assert.ok(initial.scrollHeight > initial.clientHeight, `expected blocks to overflow viewport (${initial.scrollHeight} <= ${initial.clientHeight})`);
    assert.ok(Math.abs(initial.scrollTop - 100) <= 1, `expected scrolled part way down, got ${initial.scrollTop}`);
    assert.ok(initial.scrollTop < initial.scrollHeight - initial.clientHeight - 20, `expected scrollTop ${initial.scrollTop} strictly before bottom`);

    const cdp = await page.createCDPSession();
    const swipeAndAssert = async (/** @type {1 | -1} */ step, /** @type {string} */ expectedDate, /** @type {string} */ label, scrollTop = initial.scrollTop) => {
      const startX = step === 1 ? 310 : 80;
      const lockX = step === 1 ? 280 : 110;
      const dragX = step === 1 ? 160 : 230;
      const y = initial.touchY;
      await page.$eval('#cal-body > .cal-blocks.page-scrollport', (port, top) => { port.scrollTop = top; }, scrollTop);

      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: startX, y, id: 1 }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: lockX, y, id: 1 }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: dragX, y, id: 1 }],
      });

      const midDrag = await page.evaluate(() => {
        const live = /** @type {HTMLElement} */ (document.querySelector('#cal-body > .cal-blocks.page-scrollport'));
        const ghost = /** @type {HTMLElement | null} */ (document.querySelector('#cal-body .period-swipe-ghost:not(.period-swipe-ghost--parked)'));
        return {
          liveScrollTop: live?.scrollTop ?? -1,
          ghostPresent: Boolean(ghost),
          ghostScrollTop: ghost?.scrollTop ?? -1,
          ghostFirstDate: ghost?.querySelector('.cal-block')?.getAttribute('data-date') ?? '',
        };
      });

      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

      assert.equal(midDrag.ghostPresent, true, `${label}: neighbour ghost must be visible while dragging`);
      assert.equal(midDrag.ghostFirstDate, expectedDate, `${label}: neighbour ghost must show ${expectedDate}`);
      assert.ok(
        Math.abs(midDrag.liveScrollTop - scrollTop) <= 1,
        `${label}: live scrollTop while dragging (${midDrag.liveScrollTop}) must stay at ${scrollTop}`,
      );
      assert.ok(
        Math.abs(midDrag.ghostScrollTop - midDrag.liveScrollTop) <= 1,
        `${label}: ghost scrollTop while dragging (${midDrag.ghostScrollTop}) must match live (${midDrag.liveScrollTop})`,
      );

      await page.waitForFunction(
        (date) => {
          const body = document.querySelector('#cal-body');
          const first = body?.querySelector(':scope > .cal-blocks.page-scrollport .cal-block');
          return Boolean(body && !body.classList.contains('is-period-paging') && first?.getAttribute('data-date') === date);
        },
        { timeout: 5000 },
        expectedDate,
      );

      const afterSwipe = await page.evaluate(() => {
        const live = /** @type {HTMLElement} */ (document.querySelector('#cal-body > .cal-blocks.page-scrollport'));
        return {
          scrollTop: live?.scrollTop ?? -1,
          firstDate: live?.querySelector('.cal-block')?.getAttribute('data-date') ?? '',
        };
      });
      assert.equal(afterSwipe.firstDate, expectedDate, `${label}: redrawn view must show ${expectedDate}`);
      assert.ok(
        Math.abs(afterSwipe.scrollTop - scrollTop) <= 1,
        `${label}: redrawn scrollTop (${afterSwipe.scrollTop}) must match scrolled position (${scrollTop})`,
      );

      await page.waitForFunction(() => document.querySelectorAll('#cal-body .period-swipe-ghost--parked').length === 2, { timeout: 5000 });
    };

    const nextDate = addLocalDays(initial.firstDate, 7);
    await swipeAndAssert(1, nextDate, 'next week');
    // From another height: the parked neighbours still stand at the first one.
    await swipeAndAssert(-1, initial.firstDate, 'previous week', 60);

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  } finally {
    await page.close();
  }
});
