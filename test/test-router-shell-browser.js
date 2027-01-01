/**
 * Module: behaviour tests of the router's shell (Phase 4, R4, before the cut of public/router.ts)
 * Purpose: what the shell around a page promises - addresses and titles, keys, navigation, the
 *          more sheet, the search, focus and scroll, the contract of `window.yuvomi` - checked in
 *          the running app (test/router-harness.js). The groups follow the cut (4a-4d): each cut
 *          moves the code of its group and must leave the cases as they are. Above a case stand
 *          the text readers of router.js: "Replaces" says all a reader asserts about the router holds here,
 *          "In part" names what this case holds of it. A reader falls with the cut that moves its code,
 *          one held in part only once the rest has a case too.
 * Dependencies: test/router-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, clickPastDeadTime } from './document-guards-harness.js';
import { openRouterApp } from './router-harness.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openRouterApp>>[]} */
const open = [];
/** API requests since the server started: it answers 300 a minute, then 429 (Too Many Requests). */
let asked = 0;

/**
 * A fresh tab for one case; closed after it.
 * @param {Parameters<typeof openRouterApp>[1]} [opts]
 */
async function app(opts) {
  const tab = await openRouterApp(harness, opts);
  tab.page.on('request', (req) => { if (req.url().includes('/api/')) asked += 1; });
  open.push(tab);
  return tab;
}

before(async () => { harness = await startHarness(); });

afterEach(async () => {
  /** @type {string[]} */
  const errors = [];
  for (const tab of open.splice(0)) {
    errors.push(...tab.takeErrors());
    await tab.close();
  }
  // The restart empties the limit and takes back what a case wrote.
  if (asked > 120) { await harness.reset(); asked = 0; }
  assert.deepEqual(errors, [], 'the app reported errors');
});

after(async () => { await harness?.close(); });

/**
 * Timers of exactly this length wait for the case instead of the clock: a slow machine cannot run
 * into one between two steps. Before the first load. A cleared one is gone, as with the real clock.
 * @param {Awaited<ReturnType<typeof app>>} tab
 * @param {number} length
 * @returns {Promise<() => Promise<number>>} runs those that are still set, and says how many
 */
async function holdTimers(tab, length) {
  await tab.page.evaluateOnNewDocument((held) => {
    const win = /** @type {any} */ (window);
    /** @type {Map<number, () => void>} */
    const waiting = new Map();
    const later = window.setTimeout;
    const clear = window.clearTimeout;
    let last = 0;
    win.setTimeout = (/** @type {(...args: unknown[]) => void} */ run, /** @type {number} */ ms, /** @type {unknown[]} */ ...args) => {
      if (ms !== held) return later(() => run(...args), ms);
      last -= 1;
      waiting.set(last, () => run(...args));
      return last;
    };
    win.clearTimeout = (/** @type {number | undefined} */ id) => { if (!waiting.delete(Number(id))) clear(id); };
    win.__runTimers = () => { const due = [...waiting.values()]; waiting.clear(); for (const run of due) run(); return due.length; };
  }, length);
  return async () => Number(await tab.page.evaluate('window.__runTimers()'));
}

const SIDEBAR = '.nav-sidebar [data-route]';
const TABBAR = '.nav-bottom [data-route]';
const PALETTE = '.search-overlay--visible';
/** The shared dialog, open. The more sheet and the search are dialogs in the page at all times. */
const DIALOG = '#shared-modal-overlay[open]';

/** @param {{ href: string | null }[]} items */
const routes = (items) => items.map((item) => item.href);

// ---------------------------------------------------------------------------
// 4a: routes, page style, shortcuts, changelog
// ---------------------------------------------------------------------------

// Replaces: health-nav "topLevelSection faltet /health/*";
//   health-nav "jede /health-Route traegt nav.health als Titel"; dashboard-rewards "R24 S8-F1" (router part).
// In part: frontend-audit "jede Route erklaert ihren Dokumenttitel" (five addresses).
test('4a: every address has its own title, and a sub-address marks its module in the sidebar', async () => {
  const tab = await app();
  await tab.load('/tasks');
  /** @type {Array<[path: string, title: RegExp, marks: string]>} */
  const cases = [
    ['/notes', /^Notizen · /, '/notes'],
    ['/health/vitals', /^Gesundheit · /, '/health'],
    ['/rewards/history', /^Belohnungen · /, '/rewards'],
    ['/budget', /^Budget · /, '/budget'],
  ];
  for (const [path, title, marks] of cases) {
    await tab.go(path);
    assert.match(await tab.page.title(), title, path);
    const current = (await tab.read(SIDEBAR)).filter((item) => item.current === 'page');
    assert.deepEqual(routes(current), [marks], `${path} marks one entry`);
  }
});

// In part: frontend-audit "module accent is recomputed ..."; frontend-audit "the standalone status bar colour ...";
//   frontend-audit "the status bar colour is the page background" (not the token values, not a switch of the system theme).
test('4a: accent and status bar colour follow the module and a theme switch without a reload', async () => {
  const tab = await app({ installed: true });
  await tab.load('/notes');
  const read = () => tab.page.evaluate(() => ({
    accent: document.documentElement.style.getPropertyValue('--active-module-accent').trim(),
    bars: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content')),
    canvas: getComputedStyle(document.body).backgroundColor,
  }));
  const notes = await read();
  await tab.go('/tasks');
  const tasks = await read();
  assert.ok(notes.accent && tasks.accent, 'both modules set an accent');
  assert.notEqual(tasks.accent, notes.accent, 'another module, another accent');

  await tab.page.evaluate(async () => (await import(/** @type {string} */ ('/shell/theme.js'))).applyTheme('dark'));
  await tab.until('document.documentElement.getAttribute("data-theme") === "dark"', 'the dark theme');
  const dark = await read();
  assert.notEqual(dark.canvas, tasks.canvas, 'the theme did switch');
  assert.notEqual(dark.accent, tasks.accent, 'the accent of the same module in the other theme');
  assert.equal(new Set(dark.bars).size, 1, 'a chosen theme sets one status bar colour for both system themes');
  assert.ok(new Set(tasks.bars).size > 1, 'without a choice the two system themes differ');
});

// The sheet of an extension module comes after the chosen colours and may use a selector as
// strong as theirs; the household's choice still holds (#3072).
test('4a: a chosen module colour beats the sheet of an extension, in both themes and in print', async () => {
  const tab = await app();
  const sheet = '/api/v1/modules/assets/probe/probe.css';
  tab.stubStyle(sheet, ':root { --probe-loaded: yes; --module-tasks: #00ff00 } :root[data-theme="dark"] { --module-tasks: #00ff00 }');
  await tab.load('/notes');
  await tab.page.evaluate(async (href) => {
    const [colours, pageStyle] = ['/utils/module-color-overrides.js', '/shell/router/page-style.js'];
    const { applyModuleColorOverrides } = await import(colours);
    const { loadPageStyle } = await import(pageStyle);
    applyModuleColorOverrides({ tasks: { light: '#112233', dark: '#445566' } });
    await loadPageStyle(null, href, { extension: true }).ready;
  }, sheet);
  const read = () => tab.page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return [root.getPropertyValue('--probe-loaded').trim(), root.getPropertyValue('--module-tasks').trim()];
  });
  for (const [theme, colour] of [['light', '#112233'], ['dark', '#445566']]) {
    await tab.page.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme);
    assert.deepEqual(await read(), ['yes', colour], theme);
  }
  await tab.page.emulateMediaType('print');
  assert.deepEqual(await read(), ['yes', '#112233'], 'print');
});

// In part: unknown-route "renderPage: ein ueberholtes Ziel ..." (the sheet left behind).
test('4a: the sheet of the page stands before the page draws, and the one left behind goes', async () => {
  const tab = await app();
  await tab.load('/notes');
  const sheets = () => tab.page.$$eval('link[rel="stylesheet"]', (links) => links.map((l) => l.getAttribute('href') ?? ''));
  assert.ok((await sheets()).some((href) => /\/notes\.css/.test(href)), 'notes.css on the notes page');
  await tab.go('/tasks');
  const now = await sheets();
  assert.ok(now.some((href) => /\/tasks\.css/.test(href)), 'tasks.css on the tasks page');
  assert.ok(!now.some((href) => /\/notes\.css/.test(href)), 'notes.css is gone');
});

// Replaces: health-nav "Keyboard-Shortcut g h".
test('4a: the key chords lead to their pages, and a field keeps its keys', async () => {
  const tab = await app();
  // A chord waits one second for its next key.
  await holdTimers(tab, 1000);
  await tab.load('/notes');
  await tab.press('g', 't');
  await tab.arrived('/tasks');
  await tab.press('g', 'h');
  await tab.until('location.pathname.startsWith("/health")', 'the health page');
  await tab.press('g', 'k', 's');
  await tab.arrived('/shopping');

  // In a field the same keys are text.
  await tab.page.keyboard.down('Control');
  await tab.press('k');
  await tab.page.keyboard.up('Control');
  await tab.until(`document.querySelector('${PALETTE}') && document.activeElement?.id === 'search-input'`, 'the search field');
  await tab.press('g', 't');
  assert.equal(await tab.page.$eval('#search-input', (el) => /** @type {HTMLInputElement} */ (el).value), 'gt');
  assert.equal(new URL(tab.page.url()).pathname, '/shopping', 'typing leads nowhere');
});

// Replaces: calendar "Kuerzel: ein keydown ohne key"; calendar-breakpoint "das Kuerzel f".
// In part: calendar "Kuerzel: t, j/k und m/w/d/a" (t, w).
test('4a: the calendar keys speak only on the calendar, and a keydown without a key does nothing', async () => {
  const tab = await app();
  await tab.load('/notes');
  await tab.page.evaluate(() => {
    /** @type {any} */ (window).__commands = [];
    document.addEventListener('yuvomi:calendar-command', (e) => /** @type {any} */ (window).__commands.push(/** @type {CustomEvent} */ (e).detail));
  });
  const commands = () => tab.page.evaluate(() => /** @type {any} */ (window).__commands);
  await tab.press('t', 'w');
  assert.deepEqual(await commands(), [], 'no calendar command on the notes page');
  await tab.go('/calendar');
  await tab.press('t', 'w');
  assert.deepEqual(await commands(), [{ command: 'today' }, { command: 'view', view: 'week' }]);
  await tab.press('f');
  assert.equal(await tab.page.evaluate(() => document.activeElement?.id), 'cal-search-input', 'f leads into the search of the calendar');
  await tab.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  // Password autofill sends a keydown without `key`; it threw once (takeErrors would tell).
  await tab.page.evaluate(() => document.dispatchEvent(new Event('keydown', { bubbles: true })));
  assert.equal((await commands()).length, 2);
});

