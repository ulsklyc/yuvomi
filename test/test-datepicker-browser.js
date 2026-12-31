/**
 * Module: yuvomi-datepicker in the browser (phase 4, R3)
 * Purpose: what the element does with pointer, keys and focus - the promises that
 *          test-datepicker.js read as source text until the picker moved to lit-html
 *          (components/datepicker/). Value contract and form, mouse vs. finger (#2671),
 *          "type in", Esc and a finished choice return the focus, the grid keys are bound once
 *          per popover, the month swap keeps the grid element, the time columns, the label of
 *          the inner field, and the clean-up of popover and document listeners. Since #3453 also
 *          that a blur fires input+change only when the ISO value or the validity actually
 *          changed across it - a focus change with no typing (arrow-down into the calendar, a
 *          day click) blurred the field unchanged but used to fire both with the stale value.
 * Run: npm run test:datepicker-browser (in CI in the job renderer-browser, by hand in test:document-guards; no build needed:
 *      the raw public/ tree through serveTs()).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import puppeteer from 'puppeteer';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { serveTs, publicFileResponse, LIT_IMPORT_MAP } from './serve-public.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
// English, fixed before any script runs: without a stored locale i18n.js reads
// navigator.languages, which headless Chrome takes from the host (#2147).
const LOCALE = 'en';
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.html': 'text/html' };

/**
 * What the probe page puts on window (see PROBE).
 * @typedef {Window & { __ready?: boolean, __mod: { YuvomiDatepicker: CustomElementConstructor },
 *   __formatDate: (iso: string) => string, __events: string[], __docPointer: number, __grid?: Element | null,
 *   __setWeekStart: (value: string) => void, __swaps: string[], __native: number }} ProbeWindow
 */
/** The element's value contract, as a page script sees it. @typedef {HTMLElement & { value: string }} Picker */

const PROBE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">${LIT_IMPORT_MAP}
<link rel="stylesheet" href="/styles/tokens.css"><link rel="stylesheet" href="/styles/datepicker.css">
<script>
  // Counts the document's pointerdown listeners: opening adds one, closing must take it away.
  window.__docPointer = 0;
  const add = document.addEventListener.bind(document);
  const remove = document.removeEventListener.bind(document);
  document.addEventListener = (type, fn, opts) => { if (type === 'pointerdown') window.__docPointer += 1; return add(type, fn, opts); };
  document.removeEventListener = (type, fn, opts) => { if (type === 'pointerdown') window.__docPointer -= 1; return remove(type, fn, opts); };
</script></head>
<body>
  <label for="due">Due</label><yuvomi-datepicker id="due" type="date"></yuvomi-datepicker>
  <label>Start <yuvomi-datepicker id="start" type="datetime"></yuvomi-datepicker></label>
  <form id="form"><yuvomi-datepicker id="when" name="when" type="date" value="2026-03-11"></yuvomi-datepicker></form>
  <yuvomi-datepicker id="bounded" type="date" label="Bounded" min="2026-03-05" max="2026-03-20"></yuvomi-datepicker>
  <yuvomi-datepicker id="clock" type="time" label="Clock"></yuvomi-datepicker>
  <button id="outside" type="button">outside</button>
<script type="module">
  import { initI18n, formatDateInput, setWeekStart } from '/i18n.js';
  await initI18n();
  window.__formatDate = formatDateInput;
  window.__setWeekStart = setWeekStart;
  window.__mod = await import('/components/datepicker/index.ts');
  window.__events = [];
  for (const el of document.querySelectorAll('yuvomi-datepicker')) {
    el.addEventListener('change', () => window.__events.push(el.id));
  }
  window.__ready = true;
