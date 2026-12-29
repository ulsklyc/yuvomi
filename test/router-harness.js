/**
 * Module: test infrastructure - the running app around its router (Phase 4, R4)
 * Purpose: loads the app itself (public/index.html with the router, browser-test build) at an
 *          address and reads back what a person gets: address, title, focus, navigation, dialogs.
 *          The behaviour tests of the router (test/test-router-shell-browser.js) stand on it.
 *          public/router.ts is cut into parts under public/shell/router/ (4a-4d); a case that
 *          has to change for a cut tested the shape, not the behaviour.
 * Dependencies: test/component-harness.js, test/document-guards-harness.js
 *
 * NOTHING HERE ANSWERS SILENTLY. The server behind it is the real one with the demo seed; a
 * case that needs another answer names it (`stub`). A reader that finds no element throws with
 * its selector, so an empty page is red instead of "nothing wrong found".
 */

import { openAppPage } from './component-harness.js';

/**
 * A NEW page has drawn in `main`. The address changes before the page does: until the new one is
 * loaded, the page left behind stands there under the new address and looks just as drawn. So
 * the page node the last arrival saw is kept in `__routerHarnessLeft` and does not count again.
 */
const DRAWN = `(() => {
  const main = document.querySelector('main#main-content');
  const drawn = main?.firstElementChild;
  return Boolean(drawn && drawn !== window.__routerHarnessLeft && main.querySelector('h1, h2, [role="heading"], form'))
    && !document.querySelector('.app-loading')
    && ![...main.querySelectorAll('.page-loading, .skeleton')].some((el) => el.checkVisibility());
})()`;

/**
 * Opens one tab of the app for a suite.
 * @param {Awaited<ReturnType<typeof import('./document-guards-harness.js').startHarness>>} harness
 * @param {{ device?: 'desktop' | 'tablet' | 'mobile', locale?: string, signedIn?: boolean, installed?: boolean }} [opts]
 *   `installed`: as the installed app (navigator.standalone, as on iOS); the router sets the status bar colour only there
 */
export async function openRouterApp(harness, { device = 'desktop', locale = 'de', signedIn = true, installed = false } = {}) {
  const app = await openAppPage(harness, { device, locale, signedIn });
  const { page } = app;
  // The system scheme of the machine would otherwise decide the theme (a dark Mac, a light runner).
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  if (installed) await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  /** Every API request since the last `takeRequests()`, as `METHOD path?query`. @type {string[]} */
  const requests = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) requests.push(`${req.method()} ${url.pathname}${url.search}`);
  });

  /**
   * Waits for an expression in the page, and names it when it never holds.
   * @param {string} expression @param {string} what
   */
  async function until(expression, what) {
    try {
      await page.waitForFunction(expression, { polling: 50, timeout: 10_000 });
    } catch (err) {
      if (/** @type {Error} */ (err).name !== 'TimeoutError') throw err;
      const at = await page.evaluate('location.pathname + " | " + document.title + " | " + (document.activeElement?.outerHTML ?? "").slice(0, 160)');
      throw new Error(`waited in vain for: ${what} (at ${at})`);
    }
  }

  /** @param {string} path the address without its query */
  async function arrived(path) {
    await until(`location.pathname === ${JSON.stringify(path.split('?')[0])} && ${DRAWN}`, `the page of ${path}`);
    await page.evaluate('window.__routerHarnessLeft = document.querySelector("main#main-content").firstElementChild; undefined');
  }

  return {
    page,
    stub: app.stub,
    stubStyle: app.stubStyle,
    hold: app.hold,
    until,
    arrived,
    takeErrors: app.takeErrors,
    takeRequests: () => requests.splice(0),
    stubScript: app.stubScript,

    /** A hard load, as a link from outside or a reload. @param {string} path @param {string} [lands] */
    async load(path, lands = path) {
      await page.bringToFront();
      await app.goto(path);
      await arrived(lands);
    },

    /** The router's own way to a page, through the contract third-party modules use. @param {string} path */
    async go(path) {
      await page.evaluate((target) => /** @type {any} */ (window).yuvomi.navigate(target), path);
      await arrived(path);
    },

    /** Presses keys one after the other. @param {...import('puppeteer').KeyInput} keys */
    async press(...keys) {
      for (const key of keys) await page.keyboard.press(key);
    },

    /**
     * Every visible element of `selector` as plain data; none at all is an error.
     * @param {string} selector
     */
    async read(selector) {
      const found = await page.evaluate((sel) => {
        const visible = (/** @type {Element} */ el) => el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
        const all = [...document.querySelectorAll(sel)];
        return { total: all.length, shown: all.filter(visible).map((el) => ({
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
          label: el.getAttribute('aria-label'),
          href: el.getAttribute('href') ?? el.getAttribute('data-route'),
          current: el.getAttribute('aria-current'),
        })) };
      }, selector);
      if (!found.total) throw new Error(`no element matches ${selector}`);
      return found.shown;
    },

    async close() {
      await page.close();
    },
  };
}
