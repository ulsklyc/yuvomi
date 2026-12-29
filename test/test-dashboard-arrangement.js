/**
 * Module: dashboard - the arrangement a page could not read (#3599)
 * Purpose: with `/preferences` unread the page shows the default arrangement. That default is never written over the
 *          stored one, not kept for the way back, and an undo that fails returns to what the server has.
 *          Rows of an older filter or waste choice never stay after the arrangement changed (#3717).
 *          After a save, the way back and the phone's saved head band follow what was last stored (#3701).
 * Run: npm run test:dashboard-arrangement
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { answerConfirms, hideTile, overviewSession, pressControl, settle, withOverview, withStage } from './overview-harness/index.js';

register('./test-browser-loader.mjs', import.meta.url);

/** @typedef {import('../public/pages/dashboard/widgets.ts').WidgetConfig} WidgetConfig */
/** @typedef {import('../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */

const { __test } = await import('../public/pages/dashboard/index.ts');

const ADMIN = /** @type {SessionUser} */ (/** @type {Partial<SessionUser>} */ ({ id: 1, role: 'admin', display_name: 'Linda' }));

/** An own layout: notes before tasks, the head band hidden. */
const OWN = {
  dashboard_widgets: [{ id: 'notes', visible: true, size: '1x1', order: 0 }, { id: 'tasks', visible: true, size: '2x1', order: 1 }],
  dashboard_today_glance: false, dashboard_follows_default: false,
};

/** The page with `/preferences` failing until `answer.prefs` is set; notes what is written and said. */
async function withUnreadPreferences(/** @type {(page: import('./overview-harness/session.js').OverviewPage, at: { answer: { prefs: any }, puts: any[], toasts: unknown[][] }) => Promise<void>} */ fn, options = {}) {
  const answer = { prefs: /** @type {any} */ (null) };
  /** @type {any[]} */
  const puts = [];
  /** @type {unknown[][]} */
  const toasts = [];
  const answers = { get '/preferences'() { return answer.prefs ? { data: answer.prefs } : Promise.reject(Object.assign(new Error('down'), { status: 500 })); } };
  await withOverview({ user: ADMIN, answers, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) }, ...options }, async (page) => {
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {string} */ _path, /** @type {any} */ body) => { puts.push(body); return { data: {} }; };
    await fn(page, { answer, puts, toasts });
  });
}

test('an arrangement that could not be read is read before customizing, and never replaced by the default (#3599)', async () => {
  await withUnreadPreferences(async (page, { answer, puts, toasts }) => {
    await page.click('dashboard-customize-btn');
    assert.ok(!page.byId('dashboard-customize-save'), 'still unread: no customizing, so nothing to save');
    assert.deepEqual(toasts.map(([text, kind]) => [text, kind]), [['common.errorGeneric', 'danger']]);

    answer.prefs = OWN;
    await page.click('dashboard-customize-btn');
    assert.ok(page.byId('dashboard-customize-save'), 'read now: customizing opens');
    await page.click('dashboard-customize-save');
    assert.equal(puts.length, 1);
    const written = puts[0].dashboard_widgets.filter((/** @type {WidgetConfig} */ w) => ['notes', 'tasks'].includes(w.id));
    assert.deepEqual(written.map((/** @type {WidgetConfig} */ w) => [w.id, w.size]), [['notes', '1x1'], ['tasks', '2x1']], 'the own arrangement is written back');
    assert.equal(puts[0].dashboard_today_glance, false);
  });
});

test('a second press while the arrangement is still loading waits for it: the saved filter is asked for (#3599)', async () => {
  let down = true;
  let answerWaste = () => {};
  const waste = new Promise((resolve) => { answerWaste = () => resolve({ data: [] }); });
  const own = {
    dashboard_widgets: [{ id: 'calendar', visible: true, size: '2x1', order: 0, options: { scope: 'mine' } }, { id: 'waste', visible: true, size: '1x1', order: 1 }],
    dashboard_widgets_phone: [{ id: 'tasks', visible: true, order: 0 }], dashboard_follows_default: false,
  };
  const answers = {
    get '/preferences'() { return down ? Promise.reject(new Error('down')) : { data: own }; },
    '/waste/occurrences/next': waste,
  };
  await withOverview({ user: ADMIN, answers, width: 390, yuvomi: { showToast() {} } }, async (page) => {
    down = false;
    const first = page.click('dashboard-customize-btn');
    await page.settle();
    assert.ok(page.asked.includes('/waste/occurrences/next'), 'Reichweite: the first press is loading');
    const second = page.click('dashboard-customize-btn');
    await page.settle();
    assert.ok(!page.byId('dashboard-customize-save'), 'not customizing before the arrangement is complete');
    answerWaste();
    await Promise.all([first, second]);
    assert.ok(page.byId('dashboard-customize-save'), 'customizing opens');
    const filtered = page.asked.filter((path) => path.startsWith('/dashboard?') && path.includes('events_scope=mine'));
    assert.equal(filtered.length, 1, `the overview is asked with the saved filter, once: ${page.asked.join(' ')}`);
  });
});