// Replaces: toast-placement "der Tastenkuerzel-Dialog ...".
// In part: search-palette "R20: der Kuerzel-Dialog ..." (not the columns);
//   search-palette "R19: der Kuerzel-Dialog heisst ..." (desktop);
//   first-steps "Hilfe: der Knopf ..." (the way, not the stored wish).
test('4a: ? opens the key list as the shared dialog, names calendar keys only there, and gives the focus back', async () => {
  const tab = await app();
  await tab.load('/notes');
  const dialog = async () => {
    await tab.press('?');
    await tab.until(`document.querySelector('${DIALOG} .shortcuts-list')`, 'the key list');
    return tab.page.$eval(DIALOG, (el) => ({
      name: document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent?.trim(),
      modal: el.matches(':modal'),
      keys: [...el.querySelectorAll('.shortcut-kbd')].map((k) => k.textContent),
      inside: el.contains(document.activeElement),
    }));
  };
  const onNotes = await dialog();
  assert.equal(onNotes.name, 'Tastenkombinationen');
  assert.ok(onNotes.modal && onNotes.inside, 'a real modal dialog, the focus inside');
  assert.ok(onNotes.keys.includes('g t'), 'the global chords are listed');
  assert.ok(!onNotes.keys.includes('w'), 'the calendar keys are not');
  await tab.press('Escape');
  await tab.until(`!document.querySelector('${DIALOG}')`, 'the dialog to close');
  await tab.until('document.activeElement?.id === "main-content"', 'the focus back where it was');

  await tab.go('/calendar');
  assert.ok((await dialog()).keys.includes('w'), 'on the calendar its keys are listed');
  await clickPastDeadTime(tab.page, `${DIALOG} [data-help-tour]`);
  await tab.arrived('/');
  assert.equal(await tab.page.evaluate(`document.querySelector('${DIALOG} .shortcuts-list')`), null, 'the tour leads to the overview, the dialog is gone');
});

// In part: changelog "pendingUpdateFor ..." (the admin side in the app).
test('4a: a newer release marks the account and the entry for an admin, the running one does not', async () => {
  const release = (/** @type {string} */ latest) => ({ data: { current_version: '1.0.0', latest_version: latest, releases: [], source: 'github' } });
  for (const [latest, marked] of /** @type {Array<[string, boolean]>} */ ([['1.0.0', false], ['1.1.0', true]])) {
    const tab = await app();
    tab.stub('GET', '/api/v1/version', { version: '1.0.0', app_name: 'Yuvomi', setup_required: false, password_reset_enabled: false });
    tab.stub('GET', '/api/v1/changelog', release(latest));
    await tab.page.evaluateOnNewDocument(() => { for (const k of Object.keys(localStorage)) if (/update|changelog/i.test(k)) localStorage.removeItem(k); });
    await tab.load('/notes');
    await tab.until('localStorage.length > 0 && Object.values(localStorage).includes(' + JSON.stringify(latest) + ')', 'the update check');
    const [account] = await tab.read('.nav-sidebar__account-trigger');
    assert.equal(/1\.1/.test(account.label ?? ''), marked, `latest ${latest}: the account button names the update`);
    assert.equal(await tab.page.$$eval('.nav-sidebar__account-trigger .nav-dot', (dots) => dots.length), marked ? 1 : 0, `latest ${latest}: the dot`);
  }
});

// ---------------------------------------------------------------------------
// 4b: navigation, counts, more sheet, account
// ---------------------------------------------------------------------------

// Replaces: frontend-audit "global navigation derives exactly one Kitchen destination";
//   frontend-audit "kitchen tab discloses ..." (not the locales);
//   frontend-audit "phase 4 keeps Kitchen navigation identity stable".
test('4b: the sidebar carries each destination once, the kitchen as one that names where it leads', async () => {
  const tab = await app();
  await tab.load('/pantry');
  const items = await tab.read(SIDEBAR);
  assert.equal(new Set(routes(items)).size, items.length, 'no destination twice');
  const kitchen = items.filter((item) => item.text === 'Küche');
  assert.equal(kitchen.length, 1);
  assert.equal(kitchen[0].current, 'page', 'a kitchen page marks the kitchen');
  assert.equal(kitchen[0].href, '/pantry', 'the kitchen leads to the tab used last');
  assert.match(kitchen[0].label ?? '', /^Küche, /, 'and its name says so');
  assert.ok(!items.some((item) => ['Einkauf', 'Vorrat', 'Rezepte'].includes(item.text)), 'its tabs are no entries of their own');
});

// In part: frontend-audit "mobile navigation derives five stable destinations ...";
//   sidebar-pinned "rebuildNavigation und renderAppShell ..." (the redraw, not the pinned entry).
test('4b: switching a module off and reordering redraw the navigation at once, on both bars', async () => {
  const desktop = await app();
  await desktop.load('/notes');
  const before = routes(await desktop.read(SIDEBAR));
  assert.ok(before.includes('/waste') && before.indexOf('/calendar') < before.indexOf('/tasks'), 'the starting order');
  await desktop.page.evaluate(async () => {
    const shell = await import(/** @type {string} */ ('/shell/modules.js'));
    shell.setModuleOrder(['tasks', 'calendar']);
    shell.setDisabledModules(['waste']);
  });
  await desktop.until('![...document.querySelectorAll(".nav-sidebar [data-route=\\"/waste\\"]")].length', 'waste to leave the sidebar');
  const after = routes(await desktop.read(SIDEBAR));
  assert.deepEqual([...after].sort(), before.filter((r) => r !== '/waste').sort(), 'only waste is gone');
  assert.ok(after.indexOf('/tasks') < after.indexOf('/calendar'), 'the new order');
  assert.equal(await desktop.page.evaluate(async () => (await import(/** @type {string} */ ('/shell/modules.js'))).isModuleDisabled('waste')), true);

  const phone = await app({ device: 'mobile' });
  await phone.load('/');
  const bar = routes(await phone.read(TABBAR));
  await phone.page.evaluate(async () => (await import(/** @type {string} */ ('/shell/modules.js'))).setMobileNavOrder(['notes', 'tasks', 'health']));
  await phone.until('document.querySelector(".nav-bottom [data-route=\\"/notes\\"]")', 'notes in the tab bar');
  const own = routes(await phone.read(TABBAR));
  assert.notDeepEqual(own, bar);
  assert.equal(own[0], '/', 'the overview stays first');
  assert.deepEqual(own.slice(1), ['/notes', '/tasks', '/health']);
});

// Replaces: frontend-audit "mobile More sheet trigger ..."; frontend-audit "More button active state ...";
//   frontend-audit "More sheet closes route clicks ..."; frontend-audit "phase 4 keeps More bottom-nav identity ...";
//   mobile-chrome "Mehr ist auf einem Einstellungsblatt sofort aktiv".
// In part: frontend-audit "router hides inactive overlays ..." (the sheet).
test('4b: the more sheet opens from its button, holds the focus, and closes with Escape or a destination', async () => {
  const tab = await app({ device: 'mobile' });
  // Not from the overview: its first visit shows the tour above everything, and Escape is the tour's.
  await tab.load('/tasks');
  const sheet = () => tab.page.$eval('#more-sheet', (el) => ({
    hidden: el.getAttribute('aria-hidden') === 'true', inert: /** @type {HTMLElement} */ (el).inert,
    role: el.getAttribute('role'), focusInside: el.contains(document.activeElement),
    button: document.querySelector('#more-btn')?.getAttribute('aria-expanded'),
    mainInert: Boolean(document.querySelector('main#main-content')?.closest('[inert]')),
  }));
  const closed = await sheet();
  assert.ok(closed.hidden && closed.inert && closed.button === 'false' && !closed.mainInert, 'closed: out of reach');

  await tab.page.click('#more-btn');
  await tab.until('document.querySelector("#more-sheet").contains(document.activeElement)', 'the focus in the sheet');
  const opened = await sheet();
  assert.deepEqual([opened.hidden, opened.inert, opened.role, opened.button, opened.mainInert], [false, false, 'dialog', 'true', true]);
  // Shift+Tab from the first control stays inside.
  await tab.page.keyboard.down('Shift');
  await tab.press('Tab');
  await tab.page.keyboard.up('Shift');
  assert.ok((await sheet()).focusInside, 'the trap holds');

  await tab.press('Escape');
  await tab.until('document.activeElement?.id === "more-btn"', 'the focus back on the button');
  assert.ok((await sheet()).hidden);

  await tab.page.click('#more-btn');
  await tab.until('document.querySelector("#more-sheet").contains(document.activeElement)', 'the sheet again');
  const onTap = await tab.page.$eval('#more-sheet [data-route="/notes"]', (el) => {
    /** @type {HTMLElement} */ (el).click();
    return document.querySelector('#more-sheet')?.getAttribute('aria-hidden');
  });
  assert.equal(onTap, 'true', 'the tap closes it at once, not the page once it has loaded');
  await tab.arrived('/notes');
  const label = await tab.page.$eval('#more-btn', (el) => el.getAttribute('aria-label'));
  assert.match(label ?? '', /^Mehr, Notizen/, 'the button keeps its name and tells the open section');

  // A sheet of the settings lies two levels down; the section still counts, after a hard load too.
  await tab.load('/settings/personal/notifications');
  assert.equal((await tab.read('#more-btn'))[0].current, 'page');
});

