/**
 * Module: a form error leaves the fields beside it where they are - browser probe
 * Purpose: reportFieldError() puts the message right behind its field. Where that field stands in
 *          a grid with others, the message became a cell of the grid: with "end before start" the
 *          date and time fields of an event shrank to a few pixels, and in the split of an expense
 *          the field of one person slid under the message of the other.
 * Run: npm run test:form-error-layout-browser (part of test:document-guards)
 *
 * Why in a browser: only layout knows how wide a field is. The probe needs no login and no build:
 * the raw public/ tree through serveTs(), the markup that the two dialogs write, the real
 * date picker and the real reportFieldError().
 */

import { test, before, after } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { serveTs, LIT_IMPORT_MAP } from './serve-public.js';
import { markupOf } from './lit-markup.js';

register('./test-browser-loader.mjs', import.meta.url);

/** @typedef {{ name: string, left: number, top: number, width: number, bottom: number }} Box */
/** @typedef {{ fields: Box[], message: Box | null, line: { left: number, width: number } }} Layout */

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const SHEETS = ['tokens', 'reset', 'layout', 'typography', 'datepicker', 'user-multi-select', 'calendar', 'split-expenses'];
/* The width of the form in the dialog: a phone of 390px and a desktop window. */
const WIDTHS = { phone: 332, desktop: 486 };
/* The sentences the app shows, in the reference locale. */
const END_BEFORE_START = 'Das Enddatum darf nicht vor dem Startdatum liegen.';
const SPLIT_HINT = 'Gib für jedes ausgewählte Mitglied einen Prozentsatz ein. Die Summe muss 100 % sein. Aktuelle Summe: 70 %';

/** The two forms as their dialogs write them. */
async function forms() {
  const { __test: calendar } = await import('../public/pages/calendar/index.ts');
  const { groupMemberCheckboxes } = await import('../public/pages/split-expenses/dialogs/split-form.ts');
  const { state } = await import('../public/pages/split-expenses/state.ts');
  state.members = /** @type {typeof state.members} */ (/** @type {unknown} */ ([{ id: 1, display_name: 'Anna' }, { id: 2, display_name: 'Luca' }]));
  return calendar.buildEventModalContent({ mode: 'create', event: /** @type {any} */ (null), date: '2030-05-01', reminder: [] })
    + markupOf(groupMemberCheckboxes(null, { 1: '50', 2: '20' }));
}

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let url;
/** @type {import('puppeteer').Browser} */
let browser;

before(async () => {
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${LIT_IMPORT_MAP}
${SHEETS.map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('\n')}
</head><body><main>${await forms()}</main><script type="module">
  import { initI18n } from '/i18n.js';
  await initI18n();
  await import('/components/datepicker/index.ts');
  window.__report = (await import('/components/form-feedback.ts')).reportFieldError;
</script></body></html>`;
  const app = express();
  app.get('/__form-error.html', (/** @type {unknown} */ _req, /** @type {any} */ res) => { res.type('html').send(html); });
  app.use(serveTs(PUBLIC));
  app.use(express.static(PUBLIC));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  url = `http://127.0.0.1:${address.port}/__form-error.html`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * The fields of a form before and after a message at one of them.
 * @param {{ grid: string, fields: string, at: string, message: string, width: number }} probe
 * @returns {Promise<{ before: Layout, after: Layout }>}
 */
async function report({ grid, fields, at, message, width }) {
  const page = await browser.newPage();
  try {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto(url);
    await page.waitForFunction(() => '__report' in window);
    return await page.evaluate(async (grid, fields, at, message, width) => {
      const root = /** @type {HTMLElement} */ (document.querySelector('main'));
      const box = /** @type {HTMLElement} */ (document.querySelector(grid));
      root.style.width = `${width}px`;
      box.style.removeProperty('display');
      await document.fonts.ready;
      /** @param {Element} el @param {string} name */
      const rect = (el, name) => {
        const r = el.getBoundingClientRect();
        const y = box.getBoundingClientRect().top;
        return { name, left: Math.round(r.left), top: Math.round(r.top - y), width: Math.round(r.width), bottom: Math.round(r.bottom - y) };
      };
      const layout = () => {
        const error = box.querySelector('.form-field__error');
        const line = box.getBoundingClientRect();
        return {
          fields: [...box.querySelectorAll(fields)].map((el) => rect(el, el.id || el.getAttribute('name') || el.textContent.trim())),
          message: error ? rect(error, 'message') : null,
          line: { left: Math.round(line.left), width: Math.round(line.width) },
        };
      };
      const before = layout();
      /** @type {any} */ (window).__report(document.querySelector(at), message);
      await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
      return { before, after: layout() };
    }, grid, fields, at, message, width);
  } finally {
    await page.close();
  }
}

/**
 * The fields keep their place in the line and their width; the message has a line of its own.
 * @param {{ before: Layout, after: Layout }} seen @param {string} where
 */
function assertFieldsStay({ before, after }, where) {
  const across = (/** @type {Box[]} */ boxes) => boxes.map(({ name, left, width }) => `${name}: ${width}px at ${left}px`);
  assert.deepEqual(across(after.fields), across(before.fields), `${where}: the message moves or resizes a field`);
  // Fields of one line stay in one line: the same groups by `top` as before.
  const lines = (/** @type {Box[]} */ boxes) => boxes.map(({ top, bottom }) => boxes.filter((b) => b.top < bottom && top < b.bottom).map((b) => b.name));
  assert.deepEqual(lines(after.fields), lines(before.fields), `${where}: a field leaves its line`);
  const message = /** @type {Box} */ (after.message);
  assert.ok(message && message.bottom > message.top, `${where}: no message is drawn`);
  assert.deepEqual([message.left, message.width], [after.line.left, after.line.width], `${where}: the message has the whole line`);
  assert.deepEqual(after.fields.filter((b) => b.top < message.bottom && message.top < b.bottom).map((b) => b.name), [], `${where}: a field stands beside the message`);
}

for (const [device, width] of Object.entries(WIDTHS)) {
  test(`event, ${device}: a wrong date or time leaves the date and time fields as they are`, async () => {
    for (const at of ['#modal-start-date', '#modal-start-time', '#modal-end-date', '#modal-end-time']) {
      const seen = await report({ grid: '#time-fields', fields: ':scope > label, :scope > yuvomi-datepicker', at, message: END_BEFORE_START, width });
      assert.equal(seen.before.fields.length, 6);
      assert.ok(seen.before.fields.every((b) => b.width > 10), 'the probe measures drawn fields');
      assertFieldsStay(seen, at);
    }
  });

  test(`all-day event, ${device}: a wrong date leaves both dates as they are`, async () => {
    for (const at of ['#modal-allday-start', '#modal-allday-end']) {
      const seen = await report({ grid: '#allday-fields', fields: ':scope > label, :scope > yuvomi-datepicker', at, message: END_BEFORE_START, width });
      assert.equal(seen.before.fields.length, 4);
      assertFieldsStay(seen, at);
    }
  });

  test(`split expense, ${device}: every share stays beside its person`, async () => {
    const seen = await report({ grid: '.split-participant-list', fields: '.user-ms__option, .split-split-value', at: '[name="split_value_1"]', message: SPLIT_HINT, width });
    assert.equal(seen.before.fields.length, 4);
    assertFieldsStay(seen, 'split');
  });
}