test('two presses share one failed read: one message, and the next press reads again (#3599)', async () => {
  await withUnreadPreferences(async (page, { answer, toasts }) => {
    const reads = () => page.asked.filter((path) => path === '/preferences').length;
    const before = reads();
    await Promise.all([page.click('dashboard-customize-btn'), page.click('dashboard-customize-btn')]);
    assert.equal(toasts.length, 1, 'one message for both');
    assert.equal(reads() - before, 1, 'one read for both');
    answer.prefs = OWN;
    await page.click('dashboard-customize-btn');
    assert.ok(page.byId('dashboard-customize-save'), 'free again: the next press reads and opens');
  });
});

test('the offline copy of the service worker does not count as read: it lacks the phone arrangement (#3599)', async () => {
  let offline = true;
  const phone = [{ id: 'tasks', visible: true, order: 0 }];
  const answers = { get '/preferences'() { return offline ? { data: OWN, offlineSnapshot: true } : { data: { ...OWN, dashboard_widgets_phone: phone } }; } };
  await withOverview({ user: ADMIN, answers, yuvomi: { showToast() {} } }, async (page) => {
    assert.ok(!__test.getOverviewMemo(), 'not kept for the way back');
    await page.click('dashboard-customize-btn');
    assert.ok(!page.byId('dashboard-customize-save'), 'still offline: no customizing');
    offline = false;
    await page.click('dashboard-customize-btn');
    assert.ok(page.byId('dashboard-customize-save'), 'read now: customizing opens');
  });
});

test('a page drawn without the arrangement is not kept for the way back (#3599)', async () => {
  await withUnreadPreferences(async () => { assert.ok(!__test.getOverviewMemo()); });
  await withOverview({ user: ADMIN, prefs: OWN }, () => { assert.ok(__test.getOverviewMemo(), 'Reichweite: a read one is'); });
});

/** The preferences kept for the way back. They are the whole `/preferences` answer. */
function rememberedPrefs() {
  return /** @type {{ dashboard_widgets?: WidgetConfig[], dashboard_today_glance?: boolean, dashboard_follows_default?: boolean, dashboard_widgets_phone?: unknown } | undefined} */ (__test.getOverviewMemo()?.prefs);
}

/** Notes hidden in the remembered arrangement, or undefined when nothing was kept. */
function rememberedNotesVisible() {
  const widgets = rememberedPrefs()?.dashboard_widgets;
  return Array.isArray(widgets) ? widgets.find((w) => w.id === 'notes')?.visible : undefined;
}

test('the remembered overview keeps the arrangement that was just saved (#3701)', async () => {
  /** @type {unknown[][]} */
  const toasts = [];
  await withOverview({ user: ADMIN, prefs: { ...OWN, dashboard_today_glance: true }, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async (page) => {
    assert.equal(rememberedNotesVisible(), true, 'Reichweite: the page was loaded with notes shown');
    await page.click('dashboard-customize-btn');
    hideTile(page, 'notes');
    await page.settle();
    await page.click('dashboard-customize-save');
    assert.equal(rememberedNotesVisible(), false, 'saved: the way back keeps notes hidden');
    const undo = /** @type {() => Promise<void>} */ (toasts.at(-1)?.[3]);
    assert.equal(typeof undo, 'function', 'Reichweite: saving offers an undo');
    await undo();
    await page.settle();
    assert.equal(rememberedNotesVisible(), true, 'undone: the way back shows notes again');
  });
});

test('the remembered overview keeps the arrangement after a reset and after publishing the default (#3701)', async () => {
  answerConfirms(true);
  await withOverview({ user: ADMIN, prefs: { ...OWN, dashboard_today_glance: true } }, async (page) => {
    await page.click('dashboard-customize-btn');
    page.doc.querySelector('[data-customize-reset]')?.click();
    await page.settle();
    assert.equal(rememberedPrefs()?.dashboard_follows_default, true, 'reset: the way back follows the household default');
    assert.notEqual(rememberedNotesVisible(), undefined, 'reset: the way back carries an arrangement');
  });
  await withOverview({ user: ADMIN, prefs: { ...OWN, dashboard_today_glance: true } }, async (page) => {
    await page.click('dashboard-customize-btn');
    hideTile(page, 'notes');
    await page.settle();
    const publish = page.doc.querySelector('[data-customize-publish]');
    assert.ok(publish, 'Reichweite: an admin can publish the household default');
    publish.click();
    await page.settle();
    assert.equal(rememberedNotesVisible(), false, 'published: the way back keeps notes hidden');
  });
});

test('on the phone, cancel and a later save keep the head band that was just saved (#3701)', async () => {
  /** @type {any[]} */
  const puts = [];
  await withOverview({
    user: ADMIN, width: 390,
    prefs: { ...OWN, dashboard_today_glance: false },
  }, async (page) => {
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {string} */ _path, /** @type {any} */ body) => { puts.push(body); return { data: {} }; };
    const band = () => page.html().includes('today-cockpit');
    assert.equal(band(), false, 'Reichweite: the head band starts hidden');
    await page.click('dashboard-customize-btn');
    page.doc.querySelector('[data-glance-show]')?.click();
    await page.settle();
    await page.click('dashboard-customize-save');
    assert.equal(puts.at(-1)?.dashboard_today_glance, true, 'Reichweite: showing the head band is saved');
    assert.equal(rememberedPrefs()?.dashboard_today_glance, true, 'saved: the way back keeps the head band');
    await page.click('dashboard-customize-btn');
    await page.click('dashboard-customize-cancel');
    assert.equal(band(), true, 'cancel keeps the head band that was saved');
    await page.click('dashboard-customize-btn');
    await page.click('dashboard-customize-save');
    assert.notEqual(puts.at(-1)?.dashboard_today_glance, false, 'a save with no change does not write the head band of before');
    assert.equal(band(), true, 'and the head band stays');
  });
});