// Replaces: frontend-audit "rebuildNavigation zeichnet die Nav-Zahlen nach (#868)".
test('4b: a count changed by a module is asked again and shown, and survives a redraw of the navigation', async () => {
  const tab = await app();
  await tab.load('/notes');
  const badge = () => tab.page.$eval('.nav-sidebar [data-route="/tasks"]', (el) => {
    const mark = el.querySelector('[class*="badge"]');
    return { text: mark && !mark.hasAttribute('hidden') ? mark.textContent?.trim() ?? '' : '', label: el.getAttribute('aria-label') };
  });
  const seeded = await badge();
  const dashboard = await tab.page.evaluate(async () => (await fetch('/api/v1/dashboard')).json());
  const overdue = 7;
  assert.notEqual(seeded.text, String(overdue), 'the seed must not already show the number this case waits for');
  dashboard.urgentTasks = Array.from({ length: overdue }, (_, i) => ({ id: 9000 + i, title: `t${i}`, due_date: '2020-01-01', status: 'open', priority: 'urgent' }));
  dashboard.overdueCount = overdue;
  for (const holder of [dashboard, dashboard.data ?? {}]) for (const key of Object.keys(holder)) if (/overdue/i.test(key) && typeof holder[key] === 'number') holder[key] = overdue;
  tab.stub('GET', '/api/v1/dashboard', dashboard);
  tab.takeRequests();
  await tab.page.evaluate(async () => (await import(/** @type {string} */ ('/shell/modules.js'))).invalidateModuleCounts());
  await tab.until(`[...document.querySelectorAll('.nav-sidebar [data-route="/tasks"] [class*="badge"]')].some((b) => b.textContent.trim() === '${overdue}')`, 'the new count');
  assert.deepEqual(tab.takeRequests().filter((r) => r.startsWith('GET /api/v1/dashboard')).length, 1, 'asked once');
  assert.match((await badge()).label ?? '', /7/, 'the name says the number');

  await tab.page.evaluate(async () => (await import(/** @type {string} */ ('/shell/modules.js'))).setModuleOrder(['tasks', 'calendar']));
  await tab.until('document.querySelectorAll(".nav-sidebar [data-route]").length && [...document.querySelectorAll(".nav-sidebar [data-route]")].findIndex((e) => e.dataset.route === "/tasks") < [...document.querySelectorAll(".nav-sidebar [data-route]")].findIndex((e) => e.dataset.route === "/calendar")', 'the redraw');
  assert.equal((await badge()).text, String(overdue), 'the redraw keeps the count');
});

// Replaces: frontend-audit "das Mehr-Blatt zeichnet erst aus dem Speicher, dann nach (#868)".
test('4b: the more sheet shows the counts already known the moment it opens, without asking', async () => {
  const tab = await app({ device: 'mobile' });
  await tab.load('/notes');
  const dashboard = await tab.page.evaluate(async () => (await fetch('/api/v1/dashboard')).json());
  Object.assign(dashboard, { overdueTaskCount: 7, health: { ...dashboard.health, dosesTotal: 3, dosesTaken: 0, dosesSkipped: 0 } });
  tab.stub('GET', '/api/v1/dashboard', dashboard);
  await tab.load('/notes');
  // The same answer fills the bar and the memory of the sheet.
  await tab.until(`[...document.querySelectorAll('.nav-bottom [data-route="/tasks"] [class*="badge"]')].some((b) => b.textContent.trim() === '7')`, 'the counts of the start');
  tab.takeRequests();
  const shown = await tab.page.evaluate(() => {
    const badge = () => document.querySelector('#more-sheet .more-item[data-nav-id="health"] .more-item__badge')?.textContent?.trim();
    document.querySelectorAll('#more-sheet .more-item__badge').forEach((el) => el.remove());
    const before = badge() ?? null;
    /** @type {HTMLElement} */ (document.querySelector('#more-btn')).click();
    return [before, badge()];
  });
  assert.deepEqual(shown, [null, '3'], 'in the same step, before any answer could arrive');
  assert.deepEqual(tab.takeRequests().filter((r) => r.startsWith('GET /api/v1/dashboard')), []);
});

// Replaces: frontend-audit "runtime locale changes ...".
// In part: frontend-audit "Suche und Einklappen ... folgen dem Sprachwechsel" (the open sidebar).
test('4b: a language switch renames the navigation and its tools, and turns the reading direction', async () => {
  const tab = await app();
  await tab.load('/notes');
  const names = async () => ({
    notes: (await tab.read('.nav-sidebar [data-route="/notes"]'))[0].text,
    search: (await tab.read('.nav-sidebar__search'))[0].label,
    collapse: (await tab.read('.nav-sidebar__toggle'))[0].label,
    html: await tab.page.evaluate(() => [document.documentElement.lang, document.documentElement.dir]),
  });
  const de = await names();
  assert.deepEqual(de.html, ['de', 'ltr']);
  await tab.page.evaluate(`import('/i18n.js').then((m) => m.setLocale('ar'))`);
  await tab.until('document.documentElement.lang === "ar"', 'Arabic');
  await tab.until(`document.querySelector('.nav-sidebar [data-route="/notes"]')?.textContent.trim() !== ${JSON.stringify(de.notes)}`, 'the new names');
  const ar = await names();
  assert.deepEqual(ar.html, ['ar', 'rtl']);
  for (const key of /** @type {const} */ (['notes', 'search', 'collapse'])) assert.notEqual(ar[key], de[key], key);
});

test('4b: the collapsed sidebar stays collapsed after a reload', async () => {
  const tab = await app();
  await tab.load('/notes');
  const width = () => tab.page.$eval('.nav-sidebar', (el) => Math.round(el.getBoundingClientRect().width));
  const wide = await width();
  await tab.page.click('.nav-sidebar__toggle');
  await tab.until(`document.querySelector('.nav-sidebar').getBoundingClientRect().width < ${wide} * 0.6`, 'the narrow sidebar');
  const [toggle] = await tab.read('.nav-sidebar__toggle');
  assert.notEqual(toggle.label, 'Sidebar einklappen', 'the button now offers the way back');
  await tab.load('/notes');
  assert.ok(await width() < wide * 0.6, 'still narrow');
});

// Replaces: search-palette "R19: beim Abmelden gehen alle Listen" (router part).
// In part: settings-navigation "der Sitzungs-Teardown ..." (navigation and visited places).
test('4b: logging out asks first, then leaves nothing of the session behind', async () => {
  const tab = await app();
  // The session of the suite lives on: only the browser side is under test here.
  tab.stub('POST', '/api/v1/auth/logout', { ok: true });
  await tab.load('/notes');
  await tab.go('/tasks');
  const recent = () => tab.page.evaluate(() => Object.keys(localStorage).filter((k) => /recent/i.test(k)));
  assert.ok((await recent()).length > 0, 'visited places are remembered');
  await tab.page.click('.nav-sidebar__account-trigger');
  await tab.page.click('.nav-account__logout');
  await tab.until(`document.querySelector('${DIALOG}')`, 'the question');
  tab.stub('GET', '/api/v1/auth/me', { error: 'Not authenticated.', code: 401 }, 401);
  await clickPastDeadTime(tab.page, `${DIALOG} #confirm-modal-ok`);
  await tab.arrived('/login');
  assert.deepEqual(await recent(), [], 'the visited places are gone');
  assert.equal(await tab.page.$$eval('.nav-sidebar, .nav-bottom', (navs) => navs.filter((n) => n.checkVisibility()).length), 0, 'no navigation');
});

// ---------------------------------------------------------------------------
// 4c: search, page button, focus and scroll, overtaken pages
// ---------------------------------------------------------------------------

/** @param {Awaited<ReturnType<typeof openRouterApp>>} tab */
async function openPalette(tab) {
  await tab.page.keyboard.down('Control');
  await tab.press('k');
  await tab.page.keyboard.up('Control');
  await tab.until(`document.querySelector('${PALETTE}') && document.activeElement?.id === 'search-input'`, 'the search');
}

// Replaces: frontend-audit "⌘K bei offener Suche ...".
// In part: search-palette "A1 P1-1 ..." (role and list, not the marks).
test('4c: Ctrl+K opens the search once, Escape closes it and gives the focus back', async () => {
  const tab = await app();
  await tab.load('/notes');
  await tab.page.focus('.nav-sidebar__search');
  await openPalette(tab);
  const role = await tab.page.$eval('#search-input', (el) => [el.getAttribute('role'), el.getAttribute('aria-controls')]);
  assert.deepEqual(role, ['combobox', 'search-results']);
  await tab.page.keyboard.type('auf');
  await openPalette(tab);
  assert.equal(await tab.page.$$eval(PALETTE, (els) => els.length), 1);
  assert.equal(await tab.page.evaluate(() => getSelection()?.toString()), 'auf', 'the second press selects the query instead of opening again');
  await tab.press('Escape');
  await tab.until(`!document.querySelector('${PALETTE}')`, 'the search to close');
  await tab.until('document.activeElement?.classList.contains("nav-sidebar__search")', 'the focus on the button it came from');
});

// In part: search-palette "R19/R22: ... Zuletzt besucht";
//   search-palette "R22 D16 ..." (visited places, not the commands);
//   search-palette "Palette: Kacheln ..." (places before data).
test('4c: the search finds a page, asks the server for data, leads there, and remembers the place', async () => {
  const tab = await app();
  // The search asks 300 ms after the last key.
  const ask = await holdTimers(tab, 300);
  await tab.load('/notes');
  tab.stub('GET', '/api/v1/search', { tasks: [], events: [], notes: [], contacts: [], recipes: [] });
  await openPalette(tab);
  tab.takeRequests();
  const answered = tab.page.waitForResponse((res) => res.url().includes('/api/v1/search'));
  await tab.page.keyboard.type('Inventar');
  await tab.until('[...document.querySelectorAll("#search-results .search-result__title")].some((e) => e.textContent.trim() === "Inventar")', 'the page as a hit');
  assert.ok(await ask() > 0, 'the case is real: the search waits after a key');
  await answered;
  const asked = tab.takeRequests().filter((r) => r.includes('/search'));
  assert.deepEqual(asked, ['GET /api/v1/search?q=Inventar'], 'one request for the whole word');
  assert.ok(((await tab.page.$eval('#search-status', (el) => el.textContent)) ?? '').trim(), 'the live region tells the result');
  await tab.page.evaluate(() => /** @type {HTMLElement} */ ([...document.querySelectorAll('#search-results button')]
    .find((b) => b.querySelector('.search-result__title')?.textContent?.trim() === 'Inventar')).click());
  await tab.arrived('/inventory');
  assert.equal(await tab.page.$(PALETTE), null, 'the search is closed');

  await tab.go('/tasks');
  await openPalette(tab);
  assert.equal((await tab.read('#search-results .search-section__heading'))[0].text, 'Zuletzt besucht');
  const rows = await tab.page.$eval('#search-results .search-section', (el) => [...el.querySelectorAll('.search-result__title')].map((e) => ({ text: e.textContent?.trim() })));
  assert.ok(rows.some((row) => row.text === 'Inventar'), `the empty search offers the visited place (${rows.map((r) => r.text)})`);
  assert.ok(!rows.some((row) => row.text === 'Aufgaben'), 'not the one already open');
});

