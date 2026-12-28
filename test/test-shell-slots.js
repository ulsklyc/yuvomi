/**
 * The shell as an import (phase 4, B2, decision E2): public/shell/navigation.ts, modules.ts and
 * theme.ts hand out the router's functions once the router registered them. A call before the
 * registration throws with the slot's name (a wiring fault, not a silent no-op); after it, each
 * export passes its arguments through and returns what the router returns. A second registration
 * replaces the first (a harness that stubs the shell per case). peek*() is the way in for shared
 * parts that also run without a router: null there instead of the throw.
 *
 * And what the shell gives a third-party module (public/shell/module-app.ts): `context.app` with
 * two frozen functions, and `window.yuvomi` with the same two plus the retired ones until their
 * day. That day is compared with the release dates in CHANGELOG.md, not with the clock: it stops
 * the release that must not carry them any more, not every pull request of that morning.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const navigation = await import('../public/shell/navigation.ts');
const modules = await import('../public/shell/modules.ts');
const theme = await import('../public/shell/theme.ts');
const { moduleApp, moduleGlobal, __test: { RETIRED_GLOBALS_END } } = await import('../public/shell/module-app.ts');
const { endModuleFeedback } = await import('../public/utils/toast-show.ts');

test('a shell call before the router registered it throws with the slot name', () => {
  assert.throws(() => navigation.navigate('/tasks'), /shell\/navigation: called before the router registered it/);
  assert.throws(() => modules.isModuleDisabled('tasks'), /shell\/modules: called before the router registered it/);
  assert.throws(() => theme.applyTheme('dark'), /shell\/theme: called before the router registered it/);
});

test('peek gives null without a router and the registered functions after it, and never throws', () => {
  const slots = /** @type {const} */ ([
    [navigation.peekNavigation, navigation.registerNavigation], [modules.peekModules, modules.registerModules], [theme.peekTheme, theme.registerTheme],
  ]);
  for (const [peek, register] of slots) {
    assert.equal(peek(), null);
    const impl = /** @type {any} */ ({});
    /** @type {(impl: any) => void} */ (register)(impl);
    assert.equal(peek(), impl);
  }
});

/**
 * Registers a recorder for every function of a slot: it notes name and arguments and returns a
 * value of its own, so the test sees that both travel unchanged.
 * @param {string[]} names
 */
function recorder(names) {
  /** @type {[string, unknown[]][]} */
  const calls = [];
  const impl = Object.fromEntries(names.map((name) => [name, (/** @type {unknown[]} */ ...args) => {
    calls.push([name, args]);
    return `${name}-result`;
  }]));
  return { impl, calls };
}

test('navigation passes each call through to the registered router function', () => {
  const { impl, calls } = recorder(['navigate', 'openSearch', 'replacePageFab', 'clearSession', 'takeStartPreferences']);
  navigation.registerNavigation(/** @type {any} */ (impl));
  assert.equal(navigation.navigate('/tasks', true, false), 'navigate-result');
  assert.equal(navigation.openSearch(), 'openSearch-result');
  assert.equal(navigation.replacePageFab(), 'replacePageFab-result');
  assert.equal(navigation.clearSession(), 'clearSession-result');
  assert.equal(navigation.takeStartPreferences(), 'takeStartPreferences-result');
  assert.deepEqual(calls, [
    ['navigate', ['/tasks', true, false]], ['openSearch', []], ['replacePageFab', []], ['clearSession', []], ['takeStartPreferences', []],
  ]);
});

test('modules passes each call through to the registered router function', () => {
  const { impl, calls } = recorder(['isModuleDisabled', 'moduleOrder', 'setDisabledModules', 'setHiddenModules', 'setModuleOrder',
    'setMobileNavOrder', 'refreshThirdPartyModules', 'invalidateModuleCounts', 'primeModuleCountsFrom']);
  modules.registerModules(/** @type {any} */ (impl));
  assert.equal(modules.isModuleDisabled('tasks'), 'isModuleDisabled-result');
  assert.equal(modules.moduleOrder(), 'moduleOrder-result');
  modules.setDisabledModules(['a']);
  modules.setHiddenModules(['b']);
  modules.setModuleOrder(['c']);
  modules.setMobileNavOrder(['d']);
  assert.equal(modules.refreshThirdPartyModules(), 'refreshThirdPartyModules-result');
  modules.invalidateModuleCounts();
  modules.primeModuleCountsFrom({ data: 1 }, { filtered: true });
  assert.deepEqual(calls, [
    ['isModuleDisabled', ['tasks']], ['moduleOrder', []], ['setDisabledModules', [['a']]], ['setHiddenModules', [['b']]],
    ['setModuleOrder', [['c']]], ['setMobileNavOrder', [['d']]], ['refreshThirdPartyModules', []], ['invalidateModuleCounts', []],
    ['primeModuleCountsFrom', [{ data: 1 }, { filtered: true }]],
  ]);
});