</script></body></html>`;

/** @type {import('node:http').Server | undefined} */
let server;
/** @type {string} */
let baseUrl = '';
/** @type {import('puppeteer').Browser | undefined} */
let browser;

before(async () => {
  const ts = serveTs(PUBLIC);
  const listening = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://probe').pathname;
    /** @param {number} status @param {string} type @param {string | Buffer} body */
    const send = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (path === '/__datepicker.html') return send(200, 'text/html', PROBE);
    ts({ method: req.method ?? 'GET', path }, { type: (type) => ({ send: (body) => send(200, type, body) }) }, () => {
      const file = join(PUBLIC, normalize(path));
      if (!file.startsWith(PUBLIC + sep) || !existsSync(file) || !statSync(file).isFile()) return send(404, 'text/plain', '');
      const { contentType, body } = publicFileResponse(file, MIME);
      send(200, contentType, body);
    });
  }).listen(0, '127.0.0.1');
  server = listening;
  await new Promise((resolve) => listening.on('listening', resolve));
  const address = listening.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * A fresh probe page; `touch` gives it a touch screen (taps arrive as pointerType touch).
 * @param {(page: import('puppeteer').Page) => Promise<void>} probe
 * @param {{ touch?: boolean }} [opts]
 */
async function withPage(probe, { touch = false } = {}) {
  assert.ok(browser);
  const page = await browser.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  try {
    await page.setViewport({ width: 1024, height: 900, hasTouch: touch, isMobile: touch });
    await page.evaluateOnNewDocument((locale) => localStorage.setItem('yuvomi-locale', locale), LOCALE);
    await page.goto(`${baseUrl}/__datepicker.html`);
    await page.waitForFunction(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__ready === true);
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

/** The open popover, or null. @param {import('puppeteer').Page} page */
const openPopover = (page) => page.evaluate(() => {
  const el = document.querySelector('.ydp-popover');
  return el && el.matches(':popover-open') ? { label: el.getAttribute('aria-label'), role: el.getAttribute('role') } : null;
});
/** `focused()` of the text field of #due: the class list holds ydp__input next to form-input. */
const DUE_FIELD = /^due\|(?:\S+ )*ydp__input(?: \S+)*\|/;

/** The id/class of the focused element. @param {import('puppeteer').Page} page */
const focused = (page) => page.evaluate(() => {
  const el = /** @type {HTMLElement | null} */ (document.activeElement);
  return el ? `${el.closest('yuvomi-datepicker')?.id ?? ''}|${el.className}|${el.dataset.iso ?? el.dataset.value ?? ''}` : '';
});

/** A finger tap in the middle of an element. @param {import('puppeteer').Page} page @param {string} selector */
async function tap(page, selector) {
  const box = await (await page.$(selector))?.boundingBox();
  assert.ok(box, `${selector} is there to tap`);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

test('registers once: a second instance of the module does not define the tag again', async () => {
  await withPage(async (page) => {
    const same = await page.evaluate(async () => {
      const first = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__mod.YuvomiDatepicker;
      const again = '/components/datepicker/index.ts?again';
      await import(again);
      return customElements.get('yuvomi-datepicker') === first;
    });
    assert.equal(same, true);
  });
});

test('the value is canonical ISO, the field shows the locale format, the form reads the ISO', async () => {
  await withPage(async (page) => {
    const got = await page.evaluate(() => {
      const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
      const due = /** @type {Picker} */ (document.getElementById('due'));
      const start = /** @type {Picker} */ (document.getElementById('start'));
      due.value = w.__formatDate('2026-03-12'); // the setter also takes the display format
      start.value = '2026-03-11T18:05';
      const form = /** @type {HTMLFormElement} */ (document.getElementById('form'));
      return {
        due: due.value,
        dueShown: /** @type {HTMLInputElement} */ (due.querySelector('.ydp__input')).value,
        shown: w.__formatDate('2026-03-12'),
        start: start.value,
        subs: start.querySelectorAll('.ydp__input').length,
        form: new FormData(form).get('when'),
        named: /** @type {Picker} */ (form.elements.namedItem('when')).value,
        startDateOnly: (start.value = '2026-03-11', start.value),
      };
    });
    assert.equal(got.due, '2026-03-12');
    assert.equal(got.dueShown, got.shown);
    assert.equal(got.start, '2026-03-11T18:05');
    assert.equal(got.subs, 2, 'datetime carries a date and a time field');
    assert.equal(got.form, '2026-03-11');
    assert.equal(got.named, '2026-03-11');
    assert.equal(got.startDateOnly, '2026-03-11', 'a datetime without a time reads as the date');
  });
});

test('the inner field takes its name from label[for], a wrapping label or the label attribute', async () => {
  await withPage(async (page) => {
    const names = await page.evaluate(() => ['due', 'start', 'bounded'].map((id) => ({
      input: document.querySelector(`#${id} .ydp__input`)?.getAttribute('aria-label'),
      trigger: document.querySelector(`#${id} .ydp__trigger`)?.getAttribute('aria-label') ?? '',
    })));
    assert.equal(names[0].input, 'Due');
    assert.match(String(names[1].input), /^Start/);
    assert.equal(names[2].input, 'Bounded');
    for (const name of names) assert.ok(name.trigger.trim(), 'the trigger carries an aria-label');
  });
});

