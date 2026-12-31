/**
 * Test: page golden master - the markup each page draws, per seed state
 *       (ticket 13; the tool is test/page-golden.js)
 * Purpose: a CHARACTERISATION, not a target. Phase 4 cuts every page into a
 *          folder, moves it to TypeScript and draws it with lit-html; every
 *          cut must leave the master of each of the page's states unchanged.
 *          A page is cut only once its states stand here, green.
 *
 *          Each master starts with the trail of API reads the state made
 *          (`# GET /api/v1/... 200`, sorted): a cut keeps the reads as well as
 *          the markup. The masters live under test/fixtures/page-golden/<page>/<state>.html
 *          and are compared line by line. Rewrite them after a deliberate
 *          change:
 *            UPDATE_GOLDEN=1 npm run test:page-golden
 *          Without the switch the suite never writes; a state without a file
 *          fails.
 *
 * STATES. A state is a role of the visibility matrix seed (test/golden-server.js)
 * on a device, optionally with a stubbed answer (`stubs`) for a refusal or a
 * failure the seed cannot produce. Each page names the states that change
 * what it draws: every role that sees a different page, the narrow device
 * where the page draws differently, the error the page shows when its
 * main read fails, and each dialog of its own (plan E3, at most 15 states a
 * page). Beside them every page draws `admin-tablet` (DEVICES.tablet, 820 px):
 * between the phone (375) and the desktop (1280) lie the width steps of most
 * page sheets (640, 768, 1024 and the container steps), and no state drew
 * them (#3274); a page whose steps need a second width names one more
 * (notes: `admin-short`, 640 px). The width states draw no dialog and stand
 * outside the cap. A dialog state names its click trail in `actions`: one selector a
 * step, clicked in the page once the previous step settled; the master is
 * taken after the last step settled. A selector that matches nothing fails
 * the state instead of drawing the page without its dialog. A step
 * `{ select, value }` chooses that option of a select, as a user does (`input` and
 * `change` follow); a value the select does not offer fails the state. A step
 * `{ fill, value }` puts the text into a field (`input` follows). A state that names
 * an element in `shows` fails when that element is missing after the last step.
 *
 * ICONS. The harness document does not load Lucide: a page draws its placeholders
 * (`<i data-lucide>`), and no master moves with the icon file. A state whose part asks
 * for the icons themselves (the icon picker opens only when they are there) says
 * `lucide: true` and gets the two scripts of public/index.html. An app state loads
 * them itself.
 *
 * A page whose `render()` rejects when its main read fails (the router then
 * draws its error card, public/shell/router/error-card.ts) names the rejection in `rejects`:
 * the master records it in the trail (`# render rejected: ...`) with the
 * markup the page left behind, so a cut keeps both. A rejection the state
 * does not name fails it, and so does a named one that does not come.
 *
 * A page that the app only draws inside another one (split expenses inside the
 * budget) names the options its host passes to `render()` in `params`
 * (`{ embedded: true }`); a state may override them, to keep the standalone
 * branch drawn as well.
 *
 * A page that draws a view of its own from the address it opens at (the rewards
 * history at /rewards/history) names that address in `path`: the address bar
 * shows it before `render()` runs, as after a reload or a link. Without `path`
 * the page opens at the harness address, as every state did before.
 *
 * A page BEFORE THE SIGN-IN (login, setup, join, the password pages; R4) draws as
 * `role: 'anonymous'` (ANONYMOUS): no cookie, and the router context asks neither
 * `/auth/me` nor `/preferences`, as the router does not on those routes. Its width
 * state is `anonymous-tablet`, and `navModule: null` leaves html[data-module-readonly]
 * off, as on a route without a module.
 *
 * THE SHELL (R4: router.js is cut and moved to TypeScript). A page with `app: true`
 * loads the app itself - public/index.html with the router - at each state's `path`
 * instead of rendering a module into the harness document: sidebar, tab bar, more
 * sheet, search, the auth guard, the error card. The trail starts with the router's
 * own reads. A state with `offline: true` drops the connection once it stood, before
 * its `actions` (the offline banner).
 *
 * COMPUTED STYLE (phase 4, K4). Each state is drawn a second time with the
 * app's stylesheets and the page's own; the values of a fixed property list
 * (STYLE_PROPS in test/page-golden.js) go to
 * test/fixtures/page-computed-style/<page>/<state>.styles. Moving a rule to another
 * cascade layer and cutting a stylesheet leave them unchanged.
 *
 * A NEW PAGE needs one file and its masters, nothing else: test/page-golden/<page>.js
 * with `order` (the next free number), `spec` (its states) and, if it reads rows of its
 * own, `seed`; then UPDATE_GOLDEN=1 writes test/fixtures/page-golden/<page>/ and
 * test/fixtures/page-computed-style/<page>/. This file and the shared seed are
 * not touched any more, so two pages can get their masters in parallel PRs
 * (test/page-golden-pages.js says how the files are collected).
 *
 * Run: npm run test:page-golden (builds the test layout first). Runs in CI as
 * its own job "Page golden master", in parts (PAGE_GOLDEN_SHARD=<index>/<count>,
 * test/page-golden-pages.js PARTS: each part draws its pages, the first one the
 * checks beside them as well), and whole in test:document-guards.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { startGoldenServer, FROZEN_NOW } from './golden-server.js';
import { openComponentPage, openAppPage } from './component-harness.js';
import { serializeDocument, serializeComputedStyle, appStylesheets, STYLE_PROPS, INHERITED_PROPS, prepareRouterContext, mountToastSurfaces, TOAST_SURFACES, markModuleReadonly, ROUTER_COMPONENTS, pinFont, PIN_FONT, SETTLE_QUIET_MS, SETTLE_STABLE_MS, waitSettled, runningAnimations } from './page-golden.js';
import { DEVICES } from './document-guards-harness.js';
import { PAGES, PAGE_DIR, parseShard, pagesOfShard } from './page-golden-pages.js';
import { readFileSync } from './read-source.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const FIXTURE_DIR = new URL('./fixtures/page-golden/', import.meta.url);
const STYLE_DIR = new URL('./fixtures/page-computed-style/', import.meta.url);
const APP_STYLES = appStylesheets(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'));
const UPDATE = process.env.UPDATE_GOLDEN === '1';
/** The part CI gave this job (test/page-golden-pages.js, PARTS); null draws every page. */
const SHARD = parseShard(process.env.PAGE_GOLDEN_SHARD);
/**
 * The pages this run draws.
 * PAGE_GOLDEN_PAGES=<page>,<page>: draws only these pages (a local run while a page's
 * states are written, and the mutant runs of scripts/mutate.mjs, which run the suite once
 * a mutant). A name without a page file throws instead of drawing nothing. CI never sets it.
 */
