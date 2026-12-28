/**
 * Module: behaviour tests of a settings sheet while it comes (Phase 4, R1 3a)
 * Purpose: what a person sees between two pages of the settings - the busy state,
 *          the skeleton, the order in which sections appear, the wait that ends, the
 *          motion of a change - and what a sheet keeps: open input, the preferences
 *          read once, the marks. Where a sheet leads is test/test-settings-ways-browser.js,
 *          the frame itself test/test-settings-shell-browser.js; each suite starts its own
 *          server (300 requests a minute).
 *
 * Replaces, in test-settings-navigation.js: the frame part of "die Modul-Optionen sind
 * aufgeloest: jeder Teil steht im Blatt seines Moduls", "ungespeicherte Eingaben gehen
 * beim Blattwechsel nicht still verloren", "der Blattwechsel zeigt einen Ladezustand statt
 * eines leeren Kastens", the frame part of "die Shell wartet hoechstens eine Frist auf ihre
 * Abschnitte", "R14: ein Blattwechsel blendet das neue Blatt ein" and "R19: jede Marke der
 * Einstellungsliste ist eine gefuellte Kachel, ohne Modul im Einstellungsgrau"; in
 * test-frontend-audit.js the frame part of "Settings-Blaetter lesen und schreiben
 * Preferences ueber den geteilten Cache" and of "R16/R24: das Einstellungsblatt hat eine
 * Stufenleiter"; in test-motion.js the settings part of "swapRegion D1" and of "R18:
 * Drill-down gleitet mit Richtung"; in test-skeleton-utils.js "die Einstellungs-Shell
 * legt ihr Skelett ueber placeSkeletonUntilContent". The case of an extension module drew the frame on
 * test/mini-dom.js (test-settings-navigation.js, "extension settings sheet renders each
 * section once inside its scope block"), where lit-html does not run.
 *
 * Dependencies: test/settings-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSettingsPage } from './settings-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */
let settings;
/** The same page on a phone, where list and sheet take each other's place. */
/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */
let phone;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  settings = await openSettingsPage(harness, { device: 'desktop' });
  phone = await openSettingsPage(harness, { device: 'mobile' });
}, { timeout: 120_000 });

afterEach(async () => {
  for (const frame of [settings, phone]) {
    await frame.clear();
    assert.deepEqual(frame.takeErrors(), [], 'the page reported errors');
  }
}, HOOK);

// The pages go with their browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const ACCOUNT_SHEET = '/settings/personal/account';
/** Three sections: the first two need the preferences, only the last the CalDAV accounts. */
const TASKS_SHEET = '/settings/modules/tasks';
const FIRST = 'settings-section-personal-tasks';
const SECOND = 'settings-section-options-tasks';
const THIRD = 'settings-section-sync-reminders';

/** The sheet while it loads: which sections show, and where a skeleton stands. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function loadState(frame) {
  return frame.page.evaluate(() => {
    const leaf = /** @type {HTMLElement} */ (document.querySelector('.settings-leaf'));
    const hosts = [...leaf.querySelectorAll('[id^="settings-section-"]')];
    const skeletons = [...leaf.querySelectorAll('.skeleton-list, .skeleton')].filter((el) => !el.parentElement?.closest('.skeleton-list, .skeleton'));
    return {
      busy: leaf.getAttribute('aria-busy'),
      shown: hosts.filter((el) => getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).position !== 'absolute').map((el) => el.id),
      drawn: hosts.filter((el) => [...el.children].some((child) => !child.matches('.skeleton-list, .skeleton'))).map((el) => el.id),
      scopes: [...leaf.querySelectorAll('section[aria-labelledby] > h2')].filter((el) => getComputedStyle(el).visibility === 'visible').map((el) => el.textContent.trim()),
      // Inside a section, or in front of the one that comes next.
      skeletons: skeletons.map((el) => {
        const inside = el.closest('[id^="settings-section-"]');
        if (inside) return `in ${inside.id}`;
        const next = el.nextElementSibling;
        return `before ${next?.id || next?.querySelector('[id^="settings-section-"]')?.id}`;
      }),
    };
  });
}

