/**
 * Module: test infrastructure - the settings frame in a real browser (Phase 4, R1 3a)
 * Purpose: draws the settings page (/pages/settings/index.js of the browser-test
 *          build) at an address, as the router would, and reads back what the
 *          frame did: the DOM, the navigations it asked for, the API reads.
 *          The behaviour tests of the frame (test/test-settings-shell-browser.js)
 *          stand on it; they replace the text readers that matched the shell's
 *          source (test/page-files.js settingsShellSource), so the frame can be
 *          redrawn (lit-html, R1 2c) without a test having to change.
 * Dependencies: test/component-harness.js, test/document-guards-harness.js
 *
 * THE SHELL SLOTS RECORD. The router registers navigate() and the module state
 * (public/shell/navigation.ts, modules.ts) before the first page; here a
 * stand-in is registered that keeps every navigate() call as `[path, pushState]`
 * in `window.__settingsNavigated` and answers isModuleDisabled() from the list
 * the draw names. Every other slot function answers undefined, as in
 * test:page-golden.
 *
 * THE USER IS THE SIGNED-IN ADMIN of the seed (startHarness), as the router
 * hands it to render(); `role` overrides only the role the frame sees, so a
 * member's view is drawn from the same session, and `user` overrides further
 * fields of the account (`sso_only`). The server still answers as the admin: a
 * case about what a member may READ belongs to the server tests.
 *
 * AN ANSWER CAN BE HELD BACK (`hold`), so that a case sees the frame while a
 * sheet loads: the request waits in the page until `release()`.
 */

import { openComponentPage } from './component-harness.js';

export const SETTINGS_PAGE = '/pages/settings/index.js';
const ROOT_ID = 'component-root';

/**
 * Opens the one page the cases of a suite share.
 * @param {Awaited<ReturnType<typeof import('./document-guards-harness.js').startHarness>>} harness
 * @param {{ device?: 'desktop' | 'tablet' | 'mobile', locale?: string }} [opts]
 */
export async function openSettingsPage(harness, { device = 'desktop', locale = 'de' } = {}) {
  // The frame's layout (split threshold, sticky head) needs the app's sheets and
  // the page's own, which the router adds per route (router.js, `/styles/<module>.css`):
  // without settings.css the sidebar never hides and a phone draws the split.
  const styles = [...await appStylesheets(harness.baseUrl), '/styles/settings.css'];
  const components = await openComponentPage(harness, { device, locale, styles });
  const { page } = components;

  return {
    page,
    components,

    /**
     * Draws the settings page at `path` and waits until the frame stands.
     * @param {string} path e.g. '/settings' or '/settings/personal/appearance?option=...'
     * @param {{ role?: string, user?: Record<string, unknown>, disabledModules?: string[], waitFor?: string }} [opts]
     *   `waitFor`: a selector the draw waits for (default: the frame itself)
     */
    async draw(path, { role, user = {}, disabledModules = [], waitFor = '.settings-shell' } = {}) {
      // A background tab runs no animation frames: the frame's reveal and every
      // waitForFunction (polling 'raf' by default) would stand still there.
      await page.bringToFront();
      const rejected = await page.evaluate(`(async () => {
        const root = document.getElementById(${JSON.stringify(ROOT_ID)});
        root.replaceChildren();
        window.__settingsNavigated = [];
        const disabled = new Set(${JSON.stringify(disabledModules)});
        const standIn = new Proxy({
          navigate: (target, pushState) => { window.__settingsNavigated.push([target, pushState]); },
          isModuleDisabled: (id) => disabled.has(id),
        }, { get: (impl, key) => impl[key] ?? (() => undefined) });
        for (const path of ['/shell/navigation.js', '/shell/modules.js']) {
          const shell = await import(path);
          for (const [name, register] of Object.entries(shell)) if (/^register[A-Z]/.test(name)) register(standIn);
        }
        const { auth } = await import('/api.js');
        const user = { ...((await auth.me())?.user ?? {}), ...${JSON.stringify(user)} };
        const role = ${JSON.stringify(role ?? null)};
        if (role) user.role = role;
        history.replaceState(history.state, '', ${JSON.stringify(path)});
        const mod = await import(${JSON.stringify(SETTINGS_PAGE)});
        try {
          await mod.render(root, { user });
          return null;
        } catch (err) {
          return String(err);
        }
      })()`);
      if (rejected !== null) throw new Error(`render() rejected: ${rejected}`);
      await page.waitForSelector(`#${ROOT_ID} ${waitFor}`, { timeout: 10_000 });
    },

    /** The navigate() calls since the last draw, as `[path, pushState]`. */
    async navigated() {
      return /** @type {Promise<Array<[string, unknown]>>} */ (page.evaluate('window.__settingsNavigated ?? []'));
    },

    /**
     * Reads elements in the frame back as plain data.
     * @param {string} selector relative to the container
     */
    query(selector) {
      return components.query(selector);
    },

    /**
     * Holds every API request whose address contains `part` until `release()`.
     * @param {string} part e.g. '/preferences'
     */
    async hold(part) {
      await page.evaluate((held) => {
        const win = /** @type {any} */ (window);
        const real = window.fetch;
        /** @type {Array<() => void>} */
        const waiting = [];
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (!url.includes(held)) return real(input, init);
          return new Promise((resolve, reject) => { waiting.push(() => { real(input, init).then(resolve, reject); }); });
        };
        win.__settingsHeld = () => waiting.length;
        win.__settingsRelease = () => {
          window.fetch = real;
          for (const go of waiting.splice(0)) go();
        };
      }, part);
    },

    /** How many requests wait right now (so a case can prove it held one). */
    async heldCount() {
      return /** @type {Promise<number>} */ (page.evaluate('window.__settingsHeld?.() ?? 0'));
    },

    /** Lets the held requests go to the server. */
    async release() {
      await page.evaluate('window.__settingsRelease?.()');
    },

    /** Empties the frame, lets held requests go, forgets the last sheet and puts the address back. */
    async clear(home = '/__component-harness') {
      await page.evaluate('window.__settingsRelease?.()');
      // The page remembers the last sheet for the session and opens it at /settings:
      // the next case would start where this one ended.
      await page.evaluate((h) => { history.replaceState(null, '', h); sessionStorage.clear(); }, home);
      await components.clear();
    },

    takeErrors() {
      return components.takeErrors();
    },

    async close() {
      await components.close();
    },
  };
}

/**
 * The stylesheets of the app shell, in the order index.html links them.
 * @param {string} baseUrl
 */
async function appStylesheets(baseUrl) {
  const html = await (await fetch(`${baseUrl}/`)).text();
  return [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
}
