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
 * page). A dialog state names its click trail in `actions`: one selector a
 * step, clicked in the page once the previous step settled; the master is
 * taken after the last step settled. A selector that matches nothing fails
 * the state instead of drawing the page without its dialog.
 *
 * A page whose `render()` rejects when its main read fails (the router then
 * draws its error card, public/router.js) names the rejection in `rejects`:
 * the master records it in the trail (`# render rejected: ...`) with the
 * markup the page left behind, so a cut keeps both. A rejection the state
 * does not name fails it, and so does a named one that does not come.
 *
 * A page that the app only draws inside another one (split expenses inside the
 * budget) names the options its host passes to `render()` in `params`
 * (`{ embedded: true }`); a state may override them, to keep the standalone
 * branch drawn as well.
 *
 * COMPUTED STYLE (phase 4, K4). Each state is drawn a second time with the
 * app's stylesheets and the page's own; the values of a fixed property list
 * (STYLE_PROPS in test/page-golden.js) go to
 * test/fixtures/page-computed-style/<page>/<state>.styles. The move of every
 * stylesheet into `@layer legacy` (D1) and each cut leave them unchanged.
 *
 * Run: npm run test:page-golden (builds the test layout first). Runs in CI in
 * the browser job next to test:fasting-browser and in test:document-guards.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { startGoldenServer, FROZEN_NOW } from './golden-server.js';