test('on the phone, a reset keeps the head band setting that cancel returns to (#3701)', async () => {
  answerConfirms(true);
  /** @type {any[]} */
  const puts = [];
  await withOverview({
    user: ADMIN, width: 390,
    prefs: { ...OWN, dashboard_today_glance: true, dashboard_widgets_phone: [{ id: 'notes', visible: true, order: 0 }] },
  }, async (page) => {
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {string} */ _path, /** @type {any} */ body) => { puts.push(body); return { data: {} }; };
    const band = () => page.html().includes('today-cockpit');
    await page.click('dashboard-customize-btn');
    page.doc.querySelector('[data-glance-hide]')?.click();
    await page.settle();
    page.doc.querySelector('[data-customize-phone-reset]')?.click();
    await page.settle();
    assert.equal(puts.at(-1)?.dashboard_today_glance, false, 'Reichweite: the reset writes the hidden head band');
    assert.equal(band(), false, 'Reichweite: the head band stays hidden after the reset');
    await page.click('dashboard-customize-btn');
    await page.click('dashboard-customize-cancel');
    assert.equal(band(), false, 'cancel after the reset keeps the head band hidden');
    assert.equal(rememberedPrefs()?.dashboard_today_glance, false, 'reset: the way back keeps the head band hidden');
    assert.equal(rememberedPrefs()?.dashboard_widgets_phone, null, 'reset: the way back follows the desktop arrangement');
  });
});

test('#3854 on the phone, saving or resetting keeps following the household default, unless the head band was changed', async () => {
  answerConfirms(true);
  /** @type {[string, boolean][]} */
  const cases = [['save', false], ['reset', false], ['save', true], ['reset', true]];
  for (const [what, hideBand] of cases) {
    const name = `${what}${hideBand ? ' with the head band hidden' : ''}`;
    /** @type {any[]} */
    const puts = [];
    await withOverview({
      user: ADMIN, width: 390,
      prefs: { ...OWN, dashboard_follows_default: true, dashboard_today_glance: true, dashboard_widgets_phone: [{ id: 'notes', visible: true, order: 0 }] },
    }, async (page) => {
      /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {string} */ _path, /** @type {any} */ body) => { puts.push(body); return { data: {} }; };
      await page.click('dashboard-customize-btn');
      if (hideBand) {
        page.doc.querySelector('[data-glance-hide]')?.click();
        await page.settle();
      }
      if (what === 'save') await page.click('dashboard-customize-save');
      else page.doc.querySelector('[data-customize-phone-reset]')?.click();
      await page.settle();
      assert.equal(puts.length, 1, `${name}: one request`);
      assert.ok('dashboard_widgets_phone' in puts[0], `${name}: the phone arrangement is written`);
      // A stored head band is an arrangement of one's own for the server (dashboard_follows_default).
      assert.equal(puts[0].dashboard_today_glance, hideBand ? false : undefined, name);
      assert.equal(rememberedPrefs()?.dashboard_follows_default, !hideBand, name);
    });
  }
});