const ONLY = process.env.PAGE_GOLDEN_PAGES ? process.env.PAGE_GOLDEN_PAGES.split(',').map((n) => n.trim()).filter(Boolean) : null;
for (const name of ONLY ?? []) if (!(name in PAGES)) throw new Error(`PAGE_GOLDEN_PAGES: no page file test/page-golden/${name}.js`);
const DRAWN = ONLY === null
  ? pagesOfShard(PAGES, SHARD)
  : Object.fromEntries(Object.entries(pagesOfShard(PAGES, SHARD)).filter(([name]) => ONLY.includes(name)));
/** The checks beside the pages (normaliser, fonts, router context, widths) run in the first part, not with PAGE_GOLDEN_PAGES. */
const SHARED = ONLY === null && (SHARD === null || SHARD.index === 1);
const LOCALE = 'de';
/** The icon scripts of public/index.html, in its order, for a state with `lucide: true`. */
const LUCIDE_SCRIPTS = ['/lucide.min.js', '/lucide-scope.js'];

/**
 * @typedef {import('./page-golden-pages.js').State} State
 * @typedef {import('./page-golden-pages.js').PageSpec} PageSpec
 */

const golden = await startGoldenServer({ name: 'page-golden', env: { YUVOMI_BUILD_LAYOUT: 'modules' } });

/** @type {import('puppeteer').Browser} */
let browser;
/** Numbers the drawn states; each draws from its own address (drawState). */
let drawCount = 1;

before(async () => {
  // The pointer is part of the machine: a desktop with a mouse matches (hover: hover) and
  // (pointer: fine), headless Linux without one does not, and the touch-target rules then give
  // 48 px where the Mac gave 40 (first CI run of #3066). A fine pointer for every page; the
  // phone states turn it coarse through hasTouch (DEVICES.mobile).
  browser = await launchBrowser(puppeteer, {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage',
      '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2'],
  });
});

after(async () => {
  await browser?.close();
});

/**
 * The role of a state without a session: the pages before the sign-in (login,
 * setup, join, the password pages, the display pairing). No cookie, and the
 * router context asks neither `/auth/me` nor `/preferences`, as the router
 * does not on those routes (public/router.ts, start: "die Anmeldeseite hat nie
 * `/auth/me` gefragt").
 */
export const ANONYMOUS = 'anonymous';

/**
 * The cookies of a role, for `page.setCookie`.
 * @param {string} role
 */
function cookiesOf(role) {
  if (role === ANONYMOUS) return [];
  const header = golden.authHeaders(role).Cookie ?? '';
  return header.split(/;\s*/).filter(Boolean).map((pair) => {
    const at = pair.indexOf('=');
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: golden.baseUrl };
  });
}

/**
 * Takes one step of a state's `actions`. Runs in the page, so it uses nothing from
 * this module. A click goes through the DOM, not the mouse: an entry of a closed
 * popover menu is a step too, and the pointer position is no part of the state.
 * @param {import('./page-golden-pages.js').Step} step
 * @returns {string | null} what the step missed, or null
 */
function takeStep(step) {
  const selector = typeof step === 'string' ? step : 'fill' in step ? step.fill : step.select;
  const el = /** @type {HTMLElement | null} */ (document.querySelector(selector));
  if (!el) return 'no element';
  if (typeof step === 'string') {
    el.click();
  } else if ('fill' in step) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return 'no field';
    el.value = step.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    if (!(el instanceof HTMLSelectElement)) return 'no select';
    if (![...el.options].some((o) => o.value === step.value && !o.disabled)) return 'no such option';
    el.value = step.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  /** @type {any} */ (window).__goldenLastChange = performance.now();
  return null;
}

/** Where drawState() serves `extraModule`. */
const EXTRA_MODULE = '/golden-extra-module.js';

/**
 * Draws one state in a fresh page and returns its master text.
 * @param {PageSpec} spec
 * @param {State} state
 * Both masters draw with the app's stylesheets and the page's own (the order
 * of public/index.html, then the router's page sheet): a page reads its own
 * layout (the list-detail split asks the detail pane for `display`,
 * utils/master-detail.ts isSplit), and without its CSS a phone state drew the
 * desktop split instead of the sheet the app opens (#3245).
 * @param {{ systemFonts?: Record<string, string>, styled?: boolean, extraModule?: string }} [opts] `systemFonts`: the
 *   browser's generic font families (CDP Page.setFontFamilies), to stand in
 *   for a machine with other default fonts; `styled`: return the
 *   computed-style master instead of the markup master; `extraModule`: source of a
 *   module loaded after ROUTER_COMPONENTS, before the page
 */