/** Waits until `id` has drawn its content, shown or not. @param {string} id */
function drawnIn(id) {
  return settings.page.waitForFunction((host) => [...(document.getElementById(host)?.children ?? [])].some((el) => !el.matches('.skeleton-list, .skeleton')), { polling: 50, timeout: 3000 }, id);
}

test('a sheet that takes long is busy at once and shows a skeleton only after a moment', async () => {
  await settings.page.evaluate(() => {
    const seen = /** @type {Record<string, number>} */ ({});
    /** @type {any} */ (window).__seen = seen;
    const look = () => {
      if (document.querySelector('.settings-leaf[aria-busy="true"]')) seen.busy ??= performance.now();
      if (document.querySelector('.settings-leaf .skeleton')) seen.skeleton ??= performance.now();
    };
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    /** @type {any} */ (window).__stopSeeing = () => observer.disconnect();
  });
  await settings.hold('/preferences');
  const drawn = settings.draw(TASKS_SHEET, { waitFor: '.settings-leaf' });
  try {
    await settings.page.waitForSelector('.settings-leaf .skeleton', { timeout: 3000 });
    const seen = await settings.page.evaluate(() => /** @type {any} */ (window).__seen);
    assert.ok(seen.skeleton - seen.busy >= 100, `a sheet that comes quickly must not flash (${Math.round(seen.skeleton - seen.busy)} ms)`);
    const waiting = await loadState(settings);
    assert.equal(waiting.busy, 'true');
    assert.deepEqual(waiting.skeletons, [`before ${FIRST}`], 'one, where the first section will stand');
    await settings.release();
    await drawn;
    const done = await loadState(settings);
    assert.deepEqual([done.busy, done.skeletons], [null, []], 'both go with the last section');
    assert.deepEqual(done.shown, [FIRST, SECOND, THIRD]);
  } finally {
    await settings.release();
    await drawn;
    await settings.page.evaluate(() => /** @type {any} */ (window).__stopSeeing());
  }
});

test('sections appear whole and from the top; the skeleton moves to the first one still missing', async () => {
  // The last section is ready, the first is not: nothing may appear below a gap.
  await settings.hold('/preferences');
  let drawn = settings.draw(TASKS_SHEET, { waitFor: '.settings-leaf' });
  try {
    await settings.page.waitForSelector('.settings-leaf .skeleton', { timeout: 3000 });
    await drawnIn(THIRD);
    const gap = await loadState(settings);
    assert.deepEqual(gap.drawn, [THIRD], 'the case is real: the last one has its content');
    assert.deepEqual([gap.shown, gap.scopes], [[], []], 'and waits for those above it, headings too');
  } finally {
    await settings.release();
    await drawn;
  }
  await settings.clear();

  // The other way round: what is ready at the top shows at once.
  await settings.hold('/calendar/caldav/accounts');
  drawn = settings.draw(TASKS_SHEET, { waitFor: '.settings-leaf' });
  try {
    await settings.page.waitForFunction((id) => document.querySelector('.settings-leaf .skeleton') && getComputedStyle(/** @type {Element} */ (document.getElementById(id))).visibility === 'visible', { polling: 50, timeout: 3000 }, SECOND);
    const rest = await loadState(settings);
    assert.deepEqual(rest.shown, [FIRST, SECOND]);
    assert.deepEqual(rest.skeletons, [`before ${THIRD}`]);
    assert.equal(rest.busy, 'true', 'busy until all are in');
  } finally {
    await settings.release();
    await drawn;
  }
});

test('a section that hangs holds the router only for a while; the sheet stands with a skeleton in its place', async () => {
  await settings.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf' });
  await settings.hold('/preferences');
  const started = Date.now();
  assert.equal(await settings.update(TASKS_SHEET), true);
  const waited = Date.now() - started;
  assert.ok(await settings.heldCount() > 0, 'the case is real: the answer is still out');
  assert.ok(waited > 3000 && waited < 15_000, `the change ends without it (${waited} ms)`);
  const standing = await loadState(settings);
  assert.deepEqual(standing.shown, [FIRST, SECOND, THIRD], 'every section has its place');
  assert.deepEqual(standing.drawn, [THIRD]);
  assert.deepEqual(standing.skeletons, [`in ${FIRST}`, `in ${SECOND}`], 'those that hang say so themselves');
  assert.equal(standing.busy, 'true', 'the sheet is not ready');

  await settings.release();
  await settings.page.waitForFunction(() => !document.querySelector('.settings-leaf[aria-busy]'), { polling: 50, timeout: 3000 }).catch(() => {});
  const late = await loadState(settings);
  assert.deepEqual([late.busy, late.skeletons, late.drawn], [null, [], [FIRST, SECOND, THIRD]], 'the answer still arrives');
});