/**
 * Opens the calendar options and saves `scope`, the way the dialog does.
 * @param {import('./overview-harness/session.js').OverviewPage} page
 * @param {string} scope
 */
async function saveCalendarScope(page, scope) {
  let submit = /** @type {any} */ (null);
  const stubs = /** @type {any} */ (globalThis);
  const prev = { open: stubs.__openModal, close: stubs.__closeModal };
  const field = (/** @type {string} */ selector) => {
    if (selector === 'input[name="cal-scope"]:checked') return { value: scope };
    if (selector === 'input[name="cal-birthdays"]') return { checked: true };
    if (selector === 'input[name="cal-limit"]:checked') return null;
    if (selector === '[data-action="cancel"]') return { addEventListener() {} };
    if (selector === '#widget-options-form') return { addEventListener: (/** @type {string} */ _type, /** @type {unknown} */ handler) => { submit = handler; } };
    return null;
  };
  stubs.__openModal = (/** @type {any} */ config) => { config.onSave({ querySelector: field, querySelectorAll: () => [] }); };
  stubs.__closeModal = () => true;
  try {
    pressControl(page, { widgetOptions: 'calendar' }, { matches: ['[data-widget-options]'] });
    for (let i = 0; i < 20 && typeof submit !== 'function'; i += 1) await page.settle();
    assert.equal(typeof submit, 'function', 'Reichweite: the calendar options dialog opened');
    submit({ preventDefault() {} });
    await page.settle();
  } finally {
    stubs.__openModal = prev.open;
    stubs.__closeModal = prev.close;
  }
}