export async function drawState(spec, state, { systemFonts, styled = false, extraModule } = {}) {
  const context = await browser.createBrowserContext();
  try {
    const signedIn = state.role !== ANONYMOUS;
    const harness = { baseUrl: golden.baseUrl, context, cookies: cookiesOf(state.role) };
    const opts = { locale: LOCALE, device: state.device ?? 'desktop', frozenNow: FROZEN_NOW, signedIn };
    // An app state (`spec.app`, the `shell` page) loads public/index.html with the router;
    // every other state the empty harness document with the page's module.
    const app = spec.app ? await openAppPage(harness, opts) : null;
    const components = app ?? await openComponentPage(harness, {
      ...opts, styles: [...APP_STYLES, spec.style], scripts: state.lucide ? LUCIDE_SCRIPTS : [],
    });
    const { page } = components;
    // Each state is one client: its reads count against its own address, as
    // golden-server.js http() does for its callers. Two pages with all their
    // states and the computed-style pass make more than the 300 reads a minute
    // the API limiter allows one address (server/index.js apiLimiter).
    await page.setExtraHTTPHeaders({ 'X-Forwarded-For': `10.13.${(drawCount >> 8) & 255}.${drawCount & 255}` });
    drawCount += 1;
    // A running transition or animation would be caught at a machine-dependent frame.
    // The colour scheme is the machine's too: a Mac in dark mode drew the dark tokens.
    await page.emulateMediaFeatures([
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-color-scheme', value: 'light' },
    ]);
    if (systemFonts) await (await page.createCDPSession()).send('Page.setFontFamilies', { fontFamilies: systemFonts });
    for (const [method, path, body, status] of state.stubs ?? []) components.stub(method, path, body, status);
    if (extraModule !== undefined) {
      assert.ok('stubScript' in components, 'an app state loads its own modules only');
      components.stubScript(EXTRA_MODULE, extraModule);
    }
    // The page lays out at the width of the device it names: a phone state
    // that lays out at Chromium's default 980 px draws the wide stage. An app
    // state has no document yet (about:blank has no viewport line): it is
    // checked after the load.
    const device = DEVICES[state.device ?? 'desktop'];
    const checkDevice = async () => {
      assert.equal(await page.evaluate('window.innerWidth'), device.width, 'the page lays out at the device width');
      assert.equal(await page.evaluate(`matchMedia('(hover: hover) and (pointer: fine)').matches`), !device.hasTouch,
        'a desktop state draws with a mouse, a phone state with touch');
    };
    if (!app) await checkDevice();

    // A set, not a counter: a stylesheet requested before these listeners
    // finishes after them, and a counter would drop to -1 and never settle.
    /** @type {Set<import('puppeteer').HTTPRequest>} */
    const open = new Set();
    page.on('request', (req) => { open.add(req); });
    // A response whose body nobody reads never finishes: the shell's early reads
    // (public/boot-fetch.js) that the router does not take, on the sign-in page or the
    // unreachable session, stood "in flight" for good (first run of the shell states).
    // An answer the page left lying for the quiet window is no longer pending.
    /** @type {Map<import('puppeteer').HTTPRequest, number>} */
    const answered = new Map();
    page.on('response', (res) => { answered.set(res.request(), performance.now()); });
    page.on('requestfinished', (req) => { open.delete(req); });
    page.on('requestfailed', (req) => { open.delete(req); });
    /** @type {Set<string>} */
    const reads = new Set();
    page.on('response', (res) => {
      const url = new URL(res.url());
      if (url.pathname.startsWith('/api/')) reads.add(`${res.request().method()} ${url.pathname}${url.search} ${res.status()}`);
    });

    // What every state sets before its page draws: the machine-dependent parts
    // switched off, the first-run guides marked seen, and view transitions counted.
    // An app state sets it before the first script of the document, as the router
    // draws on load; a page state right before its render().
    const machine = `
      // Web Share is part of the machine: Chrome on macOS has navigator.share and
      // canShare, headless Chrome on Linux has neither, and the documents viewer then
      // reads the file for sharing and draws its share button only on the Mac (first
      // CI run of #3183). Every state draws without it, as on Linux.
      delete Navigator.prototype.share;
      delete Navigator.prototype.canShare;
      // The first-run guides (onboarding, the customise hint) are dialogs of
      // their own that a timer opens after the render; a state records them on
      // purpose or not at all. Same markers as document-guards-harness.js.
      try {
        localStorage.setItem('yuvomi-onboarded', '1');
        localStorage.setItem('yuvomi-dash-customize-hint', '1');
      } catch { /* opaque origin */ }
      window.__goldenLastChange = performance.now();
      // A view transition changes no DOM while it runs and takes its names off
      // when it ends (utils/content-swap.ts swapRegion): on a slower machine
      // the quiet window passed in the middle of it and the master caught the
      // name. Settled waits for every transition the page started.
      window.__goldenTransitions = 0;
      const startViewTransition = document.startViewTransition?.bind(document);
      if (startViewTransition) {
        document.startViewTransition = (arg) => {
          const transition = startViewTransition(arg);
          window.__goldenTransitions += 1;
          transition.finished.catch(() => {}).then(() => {
            window.__goldenTransitions -= 1;
            window.__goldenLastChange = performance.now();
          });
          return transition;
        };
      }
    `;
    const watch = `
      await (${pinFont.toString()})(${JSON.stringify(PIN_FONT.regular)}, ${JSON.stringify(PIN_FONT.bold)});
      window.__goldenLastChange = performance.now();
      new MutationObserver(() => { window.__goldenLastChange = performance.now(); })
        .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    `;
    if (app) {
      // The shell's install prompt (components/yuvomi-install-prompt.ts) is a dialog
      // of its own, like the guides; document-guards-harness.js sets the same mark.
      await page.evaluateOnNewDocument(`(() => {
        ${machine}
        try { localStorage.setItem('yuvomi-install-dismissed', String(Date.now())); } catch { /* opaque origin */ }
      })()`);
      await app.goto(state.path ?? '/');
      await checkDevice();
      await page.evaluate(`(async () => { window.__goldenRejected = null; ${watch} })()`);
    } else {
      await page.evaluate(`(async () => {
      ${machine}
      ${watch}
      const ctx = await (${prepareRouterContext.toString()})('/api.js', '/i18n.js', '/shared/timezone.js', ['/shell/navigation.js', '/shell/modules.js'], ${JSON.stringify([...ROUTER_COMPONENTS, ...(extraModule === undefined ? [] : [EXTRA_MODULE])])}, ${JSON.stringify(signedIn)});
      (${mountToastSurfaces.toString()})(${JSON.stringify(TOAST_SURFACES)});
      const path = ${JSON.stringify(state.path ?? null)};
      if (path !== null) history.replaceState(history.state, '', path);
      const mod = await import(${JSON.stringify(spec.module)});
      const root = document.getElementById('component-root');
      const controller = new AbortController();
      window.__goldenController = controller;
      window.__goldenRestartRandom();
      window.__goldenRejected = null;
      try {
        await mod.render(root, { ...${JSON.stringify({ ...spec.params, ...state.params })}, user: ctx.user, signal: controller.signal });
      } catch (err) {
        window.__goldenRejected = String(err);
      }
      // As the router: after a render that resolved, not after one that rejected
      // (the router then draws its error card instead). A page without a module
      // of its own (the routes before the sign-in, \`navModule: null\`) gets no mark.
      const navModule = ${JSON.stringify(spec.navModule ?? null)};
      if (window.__goldenRejected === null && navModule !== null) await (${markModuleReadonly.toString()})('/permissions.js', navModule);
    })()`);
    }
    const rejected = /** @type {string | null} */ (await page.evaluate('window.__goldenRejected'));
    if (state.rejects) {
      assert.ok(rejected !== null, `render() rejects (${state.rejects})`);
      assert.match(rejected, state.rejects, 'render() rejects as the state names it');
    } else if (rejected !== null) {
      assert.fail(`render() rejected: ${rejected}`);
    }

    const inFlight = () => {
      const now = performance.now();
      return [...open]
        .filter((req) => !(answered.has(req) && now - /** @type {number} */ (answered.get(req)) >= SETTLE_QUIET_MS))
        .map((req) => `${req.method()} ${new URL(req.url()).pathname}`);
    };
    const settle = () => waitSettled(page, inFlight);
    await settle();
    // The connection drops after the page stood (`offline`): the shell's banner for it
    // (public/shell/router/offline.ts initOfflineBanner) answers the browser's `offline` event.
    if (state.offline) {
      await page.setOfflineMode(true);
      await page.evaluate('window.__goldenLastChange = performance.now()');
      await settle();
    }
    for (const step of state.actions ?? []) {
      const missed = /** @type {string | null} */ (await page.evaluate(`(${takeStep.toString()})(${JSON.stringify(step)})`));
      assert.equal(missed, null, `the step ${JSON.stringify(step)} finds its element`);
      await settle();
    }
    // A step can find its button and still lead nowhere (the wall stands only on its own address):
    // the master would then hold the page under a wrong name.
    if (state.shows) {
      assert.ok(await page.evaluate(`document.querySelector(${JSON.stringify(state.shows)}) !== null`), `the state shows ${state.shows}`);
    }
    const snapshot = styled
      ? `(${serializeComputedStyle.toString()})(${JSON.stringify(STYLE_PROPS)}, ${JSON.stringify(INHERITED_PROPS)})`
      : `(${serializeDocument.toString()})()`;
    const markup = /** @type {string} */ (await page.evaluate(snapshot));
    // Settled means final: a timer the page left running (a deferred dialog,
    // a hint that clears itself) would otherwise land before or after the
    // snapshot depending on the machine.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_STABLE_MS));
    const later = /** @type {string} */ (await page.evaluate(snapshot));
    if (later !== markup) assert.fail(`the state changed ${SETTLE_STABLE_MS} ms after it settled:\n${lineDiff(later, markup)}`);
    // A refused read shows in the trail above; the browser's own line for it is no page error.
    const errors = components.takeErrors()
      .filter((line) => !/^console: Failed to load resource: the server responded with a status of \d+/.test(line))
      .filter((line) => !(state.console ?? []).some((re) => re.test(line.replace(/^console: /, ''))));
    assert.deepEqual(errors, [], 'the page reported errors while drawing');
    if (styled) return markup;
    const trail = [...[...reads].sort(), ...(rejected === null ? [] : [`render rejected: ${rejected}`])]
      .map((line) => `# ${line}`).join('\n');
    return `${trail}\n${markup}`;
  } finally {
    await context.close();
  }
}

