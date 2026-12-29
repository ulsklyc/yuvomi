/**
 * Module: test infrastructure - component harness (Phase 3, P0, decision E3)
 *
 * Purpose: test one frontend module in a real browser without the app shell.
 *          ONE empty page of the running server (test layout from
 *          `npm run build:browser-tests`, every module under its source path),
 *          the module imported by that path, rendered into a container, the DOM
 *          read back. One browser and one page serve every case of a suite.
 *
 * WHY: lit-html does not run on test/mini-dom.js (no TreeWalker, no template
 * content), and lit.dev advises against DOM shims. The page suites of
 * test:document-guards load the whole app for every case; this harness keeps
 * the real browser and drops the app around the module, which is the test
 * strategy the plan measures for Phase 4 (runtime per case against a page
 * suite, docs/test-suites.md).
 *
 * REUSES test/document-guards-harness.js for server, seed and sign-in
 * (`startHarness()`); nothing of that is duplicated here. The empty page is
 * answered by request interception under the server's origin, with the
 * server's own Content-Security-Policy header copied onto it, so module imports
 * resolve against dist/ and the CSP a component meets is the one of the app.
 *
 * Usage:
 *   const harness = await startHarness();
 *   const components = await openComponentPage(harness);
 *   components.stub('GET', '/api/v1/quick-links', { data: [link] });
 *   await components.render('/components/quick-links-manager.js',
 *     (root, mod) => mod.openQuickLinksManager({ onChange: () => {} }));
 *   await components.close(); await harness.close();
 *
 * The render function runs in the page: it sees only its arguments (JSON),
 * never variables of the test file.
 *
 * ONLY WHAT dist/ EXPORTS IS THERE. The build drops exports nothing imports:
 * `__test` hooks such as `__test.listRowHtml` of the quick-links manager exist
 * in public/ but not in dist/ (measured on the test layout). A case reaches a
 * module through its real exports and shapes the data with `stub()` instead.
 */

import { DEVICES } from './document-guards-harness.js';

const PAGE_PATH = '/__component-harness';
const ROOT_ID = 'component-root';

/**
 * The viewport line of public/index.html: without it a mobile device lays out
 * at Chromium's default 980 px and a page draws its wide stage on a phone.
 */
const VIEWPORT_META = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=5">';

/**
 * The empty document. Stylesheets are optional because most cases read the
 * DOM; a case that measures layout names the sheets it needs.
 * @param {string} locale
 * @param {string[]} styles
 * @param {string[]} scripts classic scripts, `defer` as in public/index.html
 */
function pageHtml(locale, styles, scripts) {
  const links = styles.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
  const tags = scripts.map((src) => `<script src="${src}" defer></script>`).join('');
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">${VIEWPORT_META}${links}${tags}</head>`
    + `<body><main id="${ROOT_ID}"></main></body></html>`;
}

/**
 * Makes a page repeatable before any of its scripts runs (test:page-golden):
 * `Date` without arguments and `Date.now()` answer `now` and do not move;
 * `Math.random()` and `crypto.randomUUID()` follow a fixed sequence (the
 * values `Math.random()` gave stay readable as `__goldenRandoms`, and
 * `__goldenRestartRandom()` starts the sequence over); `Intl`
 * formats in `locale` whatever language the machine runs in. The zone is
 * already pinned to Europe/Berlin for every page.
 * @param {import('puppeteer').Page} page
 * @param {number} now epoch milliseconds
 * @param {string} locale
 */
