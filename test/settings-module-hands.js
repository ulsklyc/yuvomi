/**
 * Module: the shared hands of the module sheet suites (Phase 4, R1 modules)
 * Purpose: what the cases of test-settings-module-sheets-browser.js and test-settings-module-lists-browser.js
 *          do again and again on a sheet: open it, answer its saves, read its toasts and dialogs.
 *
 * The app falls silent after 50 successes in one browser (TOAST_SUCCESS_MAX, counted in localStorage).
 * open() starts that count anew, so that no case depends on how many ran before it.
 *
 * Dependencies: test/settings-sheet-harness.js
 */

import assert from 'node:assert/strict';
import { refusal, PREFERENCES } from './settings-sheet-harness.js';

/** @param {Awaited<ReturnType<typeof import('./settings-sheet-harness.js').openSheetPage>>} sheet */
export function handsOf(sheet) {
  /** Opens a sheet as an admin with these preferences. @param {string} path @param {object} [preferences] */
  async function open(path, preferences = {}) {
    sheet.answer('GET /preferences', { data: { ...PREFERENCES, ...preferences } });
    await sheet.page.evaluate(() => { localStorage.removeItem('yuvomi:toastSuccessCount'); });
    await sheet.open(path, { role: 'admin' });
  }

  /** Answers the writes to the preferences. */
  const savesAs = () => sheet.answer('PUT /preferences', { data: {} });
  const refuses = () => sheet.answer('PUT /preferences', refusal(), 500);

  /** The body of the next write to the preferences. */
  async function saved() {
    const writes = await sheet.writes();
    assert.deepEqual(writes.map(({ method, path }) => `${method} ${path}`), ['PUT /preferences']);
    return writes[0].body;
  }

  /** Waits for a toast of `type` with the words of `key`. @param {string} key */
  async function told(key) {
    assert.deepEqual(await sheet.toast(), ['success', await sheet.t(key)]);
  }

  /** Waits for a toast that says a save failed, in the words of the app. */
  async function failedToast() {
    const [type, text] = await sheet.toast();
    assert.equal(type, 'danger');
    assert.ok(text && !text.includes('SERVER TEXT'), text);
  }

  /** Waits until `selector` can be used again. @param {string} selector */
  const usable = (selector) => sheet.until(`${selector} is free`, (sel) => {
    const el = document.querySelector(sel);
    return el && !el.disabled && !el.readOnly && !el.hasAttribute('aria-busy');
  }, selector);

  /** Waits until the page asks the server for nothing more. */
  const quiet = () => sheet.page.waitForNetworkIdle({ idleTime: 150, timeout: 8000 });

  /** Waits until no dialog is left, not even one that fades out: its fields would answer for the next one. */
  const dialogGone = () => sheet.until('the dialog is gone', () => !document.querySelector('dialog'));

  /** Answers a question and returns its words, also one that stands over a form. @param {boolean} yes */
  async function answered(yes) {
    await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
    // A dialog settles its focus a moment after it opened. Answered before that, it takes the focus
    // away from where the sheet has put it by then - faster than any hand (measured: 56 ms).
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    const words = await sheet.page.$eval('dialog[open] #confirm-modal-ok', (el) => el.closest('dialog')?.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    await sheet.answerQuestion(yes);
    // The form below comes back only when the question has faded out; until then it is inert.
    await sheet.until('the question is gone', () => !document.querySelector('dialog #confirm-modal-ok'));
    return words;
  }

  /** Opens another dialog while an answer is on its way. */
  async function openAnother() {
    await sheet.page.evaluate("import('/components/modal/index.js').then(({ openModal }) => { openModal({ title: 'Meanwhile', content: '<p id=\"meanwhile\">open</p>' }); })");
    await sheet.until('the other dialog stands', () => document.querySelector('dialog[open] #meanwhile'));
  }
  /** The other dialog still stands a moment later; closes it. */
  async function anotherStays() {
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    assert.ok(await sheet.see('dialog[open] #meanwhile'), 'the open dialog stays');
    await sheet.page.evaluate("import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))");
    await dialogGone();
  }

  /** The name a screen reader gives a control: the text of its label. @param {string} selector */
  const named = (selector) => sheet.page.evaluate((sel) => {
    const el = /** @type {HTMLInputElement} */ (document.querySelector(sel));
    const label = el.labels?.[0];
    return (label?.querySelector('.toggle-row__label, .toggle-row__title') ?? label)?.textContent?.replace(/\s+/g, ' ').trim();
  }, selector);

  /**
   * Holds every request to `part`; they go one by one, or all at once.
   * @param {string} part @param {string} [method]
   */
  async function gate(part, method = '') {
    await sheet.page.evaluate((held, verb) => {
      const win = /** @type {any} */ (window);
      const real = window.fetch;
      /** @type {Array<() => void>} */
      const waiting = [];
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.includes(held) || (verb && (init?.method ?? 'GET') !== verb)) return real(input, init);
        return new Promise((resolve, reject) => { waiting.push(() => { real(input, init).then(resolve, reject); }); });
      };
      win.__gated = () => waiting.length;
      win.__passOne = () => waiting.shift()?.();
      win.__openGate = () => { window.fetch = real; for (const go of waiting.splice(0)) go(); };
    }, part, method);
    return {
      /** @param {number} count */
      waiting: (count) => sheet.until(`${count} request(s) wait`, (n) => /** @type {any} */ (window).__gated() === n, count),
      count: () => sheet.page.evaluate('window.__gated()'),
      passOne: () => sheet.page.evaluate('window.__passOne()'),
      open: () => sheet.page.evaluate('window.__openGate()'),
    };
  }

  return { open, savesAs, refuses, saved, told, failedToast, usable, quiet, dialogGone, answered, openAnother, anotherStays, named, gate };
}