/**
 * Compares two masters and names the first lines that differ, with their
 * line number, instead of one long string diff.
 * @param {string} actual
 * @param {string} expected
 * @param {string} name
 */
function assertSameMaster(actual, expected, name) {
  if (actual === expected) return;
  assert.fail(`${name} differs from the golden master (UPDATE_GOLDEN=1 rewrites it after a deliberate change):\n${lineDiff(actual, expected)}`);
}

/**
 * The first lines that differ, with their line number.
 * @param {string} actual
 * @param {string} expected
 */
function lineDiff(actual, expected) {
  const a = actual.split('\n');
  const e = expected.split('\n');
  /** @type {string[]} */
  const report = [];
  for (let i = 0; i < Math.max(a.length, e.length) && report.length < 30; i++) {
    if (a[i] !== e[i]) report.push(`line ${i + 1}\n  - ${e[i] ?? '(none)'}\n  + ${a[i] ?? '(none)'}`);
  }
  return report.join('\n');
}

test('every page file has both master directories, and every master directory a page file', { skip: UPDATE || !SHARED }, () => {
  const dirs = (/** @type {URL} */ root) => readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const files = readdirSync(PAGE_DIR).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -'.js'.length)).sort();
  assert.ok(files.length > 0, 'test/page-golden/ holds the pages');
  assert.deepEqual(Object.keys(PAGES).sort(), files, 'every file under test/page-golden/ is drawn');
  assert.deepEqual(dirs(FIXTURE_DIR), files, 'test/fixtures/page-golden/<page>/ <-> test/page-golden/<page>.js');
  assert.deepEqual(dirs(STYLE_DIR), files, 'test/fixtures/page-computed-style/<page>/ <-> test/page-golden/<page>.js');
});

for (const [pageName, spec] of Object.entries(DRAWN)) {
  const dir = new URL(`${pageName}/`, FIXTURE_DIR);

  test(`${pageName}: the fixture directory holds exactly one master per state`, { skip: UPDATE }, () => {
    assert.ok(existsSync(dir), `test/fixtures/page-golden/${pageName}/ exists (UPDATE_GOLDEN=1 writes it)`);
    const onDisk = readdirSync(dir).filter((f) => f.endsWith('.html')).sort();
    assert.deepEqual(onDisk, Object.keys(spec.states).map((s) => `${s}.html`).sort());
  });

  for (const [stateName, state] of Object.entries(spec.states)) {
    test(`${pageName} / ${stateName}`, async (t) => {
      const started = performance.now();
      const text = await drawState(spec, state);
      t.diagnostic(`${Math.round(performance.now() - started)} ms, ${text.split('\n').length - 1} lines`);
      const file = new URL(`${stateName}.html`, dir);
      if (UPDATE) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, text);
        return;
      }
      assert.ok(existsSync(file), `${pageName}/${stateName}.html exists (UPDATE_GOLDEN=1 writes it)`);
      assertSameMaster(text, readFileSync(file, 'utf8'), `${pageName}/${stateName}`);
    });
  }
}

