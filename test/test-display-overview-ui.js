/**
 * Test: Frontend pieces of per-display overview arrangements (#1833).
 *
 * Covers:
 * - `isWidgetModuleEnabled(id, targetPermissions)` uses the server-resolved
 *   display permissions without mutating the admin's global store.
 * - `openWidgetOptions('calendar', ..., { forDisplay: true })` omits the
 *   "Which appointments?" (`cal-scope`) group and never stores `scope: 'mine'`.
 * - `renderDashboardOverview` and `renderCustomizeFootnote` show the display's
 *   name and admin-data preview notice, hide "Set as household default", and
 *   show "Reset" only when the display has its own layout.
 * - `admin-displays` `renderDisplay` shows the layout state line and links to
 *   `/?display-overview=<id>` with no reset button on the card.
 * - `refreshDashboardData` re-reads `/preferences` and rebuilds on change only
 *   for a display (`access_scope === 'display'`), never for a normal member.
 * - "Done" writes the display's route only, keeps stored tiles the display cannot
 *   read, and writes nothing when nothing changed.
 * - Opening the mode drops "Assigned to me" from the preview and writes nothing.
 *
 * Run: npm run test:display-overview-ui
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { overviewSession, settle, withOverview, withStage } from './overview-harness/index.js';
import { setPermissions, clearPermissions } from '../public/permissions.ts';

const { isWidgetModuleEnabled } = await import('../public/pages/dashboard/widgets.ts');
const { openWidgetOptions } = await import('../public/pages/dashboard/dialogs/widget-options.ts');
const { renderDashboardOverview, renderCustomizeFootnote } = await import('../public/pages/dashboard/customize/overview.ts');
const { renderDisplay } = await import('../public/settings/pages/admin-displays.ts');
const { normalizeDashboardConfigWithExtensions } = await import('../public/utils/extension-widgets.ts');

const DISPLAY_PERMS = {
  admin: false,
  modules: {
    calendar: 'read',
    tasks: 'read',
    rewards: 'read',
    notes: 'none',
    budget: 'none',
    meals: 'none',
    shopping: 'none',
    health: 'none',
    housekeeping: 'none',
    schedule: 'none',
    waste: 'none',
    pantry: 'none',
  },
  widgets: {
    calendar: 'allow',
    birthdays: 'allow',
    tasks: 'allow',
    rewards: 'allow',
    family: 'allow',
    weather: 'allow',
    clock: 'allow',
    metrics: 'allow',
    countdown: 'allow',
    quicklinks: 'allow',
    notes: 'none',
    budget: 'none',
    meals: 'none',
    shopping: 'none',
    health: 'none',
    cycle: 'none',
    fasting: 'none',
    nutrition: 'none',
    housekeeping: 'none',
    schedule: 'none',
    waste: 'none',
    pantry: 'none',
  },
  capabilities: {},
};

test('isWidgetModuleEnabled respects targetPermissions without changing global admin store (#1833)', () => {
  setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  try {
    assert.equal(isWidgetModuleEnabled('notes'), true, 'admin normally sees notes');
    assert.equal(isWidgetModuleEnabled('budget'), true, 'admin normally sees budget');
    assert.equal(isWidgetModuleEnabled('calendar', DISPLAY_PERMS), true);
    assert.equal(isWidgetModuleEnabled('tasks', DISPLAY_PERMS), true);
    assert.equal(isWidgetModuleEnabled('rewards', DISPLAY_PERMS), true);
    assert.equal(isWidgetModuleEnabled('notes', DISPLAY_PERMS), false, 'display cannot see notes');
    assert.equal(isWidgetModuleEnabled('budget', DISPLAY_PERMS), false, 'display cannot see budget');
    assert.equal(isWidgetModuleEnabled('meals', DISPLAY_PERMS), false, 'display cannot see meals');
    assert.equal(isWidgetModuleEnabled('shopping', DISPLAY_PERMS), false, 'display cannot see shopping');
    assert.equal(isWidgetModuleEnabled('health', DISPLAY_PERMS), false, 'display cannot see health');
    // Global store must remain untouched for the admin.
    assert.equal(isWidgetModuleEnabled('notes'), true, 'global admin store was not mutated');
  } finally {
    clearPermissions();
  }
});

test('openWidgetOptions omits "Which appointments?" when arranging for a display (#1833)', async () => {
  const g = /** @type {any} */ (globalThis);
  const prev = { open: g.__openModal, close: g.__closeModal };
  let content = '';
  /** @type {((e: { preventDefault(): void }) => void) | null} */
  let submit = null;
  g.__openModal = (/** @type {any} */ config) => {
    content = mountedMarkup(config);
    config.onSave({
      querySelector(/** @type {string} */ sel) {
        if (sel === '#widget-options-form') return { addEventListener: (/** @type {string} */ ev, /** @type {(e: { preventDefault(): void }) => void} */ fn) => { if (ev === 'submit') submit = fn; } };
        if (sel === '[data-action="cancel"]') return { addEventListener: () => {} };
        if (sel === 'input[name="cal-scope"]:checked') return null;
        if (sel === 'input[name="cal-birthdays"]') return { checked: true };
        if (sel === 'input[name="cal-limit"]:checked') return { value: '8' };
        return null;
      },
      querySelectorAll: () => [],
    });
  };
  g.__closeModal = () => true;
  try {
    const result = openWidgetOptions('calendar', { scope: 'mine', limit: 8 }, {
      loadCalendars: async () => [],
      forDisplay: true,
    });
    await settle();
    assert.doesNotMatch(content, /name="cal-scope"/, 'cal-scope radio group must be omitted for a display');
    assert.doesNotMatch(content, /optionCalendarScope/, 'calendar scope legend must be omitted for a display');
    assert.match(content, /name="cal-birthdays"/, 'birthdays option stays');
    assert.match(content, /name="cal-limit"/, 'limit option stays');
    assert.equal(typeof submit, 'function');
    /** @type {any} */ (submit)({ preventDefault() {} });
    const saved = await result;
    assert.ok(saved);
    assert.equal(saved.scope, undefined, 'scope: mine is never saved for a display');
    assert.equal(saved.limit, 8);
  } finally {
    g.__openModal = prev.open;
    g.__closeModal = prev.close;
  }
});