test('a section that fails counts as done', async () => {
  settings.stub('GET', '/api/v1/preferences', { error: 'no' }, 500);
  await settings.draw(TASKS_SHEET, { waitFor: '.settings-retry-state' });
  const state = await loadState(settings);
  assert.deepEqual([state.busy, state.skeletons], [null, []], 'the sheet does not wait on for it');
  assert.deepEqual(state.shown, [FIRST, SECOND, THIRD]);
  const errors = settings.takeErrors();
  assert.ok(errors.length > 0 && errors.every((line) => /status of 500|\[Settings\] Failed to render/.test(line)), errors.join('\n'));
});

// Motion -----------------------------------------------------------------------

test('a change between sheets fades the new one in, the first sheet comes without', async () => {
  // Read the animations in the tick that builds the sheet, not at `animationstart`: that
  // event waits for a frame, and on a loaded machine the fade is over by
  // then, so getAnimations() has nothing left to say about it.
  await settings.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__fades = [];
    const noted = new WeakSet();
    const observer = new MutationObserver(() => {
      for (const el of document.querySelectorAll('.settings-leaf, .settings-leaf-header')) {
        for (const animation of el.getAnimations()) {
          if (noted.has(animation)) continue;
          noted.add(animation);
          const effect = /** @type {KeyframeEffect} */ (animation.effect);
          const moves = effect.getKeyframes().flatMap((frame) => Object.keys(frame)).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key));
          win.__fades.push({ on: el.matches('.settings-leaf') ? 'sheet' : 'head', properties: [...new Set(moves)], from: effect.getKeyframes()[0].opacity, ms: effect.getTiming().duration });
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    win.__stopNoting = () => observer.disconnect();
  });
  const fades = () => settings.page.evaluate(() => /** @type {any} */ (window).__fades.splice(0));
  try {
    await settings.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf' });
    assert.deepEqual(await fades(), [], 'the first sheet comes with the page');
    await settings.update(TASKS_SHEET);
    const seen = await fades();
    assert.deepEqual(seen.map((/** @type {any} */ fade) => fade.on).sort(), ['head', 'sheet']);
    for (const fade of seen) {
      assert.deepEqual([fade.properties, fade.from], [['opacity'], '0'], 'only the opacity: nothing moves');
      assert.ok(fade.ms > 0 && fade.ms <= 400, `short (${fade.ms} ms)`);
    }
  } finally {
    await settings.page.evaluate(() => /** @type {any} */ (window).__stopNoting());
  }
});

/** Records every view transition the page starts: what stood before, what after. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
async function watchTransitions(frame) {
  await frame.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__changes = [];
    const real = document.startViewTransition;
    win.__stopWatching = () => { document.startViewTransition = real; };
    const picture = () => ({
      head: document.querySelector('.page-toolbar h1')?.textContent?.trim() ?? document.querySelector('.settings-toolbar__leaf-label')?.textContent?.trim() ?? null,
      list: Boolean(document.querySelector('.settings-overview')),
      sheet: Boolean(document.querySelector('.settings-leaf')),
      marked: Boolean(document.querySelector('.settings-page--leaf')),
      content: [...document.querySelectorAll('.settings-leaf [id^="settings-section-"]')].some((el) => el.children.length > 0),
      headNamed: Boolean(/** @type {HTMLElement | null} */ (document.querySelector('.page-toolbar'))?.style.viewTransitionName),
      regionNamed: Boolean(document.getElementById('settings-sheet')?.style.viewTransitionName),
    });
    document.startViewTransition = /** @type {any} */ ((/** @type {any} */ options) => {
      const change = /** @type {any} */ ({ types: options.types, before: picture() });
      win.__changes.push(change);
      return real.call(document, { ...options, update: async () => { const start = performance.now(); await options.update(); change.after = picture(); change.waited = performance.now() - start; } });
    });
  });
}

