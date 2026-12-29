/**
 * Module: test infrastructure - one settings sheet in a real browser (Phase 4, R2 T1)
 * Purpose: what the behaviour tests of the sheets (public/settings/pages/) need on top of
 *          test/settings-harness.js, which draws the frame: answers for every read of a
 *          sheet, a log of the requests it sends with their bodies, the toasts it shows
 *          and the dialogs it asks with. The suites read only what a person or the server
 *          sees, so a sheet can be redrawn (lit-html, R2 L1-L4) without a test changing.
 * Dependencies: test/settings-harness.js, test/component-harness.js
 *
 * TOASTS AND NAVIGATION ARE THE APP'S. A sheet imports them: showToast() of
 * /utils/toast-show.ts writes into the live regions of index.html, and navigate() of
 * /shell/navigation.ts into the log of the shell slot (settings-harness.js). `window.yuvomi` is
 * read by no sheet; here it is only the object that `draw()` registers as the navigation slot.
 *
 * A FAILED ANSWER IS PART OF A CASE. The browser reports every status from 400 up on its
 * console. `answer()` with such a status lets exactly that line pass for the case;
 * everything else the page reports turns the case red (takeErrors).
 */

import { openSettingsPage } from './settings-harness.js';

/** An error body as the server sends it. @param {string} [reason] @param {number} [code] */
export const refusal = (reason, code = 400) => ({ error: 'SERVER TEXT', code, ...(reason ? { reason } : {}) });

/** GET /preferences of a German household with everything at its default. */
export const PREFERENCES = Object.freeze({
  currency: 'EUR', date_format: 'dmy', time_format: '24h', region: 'de-DE',
  language: null, language_auto: 'de', timezone: null, timezone_effective: 'Europe/Berlin',
  timezone_hint_dismissed: false, disabled_modules: [], module_colors: {}, screensaver_enabled: true,
});

/**
 * Opens the page the cases of a suite share.
 * @param {Awaited<ReturnType<typeof import('./document-guards-harness.js').startHarness>>} harness
 * @param {{ device?: 'desktop' | 'tablet' | 'mobile', locale?: string }} [opts]
 */