test('theme passes each call through to the registered router function', () => {
  const { impl, calls } = recorder(['applyTheme', 'setThemeColor', 'restoreThemeColor']);
  theme.registerTheme(/** @type {any} */ (impl));
  theme.applyTheme('dark');
  theme.setThemeColor('#fff', '#000');
  theme.restoreThemeColor();
  assert.deepEqual(calls, [['applyTheme', ['dark']], ['setThemeColor', ['#fff', '#000']], ['restoreThemeColor', []]]);
});

test('a second registration replaces the first', () => {
  navigation.registerNavigation(/** @type {any} */ ({ navigate: () => 'first' }));
  navigation.registerNavigation(/** @type {any} */ ({ navigate: () => 'second' }));
  assert.equal(navigation.navigate('/'), 'second');
});

test('the API client asks for new counts after a write on a counted path, and a write succeeds without a router or with a fault there', async () => {
  const globals = /** @type {any} */ (globalThis);
  const before = { window: globals.window, document: globals.document, fetch: globals.fetch };
  globals.window = { dispatchEvent: () => true, addEventListener: () => {} };
  globals.document = { cookie: '' };
  globals.fetch = async () => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => ({ data: { id: 7 } }) });
  try {
    const { api } = await import('../public/api.js');
    let asked = 0;
    modules.registerModules(/** @type {any} */ (null));
    assert.deepEqual(await api.post('/tasks', {}), { data: { id: 7 } }, 'without a router');
    modules.registerModules(/** @type {any} */ ({ invalidateModuleCounts: () => { asked += 1; } }));
    await api.get('/tasks');
    await api.post('/notes', {});
    assert.equal(asked, 0, 'a read and a path without a count do not ask');
    await api.patch('/tasks/1', {});
    assert.equal(asked, 1);
    modules.registerModules(/** @type {any} */ ({ invalidateModuleCounts: () => { throw new Error('broken'); } }));
    assert.deepEqual(await api.post('/tasks', {}), { data: { id: 7 } }, 'a fault in the shell does not fail the write');
  } finally {
    modules.registerModules(/** @type {any} */ (null));
    Object.assign(globals, before);
  }
});

// What a third-party module gets --------------------------------------------------

const PROMISED = ['navigate', 'showToast'];
const RETIRED = ['applyTheme', 'clearSession', 'feedbackScope', 'invalidateModuleCounts', 'isModuleDisabled', 'moduleOrder',
  'openSearch', 'primeModuleCountsFrom', 'refreshThirdPartyModules', 'replacePageFab', 'restoreThemeColor', 'setDisabledModules',
  'setHiddenModules', 'setMobileNavOrder', 'setModuleOrder', 'setThemeColor', 'takeStartPreferences'];

/**
 * Runs `body` with a document that only notes which toast surface was asked for: a toast that
 * would be shown asks for one, a suppressed toast never gets that far.
 * @param {(asked: string[]) => void} body
 */
function withToastSurface(body) {
  const globals = /** @type {any} */ (globalThis);
  const before = globals.document;
  /** @type {string[]} */
  const asked = [];
  globals.document = { getElementById: (/** @type {string} */ id) => { asked.push(id); return null; }, querySelectorAll: () => [] };
  try { body(asked); } finally { globals.document = before; }
}

test('context.app: two frozen functions, and navigate hands on the path alone', () => {
  const { impl, calls } = recorder(['navigate']);
  navigation.registerNavigation(/** @type {any} */ (impl));
  const app = moduleApp();
  assert.deepEqual(Object.keys(app).sort(), PROMISED);
  assert.ok(Object.isFrozen(app));
  assert.throws(() => { /** @type {any} */ (app).navigate = () => {}; }, TypeError);
  /** @type {any} */ (app).navigate('/tasks', { id: 1 }, false);
  assert.deepEqual(calls, [['navigate', ['/tasks', undefined, undefined]]], 'the user and the history flag of the router are not part of the promise');
});

test('context.app: a success that arrives after the person moved on stays away, an error does not', () => {
  withToastSurface((asked) => {
    const app = moduleApp();
    app.showToast('Saved', 'success');
    assert.deepEqual(asked, ['toast-container-polite'], 'in its own module it is shown');
    endModuleFeedback();
    app.showToast('Saved late', 'success');
    assert.equal(asked.length, 1, 'no toast in the next module');
    app.showToast('Not saved', 'danger');
    assert.equal(asked[1], 'toast-container-assertive');
    moduleApp().showToast('Saved', 'success');
    assert.equal(asked.length, 3, 'the next module has its own mark');
  });
});