// Replaces: frontend-audit "der Page-FAB haengt in der Shell ..." (router part).
// In part: dashboard-clarity "der Plus-Knopf dockt ..." (both sides of the width, not the width).
test('4c: the page button sits in the head on a desktop and floats in the shell on a phone, one per page', async () => {
  const at = (/** @type {Awaited<ReturnType<typeof openRouterApp>>} */ tab) => tab.page.$$eval('.page-fab', (fabs) => fabs.map((fab) => ({
    id: fab.id, docked: fab.classList.contains('page-fab--docked'), inMain: Boolean(fab.closest('main')), visible: fab.checkVisibility(),
  })));
  const desktop = await app();
  await desktop.load('/notes');
  assert.deepEqual(await at(desktop), [{ id: 'fab-new-note', docked: true, inMain: true, visible: true }]);
  await desktop.go('/tasks');
  const tasks = await at(desktop);
  assert.equal(tasks.length, 1, 'the button of the page left behind is gone');
  assert.notEqual(tasks[0].id, 'fab-new-note');

  const phone = await app({ device: 'mobile' });
  await phone.load('/notes');
  assert.deepEqual(await at(phone), [{ id: 'fab-new-note', docked: false, inMain: false, visible: true }], 'outside the scrolling page');
  await phone.go('/tasks');
  const next = await at(phone);
  assert.equal(next.length, 1, 'the shell does not keep the button of the page left behind');
  assert.notEqual(next[0].id, 'fab-new-note');
  await phone.press('n');
  await phone.until(`document.querySelector('${DIALOG}')`, 'n to press the page button');
  await phone.press('Escape');
  await phone.until(`!document.querySelector('${DIALOG}')`, 'the dialog to close');
  await phone.go('/settings');
  assert.deepEqual(await at(phone), [], 'a page without one leaves none standing');
});

// Replaces: frontend-audit "SPA navigation can move focus ..."; dashboard-clarity "der Fokus-Schritt ...";
//   mobile-scroll-layout "the router remembers and restores ...".
// In part: mobile-scroll-layout "the router resets ...".
test('4c: a new page starts at its top with the focus on the content, the way back returns to the place', async () => {
  const tab = await app({ device: 'mobile' });
  await tab.load('/calendar');
  await tab.go('/notes');
  assert.equal(await tab.page.evaluate(() => document.activeElement?.id), 'main-content');
  const scroller = '(() => { const main = document.querySelector("main#main-content"); return [main, ...main.querySelectorAll("*"), document.scrollingElement].filter((el) => el.scrollHeight > el.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(el).overflowY) || el === document.scrollingElement && el.scrollHeight > el.clientHeight + 200)[0]; })()';
  assert.ok(await tab.page.evaluate(`Boolean(${scroller})`), 'the notes page is long enough to scroll');
  // The router notes the place on the scroll event (captured on the document, so before this one).
  await tab.page.evaluate(`new Promise((done) => { const port = ${scroller}; port.addEventListener('scroll', done, { once: true }); port.scrollTop = 180; }).then(() => {})`);
  await tab.until(`Math.abs((${scroller}).scrollTop - 180) < 2`, 'the scrolled notes page');
  await tab.go('/housekeeping');
  // Here `main` itself scrolls and survives the change of page.
  await tab.page.evaluate('document.querySelector("main#main-content").scrollTop = 150');
  assert.ok(Number(await tab.page.evaluate('document.querySelector("main#main-content").scrollTop')) > 100, 'main is scrolled down');
  await tab.go('/settings');
  assert.equal(await tab.page.evaluate('document.querySelector("main#main-content").scrollTop'), 0, 'the next page starts at its top');
  await tab.page.goBack();
  await tab.arrived('/housekeeping');
  await tab.page.goBack();
  await tab.arrived('/notes');
  await tab.until(`(${scroller}) && Math.abs((${scroller}).scrollTop - 180) < 4`, 'the place on the notes page');
});

// In part: unknown-route "renderPage: ein ueberholtes Ziel ..." (nothing draws).
test('4c: a page overtaken by the next one never shows', async () => {
  const tab = await app();
  await tab.load('/tasks');
  // Overtaken before its module is there: it must not even flash up in between.
  await tab.page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__flashed = [];
    new MutationObserver(() => { if (document.querySelector('.rewards-page')) w.__flashed.push(location.pathname); })
      .observe(document.body, { childList: true, subtree: true });
    void w.yuvomi.navigate('/rewards');
    void w.yuvomi.navigate('/contacts');
  });
  await tab.arrived('/contacts');
  assert.deepEqual(await tab.page.evaluate('window.__flashed'), []);

  // Overtaken while it waits for its data.
  await tab.page.evaluate(() => {
    const real = window.fetch;
    /** @type {any} */ (window).__release = [];
    window.fetch = (input, init) => (String(input instanceof Request ? input.url : input).includes('/api/v1/notes')
      ? new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        /** @type {any} */ (window).__release.push(() => resolve(real(input, init)));
      })
      : real(input, init));
  });
  await tab.page.evaluate(() => { void (/** @type {any} */ (window)).yuvomi.navigate('/notes'); });
  await tab.until('window.__release.length > 0', 'the notes page to wait for its data');
  await tab.page.evaluate(() => { void (/** @type {any} */ (window)).yuvomi.navigate('/inventory'); });
  await tab.arrived('/inventory');
  await tab.page.evaluate('window.__release.forEach((go) => go()); new Promise((r) => setTimeout(r, 400))');
  assert.equal(await tab.page.evaluate('location.pathname'), '/inventory');
  assert.match(await tab.page.title(), /^Inventar · /);
  assert.equal(await tab.page.$('.notes-page, #fab-new-note'), null, 'nothing of the notes page');
});

/** The shift plan could not load, and offers to try again. */
const PLAN_RETRY = '.schedule-body .empty-state[role="alert"] .empty-state__cta';
/** The shift plan with its tab, no longer the error in its place. */
const PLAN = '.schedule-page .schedule-body:not(:has(.empty-state[role="alert"]))';

/** Holds the answers of these addresses in the page until `__letGo()` or `__letAllGo()`; `__asked` names them. */
async function holdAnswers(/** @type {Awaited<ReturnType<typeof app>>} */ tab, /** @type {string[]} */ prefixes) {
  await tab.page.evaluate((starts) => {
    const w = /** @type {any} */ (window);
    const real = window.fetch;
    w.__held = [];
    w.__asked = [];
    w.__letGo = () => Promise.allSettled(w.__held.splice(0).map((/** @type {() => Promise<unknown>} */ go) => go()));
    // An answer can lead to the next question: until nothing is held any more, and then a while.
    w.__letAllGo = async () => {
      for (let quiet = 0; quiet < 3; quiet += 1) {
        if (w.__held.length) { await w.__letGo(); quiet = 0; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    window.fetch = (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!starts.some((prefix) => url.includes(prefix))) return real(input, init);
      w.__asked.push(url.replace(/^.*\/api\/v1/, ''));
      // Asked at once, only the answer is held: letting go does not wait for the network.
      const answer = real(input, init);
      answer.catch(() => {});
      return new Promise((resolve, reject) => {
        w.__held.push(() => answer.then(resolve, reject));
      });
    };
  }, prefixes);
}

// Health and the shift plan write their address once their answers are in: a shorter or an old
// one becomes the one of the open area. The answers come here while the next page is on its way:
// the address is its own already, the page left behind still stands. Once that one is emptied,
// the shift plan fails before it reaches the address, and a case that waits for the new page is
// green without a guard.
for (const { path, holds, frame, when } of [
  { path: '/health', holds: ['/api/v1/health/'], frame: '', when: 'before it draws' },
  { path: '/schedule', holds: ['/api/v1/schedule/'], frame: '', when: 'before it draws' },
  // The frame stands, the open tab waits for answers of its own.
  { path: '/schedule', holds: ['/api/v1/schedule/', '/api/v1/calendar/holidays'], frame: PLAN, when: 'while its tab loads' },
  // The way there ended with the error, so nothing tells the page at once that it is left.
  { path: '/schedule', holds: ['/api/v1/schedule/', '/api/v1/calendar/holidays'], frame: PLAN, when: 'after a retry' },
]) {
  test(`4c: ${path}, left ${when}, keeps off the address of the next page`, async () => {
    const tab = await app();
    await tab.load('/notes');
    const retry = when === 'after a retry';
    if (retry) {
      const TYPES = '/api/v1/schedule/shift-types';
      const types = await tab.page.evaluate((url) => fetch(url).then((answer) => answer.json()), TYPES);
      assert.ok(types.data.length, 'the case is real: without a shift type the plan opens another tab, one that waits for nothing');
      tab.stub('GET', TYPES, { error: 'no' }, 500);
      await tab.go(path);
      await tab.until(`document.querySelector(${JSON.stringify(PLAN_RETRY)})`, 'the error with its retry');
      tab.takeErrors();
      tab.stub('GET', TYPES, types);
    }
    await holdAnswers(tab, holds);
    if (retry) await tab.page.click(PLAN_RETRY);
    else await tab.page.evaluate((to) => { void (/** @type {any} */ (window)).yuvomi.navigate(to); }, path);
    await tab.until('window.__held.length > 0', `${path} to wait for its data`);
    if (frame) {
      await tab.until(`document.querySelector(${JSON.stringify(frame)}) ? window.__held.length > 1 : void window.__letGo()`, `${path} to stand and wait for its tab`);
    }
    await tab.page.evaluate('window.__asked = []; undefined');

    // From here on the network is slow: the module of the next page takes its time.
    await tab.page.emulateNetworkConditions({ latency: 1000, download: -1, upload: -1 });
    await tab.page.evaluate(() => { void (/** @type {any} */ (window)).yuvomi.navigate('/shopping'); });
    await tab.until('location.pathname === "/shopping"', 'the address of the next page');
    if (frame) assert.ok(await tab.page.$(frame), 'the case is real: the page left behind still stands');
    await tab.page.evaluate('window.__letAllGo()');
    await tab.page.emulateNetworkConditions(null);
    await tab.until('document.querySelector(".shopping-page")', 'the next page');
    assert.deepEqual(await tab.page.evaluate('({ address: location.pathname, entry: history.state?.path })'), { address: '/shopping', entry: '/shopping' });
    if (!frame) {
      // The shift plan still finishes its first load (the days of each pattern), then it stops.
      const asked = /** @type {string[]} */ (await tab.page.evaluate('window.__asked'));
      assert.deepEqual(asked.filter((url) => !/^\/schedule\/patterns\/\d+\/days$/.test(url)), [], 'the page left behind opens no area any more');
    }
  });
}

// The router empties the page left behind only with the swap. Until then it is on screen, and
// the next address stands above it.
test('4c: the shift plan, left before its load fails, shows no error on the way to the next page', async () => {
  const tab = await app();
  await tab.load('/notes');
  const TYPES = '/api/v1/schedule/shift-types';
  tab.stub('GET', TYPES, { error: 'no' }, 500);
  await holdAnswers(tab, ['/api/v1/schedule/']);
  await tab.page.evaluate(() => { void (/** @type {any} */ (window)).yuvomi.navigate('/schedule'); });
  await tab.until('window.__held.length > 0', 'the shift plan to wait for its data');
  const asked = /** @type {string[]} */ (await tab.page.evaluate('window.__asked'));
  assert.ok(asked.includes('/schedule/shift-types'), 'the case is real: the answer that fails is one of them');
  await tab.page.emulateNetworkConditions({ latency: 1000, download: -1, upload: -1 });
  await tab.page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__left = document.querySelector('main#main-content')?.lastElementChild;
    void w.yuvomi.navigate('/shopping');
  });
  await tab.until('location.pathname === "/shopping"', 'the address of the next page');
  await tab.page.evaluate('window.__letAllGo()');
  assert.match(tab.takeErrors().join(), /status of 500/, 'the case is real: the load has failed');
  assert.deepEqual(await tab.page.evaluate('({ stands: window.__left.isConnected, drawn: window.__left.textContent.trim() })'), { stands: true, drawn: '' });
  await tab.page.emulateNetworkConditions(null);
  await tab.until('document.querySelector(".shopping-page")', 'the next page');
});