for (const [pageName, spec] of Object.entries(DRAWN)) {
  const dir = new URL(`${pageName}/`, STYLE_DIR);

  test(`${pageName}: one computed-style master per state`, { skip: UPDATE }, () => {
    assert.ok(existsSync(dir), `test/fixtures/page-computed-style/${pageName}/ exists (UPDATE_GOLDEN=1 writes it)`);
    const onDisk = readdirSync(dir).filter((f) => f.endsWith('.styles')).sort();
    assert.deepEqual(onDisk, Object.keys(spec.states).map((s) => `${s}.styles`).sort());
  });

  for (const [stateName, state] of Object.entries(spec.states)) {
    test(`${pageName} / ${stateName}: computed style`, async (t) => {
      const started = performance.now();
      const text = await drawState(spec, state, { styled: true });
      t.diagnostic(`${Math.round(performance.now() - started)} ms, ${text.split('\n').length - 1} lines`);
      const file = new URL(`${stateName}.styles`, dir);
      if (UPDATE) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, text);
        return;
      }
      assert.ok(existsSync(file), `${pageName}/${stateName}.styles exists (UPDATE_GOLDEN=1 writes it)`);
      assertSameMaster(text, readFileSync(file, 'utf8'), `${pageName}/${stateName} (computed style)`);
    });
  }
}

/**
 * Draws the same small form twice - once as a string template, once with
 * lit-html - and returns both serialisations. The lit side binds the field
 * value and the box as properties, orders attributes and classes
 * differently, indents differently and leaves its part markers (comments).
 * @param {{ litText?: string }} [opts] a different text on the lit side
 */
async function drawBothWays({ litText = 'Milk' } = {}) {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    return /** @type {[string, string]} */ (await page.evaluate(`(async () => {
      const serialize = ${serializeDocument.toString()};
      const root = document.getElementById('component-root');
      root.insertAdjacentHTML('beforeend', '<form class="b a" id="f"><label for="n">Name</label>'
        + '<input id="n" type="text" value="Milk" class="field"><input id="c" type="checkbox" checked>'
        + '<select id="s"><option value="1">One</option><option value="2" selected>Two</option></select>'
        + '<textarea id="t">Note</textarea><p>Two words</p></form>');
      const asString = serialize();
      root.replaceChildren();
      const { html, render } = await import('/node_modules/lit-html/lit-html.js');
      const { live } = await import('/node_modules/lit-html/directives/live.js');
      const name = ${JSON.stringify(litText)};
      render(html\`
        <form id="f" class="a b">
          <label for="n">Name</label>
          <input class="field" type="text" id="n" .value=\${live(name)}>
          <input type="checkbox" id="c" ?checked=\${true}>
          <select id="s">
            <option value="1">One</option>
            <option value="2" ?selected=\${true}>Two</option>
          </select>
          <textarea id="t" .value=\${'Note'}></textarea>
          <p>\${'Two'}   \${'words'}</p>
        </form>\`, root);
      return [asString, serialize()];
    })()`));
  } finally {
    await context.close();
  }
}

test('normaliser: a string template and a lit-html template of the same form give the same master', { skip: !SHARED }, async () => {
  const [asString, withLit] = await drawBothWays();
  assert.equal(withLit, asString);
  assert.match(asString, /<input :value="Milk" class="field" id="n" type="text">/, 'the field shows its value as the user sees it');
  assert.match(asString, /<input :checked id="c" type="checkbox">/);
  assert.match(asString, /<option :selected value="2">/);
});

test('normaliser: a measured custom property is masked, a fixed length is not', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const [a, b, fixed] = /** @type {[string, string, string]} */ (await page.evaluate(`(() => {
      const serialize = ${serializeDocument.toString()};
      const root = document.getElementById('component-root');
      const draw = (style) => { root.replaceChildren(); const el = document.createElement('span'); el.setAttribute('style', style); root.append(el); return serialize(); };
      return [draw('--w: 101.953125px; --at: 0.4'), draw('--w: 103.5625px; --at: 0.4'), draw('width: 28px')];
    })()`));
    assert.equal(a, b, 'two machines measure the same flag differently; the master does not see it');
    assert.match(a, /style="--w: measured; --at: 0.4;"/);
    assert.match(fixed, /style="width: 28px;"/);
  } finally {
    await context.close();
  }
});

test('normaliser: the detail popover\'s placement is masked, a plain element\'s is not', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const [popover, title, plain] = /** @type {[string, string, string]} */ (await page.evaluate(`(() => {
      const serialize = ${serializeDocument.toString()};
      const root = document.getElementById('component-root');
      const draw = (className) => {
        root.replaceChildren();
        const el = document.createElement('div');
        el.className = className;
        el.setAttribute('style', 'top: 714.969px; left: 8px; transform-origin: 0px 100%');
        root.append(el);
        return serialize();
      };
      return [draw('detail-popover'), draw('detail-popover__title'), draw('meal-card')];
    })()`));
    assert.match(popover, /style="top: measured; left: measured; transform-origin: measured 100%;"/);
    assert.match(title, /style="top: 714\.969px; left: 8px; transform-origin: 0px 100%;"/, 'only the popover itself, not its parts');
    assert.match(plain, /style="top: 714\.969px; left: 8px; transform-origin: 0px 100%;"/);
  } finally {
    await context.close();
  }
});