import { openComponentPage } from './component-harness.js';
import { serializeDocument, serializeComputedStyle, appStylesheets, STYLE_PROPS, INHERITED_PROPS, prepareRouterContext, pinFont, PIN_FONT, SETTLE_QUIET_MS, SETTLE_LIMIT_MS, SETTLE_STABLE_MS } from './page-golden.js';
import { DEVICES } from './document-guards-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const FIXTURE_DIR = new URL('./fixtures/page-golden/', import.meta.url);
const STYLE_DIR = new URL('./fixtures/page-computed-style/', import.meta.url);
const APP_STYLES = appStylesheets(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'));
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const LOCALE = 'de';

/**
 * @typedef {{ role: string, device?: 'desktop' | 'mobile', stubs?: Array<[string, string, unknown, number]>, console?: RegExp[], actions?: string[], rejects?: RegExp, params?: Record<string, unknown> }} State
 * @typedef {{ module: string, style: string, params?: Record<string, unknown>, states: Record<string, State> }} PageSpec
 */

/**
 * The pages with a master, in the order of the Phase 4 plan. A page gets its
 * entry before it is cut (the plan's rule), never in the same PR as the cut.
 * @type {Record<string, PageSpec>}
 */
export const PAGES = {
  dashboard: {
    module: '/pages/dashboard/index.js',
    style: '/styles/dashboard.css',
    states: {
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      'member': { role: 'member' },
      'child': { role: 'child' },
      'caregiver': { role: 'caregiver' },
      'member-none': { role: 'member_none' },
      'display': { role: 'display' },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/dashboard', { error: 'Internal server error.', code: 500 }, 500]],
        console: [/^\[Dashboard\] Ladefehler: ApiError: Internal server error\. Status: 500$/],
      },
      // The page's own dialogs (plan E3).
      'admin-availability': { role: 'admin', actions: ['[data-avail-set][role="button"]'] },
      'admin-customize': { role: 'admin', actions: ['#dashboard-customize-btn'] },
      'admin-mobile-customize': { role: 'admin', device: 'mobile', actions: ['#dashboard-customize-btn'] },
      'admin-options-tasks': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="tasks"]'] },
      'admin-options-calendar': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="calendar"]'] },
      'admin-options-notes': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="notes"]'] },
      'admin-customize-publish': { role: 'admin', actions: ['#dashboard-customize-btn', '#dashboard-customize-publish'] },
    },
  },
  calendar: {
    module: '/pages/calendar/index.js',
    style: '/styles/calendar.css',
    states: {
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      'member': { role: 'member' },
      'child': { role: 'child' },
      'caregiver': { role: 'caregiver' },
      'member-none': {
        role: 'member_none',
        console: [/^\[Calendar\] loadRange Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
      },
      'display': { role: 'display' },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/calendar', { error: 'Internal server error.', code: 500 }, 500]],
        console: [/^\[Calendar\] loadRange Fehler: ApiError: Internal server error\.$/],
      },
      // The other views (month is the desktop default).
      'admin-week': { role: 'admin', actions: ['#cal-view-tab-week'] },
      'admin-day': { role: 'admin', actions: ['#cal-view-tab-day'] },
      'admin-agenda': { role: 'admin', actions: ['#cal-view-tab-agenda'] },
      // The page's own dialogs (plan E3).
      'admin-new-event': { role: 'admin', actions: ['#fab-new-event'] },
      'admin-event-detail': { role: 'admin', actions: ['.month-day__event[data-id="1"]'] },
      'admin-filters': { role: 'admin', actions: ['#cal-filters'] },
      'admin-calendars': { role: 'admin', actions: ['#cal-calendars'] },
    },
  },
  health: {
    module: '/pages/health/index.js',
    style: '/styles/health.css',
    states: {
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      'member': { role: 'member' },
      'child': { role: 'child' },
      'caregiver': { role: 'caregiver' },
      'member-none': {
        role: 'member_none',
        console: [/^\[Health\] overview mount error: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
      },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/health/vitals', { error: 'Internal server error.', code: 500 }, 500]],
        console: [/^\[Health\] overview mount error: ApiError: Internal server error\.$/],
      },
      // The areas without a dialog state of their own (the overview is the default).
      'admin-fasting': { role: 'admin', actions: ['[data-md-id="fasting"]'] },
      'admin-prevention': { role: 'admin', actions: ['[data-md-id="prevention"]'] },
      'admin-activity': { role: 'admin', actions: ['[data-md-id="activity"]'] },
      'admin-nutrition': { role: 'admin', actions: ['[data-md-id="nutrition"]'] },
      // The page's own dialogs (plan E3), each over its area: the area is drawn with it.
      'admin-vital-new': { role: 'admin', actions: ['[data-md-id="vitals"]', '#health-fab'] },
      'admin-med-plan': { role: 'admin', actions: ['[data-md-id="meds"]', '[data-med-edit="1"]'] },
      'admin-lab-new': { role: 'admin', actions: ['[data-md-id="labs"]', '#health-fab'] },
      'admin-cycle-log': { role: 'admin', actions: ['[data-md-id="cycle"]', '#health-fab'] },
    },
  },
  tasks: {
    module: '/pages/tasks.js',
    style: '/styles/tasks.css',
    states: {
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      'member': { role: 'member' },
      'child': { role: 'child' },
      'caregiver': { role: 'caregiver' },
      'member-none': {
        role: 'member_none',
        console: [/^\[Tasks\] Ladefehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
      },
      'display': { role: 'display' },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/tasks', { error: 'Internal server error.', code: 500 }, 500]],
        console: [/^\[Tasks\] Ladefehler: ApiError: Internal server error\.$/],
      },
      // The other views (the list, grouped by category, is the default).
      'admin-kanban': { role: 'admin', actions: ['[data-view="kanban"]'] },
      'admin-history': { role: 'admin', actions: ['[data-view="history"]'] },
      // The page's own dialogs (plan E3).
      'admin-filters': { role: 'admin', actions: ['#tasks-filter-btn'] },
      'admin-detail': { role: 'admin', actions: ['[data-action="open-task"][data-id="26"]'] },
      'admin-new-task': { role: 'admin', actions: ['#fab-new-task'] },
      'admin-new-task-more': { role: 'admin', actions: ['#fab-new-task', '#task-form .form-advanced__summary'] },
      // The yearly series of page-golden-seed.js, which starts later: "planned" on
      // (the filter sheet closed again), then recurrence, assignee and reminder drawn filled.
      'admin-edit-series': {
        role: 'admin',
        actions: ['#tasks-filter-btn', '[data-filter-future]', '#tasks-filter-btn',
          '[data-action="open-task"][data-id="41"]', '#detail-pane-edit'],
      },
    },
  },
  documents: {
    module: '/pages/documents/index.js',
    style: '/styles/documents.css',
    states: {
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      'member': { role: 'member' },
      'child': { role: 'child' },
      // Reads, never writes: no folder button, no selection.
      'caregiver': { role: 'caregiver' },
      // No display state: a display has no documents scope (server/display-scopes.js).
      'member-none': { role: 'member_none', rejects: /^ApiError: Du hast keinen Zugriff auf dieses Modul\.$/ },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/documents', { error: 'Internal server error.', code: 500 }, 500]],
        rejects: /^ApiError: Internal server error\.$/,
      },
      // The other views and places (the active list of all folders is the default).
      'admin-grid': { role: 'admin', actions: ['.documents-view-toggle [data-view="grid"]'] },
      'admin-archived': { role: 'admin', actions: ['[data-tab-id="archived"]'] },
      'admin-subfolder': { role: 'admin', actions: ['[data-folder-toggle="1"]', '#documents-folder-browser [data-folder-select="2"]'] },
      'admin-mobile-browser': { role: 'admin', device: 'mobile', actions: ['#documents-folder-toggle'] },
      // The page's own dialogs (plan E3); the documents of page-golden-seed.js are 21 and 22.
      'admin-new-document': { role: 'admin', actions: ['#fab-new-document'] },
      'admin-new-folder': { role: 'admin', actions: ['#documents-folder-add'] },
      'admin-viewer': { role: 'admin', actions: ['[data-action="view"][data-id="21"]'] },
      // Through the row menu: the viewer's own edit button closes the viewer first, and its
      // closing timer outlasts the settle window.
      'admin-edit': { role: 'admin', actions: ['[data-action="menu"][data-id="21"]', '[data-menu-action="edit"]'] },
    },
  },
  'split-expenses': {
    module: '/pages/split-expenses.js',
    // The app draws the page only inside the budget (budget.js, tab "split-expenses"), so its
    // sheet arrives through budget.css's @import, with the budget's own rules after it. They
    // style shared parts (the currency select of .budget-amount-field); without them that
    // select keeps the browser's native fill, which differs between macOS and Linux.
    style: '/styles/budget.css',
    params: { embedded: true },
    states: {
      // Debts in two currencies (golden.group of overview-golden-seed.js, first in the list).
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      // Owes instead of being owed.
      'member': { role: 'member' },
      // In no group, may create one.
      'caregiver': { role: 'caregiver' },
      // No budget right; the child draws the same.
      'member-none': { role: 'member_none', rejects: /^ApiError: Du hast keinen Zugriff auf dieses Modul\.$/ },
      // Reads the budget only: the trip of page-golden-seed.js without tools.
      'member-read': { role: 'member_read' },
      // Bound to one group (visibility-matrix-seed.js).
      'split-guest': { role: 'split_guest' },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/split-expenses/groups', { error: 'Internal server error.', code: 500 }, 500]],
        rejects: /^ApiError: Internal server error\.$/,
      },
      'admin-archived': { role: 'admin', actions: ['#split-status-filter [data-tab-id="archived"]'] },
      // The page's own dialogs (plan E3). A new expense opens from the page's own button only
      // standalone (embedded the budget's FAB opens it), so this state keeps that branch drawn.
      'admin-new-expense': { role: 'admin', params: { embedded: false }, actions: ['#split-add-expense'] },
      'admin-expense-view': { role: 'admin', actions: ['[data-expense-id]'] },
      'admin-settle': { role: 'admin', actions: ['#split-settle'] },
      'admin-edit-group': { role: 'admin', actions: ['#split-edit-group'] },
      // The trip of page-golden-seed.js (id 3): categories, payment, series and history,
      // drawn under its series dialog and under its category filter.
      'admin-edit-recurring': { role: 'admin', actions: ['[data-group-id="3"]', '#split-recurring-list [data-recurring-id]'] },
      'admin-category-filter': { role: 'admin', actions: ['[data-group-id="3"]', '#split-category-filter'] },
    },
  },
  meals: {
    module: '/pages/meals.js',
    style: '/styles/meals.css',
    states: {
      // No member, child or caregiver state: meals are the household's, and every
      // role that may write draws the admin's page byte for byte. No display state:
      // a display has no meals scope (server/display-scopes.js).
      'admin': { role: 'admin' },
      'admin-mobile': { role: 'admin', device: 'mobile' },
      // Reads only: no recipe rail, no FAB, no tools menu, a card opens for reading.
      'member-read': { role: 'member_read' },
      'member-none': {
        role: 'member_none',
        console: [/^\[Meals\] loadWeek Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
      },
      'admin-error': {
        role: 'admin',
        stubs: [['GET', '/api/v1/meals', { error: 'Internal server error.', code: 500 }, 500]],
        console: [/^\[Meals\] loadWeek Fehler: ApiError: Internal server error\.$/],
      },
      // The other weeks: the one before is empty, the third after runs from March into April.
      'admin-empty-week': { role: 'admin', actions: ['#week-prev'] },
      'admin-month-change': { role: 'admin', actions: ['#week-next', '#week-next', '#week-next'] },
      // The page's own dialogs (plan E3). The meals of page-golden-seed.js: 3 the stew from a
      // recipe, 8 the weekly series with its own ingredients.
      'admin-new-meal': { role: 'admin', actions: ['#fab-new-meal'] },
      'admin-detail': { role: 'admin', actions: ['.meal-card__open[data-meal-id="3"]'] },
      'admin-mobile-detail': { role: 'admin', device: 'mobile', actions: ['.meal-card__open[data-meal-id="3"]'] },
      'admin-edit-recipe-meal': { role: 'admin', actions: ['.meal-card__open[data-meal-id="3"]', '#meal-read-edit'] },
      'admin-edit-series': { role: 'admin', actions: ['.meal-card__open[data-meal-id="8"]', '#meal-read-edit'] },
      'admin-randomize': { role: 'admin', actions: ['.popover-menu__item[data-action="randomize-plan"]'] },
      // The choice of the shopping list (the seed has many), before anything is written.
      'admin-transfer': { role: 'admin', actions: ['[data-action="transfer-meal"][data-meal-id="8"]'] },
      'member-read-detail': { role: 'member_read', actions: ['.meal-card__open[data-meal-id="8"]'] },
    },
  },
};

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
 * The cookies of a role, for `page.setCookie`.
 * @param {string} role
 */