// Replaces: frontend-audit "ein AbortController je Seitenaufbau ... (#976)".
// In part: unknown-route "ein Seitenabbruch ..." (the end, not its reason).
test('4c: whatever a page tied to its lifetime ends when the page is left', async () => {
  const tab = await app();
  await tab.load('/tasks');
  await tab.page.evaluate(() => {
    const add = EventTarget.prototype.addEventListener;
    /** @type {any} */ (window).__lifetimes = new Set();
    EventTarget.prototype.addEventListener = function patched(type, fn, opts) {
      if (typeof opts === 'object' && opts?.signal && !(this instanceof AbortSignal)) /** @type {any} */ (window).__lifetimes.add(opts.signal);
      return add.call(this, type, fn, opts);
    };
  });
  await tab.go('/birthdays');
  const alive = 'window.__tied = window.__tied ?? [...window.__lifetimes].filter((s) => !s.aborted); window.__tied.map((s) => s.aborted)';
  const before = /** @type {boolean[]} */ (await tab.page.evaluate(alive));
  assert.ok(before.length > 0 && before.every((aborted) => !aborted), 'the birthdays page tied listeners to its lifetime');
  await tab.go('/inventory');
  assert.ok((/** @type {boolean[]} */ (await tab.page.evaluate(alive))).every(Boolean), 'all of them ended with the page');
});

// In part: unknown-route "bricht der Verlassen-Schutz ab ..." (the address, not the notice).
test('4c: a page that keeps unsaved work holds the address and itself', async () => {
  const tab = await app();
  await tab.load('/tasks');
  await tab.go('/notes');
  await tab.page.evaluate(`import('/utils/leave-guard.js').then((m) => { window.__asked = 0; window.__release = m.setLeaveGuard(() => { window.__asked += 1; return false; }); })`);
  await tab.page.evaluate(() => /** @type {any} */ (window).yuvomi.navigate('/inventory'));
  assert.equal(await tab.page.evaluate('window.__asked'), 1, 'the page is asked');
  assert.equal(await tab.page.evaluate('location.pathname'), '/notes');
  assert.ok(await tab.page.$('#fab-new-note'), 'the page still stands');
  await tab.page.evaluate('window.__release()');
  await tab.go('/inventory');
});

/**
 * What the service worker sends when a push message is tapped (sw.js), and the answer of the window.
 * @param {Awaited<ReturnType<typeof app>>} tab @param {string} url
 */
const tapPush = (tab, url) => tab.page.evaluate((address) => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (event) => resolve(event.data.ok);
  setTimeout(() => resolve('no answer'), 1000);
  navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'OPEN_PAGE', url: address }, ports: [port2] }));
}), url);

// The reminders do not run for every window (#3834): the answer to the worker does not hang on them.
test('4c: every window answers a tap on a push message, and one without a session leaves the load to the worker', async () => {
  const tab = await app();
  await tab.load('/tasks');
  assert.equal(await tapPush(tab, '/notes'), true, 'an ordinary session');
  await tab.arrived('/notes');

  const me = await tab.page.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
  tab.stub('GET', '/api/v1/auth/me', { ...me, offlineSnapshot: true });
  await tab.load('/tasks');
  assert.equal(await tapPush(tab, '/notes'), true, 'started from the stored state');
  await tab.arrived('/notes');

  tab.stub('GET', '/api/v1/auth/me', { ...me, user: { ...me.user, access_scope: 'split_guest' } });
  await tab.load('/budget');
  assert.equal(await tapPush(tab, '/budget'), true, 'a guest of the shared expenses');

  const out = await app({ signedIn: false });
  await out.load('/login');
  assert.equal(await tapPush(out, '/notes'), false, 'nobody is signed in');
  assert.equal(await out.page.evaluate('location.pathname'), '/login');
});

/**
 * Scrolls the open page down, presses its own entry in the sidebar and tells whether the page stayed.
 * The page gets room below it: how long it is depends on the visits of the current month, and in
 * the first days of a month there was nothing to scroll.
 * @param {Awaited<ReturnType<typeof openRouterApp>>} tab
 */
async function pressOwnEntry(tab) {
  await tab.page.evaluate(() => {
    const room = document.createElement('div');
    room.style.height = '1000px';
    document.querySelector('main#main-content')?.append(room);
  });
  await tab.page.evaluate('window.__page = document.querySelector("main#main-content").firstElementChild; document.querySelector("main#main-content").scrollTop = 120; undefined');
  assert.ok(Number(await tab.page.evaluate('document.querySelector("main#main-content").scrollTop')) > 60, 'scrolled down');
  await tab.page.click('.nav-sidebar [data-route="/housekeeping"]');
  await tab.until('document.querySelector("main#main-content").scrollTop === 0', 'the top');
  return tab.page.evaluate('window.__page === document.querySelector("main#main-content").firstElementChild');
}

test('4b: the entry of the open page leads back to its top and does not load it again', async () => {
  const tab = await app();
  await tab.page.setViewport({ width: 1280, height: 600 });
  await tab.load('/housekeeping');
  assert.equal(await pressOwnEntry(tab), true, 'the same page, not a new one');
});

// The navigation is redrawn on a language switch, a new order or a hidden module; its entries
// are new nodes then, and rows of the page that carry `data-route` stay as they were.
test('4b: a redrawn navigation works like the first one, and the rows of the page keep their own answer', async () => {
  const tab = await app();
  await tab.page.setViewport({ width: 1280, height: 600 });
  await tab.load('/housekeeping');
  const redraw = () => tab.page.evaluate(async () => {
    const shell = await import(/** @type {string} */ ('/shell/modules.js'));
    const old = document.querySelector('.nav-sidebar__items [data-route="/housekeeping"]');
    shell.setModuleOrder(['housekeeping', 'tasks']);
    shell.setModuleOrder(['tasks', 'housekeeping']);
    return old?.isConnected;
  });
  assert.equal(await redraw(), false, 'the entries were replaced');
  assert.equal(await pressOwnEntry(tab), true, 'the entry of the open page leads to its top, it does not load it again');

  const overview = await app();
  await overview.load('/');
  await overview.page.evaluate(async () => {
    const shell = await import(/** @type {string} */ ('/shell/modules.js'));
    shell.setModuleOrder(['housekeeping', 'tasks']);
    shell.setModuleOrder(['tasks', 'housekeeping']);
  });
  await overview.page.$eval('main [data-route][data-object-kind="task"]', (row) => /** @type {HTMLElement} */ (row).click());
  await overview.until(`document.querySelector('${DIALOG}')`, 'the task over the overview');
  await overview.page.evaluate('new Promise((r) => setTimeout(r, 400))');
  assert.equal(await overview.page.evaluate('location.pathname'), '/', 'the overview stays');
});

// The tab bar has one button for the kitchen; it names the tab it leads to.
test('4b: the kitchen button on its own page leads to the top and does not load the page again', async () => {
  const tab = await app({ device: 'mobile' });
  await tab.load('/meals');
  await tab.page.evaluate('window.__page = document.querySelector("main#main-content").firstElementChild; undefined');
  tab.takeRequests();
  await tab.page.click('#kitchen-btn');
  await tab.page.evaluate('new Promise((r) => setTimeout(r, 500))');
  assert.equal(await tab.page.evaluate('window.__page === document.querySelector("main#main-content").firstElementChild'), true);
  // Late reads of the first draw (the badges of the tabs) may still arrive; the page itself asks nothing again.
  assert.deepEqual(tab.takeRequests().filter((r) => r.includes('/api/v1/meals')), []);
});

