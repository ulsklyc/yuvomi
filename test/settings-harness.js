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
 * THE SOFT WAY (`update`) does what the router does inside one module
 * (public/utils/router-navigate.ts): write the history entry, await update(),
 * and if it took the change, set the scroll port: to the top, or on the way back
 * to where the entry was left.
 *
 * AN ANSWER CAN BE HELD BACK (`hold`), so that a case sees the frame while a
 * sheet loads: the request waits in the page until `release()`.
 */

import { openComponentPage } from './component-harness.js';

export const SETTINGS_PAGE = '/pages/settings/index.js';
const ROOT_ID = 'component-root';

/** The window of the desktop frame, and the same one too low for the whole sidebar. */
export const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
export const SHORT = { ...DESKTOP, height: 560 };
/** Between the phone and the split: the head is off, the breadcrumb leads back. */
export const NARROW = { ...DESKTOP, width: 900 };

/**
 * Opens the one page the cases of a suite share.
 * @param {Awaited<ReturnType<typeof import('./document-guards-harness.js').startHarness>>} harness
 * @param {{ device?: 'desktop' | 'tablet' | 'mobile', locale?: string }} [opts]
 */
export async function openSettingsPage(harness, { device = 'desktop', locale = 'de' } = {}) {
  // The frame's layout (split threshold, sticky head) needs the app's sheets and
  // the page's own, which the router adds per route (shell/router/page-style.ts, `/styles/<module>.css`):
  // without settings.css the sidebar never hides and a phone draws the split.
  const styles = [...await appStylesheets(harness.baseUrl), '/styles/settings.css'];
  const components = await openComponentPage(harness, { device, locale, styles, ownWindow: true });
  const { page } = components;
  // Two pages stand side by side (desktop, phone), and a tab behind another draws hardly
  // any frames: a transition stood still for the three seconds a case waited (23 Dec 2026,
  // measured on the CI runner). Bringing the page to the front for each draw left it
  // hidden now and then, and the suite hung (22 Dec 2026). So each page has a window of
  // its own, and both count as focused.
  await page.emulateFocusedPage(true);
  // Under everything a case puts over fetch (hold), so that no release() takes it away.
  await page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__settingsReads = [];
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      win.__settingsReads.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      return real(input, init);
    };
  });

  return {
    page,
    components,

    /**
     * Draws the settings page at `path` and waits until the frame stands.
     * @param {string} path e.g. '/settings' or '/settings/personal/appearance?option=...'
     * @param {{ role?: string, user?: Record<string, unknown> | null, disabledModules?: string[], state?: unknown, waitFor?: string | null }} [opts]
     *   `user`: fields to override, or null for a render without an account;
     *   `state`: the history entry the page finds;
     *   `waitFor`: a selector the draw waits for (default: the frame itself), or null
     *   for an address that draws nothing because it leads on
     */
    async draw(path, { role, user = {}, disabledModules = [], state = null, waitFor = '.settings-shell' } = {}) {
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
        const given = ${JSON.stringify(user)};
        // Asked once per page: the server allows 300 requests a minute, and a suite draws often.
        window.__settingsMe ??= given && await auth.me();
        const user = given && { ...(window.__settingsMe?.user ?? {}), ...given };
        const role = ${JSON.stringify(role ?? null)};
        if (user && role) user.role = role;
        window.__settingsUser = user;
        history.replaceState(${JSON.stringify(state)}, '', ${JSON.stringify(path)});
        const mod = await import(${JSON.stringify(SETTINGS_PAGE)});
        window.__settingsReads = [];
        try {
          await mod.render(root, { user });
          return null;
        } catch (err) {
          return String(err);
        }
      })()`);
      if (rejected !== null) throw new Error(`render() rejected: ${rejected}`);
      // A redirect hands over to the router in the next macrotask.
      if (waitFor === null) await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
      else await page.waitForSelector(`#${ROOT_ID} ${waitFor}`, { timeout: 10_000 });
    },

    /**
     * Changes the address inside the settings the way the router does it. Returns
     * what update() answered: false hands the address back for a full render.
     * @param {string} path
     * @param {{ scrollTo?: number }} [opts] the height the router restores on the
     *   way back; a new entry starts at the top
     */
    async update(path, { scrollTo = 0 } = {}) {
      return /** @type {Promise<unknown>} */ (page.evaluate(`(async () => {
        const target = ${JSON.stringify(path)};
        const mod = await import(${JSON.stringify(SETTINGS_PAGE)});
        history.pushState({ path: target }, '', target);
        const [base, search] = target.split('?');
        const handled = await mod.update({ user: window.__settingsUser, path: base, query: new URLSearchParams(search ?? '') });
        if (handled) window.scrollTo({ top: ${JSON.stringify(scrollTo)}, behavior: 'instant' });
        return handled;
      })()`));
    },

    /** The API requests that left since render() began, as `METHOD /api/v1/...`. */
    async reads() {
      return /** @type {Promise<string[]>} */ (page.evaluate('window.__settingsReads ?? []'));
    },

    /**
     * Answers `method pathname` with `body` until `clear()` (test/component-harness.js).
     * @param {string} method @param {string} pathname @param {unknown} body @param {number} [status]
     */
    stub(method, pathname, body, status) {
      components.stub(method, pathname, body, status);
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

/** What a custom property of the app resolves to where it is used, e.g. '--color-accent' as a colour. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame @param {'color' | 'fontSize' | 'width' | 'backgroundColor' | 'transitionDuration'} property @param {string} token */
export function tokenValue(frame, property, token) {
  return frame.page.evaluate((prop, name) => {
    const probe = document.createElement('span');
    probe.style.display = 'inline-block';
    probe.style[/** @type {'color'} */ (prop)] = `var(${name})`;
    document.querySelector('.settings-page')?.append(probe);
    const value = getComputedStyle(probe)[/** @type {'color'} */ (prop)];
    probe.remove();
    return value;
  }, property, token);
}

/**
 * Where `selector` comes to rest after a jump. The page scrolls smoothly (reset.css), and
 * on a loaded machine the motion pauses: standing still is no sign that it is over. So this
 * waits for the place a jump leads to, right below the head, and reads what there is.
 * @param {Awaited<ReturnType<typeof openSettingsPage>>} frame @param {string} selector
 */
export async function restBelowHead(frame, selector) {
  await frame.page.waitForFunction((sel) => {
    const top = document.querySelector(sel)?.getBoundingClientRect().top ?? NaN;
    const head = document.querySelector('.page-toolbar')?.getBoundingClientRect().bottom ?? NaN;
    return top >= head && top < head + 60;
  }, { polling: 50, timeout: 5000 }, selector).catch(() => {});
  return frame.page.evaluate((sel) => ({
    top: document.querySelector(sel)?.getBoundingClientRect().top ?? NaN,
    head: document.querySelector('.page-toolbar')?.getBoundingClientRect().bottom ?? NaN,
  }), selector);
}