test('renderDashboardOverview and footnote reflect displayTarget mode (#1833)', () => {
  const adminUser = { id: 1, display_name: 'Admin', role: 'admin' };
  const target = { id: 7, name: 'Kitchen', permissions: DISPLAY_PERMS };

  const headerFollowing = markupOf(renderDashboardOverview(adminUser, true, null, {
    followsDefault: true, canPublish: false, displayTarget: target,
  }));
  assert.match(headerFollowing, /customizeDisplayTitle/);
  assert.match(headerFollowing, /customizeDisplayScopeHint/);
  assert.match(headerFollowing, /customizeDisplayFollowsDefault/);
  assert.doesNotMatch(headerFollowing, /data-customize-publish/, 'no publish button when editing a display');
  assert.doesNotMatch(headerFollowing, /data-customize-reset/, 'no reset button when following default');

  const headerCustom = markupOf(renderDashboardOverview(adminUser, true, null, {
    followsDefault: false, canPublish: false, displayTarget: target,
  }));
  assert.match(headerCustom, /data-customize-reset/, 'reset button appears when display has its own layout');
  assert.doesNotMatch(headerCustom, /data-customize-publish/);

  const footCustom = markupOf(renderCustomizeFootnote({
    followsDefault: false, canPublish: false, displayTarget: target,
  }));
  assert.match(footCustom, /customizeDisplayScopeHint/);
  assert.match(footCustom, /data-customize-reset/);
  assert.doesNotMatch(footCustom, /data-customize-publish/);
});

test('admin-displays card shows layout state and link into customize mode (#1833)', () => {
  const defCard = markupOf(renderDisplay({ id: 4, display_name: 'Hall', has_custom_overview: false, devices: [] }));
  assert.match(defCard, /settings\.displayOverviewDefault/);
  assert.match(defCard, /href="\/\?display-overview=4"/);
  assert.doesNotMatch(defCard, /data-display-overview-reset/, 'no second reset button on the card');

  const customCard = markupOf(renderDisplay({ id: 5, display_name: 'Kitchen', has_custom_overview: true, devices: [] }));
  assert.match(customCard, /settings\.displayOverviewCustom/);
  assert.match(customCard, /href="\/\?display-overview=5"/);
});