// Replaces: module-write-access "`n` im Router ...".
test('4b: a module without access is in no navigation, one to read has no page button', async () => {
  const tab = await app();
  await tab.load('/tasks');
  const me = await tab.page.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
  assert.ok(routes(await tab.read(SIDEBAR)).includes('/budget'), 'the seed account sees the budget');
  me.user.role = 'member';
  me.permissions = { admin: false, modules: { budget: 'none', notes: 'read' }, widgets: {}, capabilities: {} };
  tab.stub('GET', '/api/v1/auth/me', me);
  await tab.load('/notes');
  assert.ok(!routes(await tab.read(SIDEBAR)).includes('/budget'), 'no entry for a module without access');
  assert.equal(await tab.page.$$eval('.page-fab', (fabs) => fabs.filter((f) => f.checkVisibility()).length), 0, 'nothing to add in a module one may only read');
  // The button is in the page and only hidden by CSS, so its key must not press it either (#1265).
  assert.equal(await tab.page.$$eval('.page-fab', (fabs) => fabs.length), 1);
  await tab.page.evaluate(`window.__pressed = 0; document.addEventListener('click', (e) => { if (e.target.closest?.('.page-fab')) window.__pressed += 1; }, true)`);
  await tab.press('n');
  assert.equal(await tab.page.evaluate('window.__pressed'), 0, 'nor does its key reach the hidden button');
  await tab.go('/tasks');
  assert.equal((await tab.read('.page-fab')).length, 1, 'elsewhere the button is back');
});

// Replaces: frontend-audit "der popstate-Handler fragt zuerst ... (#871)".
test('4c: Back closes an open search first, the page behind it only with the next step', async () => {
  const tab = await app({ device: 'mobile' });
  await tab.load('/tasks');
  await tab.go('/notes');
  await tab.page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    w.__page = document.querySelector('main#main-content')?.firstElementChild;
    (await import(/** @type {string} */ ('/shell/navigation.js'))).openSearch();
  });
  await tab.until(`document.querySelector('${PALETTE}')`, 'the search');
  await tab.page.evaluate('history.back()');
  await tab.until(`!document.querySelector('${PALETTE}')`, 'the search to close');
  assert.equal(await tab.page.evaluate('location.pathname'), '/notes', 'still on the page');
  // A redraw would follow within the frames after the step.
  await tab.page.evaluate('new Promise((r) => setTimeout(r, 400))');
  assert.equal(await tab.page.evaluate('window.__page === document.querySelector("main#main-content").firstElementChild'), true, 'and it was not drawn again');
  await tab.page.evaluate('history.back()');
  await tab.arrived('/tasks');
});

// ---------------------------------------------------------------------------
// 4d: the entry and its contract
// ---------------------------------------------------------------------------

/** The two functions third-party modules may count on (MODULES.md, "Talking to the app"). */
const PROMISED = ['navigate', 'showToast'];

test('4d: window.yuvomi and its old name window.oikos are one frozen object: two promised functions, the others warn', async () => {
  const tab = await app();
  /** @type {string[]} */
  const warnings = [];
  tab.page.on('console', (msg) => { if (msg.text().includes('window.yuvomi.')) warnings.push(msg.text()); });
  await tab.load('/notes');
  await tab.go('/tasks');
  await tab.go('/notes');
  const contract = await tab.page.evaluate(() => {
    const own = /** @type {any} */ (window).yuvomi;
    return {
      alias: /** @type {any} */ (window).oikos === own, frozen: Object.isFrozen(own), names: Object.keys(own).sort(),
      functions: Object.values(own).every((v) => typeof v === 'function'),
    };
  });
  // The names beside the promised two leave with RETIRED_GLOBALS_END (public/shell/module-app.ts).
  assert.deepEqual(contract, {
    alias: true, frozen: true, functions: true,
    names: ['applyTheme', 'clearSession', 'feedbackScope', 'invalidateModuleCounts', 'isModuleDisabled', 'moduleOrder', 'navigate',
      'openSearch', 'primeModuleCountsFrom', 'refreshThirdPartyModules', 'replacePageFab', 'restoreThemeColor', 'setDisabledModules',
      'setHiddenModules', 'setMobileNavOrder', 'setModuleOrder', 'setThemeColor', 'showToast', 'takeStartPreferences'],
  });
  assert.deepEqual(warnings, [], 'the app itself uses none of the retired ones');
  assert.equal(await tab.page.evaluate(() => /** @type {any} */ (window).oikos.isModuleDisabled('tasks')), false, 'a retired one still answers');
  await tab.page.evaluate(() => /** @type {any} */ (window).yuvomi.isModuleDisabled('tasks'));
  assert.equal(warnings.length, 1, 'and says so once');
});

test('4d: the page of a third-party module gets context.app: it moves without a load, and its late success stays out of the next page', async () => {
  const tab = await app();
  const ENTRY = '/api/v1/modules/assets/app-probe/index.js';
  tab.stub('GET', '/api/v1/modules', { data: [{
    id: 'app-probe', name: 'Probe', version: '1.0.0', enabled: true, status: 'enabled', icon: 'box', accent: '#6366F1',
    page: { composition: 'reading', width: 'reading', navigation: 'standard', responsive: 'standard' },
    route: { path: '/m/app-probe', entry: ENTRY, style: null }, menu: { show: true, label: 'Probe', icon: 'box', order: 100 },
  }] });
  tab.stubScript(ENTRY, `export function render(container, context) {
    window.__probe = context;
    const title = document.createElement('h1');
    title.textContent = 'Probe';
    container.replaceChildren(title);
  }`);
  await tab.load('/m/app-probe');
  const got = await tab.page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__sameDocument = true;
    return { keys: Object.keys(w.__probe).sort(), app: Object.keys(w.__probe.app).sort(), frozen: Object.isFrozen(w.__probe.app) };
  });
  assert.deepEqual(got, { keys: ['app', 'page', 'signal', 'user'], app: PROMISED, frozen: true });

  const toasts = () => tab.page.$$eval('.toast-container .toast', (all) => all.map((el) => el.textContent?.trim()));
  await tab.page.evaluate(() => /** @type {any} */ (window).__probe.app.showToast('In the module', 'success'));
  assert.deepEqual(await toasts(), ['In the module']);

  await tab.page.evaluate(() => { void /** @type {any} */ (window).__probe.app.navigate('/notes'); });
  await tab.until('location.pathname === "/notes" && !document.querySelector(".extension-page")', 'the notes instead of the module');
  assert.equal(await tab.page.evaluate(() => /** @type {any} */ (window).__sameDocument), true, 'the app was not loaded again');
  // One after the other: a new toast takes the place of the one before it and would hide it here.
  await tab.page.evaluate(() => /** @type {any} */ (window).__probe.app.showToast('Late success', 'success'));
  assert.deepEqual(await toasts(), []);
  await tab.page.evaluate(() => /** @type {any} */ (window).__probe.app.showToast('Late error', 'danger'));
  assert.deepEqual(await toasts(), ['Late error']);
});

/**
 * Puts the shell's own request for the counts into the hand of the case. On the overview the
 * shell leaves /dashboard to the page and looks again after 1500 ms (public/router.ts,
 * refreshModuleCountsUnlessPageProvides). The page hands its answer over once the weather and
 * the preferences are there too; on a slow runner that took longer, and the shell asked a
 * second time, as it should (main and #3491 red, 22 Dec 2026). So this timer waits for
 * `fallback()` instead of the clock.
 * @param {Awaited<ReturnType<typeof app>>} tab
 * @param {{ holdAnswer?: boolean }} [opts] `holdAnswer`: the first /dashboard, the one of the page, gets no answer
 */
async function holdCountsFallback(tab, { holdAnswer = false } = {}) {
  const run = await holdTimers(tab, 1500);
  await tab.page.evaluateOnNewDocument((hold) => {
    if (!hold) return;
    const real = window.fetch;
    let first = true;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname !== '/api/v1/dashboard' || !first) return real(input, init);
      first = false;
      // The request leaves, only its answer never arrives.
      return real(input, init).then(() => new Promise(() => {}));
    };
  }, holdAnswer);
  /** Lets the shell look now, and gives a request time to leave. */
  return async function fallback() {
    assert.ok(await run() > 0, 'the case is real: the shell had set its timer');
    await tab.page.evaluate('new Promise((r) => setTimeout(r, 300))');
  };
}

const countsAsked = (/** @type {string[]} */ asked) => asked.filter((r) => r.replace(/\?.*/, '') === 'GET /api/v1/dashboard').length;

// Replaces: start-handoff "the dashboard takes the preferences ...".
// In part: start-handoff "syncPreferencesOnce ..." (each request once, not side by side).
test('4d: the start asks for version, session and preferences once each, and the overview takes them over', async () => {
  const tab = await app();
  const fallback = await holdCountsFallback(tab);
  await tab.load('/');
  // The page has drawn its answer and handed the counts over: the shell finds them.
  await fallback();
  const asked = tab.takeRequests();
  for (const path of ['/version', '/auth/me', '/preferences', '/dashboard']) {
    assert.equal(asked.filter((r) => r.replace(/\?.*/, '') === `GET /api/v1${path}`).length, 1, `${path} once in: ${asked.join(', ')}`);
  }
});

test('4d: an overview without an answer leaves the shell to ask for its counts itself', async () => {
  const tab = await app();
  const fallback = await holdCountsFallback(tab, { holdAnswer: true });
  await tab.page.bringToFront();
  await tab.page.goto(`${harness.baseUrl}/`, { waitUntil: 'domcontentloaded' });
  await tab.until('document.querySelector(".nav-sidebar [data-route]")', 'the shell');
  /** @type {string[]} */
  const asked = [];
  for (let tries = 0; !countsAsked(asked) && tries < 100; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    asked.push(...tab.takeRequests());
  }
  assert.equal(countsAsked(asked), 1, 'the page asked and waits');
  await fallback();
  assert.equal(countsAsked(tab.takeRequests()), 1, 'now the shell asks, once');
});

// ---------------------------------------------------------------------------
// One document belongs to one account: another one starts with a fresh page load
// ---------------------------------------------------------------------------

const LOGOUT = '.nav-account__logout';

/** Another member of the household, as the server answers for it. */
const OTHER = { id: 9902, username: 'bea', display_name: 'Bea Muster', role: 'member', access_scope: 'household' };