export async function openSheetPage(harness, opts) {
  const settings = await openSettingsPage(harness, opts);
  const { page } = settings;
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const requests = [];
  let failuresExpected = false;
  /** @type {RegExp[]} */
  let expectedErrors = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/v1')) return;
    const body = request.postData();
    requests.push({ method: request.method(), path: url.pathname.slice('/api/v1'.length) + url.search, body: body ? JSON.parse(body) : undefined });
  });
  /** What GET /auth/me really answers, so that a case states only the difference. */
  const me = await page.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
  await page.evaluate(`(async () => {
    const { showToast } = await import('/utils/toast-show.js');
    const { t } = await import('/i18n.js');
    window.__t = t;
    window.__toasts = [];
    for (const [id, live] of [['toast-container-polite', 'polite'], ['toast-container-assertive', 'assertive']]) {
      const region = document.createElement('div');
      region.id = id;
      region.className = 'toast-container';
      region.setAttribute('aria-live', live);
      document.body.append(region);
      new MutationObserver((records) => {
        for (const node of records.flatMap((r) => [...r.addedNodes])) {
          if (!node.classList?.contains('toast')) continue;
          const type = [...node.classList].find((c) => c.startsWith('toast--'))?.slice('toast--'.length) ?? 'default';
          window.__toasts.push([type, node.querySelector('span').textContent]);
        }
      }).observe(region, { childList: true });
    }
    window.yuvomi = {
      showToast,
      navigate: (path, push) => { (window.__settingsNavigated ??= []).push([path, push]); },
      clearSession: () => { window.__sessionCleared = true; },
    };
  })()`);

  const sheet = {
    ...settings,
    /** The account GET /auth/me really names. */
    me,

    /** Answers `METHOD /path` below /api/v1. @param {string} call @param {unknown} body @param {number} [status] */
    answer(call, body, status = 200) {
      const [method, path] = call.split(' ');
      if (status >= 400) failuresExpected = true;
      settings.stub(method, `/api/v1${path}`, body, status);
    },

    /** Lets a line the sheet itself writes to the console pass, for this case. @param {RegExp} line */
    expectError(line) { expectedErrors.push(line); },

    /**
     * Draws a sheet and waits until all its sections stand.
     * @param {string} path @param {Parameters<typeof settings.draw>[1]} [options]
     */
    async open(path, options = {}) {
      requests.length = 0;
      await settings.draw(path, { waitFor: '.settings-leaf', ...options });
      // As the router does it: the sheet's navigate() leads to the functions above.
      await page.evaluate("import('/shell/navigation.js').then((shell) => shell.registerNavigation(window.yuvomi))");
      await sheet.until('the sheet stands', () => !document.querySelector('.settings-leaf[aria-busy]'));
      await sheet.takeToasts();
    },

    /** Waits in the page; a miss names the step. @param {string} step @param {(...args: any[]) => unknown} fn @param {...unknown} args */
    async until(step, fn, ...args) {
      await page.waitForFunction(fn, { polling: 20, timeout: 8000 }, ...args)
        .catch(async (/** @type {Error} */ err) => {
          const seen = await page.evaluate(() => ({
            focus: document.activeElement?.outerHTML.slice(0, 160),
            errors: [...document.querySelectorAll('[role="alert"]:not([hidden])')].map((el) => el.textContent.trim()),
          }));
          throw new Error(`${step}: ${err.message} - ${JSON.stringify(seen)}`);
        });
    },

    /** The app's own text for a key, as this page speaks. @param {string} key @param {object} [params] */
    async t(key, params = {}) {
      const text = await page.evaluate((k, p) => /** @type {any} */ (window).__t(k, p), key, params);
      if (text === key) throw new Error(`no text for ${key}`);
      return text;
    },

    // THE FOUR HANDS FIND AND ACT IN ONE STEP. `page.$eval()` and `page.select()` are two: a
    // sheet that redraws between them leaves the hand on an element that is gone, no handler
    // hears it, and the case waits for an answer that never comes.

    /**
     * Clicks as the DOM does it, wherever the element stands.
     * @param {string} selector
     * @param {number | string} [which] of several: its place from 0, or its whole text
     */
    async click(selector, which = 0) {
      await page.evaluate((sel, one) => {
        const all = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(sel)]);
        const el = typeof one === 'number' ? all[one] : all.find((each) => each.textContent?.trim() === one);
        if (!el) throw new Error(`no element for ${sel}${one === 0 ? '' : ` (${one})`}`);
        el.click();
      }, selector, which);
    },

    /** Chooses an option of a select, with the events a choice gives. @param {string} selector @param {string} value */
    async choose(selector, value) {
      await page.evaluate((sel, want) => {
        const select = /** @type {HTMLSelectElement | null} */ (document.querySelector(sel));
        if (!select) throw new Error(`no element for ${sel}`);
        if (![...select.options].some((option) => option.value === want)) throw new Error(`${sel} offers no "${want}"`);
        select.value = want;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, selector, value);
    },

    /** Replaces the text of a field, with the events typing gives. @param {string} selector @param {string} text */
    async fill(selector, text) {
      await page.evaluate((sel, value) => {
        const field = /** @type {HTMLInputElement | null} */ (document.querySelector(sel));
        if (!field) throw new Error(`no element for ${sel}`);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }, selector, text);
    },

    /** Submits a form over its button, as a person would. @param {string} form */
    async submit(form) {
      // A dialog moves the button into its footer and ties it to the form with `form`.
      await page.evaluate((sel) => {
        const el = /** @type {HTMLFormElement | null} */ (document.querySelector(sel));
        if (!el) throw new Error(`no element for ${sel}`);
        const button = [...el.elements].find((field) => /** @type {HTMLButtonElement} */ (field).type === 'submit');
        if (!button) throw new Error('the form has no button to send it');
        /** @type {HTMLElement} */ (button).click();
      }, form);
    },

    /** Answers the question that opens. @param {boolean} yes */
    async answerQuestion(yes) {
      await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
      const asked = await page.$eval('dialog[open]:has(#confirm-modal-ok)', (el) => {
        // A second question may open at once: only this one gets the answer.
        /** @type {any} */ (window).__question = el;
        return el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      });
      // A question takes no click for its first moment (POINTER_DEAD_TIME_MS in modal.js):
      // press until one lands. finish() of the question answers once, so more do no harm.
      await sheet.until('the question closes', (button) => {
        const el = /** @type {HTMLElement | null} */ (document.querySelector(`dialog[open] ${button}`));
        if (!el || el.closest('dialog') !== /** @type {any} */ (window).__question) return true;
        el.click();
        return false;
      }, yes ? '#confirm-modal-ok' : '#confirm-modal-cancel');
      // A form under the question stays inert until the question has faded out. A person cannot
      // reach it before that, el.click() can, and would send it as part of the question.
      await sheet.until('the form under the question is back', () => {
        const next = document.querySelector('dialog[open]:has(#confirm-modal-ok)');
        return !document.querySelector('dialog[inert]') || Boolean(next && next !== /** @type {any} */ (window).__question);
      });
      return asked;
    },

    /**
     * The state of one element, or null: text, value, checked, disabled, shown, classes, attributes.
     * @param {string} selector
     */
    async see(selector) {
      return page.evaluate((sel) => {
        const el = /** @type {any} */ (document.querySelector(sel));
        return el && {
          tag: el.tagName.toLowerCase(), text: el.textContent.replace(/\s+/g, ' ').trim(), value: el.value, checked: el.checked,
          disabled: el.disabled === true, shown: el.checkVisibility(), classes: [...el.classList],
          attrs: Object.fromEntries([...el.attributes].map((/** @type {Attr} */ a) => [a.name, a.value])),
          option: el.selectedOptions?.[0]?.textContent.trim(),
        };
      }, selector);
    },

    /** Waits until `selector` shows exactly `text`. @param {string} selector @param {string} text */
    async says(selector, text) {
      await sheet.until(`${selector} says "${text}"`, (sel, want) => {
        const el = document.querySelector(sel);
        return el?.checkVisibility() && el.textContent?.replace(/\s+/g, ' ').trim() === want;
      }, selector, text);
    },

    /** What a screen reader adds to a field over aria-describedby: the texts that show. @param {string} selector */
    async described(selector) {
      return page.$eval(selector, (el) => (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
        .map((id) => document.getElementById(id)).filter((hint) => hint && !hint.hidden)
        .map((hint) => hint?.textContent?.replace(/\s+/g, ' ').trim() ?? '').filter(Boolean));
    },

    /**
     * Whether the field carries an error of its own, and which (reportFieldError of modal.js).
     * @param {string} selector
     */
    async fieldError(selector) {
      return page.$eval(selector, (el) => {
        if (el.getAttribute('aria-invalid') !== 'true') return null;
        return [...(el.closest('.form-field')?.querySelectorAll('.form-field__error, .form-error, [role="alert"]') ?? [])]
          .map((line) => line.textContent?.trim()).find(Boolean) ?? '';
      });
    },

    /** The requests since the sheet was opened or since the last call. */
    takeRequests() { return requests.splice(0); },

    /** The writes among them. */
    takeWrites() { return sheet.takeRequests().filter(({ method }) => method !== 'GET'); },

    /** Waits for `count` writes and returns them. @param {number} [count] */
    async writes(count = 1) {
      const deadline = Date.now() + 8000;
      while (requests.filter(({ method }) => method !== 'GET').length < count) {
        if (Date.now() > deadline) throw new Error(`waited for ${count} write(s), saw ${JSON.stringify(requests)}`);
        await new Promise((resolve) => { setTimeout(resolve, 20); });
      }
      return sheet.takeWrites();
    },

    /** The toasts since the last call, as `[type, text]`; they leave the page with it. */
    async takeToasts() {
      return /** @type {Promise<Array<[string, string]>>} */ (page.evaluate(() => {
        document.querySelectorAll('.toast').forEach((el) => el.remove());
        return /** @type {any} */ (window).__toasts.splice(0);
      }));
    },

    /** Waits for the next toast and returns it. */
    async toast() {
      await sheet.until('a toast shows', () => /** @type {any} */ (window).__toasts.length > 0);
      return (await sheet.takeToasts())[0];
    },

    /** Records `type` on window from now on; read with heard(). @param {string} type */
    async record(type) {
      await page.evaluate((name) => {
        const win = /** @type {any} */ (window);
        win.__heard ??= {};
        if (!win.__heard[name]) window.addEventListener(name, (event) => win.__heard[name].push(/** @type {CustomEvent} */ (event).detail ?? null));
        win.__heard[name] = [];
      }, type);
    },

    /** The details of the events of `type` since record(). @param {string} type */
    async heard(type) {
      return /** @type {Promise<any[]>} */ (page.evaluate((name) => /** @type {any} */ (window).__heard[name], type));
    },

    /** Ends a case; returns the errors the page reported that the case did not name. */
    async finish() {
      await settings.clear();
      const errors = settings.takeErrors()
        .filter((line) => !(failuresExpected && /Failed to load resource/.test(line)))
        .filter((line) => !expectedErrors.some((allowed) => allowed.test(line)));
      failuresExpected = false;
      expectedErrors = [];
      requests.length = 0;
      await sheet.takeToasts();
      return errors;
    },
  };
  return sheet;
}