test('settled: a finite animation is waited for, with what its end draws; an endless, a paused and a scroll-driven one are not (#3447)', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    // Four times the quiet window: the entry animation of a dialog on a loaded machine.
    await page.evaluate(`(() => {
      window.__goldenLastChange = performance.now();
      window.__goldenTransitions = 0;
      new MutationObserver(() => { window.__goldenLastChange = performance.now(); })
        .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      const root = document.getElementById('component-root');
      const box = (id) => { const el = document.createElement('div'); el.id = id; el.textContent = id; root.append(el); return el; };
      const fade = [{ opacity: 0 }, { opacity: 1 }];
      const entry = box('entry').animate(fade, { duration: ${4 * SETTLE_QUIET_MS}, fill: 'both' });
      entry.finished.then(() => setTimeout(() => box('drawn-at-the-end'), ${SETTLE_QUIET_MS / 2}));
      box('endless').animate(fade, { duration: 500, iterations: Infinity });
      box('paused').animate(fade, { duration: 60000 }).pause();
      box('scrolled').animate(fade, { duration: 'auto', timeline: new ScrollTimeline({ source: document.documentElement }) });
    })()`);
    assert.deepEqual(await page.evaluate(`(${runningAnimations.toString()})()`), ['animation on div#entry'], 'only the one that ends');
    await waitSettled(page, () => []);
    assert.equal(await page.evaluate(`getComputedStyle(document.getElementById('entry')).opacity`), '1', 'the entry animation ended');
    assert.ok(await page.evaluate(`document.getElementById('drawn-at-the-end') !== null`), 'the quiet window starts when it ended');
  } finally {
    await context.close();
  }
});

test('a step chooses an option of a select or fills a field as a user does, and names what it misses', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    await page.evaluate(`(() => {
      window.__seen = [];
      const root = document.getElementById('component-root');
      root.insertAdjacentHTML('beforeend', '<select id="s"><option value="1">One</option><option value="2">Two</option><option value="3" disabled>Three</option></select><button id="b">B</button><input id="i" value="old">');
      for (const type of ['input', 'change', 'click']) root.addEventListener(type, (e) => window.__seen.push(type + ' ' + e.target.id + ' ' + e.target.value));
    })()`);
    const take = (/** @type {import('./page-golden-pages.js').Step} */ step) => page.evaluate(`(${takeStep.toString()})(${JSON.stringify(step)})`);
    assert.equal(await take({ select: '#s', value: '2' }), null);
    assert.equal(await take('#b'), null);
    assert.deepEqual(await page.evaluate('window.__seen'), ['input s 2', 'change s 2', 'click b ']);
    assert.equal(await take({ fill: '#i', value: 'new' }), null);
    assert.deepEqual(await page.evaluate('window.__seen.slice(3)'), ['input i new']);
    assert.equal(await take({ fill: '#b', value: 'new' }), 'no field');
    assert.equal(await take({ select: '#s', value: '9' }), 'no such option');
    assert.equal(await take({ select: '#s', value: '3' }), 'no such option', 'a disabled option is no choice of a user');
    assert.equal(await take({ select: '#b', value: '2' }), 'no select');
    assert.equal(await take('#gone'), 'no element');
    assert.equal(await page.evaluate(`document.getElementById('s').value`), '2', 'a missed step changes nothing');
  } finally {
    await context.close();
  }
});

test('normaliser: the address of the test server is a fixed name', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const text = /** @type {string} */ (await page.evaluate(`(() => {
      const serialize = ${serializeDocument.toString()};
      const root = document.getElementById('component-root');
      const a = document.createElement('a');
      a.href = 'webcal://' + location.host + '/feed/x.ics';
      a.textContent = location.origin + '/pair';
      root.replaceChildren(a);
      return serialize();
    })()`));
    assert.match(text, /<a href="webcal:\/\/golden\.host\/feed\/x\.ics">/);
    assert.match(text, /http:\/\/golden\.host\/pair/);
    assert.ok(!text.includes(new URL(golden.baseUrl).host), 'no port of this run');
  } finally {
    await context.close();
  }
});

test('normaliser: the frames of a stack from this origin are one mark, the message stays', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const text = /** @type {string} */ (await page.evaluate(`(() => {
      const serialize = ${serializeDocument.toString()};
      const root = document.getElementById('component-root');
      const own = document.createElement('pre');
      own.textContent = 'ApiError: Internal server error.\\n    at y (' + location.origin + '/api.js:1:2698)\\n    at async Module.S (' + location.origin + '/pages/notes/index.js:1:950)';
      const foreign = document.createElement('p');
      foreign.textContent = 'Meet at noon (https://example.org/x.js:1:2)';
      root.replaceChildren(own, foreign);
      return serialize();
    })()`));
    assert.match(text, /ApiError: Internal server error\. \[stack\]/);
    assert.ok(!/api\.js:1:2698|Module\.S/.test(text), 'no frame of the bundle stays');
    assert.match(text, /Meet at noon \(https:\/\/example\.org\/x\.js:1:2\)/, 'a text without a frame of this origin stays as it is');
  } finally {
    await context.close();
  }
});

test('normaliser: a different text on one side is a different master', { skip: !SHARED }, async () => {
  const [asString, withLit] = await drawBothWays({ litText: 'Bread' });
  assert.notEqual(withLit, asString);
});

test('font: a machine with other default fonts draws the same master', { skip: UPDATE || !SHARED }, async () => {
  // The phone stage measures how many rows fit above the fold
  // (measurePhoneProgram); the macOS and the Linux defaults differ by a row.
  const other = 'Verdana';
  const text = await drawState(PAGES.dashboard, PAGES.dashboard.states['admin-mobile'], {
    systemFonts: { standard: other, serif: other, sansSerif: other, fixed: other },
  });
  assertSameMaster(text, readFileSync(new URL('dashboard/admin-mobile.html', FIXTURE_DIR), 'utf8'), 'dashboard/admin-mobile with other system fonts');
});

test('font: a machine with other default fonts gives the same computed-style master', { skip: UPDATE || !SHARED }, async () => {
  // The list leaves out what layout decides (width, height, used track sizes); a
  // value that still follows the fonts would differ between macOS and Linux.
  const other = 'Verdana';
  for (const stateName of ['admin', 'admin-mobile']) {
    const text = await drawState(PAGES.dashboard, PAGES.dashboard.states[stateName], {
      styled: true, systemFonts: { standard: other, serif: other, sansSerif: other, fixed: other },
    });
    assertSameMaster(text, readFileSync(new URL(`dashboard/${stateName}.styles`, STYLE_DIR), 'utf8'), `dashboard/${stateName} computed style with other system fonts`);
  }
});