/** @param {Awaited<ReturnType<typeof app>>} tab @param {string} path */
const answerOf = (tab, path) => tab.page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path);

/**
 * A tab of the signed-in account on the overview, marked so that a fresh load shows. The sessions
 * are stubs: the one of the suite lives on.
 */
async function sharedTab() {
  const tab = await app();
  // The tour would open over the overview.
  await tab.page.evaluateOnNewDocument(() => { try { localStorage.setItem('yuvomi-onboarded', '1'); } catch { /* opaque origin */ } });
  await tab.load('/');
  const me = await answerOf(tab, '/auth/me');
  await mark(tab);
  return { tab, me };
}

/** @param {Awaited<ReturnType<typeof app>>} tab */
const mark = (tab) => tab.page.evaluate(() => { /** @type {any} */ (window).__sameDocument = true; });
/** @param {Awaited<ReturnType<typeof app>>} tab */
const sameDocument = (tab) => tab.page.evaluate(() => /** @type {any} */ (window).__sameDocument === true);

/** @param {Awaited<ReturnType<typeof app>>} tab */
function noSession(tab) {
  tab.stub('GET', '/api/v1/auth/me', { error: 'Not authenticated.', code: 401 }, 401);
}

/** The form of the sign-in page stands. @param {Awaited<ReturnType<typeof app>>} tab */
async function onSignIn(tab) {
  await tab.until("location.pathname === '/login' && document.querySelector('#username')?.checkVisibility()", 'the sign-in page');
}

/** @param {Awaited<ReturnType<typeof app>>} tab */
async function signOut(tab) {
  tab.stub('POST', '/api/v1/auth/logout', { ok: true });
  await tab.page.waitForSelector('.nav-sidebar__account-trigger', { visible: true });
  await tab.page.click('.nav-sidebar__account-trigger');
  await tab.page.waitForSelector(LOGOUT, { visible: true });
  await tab.page.click(LOGOUT);
  await tab.until(`document.querySelector('${DIALOG}')`, 'the question');
  noSession(tab);
  await clickPastDeadTime(tab.page, `${DIALOG} #confirm-modal-ok`);
  await onSignIn(tab);
}

/** The session ends by itself: the next request of the page is refused. @param {Awaited<ReturnType<typeof app>>} tab */
async function sessionEnds(tab) {
  noSession(tab);
  tab.stub('GET', '/api/v1/notes', { error: 'Not authenticated.', code: 401 }, 401);
  await tab.page.evaluate(() => { void /** @type {any} */ (window).yuvomi.navigate('/notes'); });
  await onSignIn(tab);
  tab.takeErrors(); // the refused request, as the browser logs it
  tab.stub('GET', '/api/v1/notes', { data: [] }); // refused once, not for whoever signs in next
}

/**
 * Whose session the server knows from here on.
 * @param {Awaited<ReturnType<typeof app>>} tab @param {any} me the answer of `/auth/me` @param {object} [user]
 */
function sessionOf(tab, me, user) {
  const answer = user ? { ...me, user: { ...me.user, ...user } } : me;
  tab.stub('GET', '/api/v1/auth/me', answer);
  tab.stub('POST', '/api/v1/auth/login', answer);
  return answer;
}

/** Types name and password. @param {Awaited<ReturnType<typeof app>>} tab */
async function fillIn(tab) {
  await tab.page.waitForSelector('#username', { visible: true });
  await tab.page.type('#username', 'bea');
  await tab.page.type('#password', 'a-password');
}

/** Types name and password and sends the form. @param {Awaited<ReturnType<typeof app>>} tab */
async function signIn(tab) {
  await fillIn(tab);
  await tab.page.keyboard.press('Enter');
}

/**
 * Where a button stands. Asked before the form is sent: while a document is on its way, the browser
 * answers no question about the page, but clicks and keys still reach it.
 * @param {Awaited<ReturnType<typeof app>>} tab @param {string} selector
 */
const centre = (tab, selector) => tab.page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });

/** The text of the page. @param {Awaited<ReturnType<typeof app>>} tab */
const pageText = (tab) => tab.page.$eval('main#main-content', (main) => main.textContent ?? '');

/** The two pages that write a late answer into what is on screen: what they ask, and one value per account. */
const LATE_PAGES = [
  {
    // Entering Health reads all areas from one request (#2360).
    path: '/health', asks: '/health/summary', texts: ['95,5', '72,5'],
    /** @param {any} real @param {number} which */
    body: (real, which) => ({ ...real, data: { ...real.data, vitals: [{ ...real.data.vitals.find((/** @type {any} */ v) => v.type === 'weight'), id: 9000 + which, measured_at: new Date().toISOString(), value: [95.5, 72.5][which], value_num: [95.5, 72.5][which] }] } }),
  },
  {
    path: '/contacts', asks: '/contacts', texts: ['Adawert', 'Beawert'],
    /** @param {any} real @param {number} which */
    body: (real, which) => ({ ...real, data: [{ ...real.data[0], id: 9000 + which, has_photo: false, family_avatar_data: null, name: ['Adawert', 'Beawert'][which], display_name: ['Adawert', 'Beawert'][which], first_name: '', last_name: ['Adawert', 'Beawert'][which] }] }),
  },
];

for (const { path, asks, texts, body } of LATE_PAGES) {
  test(`account: what was still loading on ${path} for one account never shows for the next`, async () => {
    const { tab, me } = await sharedTab();
    const real = await answerOf(tab, asks);
    // Contacts opens the first one beside the list on a wide screen, and asks for it by itself.
    for (const which of [0, 1]) tab.stub('GET', `/api/v1${asks}/${9000 + which}`, { data: body(real, which).data[0] });
    const first = tab.hold('GET', `/api/v1${asks}`);
    await tab.page.evaluate((target) => { void /** @type {any} */ (window).yuvomi.navigate(target); }, path);
    await tab.until(`location.pathname === ${JSON.stringify(path)}`, `the address ${path}`);
    for (let i = 0; i < 100 && !first.asked(); i += 1) await new Promise((r) => { setTimeout(r, 50); });
    assert.ok(first.asked() > 0, 'the page of the first account asks');
    await signOut(tab);
    sessionOf(tab, me, OTHER);
    const second = tab.hold('GET', `/api/v1${asks}`);
    await signIn(tab);
    // The address is '/' before the load begins, with the sign-in page still in sight: until the
    // document has changed, that counts as an arrival.
    await tab.until('!window.__sameDocument', 'a fresh load');
    await tab.arrived('/');
    await tab.page.evaluate((target) => { void /** @type {any} */ (window).yuvomi.navigate(target); }, path);
    await tab.until(`location.pathname === ${JSON.stringify(path)}`, `the address ${path}`);
    for (let i = 0; i < 100 && !second.asked(); i += 1) await new Promise((r) => { setTimeout(r, 50); });
    assert.ok(second.asked() > 0, 'the page of the second account asks');
    await second.answer(body(real, 1));
    await tab.until(`document.querySelector('main#main-content')?.textContent.includes(${JSON.stringify(texts[1])})`, 'the value of the second account');
    // Asked in the document of the first account: a fresh load cancelled it, nobody takes it.
    await first.answer(body(real, 0));
    await new Promise((r) => { setTimeout(r, 500); });
    const text = await pageText(tab);
    assert.ok(!text.includes(texts[0]), 'nothing of the first account');
    assert.ok(text.includes(texts[1]), 'the second account keeps its own');
  });
}

for (const [way, leave, before] of /** @type {const} */ ([['signing out', signOut, '/'], ['the end of the session', sessionEnds, '/notes']])) {
  test(`account: after ${way} another account starts with a fresh load, the same one does not`, async () => {
    const { tab, me } = await sharedTab();
    await leave(tab);
    sessionOf(tab, me);
    await signIn(tab);
    await tab.arrived('/');
    assert.equal(await sameDocument(tab), true, 'the same account goes on in the page it had');
    await leave(tab);
    sessionOf(tab, me, OTHER);
    await signIn(tab);
    await tab.until('!window.__sameDocument', 'a fresh load');
    await tab.arrived('/');
    assert.ok((await tab.read('.nav-sidebar__account-trigger')).some((el) => /Bea Muster/.test(`${el.text} ${el.label}`)), 'the account row names the new account');
    // The addresses of the first account are still behind Back. They belong to the new document as
    // well: no browser brings the old one back from its cache.
    await mark(tab);
    await tab.page.goBack();
    await tab.arrived(before);
    assert.equal(await sameDocument(tab), true, 'Back stays in the new document');
    assert.ok((await tab.read('.nav-sidebar__account-trigger')).some((el) => /Bea Muster/.test(`${el.text} ${el.label}`)), 'Back stays with the new account');
  });
}

test('account: signed in elsewhere as another account, the tab left on the sign-in page starts afresh', async () => {
  const { tab, me } = await sharedTab();
  await sessionEnds(tab);
  sessionOf(tab, me, OTHER);
  await tab.page.evaluate(() => { void /** @type {any} */ (window).yuvomi.navigate('/tasks'); });
  await tab.until('!window.__sameDocument', 'a fresh load');
  await tab.arrived('/tasks');
});

test('account: the first sign-in of a page loads nothing twice', async () => {
  const { tab, me } = await sharedTab();
  noSession(tab);
  await tab.load('/login');
  await mark(tab);
  sessionOf(tab, me, OTHER);
  await signIn(tab);
  await tab.arrived('/');
  assert.equal(await sameDocument(tab), true);
});

test('account: a start from the stored state of one account gives way to the session of another', async () => {
  const { tab, me } = await sharedTab();
  const dialogs = /** @type {string[]} */ ([]);
  tab.page.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.accept(); });
  tab.stub('GET', '/api/v1/auth/me', { ...me, offlineSnapshot: true });
  await tab.load('/settings/personal/account?from=menu');
  await mark(tab);
  // Unsaved input of the first account: neither kept nor asked about.
  const field = 'main#main-content form input[type="text"]:not([readonly]):not([disabled])';
  await tab.page.waitForSelector(field, { visible: true });
  await tab.page.type(field, 'x');
  sessionOf(tab, me, OTHER);
  await tab.page.evaluate(() => { window.dispatchEvent(new Event('online')); });
  await tab.until('!window.__sameDocument', 'a fresh load');
  await tab.arrived('/settings/personal/account');
  assert.equal(await tab.page.evaluate('location.search'), '?from=menu', 'the address keeps its query');
  assert.deepEqual(dialogs, [], 'no question of the browser');
});