function cookiesOf(role) {
  const header = golden.authHeaders(role).Cookie ?? '';
  return header.split(/;\s*/).filter(Boolean).map((pair) => {
    const at = pair.indexOf('=');
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: golden.baseUrl };
  });
}

/**
 * Draws one state in a fresh page and returns its master text.
 * @param {PageSpec} spec
 * @param {State} state
 * @param {{ systemFonts?: Record<string, string>, styled?: boolean }} [opts] `systemFonts`: the
 *   browser's generic font families (CDP Page.setFontFamilies), to stand in
 *   for a machine with other default fonts; `styled`: draw with the app's
 *   stylesheets and the page's own (the order of public/index.html, then the
 *   router's page sheet) and return the computed-style master instead
 */
export async function drawState(spec, state, { systemFonts, styled = false } = {}) {
  const context = await browser.createBrowserContext();
  try {
    const components = await openComponentPage(
      { baseUrl: golden.baseUrl, context, cookies: cookiesOf(state.role) },
      { locale: LOCALE, device: state.device ?? 'desktop', frozenNow: FROZEN_NOW, styles: styled ? [...APP_STYLES, spec.style] : [] },
    );
    const { page } = components;
    // Each state is one client: its reads count against its own address, as
    // golden-server.js http() does for its callers. Two pages with all their
    // states and the computed-style pass make more than the 300 reads a minute
    // the API limiter allows one address (server/index.js apiLimiter).
    await page.setExtraHTTPHeaders({ 'X-Forwarded-For': `10.13.${(drawCount >> 8) & 255}.${drawCount & 255}` });
    drawCount += 1;
    // A running transition or animation would be caught at a machine-dependent frame.
    // The colour scheme is the machine's too: a Mac in dark mode drew the dark tokens.
    if (styled) {
      await page.emulateMediaFeatures([
        { name: 'prefers-reduced-motion', value: 'reduce' },
        { name: 'prefers-color-scheme', value: 'light' },
      ]);
    }
    if (systemFonts) await (await page.createCDPSession()).send('Page.setFontFamilies', { fontFamilies: systemFonts });
    for (const [method, path, body, status] of state.stubs ?? []) components.stub(method, path, body, status);
    // The page lays out at the width of the device it names: a phone state
    // that lays out at Chromium's default 980 px draws the wide stage.
    const device = DEVICES[state.device ?? 'desktop'];
    assert.equal(await page.evaluate('window.innerWidth'), device.width, 'the page lays out at the device width');
    assert.equal(await page.evaluate(`matchMedia('(hover: hover) and (pointer: fine)').matches`), !device.hasTouch,
      'a desktop state draws with a mouse, a phone state with touch');

    // A set, not a counter: a stylesheet requested before these listeners
    // finishes after them, and a counter would drop to -1 and never settle.
    /** @type {Set<import('puppeteer').HTTPRequest>} */
    const open = new Set();
    page.on('request', (req) => { open.add(req); });
    page.on('requestfinished', (req) => { open.delete(req); });
    page.on('requestfailed', (req) => { open.delete(req); });
    /** @type {Set<string>} */
    const reads = new Set();
    page.on('response', (res) => {
      const url = new URL(res.url());
      if (url.pathname.startsWith('/api/')) reads.add(`${res.request().method()} ${url.pathname}${url.search} ${res.status()}`);
    });

    await page.evaluate(`(async () => {
      // Web Share is part of the machine: Chrome on macOS has navigator.share and
      // canShare, headless Chrome on Linux has neither, and the documents viewer then
      // reads the file for sharing and draws its share button only on the Mac (first
      // CI run of #3183). Every state draws without it, as on Linux.
      delete Navigator.prototype.share;
      delete Navigator.prototype.canShare;
      // The first-run guides (onboarding, the customise hint) are dialogs of
      // their own that a timer opens after the render; a state records them on
      // purpose or not at all. Same markers as document-guards-harness.js.
      localStorage.setItem('yuvomi-onboarded', '1');
      localStorage.setItem('yuvomi-dash-customize-hint', '1');
      await (${pinFont.toString()})(${JSON.stringify(PIN_FONT.regular)}, ${JSON.stringify(PIN_FONT.bold)});
      window.__goldenLastChange = performance.now();
      // A view transition changes no DOM while it runs and takes its names off
      // when it ends (utils/content-swap.js swapRegion): on a slower machine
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
      new MutationObserver(() => { window.__goldenLastChange = performance.now(); })
        .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      const ctx = await (${prepareRouterContext.toString()})('/api.js', '/i18n.js', '/shared/timezone.js', ['/shell/navigation.js', '/shell/modules.js']);
      const mod = await import(${JSON.stringify(spec.module)});
      const root = document.getElementById('component-root');
      const controller = new AbortController();
      window.__goldenController = controller;
      window.__goldenRejected = null;
      try {
        await mod.render(root, { ...${JSON.stringify({ ...spec.params, ...state.params })}, user: ctx.user, signal: controller.signal });
      } catch (err) {
        window.__goldenRejected = String(err);
      }
    })()`);
    const rejected = /** @type {string | null} */ (await page.evaluate('window.__goldenRejected'));
    if (state.rejects) {
      assert.ok(rejected !== null, `render() rejects (${state.rejects})`);
      assert.match(rejected, state.rejects, 'render() rejects as the state names it');
    } else if (rejected !== null) {
      assert.fail(`render() rejected: ${rejected}`);
    }

    const settle = async () => {
      const started = performance.now();
      for (;;) {
        const { quietFor, transitions } = /** @type {{ quietFor: number, transitions: number }} */ (await page.evaluate(
          '({ quietFor: performance.now() - window.__goldenLastChange, transitions: window.__goldenTransitions })'));
        if (open.size === 0 && transitions === 0 && quietFor >= SETTLE_QUIET_MS) break;
        if (performance.now() - started > SETTLE_LIMIT_MS) {
          throw new Error(`not settled after ${SETTLE_LIMIT_MS} ms (${open.size} request(s) in flight, ${transitions} view transition(s) running)`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    await settle();
    for (const selector of state.actions ?? []) {
      // A click through the DOM, not the mouse: an entry of a closed popover
      // menu is a step too, and the pointer position is no part of the state.
      const found = await page.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.click();
        window.__goldenLastChange = performance.now();
        return true;
      })()`);
      assert.ok(found, `the step ${selector} finds its element`);
      await settle();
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

for (const [pageName, spec] of Object.entries(PAGES)) {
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

for (const [pageName, spec] of Object.entries(PAGES)) {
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

test('normaliser: a string template and a lit-html template of the same form give the same master', async () => {
  const [asString, withLit] = await drawBothWays();
  assert.equal(withLit, asString);
  assert.match(asString, /<input :value="Milk" class="field" id="n" type="text">/, 'the field shows its value as the user sees it');
  assert.match(asString, /<input :checked id="c" type="checkbox">/);
  assert.match(asString, /<option :selected value="2">/);
});

test('normaliser: a measured custom property is masked, a fixed length is not', async () => {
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

test('normaliser: the detail popover\'s placement is masked, a plain element\'s is not', async () => {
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

test('normaliser: a different text on one side is a different master', async () => {
  const [asString, withLit] = await drawBothWays({ litText: 'Bread' });
  assert.notEqual(withLit, asString);
});

test('font: a machine with other default fonts draws the same master', { skip: UPDATE }, async () => {
  // The phone stage measures how many rows fit above the fold
  // (measurePhoneProgram); the macOS and the Linux defaults differ by a row.
  const other = 'Verdana';
  const text = await drawState(PAGES.dashboard, PAGES.dashboard.states['admin-mobile'], {
    systemFonts: { standard: other, serif: other, sansSerif: other, fixed: other },
  });
  assertSameMaster(text, readFileSync(new URL('dashboard/admin-mobile.html', FIXTURE_DIR), 'utf8'), 'dashboard/admin-mobile with other system fonts');
});

test('font: a machine with other default fonts gives the same computed-style master', { skip: UPDATE }, async () => {
  // The list leaves out what layout decides (width, height, grid tracks); a
  // value that still follows the fonts would differ between macOS and Linux.
  const other = 'Verdana';
  for (const stateName of ['admin', 'admin-mobile']) {
    const text = await drawState(PAGES.dashboard, PAGES.dashboard.states[stateName], {
      styled: true, systemFonts: { standard: other, serif: other, sansSerif: other, fixed: other },
    });
    assertSameMaster(text, readFileSync(new URL(`dashboard/${stateName}.styles`, STYLE_DIR), 'utf8'), `dashboard/${stateName} computed style with other system fonts`);
  }
});

test('setup: no request of the seed ran into a rate limit', () => {
  assert.deepEqual(golden.seen429, []);
});