test('window.yuvomi: frozen, the promised two and the retired ones, no register function', () => {
  const global = moduleGlobal();
  assert.deepEqual(Object.keys(global).sort(), [...PROMISED, ...RETIRED].sort());
  assert.ok(Object.isFrozen(global));
});

test('window.yuvomi: a retired function still works and warns once with the day and what to do instead, a promised one never', () => {
  const { impl, calls } = recorder(['navigate', 'openSearch', 'replacePageFab', 'clearSession', 'takeStartPreferences', 'isModuleDisabled',
    'moduleOrder', 'setDisabledModules', 'setHiddenModules', 'setModuleOrder', 'setMobileNavOrder', 'refreshThirdPartyModules',
    'invalidateModuleCounts', 'primeModuleCountsFrom', 'applyTheme', 'setThemeColor', 'restoreThemeColor']);
  for (const register of [navigation.registerNavigation, modules.registerModules, theme.registerTheme]) /** @type {any} */ (register)(impl);
  const warn = mock.method(console, 'warn', () => {});
  try {
    const global = /** @type {any} */ (moduleGlobal());
    assert.equal(warn.mock.callCount(), 0, 'handing it out is no use of it');
    assert.equal(global.navigate('/tasks'), 'navigate-result');
    withToastSurface(() => { global.showToast('Saved'); });
    assert.equal(warn.mock.callCount(), 0);
    for (const name of RETIRED) {
      const before = warn.mock.callCount();
      const answer = global[name]('a', 'b');
      global[name]('a', 'b');
      assert.equal(warn.mock.callCount() - before, 1, `${name} warns once`);
      const said = String(warn.mock.calls[before].arguments[0]);
      assert.ok(said.includes(`window.yuvomi.${name}()`) && said.includes(RETIRED_GLOBALS_END), said);
      assert.match(said, /no replacement|context\.app\.showToast|\/api\.js|module\.json/, `${name} says what to do instead`);
      if (name === 'feedbackScope') { assert.equal(typeof answer, 'number'); continue; }
      const taken = calls.filter(([called]) => called === name).map(([, args]) => args);
      assert.equal(taken.length, 2, `${name} reaches the router`);
      if (['setThemeColor', 'primeModuleCountsFrom'].includes(name)) assert.deepEqual(taken[0], ['a', 'b'], `${name} hands on both arguments`);
    }
    assert.equal(global.isModuleDisabled('tasks'), 'isModuleDisabled-result');
  } finally {
    warn.mock.restore();
  }
});

/** @param {string} from @param {string} to */
const daysBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * What is wrong with the removal day, measured against the releases of a changelog.
 * @param {string} changelog @param {string} end @param {string[]} names the functions the global still has
 * @returns {string[]}
 */
function retirementFaults(changelog, end, names) {
  const faults = [];
  const sections = changelog.split(/^## (?=\[)/m).slice(1).map((text) => {
    const [, version = '', day = null] = /^\[([^\]]+)\] - (\d{4}-\d\d-\d\d)/.exec(text) ?? [];
    return { version, day, text };
  });
  const announced = sections.findLast(({ text }) => text.includes('window.yuvomi') && text.includes('context.app'));
  if (!announced) faults.push('no entry announces the retirement');
  else if (!announced.text.includes(end)) faults.push(`the entry does not name ${end}`);
  else if (announced.day && daysBetween(announced.day, end) < 90) faults.push(`${end} is less than 90 days after the release of ${announced.day}`);
  // The promise is a minor release: a patch from that day on may still carry them.
  const due = sections.findLast(({ version, day }) => day && day >= end && version.endsWith('.0'));
  const left = names.filter((name) => !PROMISED.includes(name));
  if (due && left.length) faults.push(`${due.version} of ${due.day} still carries ${left.join(', ')}`);
  return faults;
}