/**
 * A page of the first account from the stored state, and the moment before the fresh load stands
 * still once another account is confirmed: the offline cache hangs and its deadline waits for the
 * case. The page still answers then, which it does not while the new document is on its way.
 * @param {string} path
 */
async function heldHandover(path) {
  const { tab, me } = await sharedTab();
  const asked = /** @type {string[]} */ ([]);
  tab.page.on('dialog', (dialog) => { asked.push(dialog.type()); void dialog.accept(); });
  tab.stub('GET', '/api/v1/auth/me', { ...me, offlineSnapshot: true });
  await tab.page.evaluateOnNewDocument(() => { CacheStorage.prototype.keys = () => new Promise(() => {}); });
  const deadline = await holdTimers(tab, 2000);
  await tab.load(path);
  await mark(tab);
  return {
    tab,
    async confirmOther() {
      sessionOf(tab, me, OTHER);
      await tab.page.evaluate(() => { window.dispatchEvent(new Event('online')); });
      await tab.until('document.querySelector("#app").inert', 'the old page gives way');
    },
    openLayers: () => tab.page.$$eval('dialog[open], [popover]:popover-open', (all) => all.length),
    /** @param {string} lands */
    async finish(lands) {
      await deadline();
      await tab.until('!window.__sameDocument', 'a fresh load');
      await tab.arrived(lands);
      assert.deepEqual(asked, [], 'no question of the browser');
    },
  };
}

test('account: a dialog the first account left open is gone before the next one could save it', async () => {
  const { tab, confirmOther, openLayers, finish } = await heldHandover('/notes');
  tab.stub('POST', '/api/v1/notes', { data: { id: 9001 } }, 201);
  await tab.press('n');
  const title = `${DIALOG} #note-title`;
  await tab.page.waitForSelector(title, { visible: true });
  await tab.page.type(`${DIALOG} #note-content`, 'Adawert');
  await tab.page.type(title, 'Adawert');
  const save = await centre(tab, `${DIALOG} #note-modal-save`);
  await confirmOther();
  tab.takeRequests();
  const left = await openLayers();
  await tab.page.keyboard.press('Enter');
  await tab.page.mouse.click(save.x, save.y);
  await new Promise((r) => { setTimeout(r, 200); });
  const sent = tab.takeRequests().filter((r) => !r.startsWith('GET '));
  assert.deepEqual({ left, sent }, { left: 0, sent: [] }, 'nothing open is left, neither click nor Enter saves');
  await finish('/notes');
});

test('account: a dialog the first account was still waiting for never opens', async () => {
  const { tab, confirmOther, openLayers, finish } = await heldHandover('/');
  const categories = tab.hold('GET', '/api/v1/notes/categories');
  await tab.page.click('#fab-main');
  await tab.page.waitForSelector('[data-new-route="/notes"]', { visible: true });
  await tab.page.click('[data-new-route="/notes"]');
  for (let i = 0; i < 100 && !categories.asked(); i += 1) await new Promise((r) => { setTimeout(r, 50); });
  assert.ok(categories.asked() > 0, 'the dialog waits for its answer');
  await confirmOther();
  assert.ok(await categories.answer({ data: [], meta: {} }) > 0, 'the old page still takes the answer');
  await new Promise((r) => { setTimeout(r, 500); });
  assert.equal(await openLayers(), 0);
  await finish('/');
});

test('account: a page the first account was on the way to is not drawn any more', async () => {
  const { tab, confirmOther, finish } = await heldHandover('/notes');
  const style = tab.hold('GET', '/styles/contacts.css');
  await tab.page.evaluate(() => { void /** @type {any} */ (window).yuvomi.navigate('/contacts'); });
  for (let i = 0; i < 100 && !style.asked(); i += 1) await new Promise((r) => { setTimeout(r, 50); });
  assert.ok(style.asked() > 0, 'the page is loading');
  await confirmOther();
  await style.pass();
  await new Promise((r) => { setTimeout(r, 500); });
  assert.equal(await tab.page.$eval('#app', (el) => el.children.length), 0, 'nothing of the first account comes back');
  await finish('/contacts');
});

/** The three ways to sign in on the page; `go` sends, and returns where its button stands. */
const WAYS = [
  {
    name: 'password', sends: '/api/v1/auth/login',
    /** @param {Awaited<ReturnType<typeof app>>} tab */
    async go(tab) {
      await fillIn(tab);
      const at = await centre(tab, '#auth-btn');
      await tab.page.keyboard.press('Enter');
      return at;
    },
  },
  {
    name: 'second factor', sends: '/api/v1/auth/2fa/verify',
    /** @param {Awaited<ReturnType<typeof app>>} tab @param {object} answer */
    async go(tab, answer) {
      tab.stub('POST', '/api/v1/auth/login', { twoFactorRequired: true, recoveryAvailable: false });
      tab.stub('POST', '/api/v1/auth/2fa/verify', answer);
      await signIn(tab);
      await tab.page.waitForSelector('#two-factor-code');
      await tab.page.type('#two-factor-code', '123456');
      const at = await centre(tab, '#two-factor-btn');
      await tab.page.keyboard.press('Enter');
      return at;
    },
  },
  {
    name: 'passkey', sends: '/api/v1/auth/passkeys/login/verify',
    /** @param {Awaited<ReturnType<typeof app>>} tab @param {object} answer */
    async go(tab, answer) {
      tab.stub('POST', '/api/v1/auth/passkeys/login/options', { data: { challenge: 'AAAA' } });
      tab.stub('POST', '/api/v1/auth/passkeys/login/verify', answer);
      await tab.page.evaluate(() => {
        const bytes = new Uint8Array([1]).buffer;
        navigator.credentials.get = async () => /** @type {any} */ ({
          id: 'AQ', rawId: bytes, type: 'public-key', getClientExtensionResults: () => ({}),
          response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null },
        });
      });
      await tab.page.waitForSelector('#passkey-login:not([disabled])', { visible: true });
      const at = await centre(tab, '#passkey-login');
      await tab.page.click('#passkey-login');
      return at;
    },
  },
];

for (const { name, sends, go } of WAYS) {
  test(`account: until the fresh page stands, the sign-in page sends nothing again (${name})`, async () => {
    const { tab, me } = await sharedTab();
    if (name === 'passkey') tab.stub('GET', '/api/v1/auth/passkeys/config', { data: { enabled: true, login_enabled: true } });
    await signOut(tab);
    const answer = sessionOf(tab, me, OTHER);
    const page = tab.hold('GET', '/');
    const at = await go(tab, answer);
    for (let i = 0; i < 100 && !page.asked(); i += 1) await new Promise((r) => { setTimeout(r, 50); });
    assert.equal(page.asked(), 1, 'the fresh page is asked for');
    tab.takeRequests();
    await tab.page.mouse.click(at.x, at.y);
    await tab.page.keyboard.press('Enter');
    await new Promise((r) => { setTimeout(r, 200); });
    assert.deepEqual(tab.takeRequests().filter((r) => r === `POST ${sends}` || r.startsWith('POST /api/v1/auth/')), [], 'neither click nor Enter sends');
    await page.pass();
    await tab.until('!window.__sameDocument', 'the fresh page');
    await tab.arrived('/');
  });
}

// #3737: rotating from landscape back to portrait on a later bottom-nav tab must not widen the
// layout viewport or leave Blink zoomed out while the tab indicator still sits at its landscape x.
test('4b: rotating back from landscape to portrait keeps the mobile viewport at scale 1 (#3737)', async () => {
  const portrait = { width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 };
  const landscape = { width: 915, height: 412, isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 };
  const measure = () => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    scale: window.visualViewport?.scale ?? 1,
    navOverflowX: (() => {
      const nav = document.querySelector('.nav-bottom');
      return nav ? getComputedStyle(nav).overflowX : null;
    })(),
    navOverflowY: (() => {
      const nav = document.querySelector('.nav-bottom');
      return nav ? getComputedStyle(nav).overflowY : null;
    })(),
  });

  for (const route of ['/tasks', '/settings']) {
    const tab = await app({ device: 'mobile' });
    await tab.page.setViewport(portrait);
    await tab.load(route);
    // Ensure the indicator has been positioned at the portrait tab before rotating.
    await tab.until(
      '(() => { const i = document.querySelector(".nav-bottom__indicator"); return Boolean(i && i.dataset.placed === "1" && i.getBoundingClientRect().right <= 412); })()',
      `the portrait tab indicator on ${route}`,
    );

    await tab.page.setViewport(landscape);
    // Wait until the indicator moves past the portrait width in landscape so the test actually
    // exercises the transient overflow condition on rotation back to portrait.
    await tab.until(
      '(() => { const i = document.querySelector(".nav-bottom__indicator"); return Boolean(i && i.getBoundingClientRect().right > 412); })()',
      `the landscape tab indicator past 412px on ${route}`,
    );

    await tab.page.setViewport(portrait);
    const immediate = await tab.page.evaluate(measure);
    assert.deepEqual(
      { innerWidth: immediate.innerWidth, scrollWidth: immediate.scrollWidth, scale: immediate.scale },
      { innerWidth: 412, scrollWidth: 412, scale: 1 },
      `${route}: rotating back to portrait must not expand scrollWidth or zoom out`,
    );
    assert.equal(immediate.navOverflowX, 'clip', `${route}: .nav-bottom clips horizontal overflow`);
    assert.equal(immediate.navOverflowY, 'visible', `${route}: .nav-bottom keeps vertical shadows unclipped`);

    await tab.until(
      '(() => { const i = document.querySelector(".nav-bottom__indicator"); return Boolean(i && i.getBoundingClientRect().right <= 412); })()',
      `the portrait tab indicator to settle on ${route}`,
    );
    const settled = await tab.page.evaluate(measure);
    assert.deepEqual(
      { innerWidth: settled.innerWidth, scrollWidth: settled.scrollWidth, scale: settled.scale },
      { innerWidth: 412, scrollWidth: 412, scale: 1 },
      `${route}: settled portrait viewport stays at scale 1`,
    );
  }
});