/**
 * The property lines under the first element of a computed-style master whose
 * label matches, up to the next element.
 * @param {string} styles
 * @param {RegExp} label matches the label line without its indent
 */
function styleBlock(styles, label) {
  const lines = styles.split('\n');
  const at = lines.findIndex((line) => label.test(line.trim()));
  assert.ok(at >= 0, `the master has an element ${label}`);
  const depth = lines[at].length - lines[at].trimStart().length;
  /** @type {string[]} */
  const block = [];
  for (const line of lines.slice(at + 1)) {
    const indent = line.length - line.trimStart().length;
    // A property line holds `name: value`; the label of a child element holds none.
    if (indent <= depth || !line.includes(': ')) break;
    block.push(line.trim());
  }
  return block;
}

test('router context: a read-only state draws under html[data-module-readonly], the page FAB hidden as in the app (#3284)', { skip: UPDATE || !SHARED }, async () => {
  // public/shell/router/render-page.ts applyModuleReadonly(): `navModuleAccess(module) === 'read'` sets the
  // attribute, and layout.css hides `.page-fab` under it. Without it the masters of every
  // read-only state recorded a FAB the app never shows.
  const read = await drawState(PAGES.notes, PAGES.notes.states['member-read'], { styled: true });
  assert.ok(styleBlock(read, /^button#fab-new-note\.page-fab$/).includes('display: none'), 'member-read: the FAB is hidden');
  const write = await drawState(PAGES.notes, PAGES.notes.states.admin, { styled: true });
  assert.ok(!styleBlock(write, /^button#fab-new-note\.page-fab$/).includes('display: none'), 'admin: the FAB shows');
});

test('router context: <yuvomi-datepicker> is defined, a date field draws its input and gives its value (#3286)', { skip: UPDATE || !SHARED }, async () => {
  // Only public/router.ts imports /components/datepicker/index.ts; a page relies on it. Undefined,
  // the element stays empty, `.value` is undefined and the meal-plan import never asks for
  // its preview.
  const text = await drawState(PAGES.shopping, PAGES.shopping.states['admin-meal-import']);
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trim().startsWith('<yuvomi-datepicker ') && line.includes(' id="shopping-import-from"'));
  assert.ok(at >= 0, 'the dialog has the from field');
  assert.match(lines[at + 1], /^\s+<(?!\/yuvomi-datepicker)/, 'the field draws children of its own');
  assert.match(text, /^# POST \/api\/v1\/shopping\/\d+\/import-meal-plan 200$/m, 'the dialog asks for its preview with the dates of the fields');
});

test('chance: a module that draws a random value at load leaves the master as it is', { skip: UPDATE || !SHARED }, async () => {
  // lit-html takes one value of Math.random() when it loads. Without a fresh start of the
  // sequence before the page draws, the default colour of a new member (admin-family.js)
  // followed the number of modules loaded, not the page.
  const spec = PAGES['settings-admin-family'];
  const state = spec.states['admin-new-member'];
  const plain = await drawState(spec, state);
  assert.match(plain, /aria-checked="true"[^>]* data-color="#/, 'the state draws the random choice');
  assertSameMaster(await drawState(spec, state, { extraModule: 'Math.random();' }), plain, 'settings-admin-family/admin-new-member with one more draw at load');
});

test('normaliser: a random id is named by its order, not by the stream it came from (#3289)', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const [first, shifted, broken, firstStyles, shiftedStyles] = /** @type {string[]} */ (await page.evaluate(`(() => {
      const serialize = ${serializeDocument.toString()};
      const styles = () => (${serializeComputedStyle.toString()})(['display'], []);
      const root = document.getElementById('component-root');
      const rid = () => 'more-' + Math.random().toString(36).slice(2, 9);
      // As components/detail-view/index.ts draws its menu: a trigger and the panel it names.
      const draw = (trigger, panel) => {
        const label = document.createElement('label');
        label.htmlFor = 'username';
        label.textContent = 'Name';
        const input = document.createElement('input');
        input.id = 'username';
        const button = document.createElement('button');
        button.setAttribute('popovertarget', trigger);
        button.setAttribute('aria-controls', trigger);
        button.textContent = 'More';
        const menu = document.createElement('div');
        menu.id = panel;
        menu.setAttribute('popover', '');
        root.replaceChildren(label, input, button, menu);
      };
      const id = rid();
      draw(id, id);
      const out = [serialize(), '', '', styles(), ''];
      Math.random(); // a module that draws once more at load (lit-html's marker)
      const next = rid();
      draw(next, next);
      out[1] = serialize();
      out[4] = styles();
      draw(rid(), rid());
      out[2] = serialize();
      return out;
    })()`));
    assert.equal(shifted, first, 'a shifted stream leaves the master unchanged');
    assert.equal(shiftedStyles, firstStyles, 'and the computed-style master');
    // First, before the numbering: seven letters like a random word, and only a word that
    // begins a drawn value is renamed. Without that check every id here would be.
    assert.match(first, /<label for="username">/, 'an id of the markup stays as it is');
    assert.match(first, /<button aria-controls="more-rid-1" popovertarget="more-rid-1">/);
    assert.match(first, /<div id="more-rid-1" popover>/);
    assert.match(firstStyles, /div#more-rid-1/);
    assert.notEqual(broken, first, 'a trigger that names another panel is a different master');
    assert.match(broken, /popovertarget="more-rid-1"/);
    assert.match(broken, /<div id="more-rid-2" popover>/);
  } finally {
    await context.close();
  }
});

test('normaliser: a computed-style label reads a form id from the attribute, not a field named id (#3323)', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const styles = /** @type {string} */ (await page.evaluate(`(() => {
      const root = document.getElementById('component-root');
      root.replaceChildren();
      const form = document.createElement('form');
      form.setAttribute('id', 'worker-form');
      form.className = 'worker-form';
      const field = document.createElement('input');
      field.name = 'id';
      form.append(field);
      const plain = document.createElement('form');
      plain.className = 'nameless-form';
      const plainField = document.createElement('input');
      plainField.name = 'id';
      plain.append(plainField);
      root.append(form, plain);
      return (${serializeComputedStyle.toString()})(['display'], []);
    })()`));
    assert.match(styles, /^ {2}form#worker-form\.worker-form$/m);
    assert.match(styles, /^ {2}form\.nameless-form$/m);
    assert.ok(!styles.includes('[object '), 'no clobbered DOM property appears in a label');
  } finally {
    await context.close();
  }
});

test('toast regions: empty body-level regions stay out of masters, non-empty ones and nested shell regions stay in (#3354)', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const out = /** @type {{ mounted: string[], emptyDoc: string, emptyStyles: string, toastDoc: string, toastStyles: string, textDoc: string, shellDoc: string }} */ (await page.evaluate(`(() => {
      const mount = ${mountToastSurfaces.toString()};
      const surfaces = ${JSON.stringify(TOAST_SURFACES)};
      const serialize = ${serializeDocument.toString()};
      const styles = () => (${serializeComputedStyle.toString()})(['display'], []);
      const root = document.getElementById('component-root');
      root.textContent = 'page';
      mount(surfaces);
      mount(surfaces);
      const mounted = [...document.querySelectorAll('body > .toast-container')]
        .map((el) => '<' + el.localName + [...el.attributes].map((a) => ' ' + a.name + '="' + a.value + '"').sort().join('') + '>');
      const emptyDoc = serialize();
      const emptyStyles = styles();

      const assertive = document.getElementById(surfaces.assertive);
      const toast = document.createElement('div');
      toast.className = 'toast toast--warning';
      toast.textContent = 'Taken';
      assertive.append(toast);
      const toastDoc = serialize();
      const toastStyles = styles();
      assertive.replaceChildren();

      const polite = document.getElementById(surfaces.polite);
      polite.textContent = 'Announced';
      const textDoc = serialize();
      polite.replaceChildren();

      const stack = document.createElement('div');
      stack.className = 'shell-bottom-stack';
      const nested = document.createElement('div');
      nested.className = 'toast-container';
      nested.id = 'nested-toast-probe';
      stack.append(nested);
      document.body.append(stack);
      const shellDoc = serialize();
      return { mounted, emptyDoc, emptyStyles, toastDoc, toastStyles, textDoc, shellDoc };
    })()`));
    // The shell master is drawn by the real app (public/shell/router/app-shell.ts), so a
    // region that changes there changes the master, and this fails until the harness follows.
    const real = readFileSync(new URL('shell/admin-mobile.html', FIXTURE_DIR), 'utf8')
      .split('\n').map((line) => line.trim()).filter((line) => line.includes('class="toast-container"'));
    assert.equal(real.length, 2, 'the shell master holds both regions');
    assert.deepEqual(out.mounted, real, 'the harness mounts the regions of the shell, each once');
    assert.ok(!out.emptyDoc.includes('toast-container'), 'empty body-level regions are omitted from markup');
    assert.ok(!out.emptyStyles.includes('toast-container'), 'empty body-level regions are omitted from computed styles');
    assert.ok(out.toastDoc.includes(`id="${TOAST_SURFACES.assertive}"`), 'non-empty assertive region is serialized');
    assert.ok(!out.toastDoc.includes(`id="${TOAST_SURFACES.polite}"`), 'empty sibling region stays omitted');
    assert.ok(out.toastStyles.includes(`div#${TOAST_SURFACES.assertive}.toast-container`), 'non-empty region is in computed styles');
    assert.ok(!out.toastStyles.includes(`div#${TOAST_SURFACES.polite}.toast-container`), 'empty sibling stays out of computed styles');
    assert.ok(out.textDoc.includes(`id="${TOAST_SURFACES.polite}"`), 'text-only announcement is serialized');
    assert.ok(out.shellDoc.includes('id="nested-toast-probe"'), 'nested shell toast region stays serialized when empty');
  } finally {
    await context.close();
  }
});

test('toast regions: a toast stays past its deadline, so a slow machine draws the same master (#3354)', { skip: !SHARED }, async () => {
  const context = await browser.createBrowserContext();
  try {
    const { page } = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: [] },
      { locale: LOCALE, signedIn: false, frozenNow: FROZEN_NOW },
    );
    const stays = await page.evaluate(`(async () => {
      (${mountToastSurfaces.toString()})(${JSON.stringify(TOAST_SURFACES)});
      const { showToast } = await import('/utils/toast-show.js');
      showToast('Taken', 'default', 50);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return document.querySelector('.toast-container > .toast:not(.toast--out)') !== null;
    })()`);
    assert.equal(stays, true);
  } finally {
    await context.close();
  }
});