test('the retired functions leave window.yuvomi on the day that MODULES.md, the CHANGELOG and the warning name', () => {
  const entry = '### Deprecated\n- `window.yuvomi` ... `context.app` ... 2027-03-30\n';
  const names = [...PROMISED, 'openSearch'];
  const faults = (/** @type {string} */ log, own = names) => retirementFaults(log, '2027-03-30', own);
  assert.deepEqual(faults(`## [Unreleased]\n${entry}`), [], 'before the release');
  assert.deepEqual(faults(`## [Unreleased]\n\n## [3.0.0] - 2026-12-30\n${entry}`), [], 'released with 90 days to go');
  assert.match(faults(`## [3.0.0] - 2026-12-31\n${entry}`)[0], /less than 90 days/, 'the release slipped and the day did not');
  assert.deepEqual(faults(`## [3.9.0] - 2027-03-29\n\n## [3.0.0] - 2026-12-30\n${entry}`), [], 'the day before');
  assert.match(faults(`## [4.0.0] - 2027-03-30\n\n## [3.0.0] - 2026-12-30\n${entry}`)[0], /still carries openSearch/);
  assert.deepEqual(faults(`## [4.0.0] - 2027-03-30\n\n## [3.0.0] - 2026-12-30\n${entry}`, PROMISED), [], 'gone in time');
  assert.deepEqual(faults(`## [3.9.1] - 2027-04-01\n\n## [3.0.0] - 2026-12-30\n${entry}`), [], 'a patch from that day on removes nothing');
  assert.match(faults(`## [3.10.1] - 2027-04-09\n\n## [3.10.0] - 2027-04-08\n\n## [3.0.0] - 2026-12-30\n${entry}`)[0], /^3\.10\.0 of 2027-04-08 still/, 'a patch does not hide the minor before it');
  assert.match(faults('## [Unreleased]\n')[0], /no entry/);

  const read = (/** @type {string} */ path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.deepEqual(retirementFaults(read('CHANGELOG.md'), RETIRED_GLOBALS_END, Object.keys(moduleGlobal())), []);
  const guide = read('MODULES.md').split('\n## Talking To The App')[1]?.split('\n## ')[0] ?? '';
  assert.ok(guide.includes(RETIRED_GLOBALS_END), 'MODULES.md names the day');
  assert.ok(guide.includes('const app = context.app ?? window.yuvomi;'), 'and the line for both ways');
  for (const name of RETIRED) assert.ok(guide.includes(`\`${name}\``), `MODULES.md lists ${name} as retired`);
});

test('a theme switch moves accent and status bar together, even when the device keeps nothing, and leaves an open dialog its bar', async () => {
  const root = { attrs: new Map(), vars: new Map() };
  const documentElement = {
    getAttribute: (/** @type {string} */ k) => root.attrs.get(k) ?? null,
    setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => { root.attrs.set(k, v); },
    removeAttribute: (/** @type {string} */ k) => { root.attrs.delete(k); },
    style: { setProperty: (/** @type {string} */ k, /** @type {string} */ v) => { root.vars.set(k, v); } },
  };
  const bars = ['', ''].map((content) => ({ content, setAttribute(/** @type {string} */ _k, /** @type {string} */ v) { this.content = v; } }));
  let dialog = false;
  const stub = {
    window: { matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener() {} },
    document: { documentElement, querySelectorAll: () => bars, querySelector: () => null, getElementById: () => (dialog ? {} : null) },
    getComputedStyle: () => ({ getPropertyValue: () => (root.attrs.get('data-theme') === 'dark' ? '#4ADE80' : '#15803D') }),
    localStorage: { getItem: () => null, setItem() { throw new Error('quota'); }, removeItem() {} },
  };
  const before = new Map(Object.keys(stub).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(stub)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  try {
    const { routerState } = await import('../public/shell/router/state.ts');
    const path = routerState.currentPath;
    routerState.currentPath = '/tasks';
    const { applyChosenTheme, refreshThemeColorForTheme } = await import('../public/shell/router/page-style.ts');
    const shown = () => [root.vars.get('--active-module-accent'), ...bars.map((b) => b.content)];
    applyChosenTheme('dark');
    const dark = shown();
    assert.deepEqual([dark[0], dark[1]], ['#4ADE80', dark[2]], 'both bars carry the chosen theme, whatever the system says');
    applyChosenTheme('light');
    const light = shown();
    assert.equal(light[0], '#15803D');
    assert.equal(light[1], light[2]);
    assert.notEqual(light[1], dark[1]);
    applyChosenTheme('system');
    assert.deepEqual(shown().slice(1), [light[1], dark[1]], 'without a choice the system decides between the two');
    // An open dialog dims the bar and gives it back itself.
    dialog = true;
    bars.forEach((b) => { b.content = 'dimmed'; });
    refreshThemeColorForTheme();
    assert.deepEqual(bars.map((b) => b.content), ['dimmed', 'dimmed']);
    routerState.currentPath = path;
  } finally {
    for (const [k, was] of before) { if (was) Object.defineProperty(globalThis, k, was); else delete (/** @type {any} */ (globalThis)[k]); }
  }
});