test('the remembered overview keeps the results fetched for the filter that was just saved', async () => {
  /** @type {unknown[][]} */
  const toasts = [];
  const prefs = {
    dashboard_widgets: [{ id: 'calendar', visible: true, size: '2x1', order: 0 }],
    dashboard_today_glance: true, dashboard_follows_default: false,
  };
  const dashboard = (/** @type {string} */ path) => ({
    upcomingEvents: [], urgentTasks: [], todayMeals: [], pinnedNotes: [], shoppingLists: [],
    birthdays: [], countdowns: [], users: [], budget: {}, rewards: {}, health: {}, housekeeping: {},
    marker: path.includes('events_scope=mine') ? 'mine' : 'all',
  });
  await withOverview({ user: ADMIN, prefs, dashboard, answers: { '/calendar/calendars': { sources: [] } }, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async (page) => {
    assert.equal(__test.getOverviewMemo()?.data?.marker, 'all', 'Reichweite: the page loaded the unfiltered overview');
    await page.click('dashboard-customize-btn');
    await saveCalendarScope(page, 'mine');
    await page.click('dashboard-customize-save');
    assert.ok(page.asked.some((path) => path.startsWith('/dashboard') && path.includes('events_scope=mine')), 'Reichweite: saving asks for the new filter');
    assert.equal(__test.getOverviewMemo()?.data?.marker, 'mine', 'saved: the way back keeps the reloaded results');
    const undo = /** @type {() => Promise<void>} */ (toasts.at(-1)?.[3]);
    assert.equal(typeof undo, 'function', 'Reichweite: saving offers an undo');
    await undo();
    await page.settle();
    assert.equal(__test.getOverviewMemo()?.data?.marker, 'all', 'undone: the way back keeps the results of the restored filter');
  });
});

test('a reload that ends after leaving the overview does not replace what was remembered since', async () => {
  const prefs = {
    dashboard_widgets: [{ id: 'calendar', visible: true, size: '2x1', order: 0 }],
    dashboard_today_glance: true, dashboard_follows_default: false,
  };
  /** @type {(value?: unknown) => void} */
  let answer = () => {};
  const late = new Promise((resolve) => { answer = resolve; });
  const dashboard = async (/** @type {string} */ path) => {
    if (path.includes('events_scope=mine')) await late;
    return { upcomingEvents: [], marker: path.includes('events_scope=mine') ? 'late' : 'all' };
  };
  await withOverview({ user: ADMIN, prefs, dashboard, answers: { '/calendar/calendars': { sources: [] } } }, async (page) => {
    await page.click('dashboard-customize-btn');
    await saveCalendarScope(page, 'mine');
    const save = /** @type {any} */ (page.byId('dashboard-customize-save'));
    save.dispatchEvent({ type: 'click', detail: 1, button: 0 });
    await page.settle();
    assert.ok(page.asked.some((path) => path.includes('events_scope=mine')), 'Reichweite: the reload is under way');
    page.leave();
    const newer = /** @type {any} */ ({ ...__test.getOverviewMemo(), data: { marker: 'newer' } });
    __test.setOverviewMemo(newer);
    answer();
    await Promise.all(save.lastDispatch ?? []);
    await page.settle();
    assert.equal(/** @type {any} */ (__test.getOverviewMemo()?.data)?.marker, 'newer', 'the page that was left writes nothing any more');
  });
});

test('an undo that fails goes back to what is saved, after saving and after resetting (#3599)', async () => {
  for (const button of ['save', 'reset']) {
    answerConfirms(true);
    /** @type {unknown[][]} */
    const toasts = [];
    await withOverview({ user: ADMIN, prefs: OWN, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async (page) => {
      const band = () => page.html().includes('today-cockpit');
      const order = () => page.all('data-widget-id').map((el) => el.dataset.widgetId).join();
      const own = order();
      await page.click('dashboard-customize-btn');
      if (button === 'save') { hideTile(page, 'notes'); await page.settle(); await page.click('dashboard-customize-save'); }
      else { page.doc.querySelector('[data-customize-reset]')?.click(); await page.settle(); }
      const stored = order();
      assert.notEqual(stored, own, `${button}: Reichweite, the arrangement changed`);
      assert.equal(band(), button === 'reset', `${button}: Reichweite, the default shows the head band, the own arrangement hides it`);
      const undo = /** @type {() => Promise<void>} */ (toasts.at(-1)?.[3]);
      assert.equal(typeof undo, 'function', `${button}: offers an undo`);
      /** @type {any} */ (globalThis).__apiStub.put = async () => { throw new Error('down'); };
      await undo();
      await page.settle();
      assert.equal(order(), stored, `${button}: the page shows what the server has`);
      assert.equal(band(), button === 'reset', `${button}: the head band too`);
      assert.deepEqual(toasts.at(-1)?.slice(0, 2), ['common.errorGeneric', 'danger']);
    });
  }
});

// --- #3717: rows of an older filter or waste choice ---

const calendarTile = (/** @type {Record<string, unknown>} */ options = {}) => ({ id: 'calendar', visible: true, size: '2x1', order: 0, options });
const wasteTile = (/** @type {number[]} */ types, visible = true) => ({ id: 'waste', visible, size: '1x1', order: 1, options: { types } });
const PICKUPS = [1, 2].map((id) => ({ type: { id }, next: { date: '2026-10-09' } }));
const wasteTypes = (/** @type {any} */ ses) => ses.data.waste?.items.map((/** @type {{ type: { id: number } }} */ item) => item.type.id);

/** The session steps with `stored` as the saved arrangement. Every /dashboard answer waits in `held` and names its request. */
async function withHeldAnswers(/** @type {any[]} */ stored, /** @type {Record<string, unknown>} */ fields, /** @type {(ses: any, held: Array<{ path: string, answer: (fromCache?: boolean) => void, fail: () => void }>) => Promise<void>} */ fn) {
  /** @type {Array<{ path: string, answer: (fromCache?: boolean) => void, fail: () => void }>} */
  const held = [];
  const get = async (/** @type {string} */ path) => {
    if (path.startsWith('/dashboard')) return new Promise((resolve, reject) => { held.push({ path, answer: (fromCache = false) => resolve({ path, fromCache }), fail: () => reject(new Error('offline')) }); });
    if (path === '/waste/occurrences/next') return { data: PICKUPS };
    return { data: path === '/waste/sources' ? [] : null };
  };
  // As api.ts: the answer, and beside it whether the service worker had to take it from its cache.
  const getWithSource = async (/** @type {string} */ path) => {
    const data = /** @type {any} */ (await get(path));
    return { data, fromCache: data.fromCache === true };
  };
  await withStage({ globals: { __apiStub: { get, getWithSource, put: async () => ({ data: {} }) } } }, async () => {
    const { ses } = await overviewSession({
      steps: ['slices', 'refresh', 'config'], widgetConfig: stored, savedWidgetConfig: stored, glanceVisible: true, savedGlanceVisible: true,
      overviewRequest: (/** @type {string} */ query) => query, rebuildDashboard() {}, ...fields,
    });
    ses.closeLeavingRows = async () => {};
    await fn(ses, held);
  });
}

test('a refresh that was out when the filter changed is not drawn, and asks again (#3717)', async () => {
  await withHeldAnswers([calendarTile()], {}, async (ses, held) => {
    const refresh = ses.refreshDashboardData();
    await settle();
    const save = ses.persistWidgetConfig([calendarTile({ scope: 'mine' })]);
    await settle();
    assert.deepEqual(held.map(({ path }) => path), ['/dashboard', '/dashboard?events_scope=mine'], 'Reichweite: both are out');
    held[1].answer();
    await save;
    held[0].answer();
    await settle();
    assert.equal(ses.data.path, '/dashboard?events_scope=mine', 'the older answer does not replace the newer one');
    assert.equal(held[2]?.path, '/dashboard?events_scope=mine', 'what the refresh wanted to know is asked with the new filter');
    held[2].answer();
    await refresh;
    assert.equal(ses.data.path, '/dashboard?events_scope=mine');
  });
});

test('a refresh whose second try failed says so, and the live feed asks again (#2994)', async () => {
  await withHeldAnswers([calendarTile()], {}, async (ses, held) => {
    const refresh = ses.refreshDashboardData({ onlyIfChanged: true });
    await settle();
    const save = ses.persistWidgetConfig([calendarTile({ scope: 'mine' })]);
    await settle();
    held[1].answer();
    await save;
    held[0].answer();
    await settle();
    assert.equal(held.length, 3, 'Reichweite: the refresh asks again with the new filter');
    held[2].fail();
    assert.equal(await refresh, false, 'nothing new was applied');
  });
});

test('an overview from the offline cache is not taken for the new state, and the live feed asks again (#3936)', async () => {
  const shown = { path: 'what is on screen' };
  await withHeldAnswers([calendarTile()], { data: shown }, async (ses, held) => {
    let stamped = 0;
    ses.markLoaded = () => { stamped += 1; };
    const refresh = ses.refreshDashboardData({ onlyIfChanged: true });
    await settle();
    held[0].answer(true);
    assert.equal(await refresh, false, 'nothing new was applied');
    assert.equal(ses.data, shown, 'the old copy does not replace what is on screen');
    assert.equal(stamped, 0, 'and it does not count as loaded just now');
    const again = ses.refreshDashboardData({ onlyIfChanged: true });
    await settle();
    held[1].answer();
    assert.equal(await again, true);
    assert.equal(ses.data.path, '/dashboard');
  });
});

test('without the server a new day is drawn once from what is there, and still asked for (#3936)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 28, 23, 50) });
  const shown = { path: 'what is on screen' };
  let drawn = 0;
  await withHeldAnswers([calendarTile()], { data: shown, rebuildDashboard: () => { drawn += 1; } }, async (ses, held) => {
    const offline = async () => {
      const refresh = ses.refreshDashboardData({ onlyIfChanged: true });
      await settle();
      held.at(-1)?.answer(true);
      assert.equal(await refresh, false);
      return drawn;
    };
    assert.equal(await offline(), 0, 'the same day: nothing to draw');
    t.mock.timers.setTime(new Date(2026, 11, 29, 0, 10).getTime());
    assert.equal(await offline(), 1, 'today and tomorrow moved on');
    assert.equal(ses.data, shown);
    assert.equal(await offline(), 1, 'once');
  });
});

test('of two filter changes the later one stays, whichever answer comes last (#3717)', async () => {
  await withHeldAnswers([calendarTile()], {}, async (ses, held) => {
    const first = ses.persistWidgetConfig([calendarTile({ scope: 'mine' })]);
    await settle();
    const second = ses.persistWidgetConfig([calendarTile({ birthdays: 'hide' })]);
    await settle();
    held[1].answer();
    await second;
    held[0].answer();
    await first;
    assert.equal(ses.data.path, '/dashboard?events_birthdays=hide');
  });
});

test('an arrangement read later loads the waste rows of its own choice (#3717)', async () => {
  await withHeldAnswers([wasteTile([1])], { arrangementUnknown: true, data: { waste: { items: [PICKUPS[0]] } } }, async (ses) => {
    ses.takeArrangement = () => { ses.widgetConfig = [wasteTile([2])]; ses.savedWidgetConfig = ses.widgetConfig; };
    const { get } = /** @type {any} */ (globalThis).__apiStub;
    /** @type {any} */ (globalThis).__apiStub.get = async (/** @type {string} */ path) => (path === '/preferences' ? { data: {} } : get(path));
    assert.equal(await ses.knowArrangement(), true, 'Reichweite: it was read');
    assert.deepEqual(wasteTypes(ses), [2]);
  });
});

test('publishing the household default loads the waste rows of the published choice, also for a tile just shown (#3717)', async () => {
  answerConfirms(true);
  for (const before of [wasteTile([1]), wasteTile([2], false)]) {
    const data = before.visible ? { waste: { items: [PICKUPS[0]] } } : {};
    await withHeldAnswers([before], { widgetConfig: [wasteTile([2])], isCustomizing: true, data }, async (ses) => {
      await ses.publishHouseholdDefault();
      assert.deepEqual(wasteTypes(ses), [2], `shown before: ${before.visible}`);
    });
  }
});

test('customizing on the phone does not change what a running refresh loads (#3717)', async () => {
  await withHeldAnswers([calendarTile({ scope: 'mine' }), wasteTile([1])], {}, async (ses, held) => {
    const refresh = ses.refreshDashboardData();
    await settle();
    // What draw.ts does when customizing starts on the phone: its arrangement carries no options.
    ses.desktopWidgetConfig = ses.widgetConfig;
    ses.widgetConfig = [{ id: 'waste', visible: true, order: 0 }];
    ses.savedWidgetConfig = ses.widgetConfig;
    ses.isCustomizing = true;
    held[0].answer();
    await refresh;
    assert.equal(ses.data.path, '/dashboard?events_scope=mine', 'the answer still fits');
    assert.deepEqual(wasteTypes(ses), [1], 'the waste rows keep the choice of the desktop tile');
  });
});

// --- What customizing has to reach although it is hidden ---

test('a hidden tile still offers its options, and they open: they act on the whole page (#814)', async () => {
  const hidden = { ...OWN, dashboard_widgets: ['tasks', 'calendar', 'notes'].map((id, order) => ({ id, visible: id === 'notes', size: '1x1', order })) };
  await withOverview({ user: ADMIN, prefs: hidden }, async (page) => {
    await page.click('dashboard-customize-btn');
    const tray = page.doc.querySelector('.widget-restore');
    assert.ok(tray, 'Reichweite: the tray of hidden tiles is drawn');
    for (const id of ['tasks', 'calendar']) assert.ok(tray.querySelector(`[data-widget-options="${id}"]`), `${id}: hidden, and its options still have a way in`);
    const stubs = /** @type {any} */ (globalThis);
    const before = stubs.__openModal;
    /** @type {any[]} */
    const opened = [];
    stubs.__openModal = (/** @type {any} */ config) => { opened.push(config); };
    try {
      tray.querySelector('[data-widget-options="tasks"]')?.click();
      for (let i = 0; i < 20 && !opened.length; i += 1) await page.settle();
      assert.equal(opened.length, 1, 'the options open from the tray');
    } finally { stubs.__openModal = before; }
  });
});

test('the head band is part of the arrangement: reset clears both own values and follows the answer, undo and cancel bring it back (#740)', async () => {
  answerConfirms(true);
  /** @type {unknown[][]} */
  const toasts = [];
  await withOverview({ user: ADMIN, prefs: { ...OWN, dashboard_today_glance: true }, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async (page) => {
    /** @type {any[]} */
    const puts = [];
    /** @type {any} */
    let answer = {};
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {string} */ _path, /** @type {any} */ body) => { puts.push(body); return { data: answer }; };
    const band = () => page.html().includes('today-cockpit');
    const hide = async () => { await page.click('dashboard-customize-btn'); page.doc.querySelector('[data-glance-hide]')?.click(); await page.settle(); };
    assert.equal(band(), true, 'Reichweite: the head band starts shown');

    await hide();
    assert.ok(page.doc.querySelector('[data-glance-show]'), 'hidden while customizing: the way back stands in the tray');
    await page.click('dashboard-customize-cancel');
    assert.equal(band(), true, 'cancel brings the head band back together with the tiles');

    await hide();
    await page.click('dashboard-customize-save');
    assert.equal(puts.length, 1, 'tiles and head band go in ONE request');
    assert.equal(puts[0].dashboard_today_glance, false);
    assert.ok(Array.isArray(puts[0].dashboard_widgets));
    assert.equal(band(), false);
    const undo = /** @type {() => Promise<void>} */ (toasts.at(-1)?.[3]);
    assert.equal(typeof undo, 'function', 'only the head band changed, and there still is an undo');
    await undo();
    await page.settle();
    assert.equal(band(), true, 'undone');
    assert.equal(puts[1].dashboard_today_glance, true);
    assert.ok(Array.isArray(puts[1].dashboard_widgets));

    answer = { dashboard_widgets: null, dashboard_today_glance: false, dashboard_follows_default: true };
    await page.click('dashboard-customize-btn');
    page.doc.querySelector('[data-customize-reset]')?.click();
    await page.settle();
    assert.deepEqual([puts[2].dashboard_widgets, puts[2].dashboard_today_glance], [null, null], 'reset clears BOTH own values');
    assert.equal(band(), false, 'the head band follows the household default from the answer');
  });
});

test('a head band with nothing to say still stands while customizing, or its switch would vanish (#740)', async () => {
  const dashboard_widgets = ['tasks', 'calendar', 'meals', 'shopping'].map((id, order) => ({ id, visible: true, size: '1x1', order }));
  await withOverview({ user: ADMIN, prefs: { dashboard_widgets, dashboard_today_glance: true, dashboard_follows_default: false } }, async (page) => {
    assert.ok(!page.doc.querySelector('.today-cockpit'), 'Reichweite: the tiles cover every domain, the head band is empty');
    await page.click('dashboard-customize-btn');
    assert.ok(page.doc.querySelector('.today-cockpit [data-glance-hide]'), 'its hide button is reachable');
  });
});

test('leaving the overview ends what it started: no late picture, no timer, no question afterwards, also after a rebuild of its own (#976, #977)', async () => {
  // The first answer comes after the page was left: nothing is drawn over the page that stands now.
  await withOverview({ user: ADMIN, hold: true, dashboard: { upcomingEvents: [], marker: 'late' } }, async (page) => {
    page.leave();
    const before = page.html();
    await page.loaded();
    assert.equal(page.html(), before, 'the late answer drew');
  });
  /** @type {Set<unknown>} */
  const ticking = new Set();
  const { setInterval: start, clearInterval: stop } = globalThis;
  /** @type {any} */ (globalThis).setInterval = (/** @type {any} */ fn, /** @type {number} */ ms) => { const id = start(fn, ms); ticking.add(id); return id; };
  /** @type {any} */ (globalThis).clearInterval = (/** @type {any} */ id) => { ticking.delete(id); stop(id); };
  try {
    let down = true;
    const dashboard = () => { if (down) throw Object.assign(new Error('down'), { status: 500 }); return { upcomingEvents: [] }; };
    await withOverview({ user: ADMIN, dashboard }, async (page) => {
      down = false;
      await page.click('dashboard-retry');
      assert.equal(page.byId('dashboard-retry'), null, 'reach: the page built itself again');
      assert.ok(ticking.size > 0, 'reach: the page keeps itself up to date');
      page.leave();
      assert.equal(ticking.size, 0, 'the rebuilt page runs on: it did not get the signal of the route');
    });
  } finally {
    for (const id of ticking) stop(/** @type {any} */ (id));
    Object.assign(globalThis, { setInterval: start, clearInterval: stop });
  }
});

test('a silent refresh that ends after leaving draws nothing, and nothing asks to draw any more (#977)', async () => {
  await withStage({}, async () => {
    for (const leave of [false, true]) {
      const { ses, log, abort } = await overviewSession();
      /** @type {(value?: unknown) => void} */
      let answer = () => {};
      const held = new Promise((resolve) => { answer = resolve; });
      const api = /** @type {any} */ (globalThis).__apiStub;
      /** @type {any} */ (globalThis).__apiStub = { ...api, get: async (/** @type {string} */ path) => { if (path.startsWith('/dashboard')) await held; return path.startsWith('/dashboard') ? { upcomingEvents: [] } : { data: [] }; } };
      try {
        const running = ses.refreshDashboardData();
        await settle();
        if (leave) abort();
        answer();
        await running;
        assert.equal(log.includes('draw'), !leave, leave ? 'drawn after leaving' : 'reach: the refresh draws while the page stands');
        log.length = 0;
        ses.rebuildDashboard(ses.widgetConfig);
        assert.equal(log.includes('draw'), !leave, 'the one narrow place for every late rebuild');
      } finally { /** @type {any} */ (globalThis).__apiStub = api; }
    }
  });
});

test('the weather asked for by hand says nothing on the next page when its answer comes after leaving (#977)', async () => {
  /** @type {unknown[][]} */
  const toasts = [];
  await withStage({ yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } } }, async (s) => {
    const { wireWeatherRefresh } = await import('../public/pages/dashboard/weather.ts');
    const api = /** @type {any} */ (globalThis).__apiStub;
    try {
      for (const leave of [false, true]) {
        toasts.length = 0;
        /** @type {(value?: unknown) => void} */
        let answer = () => {};
        const held = new Promise((resolve) => { answer = resolve; });
        /** @type {any} */ (globalThis).__apiStub = { ...api, get: async () => { await held; return { data: null }; } };
        const root = s.doc.createElement('div');
        root.insertAdjacentHTML('beforeend', '<button id="weather-refresh-btn"></button>');
        const page = new AbortController();
        wireWeatherRefresh(/** @type {any} */ (root), null, page.signal);
        /** @type {any} */ (root.querySelector('#weather-refresh-btn')).click();
        await settle();
        if (leave) page.abort();
        answer();
        await settle();
        assert.equal(toasts.length, leave ? 0 : 1, leave ? 'a toast on the page that stands now' : 'reach: a failed refresh by hand is told');
      }
    } finally { /** @type {any} */ (globalThis).__apiStub = api; }
  });
});