test('silent refresh re-reads arrangement and rebuilds only for a display (#1833)', async () => {
  const initialLayout = [{ id: 'calendar', visible: true, order: 0, size: '1x1' }];
  const initialNormalized = normalizeDashboardConfigWithExtensions(initialLayout);
  const changedLayout = [{ id: 'tasks', visible: true, order: 0, size: '2x1' }];
  const changedNormalized = normalizeDashboardConfigWithExtensions(changedLayout);
  const optionChangedLayout = [{ id: 'calendar', visible: true, order: 0, size: '1x1', options: { limit: 12 } }];
  const optionChangedNormalized = normalizeDashboardConfigWithExtensions(optionChangedLayout);

  await withStage({}, async () => {
    const g = /** @type {any} */ (globalThis);
    const prevStub = g.__apiStub;
    try {
      // 1. Normal member: never calls /preferences on silent refresh.
      /** @type {string[]} */
      const memberCalls = [];
      let memberRebuilds = 0;
      g.__apiStub = {
        getWithSource: async (/** @type {string} */ path) => {
          memberCalls.push(path);
          return { data: { upcomingEvents: [] }, fromCache: false };
        },
        get: async (/** @type {string} */ path) => {
          memberCalls.push(path);
          return { data: path === '/preferences' ? { dashboard_widgets: changedLayout, dashboard_today_glance: false } : [] };
        },
      };
      const { ses: memberSes } = await overviewSession({
        user: { id: 2, display_name: 'Mila' },
        widgetConfig: initialNormalized,
        savedWidgetConfig: initialNormalized,
        glanceVisible: true,
        savedGlanceVisible: true,
        data: { upcomingEvents: [], pendingReminders: [], cycle: undefined, schedule: undefined, waste: undefined },
        overviewRequest: (/** @type {string} */ q) => q || '/dashboard',
        takeArrangement: (/** @type {any} */ prefs) => {
          const next = normalizeDashboardConfigWithExtensions(prefs.dashboard_widgets ?? []);
          memberSes.widgetConfig = next;
          memberSes.savedWidgetConfig = next;
          memberSes.glanceVisible = prefs.dashboard_today_glance !== false;
          memberSes.savedGlanceVisible = memberSes.glanceVisible;
        },
      });
      memberSes.rebuildDashboard = () => { memberRebuilds += 1; };
      memberSes.closeLeavingRows = async () => {};
      await memberSes.refreshDashboardData({ onlyIfChanged: true });
      assert.equal(memberCalls.includes('/preferences'), false, 'member refresh must not poll /preferences');
      assert.deepEqual(memberSes.widgetConfig, initialNormalized, 'member layout stays untouched');
      assert.equal(memberRebuilds, 0, 'member overview does not rebuild when data is unchanged');

      // 2. Display with unchanged arrangement: does not rebuild.
      /** @type {string[]} */
      const displayCalls = [];
      let displayRebuilds = 0;
      let serverPrefs = { dashboard_widgets: initialLayout, dashboard_today_glance: true, dashboard_follows_default: true };
      g.__apiStub = {
        getWithSource: async (/** @type {string} */ path) => {
          displayCalls.push(path);
          return { data: { upcomingEvents: [] }, fromCache: false };
        },
        get: async (/** @type {string} */ path) => {
          displayCalls.push(path);
          if (path === '/preferences') return { data: serverPrefs };
          return { data: [] };
        },
      };
      const { ses: displaySes } = await overviewSession({
        user: { id: 9, display_name: 'Kitchen', access_scope: 'display' },
        widgetConfig: initialNormalized,
        savedWidgetConfig: initialNormalized,
        glanceVisible: true,
        savedGlanceVisible: true,
        data: { upcomingEvents: [], pendingReminders: [], cycle: undefined, schedule: undefined, waste: undefined },
        overviewRequest: (/** @type {string} */ q) => q || '/dashboard',
        takeArrangement: (/** @type {any} */ prefs) => {
          displaySes.followsDefault = prefs.dashboard_follows_default !== false;
          const next = normalizeDashboardConfigWithExtensions(prefs.dashboard_widgets ?? []);
          displaySes.widgetConfig = next.map((w) => ({ ...w }));
          displaySes.savedWidgetConfig = next.map((w) => ({ ...w }));
          displaySes.glanceVisible = prefs.dashboard_today_glance !== false;
          displaySes.savedGlanceVisible = displaySes.glanceVisible;
        },
      });
      displaySes.rebuildDashboard = () => { displayRebuilds += 1; };
      displaySes.closeLeavingRows = async () => {};
      await displaySes.refreshDashboardData({ onlyIfChanged: true });
      assert.equal(displayCalls.includes('/preferences'), true, 'display refresh reads /preferences');
      assert.equal(displayRebuilds, 0, 'no rebuild when neither data nor arrangement changed');

      // 3. Display with changed arrangement (same data): rebuilds with new layout.
      serverPrefs = { dashboard_widgets: changedLayout, dashboard_today_glance: false, dashboard_follows_default: false };
      await displaySes.refreshDashboardData({ onlyIfChanged: true });
      assert.deepEqual(displaySes.widgetConfig, changedNormalized);
      assert.equal(displaySes.glanceVisible, false);
      assert.equal(displayRebuilds, 1, 'display rebuilds when arrangement changed');
      assert.deepEqual(/** @type {any} */ (displaySes.weatherPrefs)?.dashboard_widgets, changedLayout, 'the way back draws the new arrangement');

      // 4. Display with changed tile options: re-fetches /dashboard with new query.
      displayCalls.length = 0;
      displayRebuilds = 0;
      serverPrefs = { dashboard_widgets: optionChangedLayout, dashboard_today_glance: true, dashboard_follows_default: false };
      await displaySes.refreshDashboardData({ onlyIfChanged: true });
      assert.deepEqual(displaySes.widgetConfig, optionChangedNormalized);
      assert.ok(displayCalls.some((p) => p.includes('events_limit=12')), `expected events_limit=12 fetch, got ${JSON.stringify(displayCalls)}`);
      assert.ok(displayRebuilds >= 1, 'display rebuilds after fetching matching data for new options');
    } finally {
      g.__apiStub = prevStub;
    }
  });
});