test('on a phone a sheet comes in from the side and goes back out, with both pictures whole', async () => {
  await watchTransitions(phone);
  const changes = () => phone.page.evaluate(() => /** @type {any} */ (window).__changes.splice(0));
  try {
    await phone.draw('/settings', { waitFor: '.settings-overview' });
    await phone.update(ACCOUNT_SHEET);
    const [into, ...more] = await changes();
    assert.ok(into, 'the change is a motion');
    assert.deepEqual(more, [], 'one motion');
    assert.deepEqual(into.types, ['region-forward']);
    assert.deepEqual(into.before, { head: 'Einstellungen', list: true, sheet: false, marked: false, content: false, headNamed: true, regionNamed: true }, 'the old picture is the list under its own head');
    // The change waits for the content of the sheet, at most FIRST_RENDER_WAIT_MS (150 ms,
    // utils/view-transition.ts): a loaded machine may not have it by then.
    const { content, ...picture } = into.after;
    assert.deepEqual(picture, { head: 'Konto', list: false, sheet: true, marked: true, headNamed: true, regionNamed: true }, 'the new one the sheet');
    assert.ok(content || into.waited >= 140, `with its content, or after the whole wait (${Math.round(into.waited)} ms)`);

    // The first motion runs out before the way back starts.
    await phone.page.waitForFunction(() => !document.documentElement.classList.contains('page-swapping'), { polling: 50, timeout: 3000 });
    await phone.update('/settings?view=domains');
    const [back] = await changes();
    assert.ok(back, 'and so is the way back');
    assert.deepEqual(back.types, ['region-back']);
    assert.deepEqual([back.before.head, back.before.sheet, back.before.marked], ['Konto', true, true]);
    assert.deepEqual([back.after.head, back.after.list, back.after.marked, back.after.headNamed], ['Einstellungen', true, false, true]);

    await phone.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf' });
    await phone.update(TASKS_SHEET);
    assert.deepEqual(await changes(), [], 'from sheet to sheet there is no level');
    assert.equal(await phone.page.evaluate(() => Boolean(document.querySelector('.settings-page--leaf'))), true, 'the page stays on the level of a sheet');
  } finally {
    await phone.page.evaluate(() => /** @type {any} */ (window).__stopWatching());
  }
});

test('a sheet that hangs does not hold the old picture', async () => {
  await watchTransitions(phone);
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  await phone.hold('/preferences');
  const change = phone.update(TASKS_SHEET);
  try {
    // Well before the four seconds a sheet waits for its sections.
    await phone.page.waitForFunction(() => /** @type {any} */ (window).__changes[0]?.after, { polling: 50, timeout: 3500 }).catch(() => {});
    const [into] = await phone.page.evaluate(() => /** @type {any} */ (window).__changes);
    assert.ok(into?.after, 'the new picture comes without the answer');
    assert.ok(await phone.heldCount() > 0, 'the case is real: it is still out');
    assert.deepEqual([into.after.sheet, into.after.head], [true, 'Aufgaben'], 'with the frame of the sheet');
  } finally {
    await phone.release();
    await change;
    await phone.page.evaluate(() => /** @type {any} */ (window).__stopWatching());
  }
});

test('beside the sidebar a change has no direction', async () => {
  await watchTransitions(settings);
  try {
    await settings.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf' });
    await settings.update(TASKS_SHEET);
    await settings.update('/settings?view=domains');
    await settings.page.waitForFunction(() => document.querySelector('.settings-leaf-header h1')?.textContent?.trim() === 'Konto', { polling: 50, timeout: 3000 });
    assert.deepEqual(await settings.page.evaluate(() => /** @type {any} */ (window).__changes), []);
  } finally {
    await settings.page.evaluate(() => /** @type {any} */ (window).__stopWatching());
  }
});

// What a sheet keeps -------------------------------------------------------------

/** Whether leaving would ask, for the router and for the browser. */
function guarded() {
  return /** @type {Promise<{ router: boolean, browser: boolean }>} */ (settings.page.evaluate(`import('/utils/leave-guard.js').then(({ hasLeaveGuard }) => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return { router: hasLeaveGuard(), browser: event.defaultPrevented };
  })`));
}