test('widths: the notes masters see every column step of notes.css (#3274)', { skip: UPDATE || !SHARED }, () => {
  // The grid steps by its container (public/styles/notes.css, `@container notes-page`):
  // 2 columns from 520 px, 3 from 720, 4 from 1200. A state per step range, or a mutant on
  // a step nobody draws survives (#3243 killed only the one at 1200). The steps are named
  // here, not read from the sheet: a suite runs the page, it does not read public/ as text
  // (test/text-reader-inventory.json); a step that moves turns the masters red anyway.
  const steps = [{ width: 520, columns: 2 }, { width: 720, columns: 3 }, { width: 1200, columns: 4 }];
  const dir = new URL('notes/', STYLE_DIR);
  const seen = new Set();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.styles'))) {
    const styles = readFileSync(new URL(file, dir), 'utf8');
    if (!styles.includes('div#notes-grid.notes-grid\n')) continue;
    const tracks = styleBlock(styles, /^div#notes-grid\.notes-grid$/).find((line) => line.startsWith('grid-template-columns: '));
    const columns = tracks?.match(/repeat\((\d+),/)?.[1];
    if (columns) seen.add(Number(columns));
  }
  for (const { width, columns } of steps) assert.ok(seen.has(columns), `a notes state draws the step from ${width}px (${columns} columns)`);
});

test('setup: no request of the seed ran into a rate limit', () => {
  assert.deepEqual(golden.seen429, []);
});
