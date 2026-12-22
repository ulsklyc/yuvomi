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
 * member's view is drawn from the same session. The server still answers as the
 * admin: a case about what a member may READ belongs to the server tests.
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
     * @param {{ role?: string, disabledModules?: string[], waitFor?: string }} [opts]
     *   `waitFor`: a selector the draw waits for (default: the frame itself)
     */
    async draw(path, { role, disabledModules = [], waitFor = '.settings-shell' } = {}) {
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
        const user = { ...((await auth.me())?.user ?? {}) };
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

    /** Empties the frame and puts the address back. */
    async clear(home = '/__component-harness') {
      await page.evaluate((h) => history.replaceState(null, '', h), home);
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
