/**
 * The shell as an import (phase 4, B2, decision E2): public/shell/navigation.ts, modules.ts and
 * theme.ts hand out the router's functions once the router registered them. A call before the
 * registration throws with the slot's name (a wiring fault, not a silent no-op); after it, each
 * export passes its arguments through and returns what the router returns. A second registration
 * replaces the first (a harness that stubs the shell per case).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const navigation = await import('../public/shell/navigation.ts');
const modules = await import('../public/shell/modules.ts');
const theme = await import('../public/shell/theme.ts');

test('a shell call before the router registered it throws with the slot name', () => {
  assert.throws(() => navigation.navigate('/tasks'), /shell\/navigation: called before the router registered it/);
  assert.throws(() => modules.isModuleDisabled('tasks'), /shell\/modules: called before the router registered it/);
  assert.throws(() => theme.applyTheme('dark'), /shell\/theme: called before the router registered it/);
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