async function pinPageClockAndChance(page, now, locale) {
  const cdp = await page.createCDPSession();
  await cdp.send('Emulation.setLocaleOverride', { locale });
  await page.evaluateOnNewDocument((frozen) => {
    const RealDate = Date;
    class FrozenDate extends RealDate {
      constructor(/** @type {any[]} */ ...args) {
        if (args.length === 0) super(frozen);
        else super(.../** @type {[any]} */ (args));
      }

      static now() {
        return frozen;
      }
    }
    globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FrozenDate));
    // mulberry32: small, fixed, good enough to keep "random" choices stable.
    // Every value drawn is kept in `__goldenRandoms`: the page golden serializer
    // (test/page-golden.js) finds an id built from one by its value, not by its
    // position in the stream, which a module drawing once more at load shifts.
    const SEED = 0x9e3779b9;
    let seed = SEED;
    /** @type {number[]} */
    const drawn = [];
    Object.defineProperty(globalThis, '__goldenRandoms', { value: drawn });
    // Called once the modules of a state are loaded, before its page draws: what a module
    // drew at load no longer decides what the page draws (lit-html takes one value).
    // An app state (page `shell`) loads its modules and draws in one go; nothing stands
    // between the two, so its sequence still starts with the document.
    Object.defineProperty(globalThis, '__goldenRestartRandom', { value: () => { seed = SEED; } });
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      const value = ((x ^ (x >>> 14)) >>> 0) / 4294967296;
      drawn.push(value);
      return value;
    };
    let uuid = 0;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      crypto.randomUUID = () => /** @type {`${string}-${string}-${string}-${string}-${string}`} */ (
        `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`);
    }
  }, now);
}

/**
/**
 * The browser page both openers share: device, zone, stubs, the errors it
 * reports, the cookies of the role, the pinned clock and the locale, all set
 * before the first script of the document runs.
 * @param {{ baseUrl: string, context: import('puppeteer').BrowserContext, cookies?: any[], touched?: boolean }} harness
 * @param {{ locale: string, device: keyof typeof DEVICES, signedIn: boolean, frozenNow: number | null, ownWindow?: boolean }} opts
 * @param {((req: import('puppeteer').HTTPRequest, path: string) => boolean) | null} servePage
 *   answers a request itself (the empty harness document) and says so
 */
async function openBarePage(harness, { locale, device, signedIn, frozenNow, ownWindow = false }, servePage) {
  harness.touched = true;
  const page = await harness.context.newPage(ownWindow ? { type: 'window' } : {});
  await page.setViewport(DEVICES[device]);
  await page.emulateTimezone('Europe/Berlin');
  await page.setRequestInterception(true);
  /** Answers instead of the server, keyed `METHOD pathname`; `script`: the body is a module; `type`: the body is text of this content type; `held`: waits in the list. @type {Map<string, { status: number, body: unknown, script?: boolean, type?: string, held?: import('puppeteer').HTTPRequest[] }>} */
  const stubs = new Map();
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (servePage?.(req, path)) return;
    const key = `${req.method()} ${path}`;
    const stubbed = stubs.get(key);
    if (stubbed?.held) {
      stubbed.held.push(req);
      return;
    }
    if (stubbed) {
      if (stubbed.type) req.respond({ status: stubbed.status, contentType: stubbed.type, body: String(stubbed.body) });
      else if (stubbed.script) req.respond({ status: stubbed.status, contentType: 'text/javascript', body: String(stubbed.body) });
      else req.respond({ status: stubbed.status, contentType: 'application/json', body: JSON.stringify(stubbed.body) });
      return;
    }
    req.continue();
  });
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${/** @type {Error} */ (err).message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });

  if (signedIn) await page.setCookie(...(harness.cookies ?? []));
  if (frozenNow !== null) await pinPageClockAndChance(page, frozenNow, locale);
  await page.evaluateOnNewDocument((l) => {
    try { localStorage.setItem('yuvomi-locale', l); } catch { /* opaque origin */ }
  }, locale);
  return { page, stubs, errors };
}

/**
 * The `hold()` of a page: holds the requests of `method pathname` back. `answer(body, status)`
 * answers the ones that wait and says how many of them the page still took; `asked()` says how
 * many wait. A second hold of the same address takes the requests from then on.
 * @param {Map<string, { status: number, body: unknown, script?: boolean, held?: import('puppeteer').HTTPRequest[] }>} stubs
 */
function holder(stubs) {
  return (/** @type {string} */ method, /** @type {string} */ pathname) => {
    /** @type {import('puppeteer').HTTPRequest[]} */
    const held = [];
    stubs.set(`${method} ${pathname}`, { status: 0, body: null, held });
    return {
      asked: () => held.length,
      /** @param {unknown} body @param {number} [status] */
      async answer(body, status = 200) {
        const taken = await Promise.all(held.splice(0).map(async (req) => {
          if (req.failure()) return false;
          return req.respond({ status, contentType: 'application/json', body: JSON.stringify(body) }).then(() => true, () => false);
        }));
        return taken.filter(Boolean).length;
      },
      /** Lets the waiting ones through to the server. */
      async pass() {
        stubs.delete(`${method} ${pathname}`);
        await Promise.all(held.splice(0).map((req) => req.continue().catch(() => {})));
      },
    };
  };
}