test('with the mouse a click into the field keeps it a text field; arrow down opens the calendar', async () => {
  await withPage(async (page) => {
    // A real click: element.click() sends no pointerdown, and the field decides by its pointerType.
    await page.click('#due .ydp__input');
    assert.equal(await openPopover(page), null, 'a mouse click into the field opens no sheet');
    assert.match(await focused(page), DUE_FIELD, 'the click leaves the focus in the field');
    await page.keyboard.press('ArrowDown');
    const pop = await openPopover(page);
    assert.deepEqual(pop, { label: 'Due', role: 'dialog' });
    assert.match(await focused(page), /\|ydp-cal__day/, 'arrow down leads the focus into the grid');
    assert.equal(await page.$('.ydp-popover .ydp-type'), null, '"type in" only on a finger');
    // A finished choice closes the sheet and gives the focus back to the field it came from,
    // with one change event. The blur of the field when arrow down led into the grid emitted
    // one before (the blur listener emits without comparing, old file and folder alike), so
    // the count starts at the choice.
    await page.evaluate(() => { /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__events.length = 0; });
    await page.keyboard.press('Enter');
    assert.equal(await openPopover(page), null);
    assert.match(await focused(page), DUE_FIELD);
    assert.match(await page.$eval('#due', (el) => /** @type {Picker} */ (el).value), /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__events), ['due']);
  });
});

test('Esc closes only the calendar and returns the focus to the trigger; the document listener goes too', async () => {
  await withPage(async (page) => {
    const before = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__docPointer);
    await page.click('#due .ydp__trigger');
    assert.ok(await openPopover(page));
    assert.equal(await page.$eval('#due .ydp__trigger', (el) => el.getAttribute('aria-expanded')), 'true');
    assert.equal(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__docPointer), before + 1);
    await page.keyboard.press('Escape');
    assert.equal(await openPopover(page), null);
    assert.equal(await page.$eval('#due .ydp__trigger', (el) => el.getAttribute('aria-expanded')), 'false');
    assert.match(await focused(page), /^due\|ydp__trigger/);
    assert.equal(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__docPointer), before);
  });
});

test('a pointerdown outside closes the sheet', async () => {
  await withPage(async (page) => {
    await page.click('#due .ydp__trigger');
    assert.ok(await openPopover(page));
    await page.click('#outside');
    assert.equal(await openPopover(page), null);
  });
});

test('on a finger a tap into the field opens the sheet without the keyboard; "type in" fetches it (#2671)', async () => {
  await withPage(async (page) => {
    const box = await (await page.$('#due .ydp__input'))?.boundingBox();
    assert.ok(box);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    assert.ok(await openPopover(page), 'a tap opens the sheet');
    assert.doesNotMatch(await focused(page), DUE_FIELD, 'the field must not take the focus (no keyboard)');
    assert.ok(await page.$('.ydp-popover .ydp-cal__foot .ydp-type'), '"type in" stands next to Today/Clear');
    const type = await (await page.$('.ydp-popover .ydp-type'))?.boundingBox();
    assert.ok(type);
    await page.touchscreen.tap(type.x + type.width / 2, type.y + type.height / 2);
    assert.equal(await openPopover(page), null);
    assert.match(await focused(page), DUE_FIELD, '"type in" puts the focus into the field');
    // Whoever types in the field already sets the cursor with a finger: no sheet.
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await openPopover(page), null);
  }, { touch: true });
});

test('a cancelled finger gesture (pointercancel) is no tap', async () => {
  await withPage(async (page) => {
    const opened = await page.evaluate(() => {
      const input = /** @type {HTMLElement} */ (document.querySelector('#due .ydp__input'));
      input.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, cancelable: true }));
      input.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch', bubbles: true }));
      input.click();
      return Boolean(document.querySelector('.ydp-popover')?.matches(':popover-open'));
    });
    assert.equal(opened, false);
  });
});