test('what a person typed is asked for before the sheet goes; what the page wrote is not', async () => {
  const FIELD = '#profile-display-name';
  await settings.draw(ACCOUNT_SHEET, { waitFor: `.settings-leaf ${FIELD}` });
  const none = { router: false, browser: false };
  assert.deepEqual(await guarded(), none);
  await settings.page.$eval(FIELD, (el) => { /** @type {HTMLInputElement} */ (el).value = 'Von der Seite'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(await guarded(), none, 'a value the page sets is no work');

  await settings.page.type(FIELD, 'x');
  assert.deepEqual(await guarded(), { router: true, browser: true });
  // The link asks nothing itself: the router does, for every way.
  await settings.page.click(`.settings-shell__navigation a[href="${TASKS_SHEET}"]`);
  assert.deepEqual((await settings.navigated()).map(([path]) => path), [TASKS_SHEET]);
  assert.equal(await settings.page.evaluate(() => document.querySelectorAll('dialog[open]').length), 0);

  await settings.page.evaluate("import('/utils/leave-guard.js').then(({ mayLeave }) => { window.__leaving = mayLeave('/tasks'); })");
  await settings.page.waitForSelector('dialog[open]', { timeout: 3000 });
  const asked = await settings.page.$eval('dialog[open]', (el) => ({ text: el.textContent.replace(/\s+/g, ' '), buttons: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()) }));
  assert.match(asked.text, /verwerfen/i, 'the question of every dialog of the app');
  assert.ok(asked.buttons.includes('Verwerfen'), asked.buttons.join(', '));
  await settings.page.evaluate(() => { /** @type {HTMLElement} */ ([...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Verwerfen')).click(); });
  assert.equal(await settings.page.evaluate('window.__leaving'), true);
  assert.deepEqual(await guarded(), none, 'after "Verwerfen" nothing is open');
});

test('only a form with its own save button can have open input', async () => {
  // A field that saves by itself has nothing to ask for: typing would hold a person up on
  // every way out. Both sheets are real ones; their answers are stubbed, nothing is saved.
  settings.stub('PUT', '/api/v1/preferences', { data: {} });
  for (const [sheet, field, inForm] of /** @type {Array<[string, string, boolean]>} */ ([
    ['/settings/modules/rewards', '#rewards-default-points', true],
    ['/settings/modules/kitchen', '#meal-name-breakfast', false],
  ])) {
    await settings.draw(sheet, { waitFor: `.settings-leaf ${field}` });
    const place = await settings.page.$eval(field, (el) => {
      const form = el.closest('form');
      return { form: Boolean(form), saves: Boolean(form?.querySelector('button[type="submit"], input[type="submit"]')), instant: Boolean(el.closest('[data-instant-save]')) };
    });
    assert.deepEqual(place, { form: inForm, saves: false, instant: false }, `the case is real: ${field} has no save button, and no mark that says so`);
    const before = await settings.page.$eval(field, (el) => /** @type {HTMLInputElement} */ (el).value);
    await settings.page.type(field, '1');
    assert.notEqual(await settings.page.$eval(field, (el) => /** @type {HTMLInputElement} */ (el).value), before, 'a person typed');
    assert.deepEqual(await guarded(), { router: false, browser: false }, `${field} asks nothing`);
  }
  await settings.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf #profile-display-name' });
  await settings.page.type('#profile-display-name', '1');
  assert.deepEqual(await guarded(), { router: true, browser: true }, 'the same key in a form with a save button does');
});

test('open input ends with its sheet', async () => {
  const FIELD = '#profile-display-name';
  await settings.draw(ACCOUNT_SHEET, { waitFor: `.settings-leaf ${FIELD}` });
  await settings.page.type(FIELD, 'x');
  assert.equal((await guarded()).router, true, 'the case is real');
  await settings.update(TASKS_SHEET);
  assert.deepEqual(await guarded(), { router: false, browser: false }, 'the next sheet starts clean');

  await settings.update(ACCOUNT_SHEET);
  await settings.page.waitForSelector(FIELD, { timeout: 3000 });
  await settings.page.type(FIELD, 'x');
  assert.equal((await guarded()).browser, true);
  await settings.page.evaluate(() => document.getElementById('component-root')?.replaceChildren());
  assert.equal((await guarded()).browser, false, 'and leaving the settings leaves no question behind');
});

test('a visit reads the preferences once, the next visit anew', async () => {
  const PREFERENCES = 'GET /api/v1/preferences';
  const count = async () => (await settings.reads()).filter((read) => read === PREFERENCES).length;
  await settings.draw(TASKS_SHEET, { waitFor: '.settings-leaf' });
  assert.equal(await count(), 1, 'two sections of this sheet need them');
  await settings.update('/settings/modules/calendar');
  assert.equal(await count(), 1, 'the next sheet too, and does not ask again');
  await settings.draw(TASKS_SHEET, { waitFor: '.settings-leaf' });
  assert.equal(await count(), 1, 'a new visit counts from zero and asks');
});

test('a module sheet draws its own part of the shared options and no other', async () => {
  const options = async (/** @type {string} */ module) => {
    await settings.draw(`/settings/modules/${module}`, { waitFor: `#settings-section-options-${module} .toggle-row` });
    const text = await settings.page.$eval(`#settings-section-options-${module}`, (el) => el.textContent);
    await settings.clear();
    return text;
  };
  const OF_TASKS = /Ersteller in der Aufgabenliste anzeigen/;
  const OF_BUDGET = /Persönliche Budgets mit geteilten Einträgen/;
  const tasks = await options('tasks');
  const budget = await options('budget');
  assert.match(tasks, OF_TASKS);
  assert.doesNotMatch(tasks, OF_BUDGET);
  assert.match(budget, OF_BUDGET);
  assert.doesNotMatch(budget, OF_TASKS);
});

test('every mark in the list and in the sidebar is a filled tile: in the tone of its module, else in the grey of the settings', async () => {
  const tones = (/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */ frame, /** @type {string} */ list) => frame.page.evaluate((sel) => {
    const probe = document.createElement('span');
    document.querySelector('.settings-page')?.append(probe);
    const tone = (/** @type {string} */ token) => { probe.style.backgroundColor = `var(${token})`; return getComputedStyle(probe).backgroundColor; };
    const own = { grey: tone('--module-settings'), calendar: tone('--module-calendar'), health: tone('--module-health') };
    probe.remove();
    const rows = [...document.querySelectorAll(`${sel} a[href^="/settings/"]`)].filter((a) => a.querySelector('[data-lucide]'));
    return { own, marks: rows.map((a) => {
      const mark = /** @type {HTMLElement} */ (/** @type {Element} */ (a.querySelector('[data-lucide]')).parentElement);
      return { path: a.getAttribute('href') ?? '', ground: getComputedStyle(mark).backgroundColor, module: a.getAttribute('href')?.startsWith('/settings/modules/') };
    }) };
  }, list);
  await settings.draw(ACCOUNT_SHEET, { waitFor: '.settings-shell__navigation' });
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  for (const { own, marks } of [await tones(settings, '.settings-shell__navigation-group'), await tones(phone, '.settings-overview')]) {
    assert.ok(marks.length > 20);
    assert.equal(new Set(Object.values(own)).size, 3, 'the case is real: three tones');
    assert.ok(marks.every((mark) => !/, 0\)$|transparent/.test(mark.ground)), 'no mark without a ground');
    const ground = Object.fromEntries(marks.map((mark) => [mark.path, mark.ground]));
    assert.equal(ground['/settings/modules/calendar'], own.calendar);
    assert.equal(ground['/settings/modules/health'], own.health);
    assert.deepEqual([...new Set(marks.filter((mark) => !mark.module).map((mark) => mark.ground))], [own.grey], 'what names no module is grey');
  }
});

test('inside a scope the headings stand one level deeper, also in what a section draws later', async () => {
  const levels = () => settings.page.evaluate(() => {
    const level = (/** @type {string} */ sel) => [...document.querySelectorAll(`.settings-leaf ${sel}`)].map((el) => Number(el.getAttribute('aria-level') ?? el.tagName.slice(1)));
    return { scopes: level('section[aria-labelledby] > h2'), sections: level('.settings-section__title'), cards: level('.settings-card__title') };
  });
  await settings.draw('/settings/modules/health', { waitFor: '.settings-leaf' });
  const scoped = await levels();
  assert.deepEqual([...new Set(scoped.scopes)], [2]);
  assert.ok(scoped.sections.length > 0 && scoped.sections.every((level) => level === 3), scoped.sections.join());
  assert.ok(scoped.cards.length > 0 && scoped.cards.every((level) => level === 4), scoped.cards.join());
  // A section draws itself again after a save.
  await settings.page.evaluate(() => document.querySelector('[id^="settings-section-"]')?.insertAdjacentHTML('beforeend', '<h2 class="settings-section__title" id="drawn-later">Neu</h2>'));
  await settings.page.waitForFunction(() => document.getElementById('drawn-later')?.hasAttribute('aria-level'), { polling: 50, timeout: 2000 }).catch(() => {});
  assert.equal(await settings.page.$eval('#drawn-later', (el) => el.getAttribute('aria-level')), '3');
  await settings.clear();

  await settings.draw('/settings/personal/appearance', { waitFor: '.settings-leaf' });
  const plain = await levels();
  assert.deepEqual(plain.scopes, []);
  assert.ok(plain.sections.length > 0 && plain.sections.every((level) => level === 2), 'without scopes they stand right below the sheet');
});

test('the areas of the root are plain labels, only their sheets carry a mark', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const marks = await phone.page.evaluate(() => ({
    areas: document.querySelectorAll('.settings-overview h2').length,
    inAreas: document.querySelectorAll('.settings-overview h2 [data-lucide], .settings-overview h2 svg').length,
    inRows: document.querySelectorAll('.settings-overview a [data-lucide], .settings-overview a svg').length,
  }));
  assert.ok(marks.areas >= 3 && marks.inRows > 20, 'the case is real: there are areas and marks');
  assert.equal(marks.inAreas, 0);
});

// An extension module ------------------------------------------------------------

test('the sheet of an extension module draws each of its sections once, with what the section is told', async () => {
  // As a module brings it: a script below its assets, two scopes, no description.
  const ENTRY = '/api/v1/modules/assets/frame-test/settings.js';
  const PATH = '/settings/modules/ext/frame-test';
  const register = (/** @type {unknown[]} */ modules) => settings.page.evaluate(async (path, own) => { (await import(path)).setExtensionSettingsModules(own); }, '/settings/registry.js', modules);
  settings.components.stubScript(ENTRY, `export async function render(container, { section, user, query, app }) {
    const line = document.createElement('p');
    line.dataset.told = JSON.stringify({ section, role: user.role, source: query.get('source'), app: Object.isFrozen(app) && Object.keys(app).sort().join() });
    container.append(line);
  }`);
  await register([{ id: 'frame-test', name: 'Rahmentest', enabled: true, status: 'enabled', icon: 'star', settings: { entry: ENTRY, sections: ['household', 'mine'] } }]);
  const seen = () => settings.page.evaluate((nav) => ({
    title: document.querySelector('.settings-leaf-header h1')?.textContent?.trim(),
    descriptions: document.querySelectorAll('.settings-leaf-header p').length,
    scopes: [...document.querySelectorAll('.settings-leaf section[aria-labelledby] > h2')].map((el) => el.textContent.trim()),
    // Each section in document order, under the heading of its scope.
    told: [...document.querySelectorAll('.settings-leaf [data-told]')].map((el) => ({
      ...JSON.parse(/** @type {HTMLElement} */ (el).dataset.told ?? '{}'),
      under: el.closest('section[aria-labelledby]')?.querySelector('h2')?.textContent?.trim() ?? null,
    })),
    current: document.querySelector(`${nav} [aria-current="page"]`)?.textContent?.trim(),
    status: document.querySelectorAll('.settings-sheet-status').length,
  }), '.settings-shell__navigation');
  try {
    await settings.draw(`${PATH}?source=direct`, { waitFor: '.settings-leaf [data-told]' });
    const admin = await seen();
    assert.deepEqual([admin.title, admin.current], ['Rahmentest', 'Rahmentest'], 'the sheet stands in the sidebar under its name');
    assert.deepEqual(admin.scopes, ['Für mich', 'Für den Haushalt']);
    assert.deepEqual(admin.told, [
      { section: 'mine', role: 'admin', source: 'direct', app: 'navigate,showToast', under: 'Für mich' },
      { section: 'household', role: 'admin', source: 'direct', app: 'navigate,showToast', under: 'Für den Haushalt' },
    ], 'the own first, whatever order the module names');
    assert.equal(admin.descriptions, 0, 'a module without a description gets no empty line');
    assert.equal(admin.status, 0, 'nor a line about being on');

    await settings.draw(`${PATH}?source=direct`, { role: 'member', waitFor: '.settings-leaf [data-told]' });
    const member = await seen();
    assert.deepEqual(member.told, [{ section: 'mine', role: 'member', source: 'direct', app: 'navigate,showToast', under: null }], 'a member gets the own section, without a heading over one scope');
    assert.deepEqual(member.scopes, []);
    await settings.clear();

    // The other side: a module that describes itself gets the line. (Its script is loaded already.)
    await register([{ id: 'frame-test', name: 'Rahmentest', description: 'Was das Modul tut.', enabled: true, status: 'enabled', settings: { entry: ENTRY, sections: ['mine'] } }]);
    await settings.draw(PATH, { waitFor: '.settings-leaf [data-told]' });
    assert.equal(await settings.page.$eval('.settings-leaf-header p', (el) => el.textContent.trim()), 'Was das Modul tut.');
  } finally {
    await register([]);
  }
});

test('#2359: pointerdown on an overview row warms the sheet loader before click', async () => {
  const ENTRY = '/api/v1/modules/assets/warm-browser-test/settings.js';
  const PATH = '/settings/modules/ext/warm-browser-test';
  const register = (/** @type {unknown[]} */ modules) => phone.page.evaluate(async (path, own) => { (await import(path)).setExtensionSettingsModules(own); }, '/settings/registry.js', modules);
  phone.components.stubScript(ENTRY, `window.__warmLoaded = (window.__warmLoaded || 0) + 1; export async function render(container) { container.textContent = 'warm-ok'; }`);
  await register([{ id: 'warm-browser-test', name: 'Vorwärmtest', enabled: true, status: 'enabled', icon: 'zap', settings: { entry: ENTRY, sections: ['mine'] } }]);
  try {
    await phone.page.evaluate(() => { /** @type {any} */ (window).__warmLoaded = 0; });
    await phone.draw('/settings', { waitFor: '.settings-overview' });
    await phone.page.evaluate((href) => {
      const row = document.querySelector(`.settings-overview__row[href="${href}"]`);
      if (!row) throw new Error('row missing');
      row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, isPrimary: true }));
    }, PATH);
    await phone.page.waitForFunction(() => /** @type {any} */ (window).__warmLoaded >= 1, { polling: 20, timeout: 2000 });
    assert.equal(await phone.page.evaluate(() => /** @type {any} */ (window).__warmLoaded), 1, 'module imported once on pointerdown');
    await phone.update(PATH);
    assert.equal(await phone.page.evaluate(() => /** @type {any} */ (window).__warmLoaded), 1, 'navigation reuses the warmed module');
  } finally {
    await register([]);
  }
});

test('#2359: drill-down transition waits for the first section without blocking on later sections', async () => {
  await watchTransitions(phone);
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  // Hold a request that only the THIRD section (sync-reminders) needs; first two are ready immediately.
  await phone.hold('/calendar/caldav/accounts');
  const change = phone.update(TASKS_SHEET);
  try {
    await phone.page.waitForFunction(() => /** @type {any} */ (window).__changes[0]?.after, { polling: 20, timeout: 2000 });
    const [into] = await phone.page.evaluate(() => /** @type {any} */ (window).__changes);
    assert.equal(into.after.content, true, 'first section rendered inside the transition');
    // The third section starts on a later task after paint, so it must still load without blocking the transition.
    await phone.page.waitForFunction(() => (/** @type {any} */ (window).__settingsHeld?.() ?? 0) > 0, { polling: 20, timeout: 2000 });
    assert.ok(await phone.heldCount() > 0, 'later section request still runs after the transition');
  } finally {
    await phone.release();
    await change;
    await phone.page.evaluate(() => /** @type {any} */ (window).__stopWatching());
  }
});