/**
 * Opens the one page the cases share.
 * @param {{ baseUrl: string, context: import('puppeteer').BrowserContext, cookies?: any[], touched?: boolean }} harness from startHarness()
 * @param {{ locale?: string, styles?: string[], scripts?: string[], device?: keyof typeof DEVICES, signedIn?: boolean, frozenNow?: number | null, ownWindow?: boolean }} [opts]
 *   `scripts`: classic scripts of the document, in this order (the icons: /lucide.min.js);
 *   `frozenNow`: pin clock, chance and Intl locale before any script runs (test:page-golden);
 *   `ownWindow`: a window of its own instead of a tab, for a suite with several pages: only
 *   the tab in front draws at full pace, and a transition behind it may never arrive
 */
export async function openComponentPage(harness, { locale = 'en', styles = [], scripts = [], device = 'desktop', signedIn = true, frozenNow = null, ownWindow = false } = {}) {
  const csp = (await fetch(`${harness.baseUrl}/`)).headers.get('content-security-policy');
  if (!csp) throw new Error('the server sent no Content-Security-Policy - the harness would test without it');
  const { page, stubs, errors } = await openBarePage(harness, { locale, device, signedIn, frozenNow, ownWindow }, (req, path) => {
    if (path !== PAGE_PATH) return false;
    req.respond({ status: 200, contentType: 'text/html', headers: { 'Content-Security-Policy': csp }, body: pageHtml(locale, styles, scripts) });
    return true;
  });
  await page.goto(`${harness.baseUrl}${PAGE_PATH}`, { waitUntil: 'domcontentloaded' });
  // i18n once per page: every module after it reads the same messages.
  await page.evaluate(async (path) => {
    const { initI18n } = await import(path);
    await initI18n();
  }, '/i18n.js');

  return {
    page,
    /** Holds a request back and answers it later, in the order a case wants. */
    hold: holder(stubs),

    /**
     * Answers `method pathname` with `body` (JSON, status 200 unless named) until `clear()`.
     * @param {string} method @param {string} pathname e.g. '/api/v1/quick-links' @param {unknown} body @param {number} [status]
     */
    stub(method, pathname, body, status = 200) {
      stubs.set(`${method} ${pathname}`, { status, body });
    },

    /**
     * Serves `source` as the script at `pathname` until `clear()`, as the server serves
     * the asset of an extension module. The browser keeps a module it has loaded: a case
     * takes an address of its own.
     * @param {string} pathname e.g. '/api/v1/modules/assets/x/settings.js' @param {string} source
     */
    stubScript(pathname, source) {
      stubs.set(`GET ${pathname}`, { status: 200, body: source, script: true });
    },

    /** Errors the page reported since the last `takeErrors()`. */
    takeErrors() {
      return errors.splice(0);
    },

    /**
     * Imports `modulePath`, empties the container and calls
     * `renderFn(root, module, ...args)` in the page. Returns what the function
     * returns (JSON). Runs as a CDP expression, not through `eval` in the page:
     * the CSP of the app forbids eval, and the harness keeps that CSP.
     * @param {string} modulePath  source path, e.g. '/components/quick-links-manager.js'
     * @param {(root: HTMLElement, mod: any, ...args: any[]) => any} renderFn
     * @param {...any} args JSON-serialisable
     */
    async render(modulePath, renderFn, ...args) {
      const expression = `(async () => {
        const root = document.getElementById(${JSON.stringify(ROOT_ID)});
        root.replaceChildren();
        const mod = await import(${JSON.stringify(modulePath)});
        return (${renderFn.toString()})(root, mod, ...${JSON.stringify(args)});
      })()`;
      return page.evaluate(expression);
    },

    /**
     * Reads the container (or an element in it) back as plain data.
     * @param {string} selector relative to the container
     */
    async query(selector) {
      return page.evaluate((id, sel) => [...(document.getElementById(id)?.querySelectorAll(sel) ?? [])].map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: el.textContent?.trim() ?? '',
        attrs: Object.fromEntries([...el.attributes].map((a) => [a.name, a.value])),
      })), ROOT_ID, selector);
    },

    /** Empties the container, drops the stubs and closes any dialog a case left open. */
    async clear() {
      stubs.clear();
      await page.evaluate(async (id, modalPath) => {
        document.getElementById(id)?.replaceChildren();
        if (document.querySelector('dialog.modal-overlay')) {
          const { closeModal } = await import(modalPath);
          await closeModal({ force: true });
        }
        // Without the app's stylesheets no exit animation ends, and a closed
        // dialog would stay in the document for the next case to find.
        document.querySelectorAll('dialog.modal-overlay').forEach((el) => el.remove());
      }, ROOT_ID, '/components/modal/index.js');
    },

    async close() {
      await page.close();
    },
  };
}