test('typing pulls the open sheet to the month and does not rewrite the field', async () => {
  await withPage(async (page) => {
    await page.click('#due .ydp__trigger');
    const shown = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__formatDate('2027-01-05'));
    // Without its leading zeros: rewriting the field while typing would put them back.
    const typed = shown.replace(/\b0(?=\d)/g, '');
    assert.notEqual(typed, shown);
    await page.focus('#due .ydp__input');
    await page.keyboard.type(typed);
    const state = await page.evaluate(() => ({
      label: document.querySelector('.ydp-popover .ydp-cal__label')?.textContent,
      selected: document.querySelector('.ydp-popover [aria-selected="true"]')?.getAttribute('data-iso'),
      field: /** @type {HTMLInputElement} */ (document.querySelector('#due .ydp__input')).value,
    }));
    assert.equal(state.label, 'January 2027');
    assert.equal(state.selected, '2027-01-05');
    assert.equal(state.field, typed, 'the field keeps what was typed');
  });
});

test('typing in the field moves the marks of the open time sheet', async () => {
  await withPage(async (page) => {
    await page.click('#clock .ydp__trigger');
    await page.focus('#clock .ydp__input');
    await page.keyboard.type('18:07');
    const marked = await page.$$eval('.ydp-popover .ydp-time__list', (lists) => lists.map((list) => list.querySelector('[aria-selected="true"]')?.getAttribute('data-value')));
    assert.deepEqual(marked, ['18', '7'], 'hour and minute follow, a minute off the grid gets a row of its own');
    assert.equal(await page.$eval('#clock .ydp__input', (el) => /** @type {HTMLInputElement} */ (el).value), '18:07');
  });
});

test('the calendar starts the week where the household does (#2533)', async () => {
  await withPage(async (page) => {
    /** @param {string} start */
    const open = async (start) => {
      await page.evaluate((value) => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__setWeekStart(value), start);
      await page.$eval('#due', (el) => { /** @type {Picker} */ (el).value = '2026-10-14'; });
      await page.click('#due .ydp__trigger');
      const got = await page.evaluate(() => ({
        head: document.querySelector('.ydp-popover .ydp-cal__wd')?.textContent,
        first: document.querySelector('.ydp-popover .ydp-cal__day')?.getAttribute('data-iso'),
      }));
      await page.keyboard.press('Escape');
      return got;
    };
    assert.deepEqual(await open('sunday'), { head: 'Sun', first: '2026-09-27' });
    assert.deepEqual(await open('monday'), { head: 'Mon', first: '2026-09-28' }, 'read on every open');
  });
});

test('on a finger the button opens the sheet, never the native picker (#512)', async () => {
  await withPage(async (page) => {
    const coarse = await page.evaluate(() => {
      const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
      w.__native = 0;
      HTMLInputElement.prototype.showPicker = () => { w.__native += 1; };
      return matchMedia('(pointer: coarse)').matches;
    });
    assert.equal(coarse, true, 'the page has a coarse pointer');
    await tap(page, '#due .ydp__trigger');
    assert.ok(await openPopover(page), 'the sheet is open');
    assert.equal(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__native), 0, 'showPicker is a silent no-op on iOS');
  }, { touch: true });
});

test('the month comes in from the side one pages to: buttons, page keys and an arrow over the edge (R17)', async () => {
  await withPage(async (page) => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await page.evaluate(() => {
      const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
      w.__swaps = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function record(frames, options) {
        if (this.matches('.ydp-cal__days')) w.__swaps.push(String(/** @type {Keyframe[]} */ (frames)[0].transform));
        return animate.call(this, frames, options);
      };
    });
    await page.$eval('#due', (el) => { /** @type {Picker} */ (el).value = '2026-10-01'; });
    await page.click('#due .ydp__trigger');
    /** What a step did: the side the days came from, the month, the focused day. */
    const after = async () => ({
      from: await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__swaps.splice(0)),
      month: await page.$eval('.ydp-popover .ydp-cal__label', (el) => el.textContent),
      day: (await focused(page)).split('|')[2],
    });
    const next = ['translateX(8px)'];
    const prev = ['translateX(-8px)'];
    assert.deepEqual((await after()).from, [], 'opening does not slide');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual(await after(), { from: prev, month: 'September 2026', day: '2026-09-30' }, 'arrow over the edge, back');
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await after(), { from: next, month: 'October 2026', day: '2026-10-01' }, 'arrow over the edge, on');
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await after(), { from: [], month: 'October 2026', day: '2026-10-02' }, 'an arrow within the month does not slide');
    await page.keyboard.press('PageDown');
    assert.deepEqual(await after(), { from: next, month: 'November 2026', day: '2026-11-01' }, 'page down');
    await page.keyboard.press('PageUp');
    assert.deepEqual(await after(), { from: prev, month: 'October 2026', day: '2026-10-01' }, 'page up');
    await page.click('.ydp-popover .ydp-nav-next');
    assert.deepEqual(await after(), { from: next, month: 'November 2026', day: '' }, 'the button keeps the focus');
    await page.click('.ydp-popover .ydp-nav-prev');
    assert.deepEqual(await after(), { from: prev, month: 'October 2026', day: '' });
  });
});