/**
 * Runs `fn` on a customize session that arranges display 7, recording writes and navigation.
 * @param {Record<string, unknown>} fields
 * @param {(run: { ses: any, puts: Array<[string, any]>, visited: string[] }) => Promise<void>} fn
 */
async function withDisplayTarget(fields, fn) {
  const { registerNavigation } = await import('../public/shell/navigation.ts');
  /** @type {string[]} */
  const visited = [];
  registerNavigation(/** @type {any} */ ({
    navigate: async (/** @type {string} */ path) => { visited.push(path); },
    takeStartPreferences: () => null,
    replacePageFab: () => null,
  }));
  await withStage({}, async () => {
    const g = /** @type {any} */ (globalThis);
    const prevStub = g.__apiStub;
    /** @type {Array<[string, any]>} */
    const puts = [];
    g.__apiStub = {
      get: async () => ({ data: null }),
      put: async (/** @type {string} */ path, /** @type {unknown} */ body) => { puts.push([path, body]); return { data: {} }; },
    };
    try {
      const { ses } = await overviewSession({
        steps: ['slices', 'draw', 'grid', 'customize', 'refresh', 'config'],
        isCustomizing: true,
        displayTarget: { id: 7, name: 'Kitchen', permissions: DISPLAY_PERMS },
        glanceVisible: true,
        savedGlanceVisible: true,
        ...fields,
      });
      await fn({ ses, puts, visited });
    } finally {
      g.__apiStub = prevStub;
    }
  });
}

test('Done without a change writes nothing, so the display keeps following the default (#1833)', async () => {
  const layout = normalizeDashboardConfigWithExtensions([{ id: 'calendar', order: 0, size: '1x1' }]);
  await withDisplayTarget({ widgetConfig: layout, savedWidgetConfig: layout.map((w) => ({ ...w })) }, async ({ ses, puts, visited }) => {
    await ses.persistWidgetConfig(ses.widgetConfig);
    assert.deepEqual(puts, [], 'nothing was changed, so nothing is stored');
    assert.deepEqual(visited, ['/settings/admin/displays']);
    assert.equal(ses.isCustomizing, false);
  });
});

test('Done writes the display only and leaves the tiles it cannot read where they are (#1833)', async () => {
  const saved = normalizeDashboardConfigWithExtensions([
    { id: 'notes', order: 0, size: '1x1' },
    { id: 'calendar', order: 1, size: '1x1' },
  ]);
  const next = saved.map((w) => (w.id === 'calendar' ? { ...w, size: '2x1' } : { ...w }));
  await withDisplayTarget({ widgetConfig: next, savedWidgetConfig: saved }, async ({ ses, puts }) => {
    await ses.persistWidgetConfig(ses.widgetConfig);
    assert.deepEqual(puts.map(([path]) => path), ['/displays/7/overview'], 'never /preferences: the admin keeps their own overview');
    assert.deepEqual(puts[0][1].dashboard_widgets, next);
    assert.equal(puts[0][1].dashboard_today_glance, true);
  });
});

test('opening the mode for a display drops "Assigned to me" from the preview and writes nothing (#1833)', async () => {
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  await withOverview({
    user: { id: 1, role: 'admin', display_name: 'Anna' },
    prefs: { dashboard_widgets: [{ id: 'tasks', order: 0, size: '1x1' }] },
    answers: {
      '/displays/7/overview': {
        data: {
          id: 7, display_name: 'Kitchen', permissions: DISPLAY_PERMS, dashboard_today_glance: true, dashboard_follows_default: true,
          dashboard_widgets: [{ id: 'calendar', order: 0, size: '1x1', options: { scope: 'mine' } }],
        },
      },
    },
    before: () => { Object.defineProperty(globalThis, 'location', { configurable: true, value: { ...globalThis.location, pathname: '/', search: '?display-overview=7' } }); },
  }, async (page) => {
    assert.ok(page.asked.includes('/displays/7/overview'), JSON.stringify(page.asked));
    assert.ok(!page.asked.some((p) => p.includes('events_scope=mine')), JSON.stringify(page.asked));
    assert.ok(!page.asked.some((p) => /^(PUT|PATCH|POST) /.test(p)), JSON.stringify(page.asked));
    assert.match(page.html(), /customizeDisplayTitle/);
  });
  if (prevLocation) Object.defineProperty(globalThis, 'location', prevLocation);
});