/**
 * Opens the app itself - public/index.html with the router - instead of the
 * empty harness document (test:page-golden, the `shell` page: the states the
 * router draws around a page). Same page setup as openComponentPage(); the
 * document is not loaded yet, so a caller attaches its listeners and stubs
 * first and then calls `goto(path)`. The service worker stays off (as in
 * test/document-guards-harness.js): a worker caching between states would make
 * the second state depend on the first.
 * @param {{ baseUrl: string, context: import('puppeteer').BrowserContext, cookies?: any[], touched?: boolean }} harness
 * @param {{ locale?: string, device?: keyof typeof DEVICES, signedIn?: boolean, frozenNow?: number | null }} [opts]
 */
export async function openAppPage(harness, { locale = 'en', device = 'desktop', signedIn = true, frozenNow = null } = {}) {
  const { page, stubs, errors } = await openBarePage(harness, { locale, device, signedIn, frozenNow }, null);
  await page.evaluateOnNewDocument(() => {
    // The platform of the machine is part of the master: the router names the search
    // shortcut after it (Meta+K and the command sign on a Mac, Control+K elsewhere), and
    // public/router.ts isApplePlatform() reads exactly these two fields,
    // `navigator.userAgentData?.platform || navigator.platform`. Masters made on a Mac were
    // red in CI (#3448). Every app state draws on one fixed platform, the CI runner's.
    Object.defineProperty(Navigator.prototype, 'platform', { configurable: true, get: () => 'Linux x86_64' });
    const uaData = /** @type {any} */ (globalThis).NavigatorUAData;
    if (uaData) Object.defineProperty(uaData.prototype, 'platform', { configurable: true, get: () => 'Linux' });
    if (typeof ServiceWorkerContainer === 'undefined') return;
    const off = () => Promise.reject(new Error('page-golden: no service worker'));
    ServiceWorkerContainer.prototype.register = off;
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { configurable: true, get: off });
  });
  return {
    page,
    /**
     * Answers `method pathname` with `body` (JSON, status 200 unless named).
     * @param {string} method @param {string} pathname @param {unknown} body @param {number} [status]
     */
    stub(method, pathname, body, status = 200) {
      stubs.set(`${method} ${pathname}`, { status, body });
    },
    /** Serves `source` as the script at `pathname`, as stubScript() of openComponentPage(). @param {string} pathname @param {string} source */
    stubScript(pathname, source) {
      stubs.set(`GET ${pathname}`, { status: 200, body: source, script: true });
    },
    /**
     * Serves `source` as the stylesheet at `pathname`, as the server serves the sheet of an
     * extension module.
     * @param {string} pathname @param {string} source
     */
    stubStyle(pathname, source) {
      stubs.set(`GET ${pathname}`, { status: 200, body: source, type: 'text/css' });
    },
    hold: holder(stubs),
    /** Errors the page reported since the last `takeErrors()`. */
    takeErrors() {
      return errors.splice(0);
    },
    /** Loads the app at `path` (a hard load, as a link or a reload). @param {string} path */
    async goto(path) {
      await page.goto(`${harness.baseUrl}${path}`, { waitUntil: 'domcontentloaded' });
    },
  };
}