test('on a finger a second tap into the field closes the sheet; a choice does not fetch the keyboard', async () => {
  await withPage(async (page) => {
    await tap(page, '#due .ydp__input');
    assert.ok(await openPopover(page));
    await tap(page, '#due .ydp__input');
    assert.equal(await openPopover(page), null, 'the second tap closes it');
    await page.evaluate(() => /** @type {HTMLElement | null} */ (document.activeElement)?.blur());

    await page.$eval('#due', (el) => { /** @type {Picker} */ (el).value = '2026-10-14'; });
    await tap(page, '#due .ydp__input');
    await tap(page, '.ydp-popover [data-iso="2026-10-20"]');
    assert.equal(await openPopover(page), null);
    assert.equal(await page.$eval('#due', (el) => /** @type {Picker} */ (el).value), '2026-10-20');
    assert.match(await focused(page), /^due\|ydp__trigger/, 'the focus goes to the button; in the field it would open the keyboard');
  }, { touch: true });
});

test('the month swap keeps the grid element, and the grid keys stay bound once (one arrow = one day)', async () => {
  await withPage(async (page) => {
    await page.$eval('#due', (el) => { /** @type {Picker} */ (el).value = '2026-10-01'; });
    await page.click('#due .ydp__trigger');
    await page.evaluate(() => { /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__grid = document.querySelector('.ydp-popover .ydp-cal__days'); });
    await page.click('.ydp-popover .ydp-nav-next');
    await page.click('.ydp-popover .ydp-nav-prev');
    const kept = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__grid === document.querySelector('.ydp-popover .ydp-cal__days'));
    assert.equal(kept, true, 'the grid element survives the month change');
    assert.equal(await page.$eval('.ydp-popover .ydp-cal__label', (el) => el.textContent), 'October 2026');
    await page.focus('.ydp-popover [data-iso="2026-10-01"]');
    await page.keyboard.press('ArrowRight');
    assert.match(await focused(page), /\|2026-10-02$/);
    await page.keyboard.press('PageDown');
    assert.equal(await page.$eval('.ydp-popover .ydp-cal__label', (el) => el.textContent), 'November 2026');
  });
});

test('bounds: a typed day outside min/max is invalid and keeps no value', async () => {
  await withPage(async (page) => {
    const typed = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__formatDate('2026-03-25'));
    await page.focus('#bounded .ydp__input');
    await page.keyboard.type(typed);
    await page.focus('#due .ydp__input');
    const state = await page.$eval('#bounded', (el) => ({
      value: /** @type {Picker} */ (el).value,
      invalid: el.querySelector('.ydp__sub')?.classList.contains('is-invalid'),
      aria: el.querySelector('.ydp__input')?.getAttribute('aria-invalid'),
    }));
    assert.deepEqual(state, { value: '', invalid: true, aria: 'true' });
  });
});

test('time: hour and minute columns named by Intl; the hour keeps the sheet open, the minute closes it', async () => {
  await withPage(async (page) => {
    await page.click('#clock .ydp__trigger');
    const cols = await page.$$eval('.ydp-popover .ydp-time__list', (lists) => lists.map((list) => ({
      part: list.getAttribute('data-part'), role: list.getAttribute('role'), name: list.getAttribute('aria-label'),
    })));
    const name = (/** @type {'hour' | 'minute'} */ field) => {
      const n = new Intl.DisplayNames('en', { type: 'dateTimeField' }).of(field) ?? '';
      return n.charAt(0).toUpperCase() + n.slice(1);
    };
    assert.deepEqual(cols.map((c) => c.part), ['hour', 'minute']);
    assert.ok(cols.every((c) => c.role === 'listbox'));
    assert.deepEqual(cols.map((c) => c.name), [name('hour'), name('minute')]);
    await page.click('.ydp-popover .ydp-time__list[data-part="hour"] [data-value="18"]');
    assert.ok(await openPopover(page), 'the hour leaves the sheet open');
    assert.equal(await page.$eval('.ydp-popover .ydp-time__list[data-part="hour"] [aria-selected="true"]', (el) => el.getAttribute('data-value')), '18');
    await page.click('.ydp-popover .ydp-time__list[data-part="minute"] [data-value="5"]');
    assert.equal(await openPopover(page), null, 'the minute closes it');
    assert.equal(await page.$eval('#clock', (el) => /** @type {Picker} */ (el).value), '18:05');
  });
});

test('a blur with no real change (empty -> empty) fires neither input nor change (#3453)', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => { /** @type {any} */ (window).__dueEvents = []; });
    await page.evaluate(() => {
      const due = document.getElementById('due');
      due?.addEventListener('input', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('input'); });
      due?.addEventListener('change', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('change'); });
    });
    await page.focus('#due .ydp__input');
    await page.click('#outside'); // blurs without typing anything
    const events = await page.evaluate(() => /** @type {any} */ (window).__dueEvents);
    assert.deepEqual(events, [], 'a blank field left untyped must fire nothing');
  });
});

test('a fully typed, valid value already emits on the last keystroke; the blur that only normalises its display fires nothing more (#3453)', async () => {
  await withPage(async (page) => {
    const typed = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__formatDate('2027-03-15'));
    await page.evaluate(() => {
      const due = document.getElementById('due');
      due?.addEventListener('input', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('input'); });
      due?.addEventListener('change', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('change'); });
      /** @type {any} */ (window).__dueEvents = [];
    });
    await page.focus('#due .ydp__input');
    await page.keyboard.type(typed);
    const isoAfterTyping = await page.$eval('#due', (el) => /** @type {Picker} */ (el).value);
    assert.equal(isoAfterTyping, '2027-03-15', 'the last keystroke already delivers the full ISO value');

    await page.evaluate(() => { /** @type {any} */ (window).__dueEvents.length = 0; });
    await page.click('#outside');
    const afterBlur = await page.evaluate(() => /** @type {any} */ (window).__dueEvents);
    assert.deepEqual(afterBlur, [], 'the blur only normalises the display; the ISO value and validity do not change, so it fires nothing');

    // Back into the field and out again without any further change: the same
    // value, so no event again - this is the actual bug (#3453).
    await page.evaluate(() => { /** @type {any} */ (window).__dueEvents.length = 0; });
    await page.focus('#due .ydp__input');
    await page.click('#outside');
    const events = await page.evaluate(() => /** @type {any} */ (window).__dueEvents);
    assert.deepEqual(events, [], 'a repeated blur of the same, already-normalised value fires nothing');
  });
});

test('an invalid entry marks itself on blur exactly once (no double emission); a further blur after that fires nothing more (#3453)', async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      const due = document.getElementById('due');
      due?.addEventListener('input', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('input'); });
      due?.addEventListener('change', (e) => { if (e.target === due) /** @type {any} */ (window).__dueEvents.push('change'); });
      /** @type {any} */ (window).__dueEvents = [];
    });
    await page.focus('#due .ydp__input');
    await page.keyboard.type('not-a-date');
    await page.evaluate(() => { /** @type {any} */ (window).__dueEvents.length = 0; });
    await page.click('#outside');
    const invalid = await page.$eval('#due .ydp__sub', (el) => el.classList.contains('is-invalid'));
    assert.equal(invalid, true, 'an unreadable entry stays marked invalid on blur');
    const afterBlur = await page.evaluate(() => /** @type {any} */ (window).__dueEvents);
    assert.deepEqual(afterBlur, ['input', 'change'], 'the switch into the invalid state fires exactly once');

    await page.evaluate(() => { /** @type {any} */ (window).__dueEvents.length = 0; });
    await page.focus('#due .ydp__input');
    await page.click('#outside');
    const events = await page.evaluate(() => /** @type {any} */ (window).__dueEvents);
    assert.deepEqual(events, [], 'a repeated blur of the same invalid entry fires nothing more');
  });
});

test('removing the element takes its popover away', async () => {
  await withPage(async (page) => {
    await page.click('#due .ydp__trigger');
    const left = await page.evaluate(() => {
      document.getElementById('due')?.remove();
      return document.querySelectorAll('.ydp-popover').length;
    });
    assert.equal(left, 0);
  });
});
