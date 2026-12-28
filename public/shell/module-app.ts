/**
 * Module: what the shell gives a third-party module (phase 4, K5, docs/DECISIONS.md entry 25)
 * Purpose: `context.app`, the frozen object a module gets at each of its three entries (page,
 *          dashboard widget, settings sheet), and `window.yuvomi`, the way before it. Both carry
 *          the same two promised functions, so `context.app ?? window.yuvomi` works on every
 *          version. MODULES.md ("Talking to the app") is the promise; a new name here is a new
 *          promise there. Own code imports the shell instead (lint SHELL-GLOBAL).
 * Dependencies: ./navigation.ts, ./modules.ts, ./theme.ts, utils/toast-show.ts.
 */
import { clearSession, navigate, openSearch, replacePageFab, takeStartPreferences } from './navigation.ts';
import {
  invalidateModuleCounts, isModuleDisabled, moduleOrder, primeModuleCountsFrom, refreshThirdPartyModules,
  setDisabledModules, setHiddenModules, setMobileNavOrder, setModuleOrder,
} from './modules.ts';
import { applyTheme, restoreThemeColor, setThemeColor } from './theme.ts';
// Relative, as in toast-show.ts itself: the same URL in the browser, the real toast in a test.
import { feedbackScope, showToast } from '../utils/toast-show.ts';

type ToastArgs = Parameters<typeof showToast>;

/** The promise to third-party modules (MODULES.md, "Talking to the app"). */
export interface ModuleApp {
  readonly navigate: (path: string) => Promise<void>;
  readonly showToast: (message: ToastArgs[0], type?: ToastArgs[1], duration?: ToastArgs[2], action?: ToastArgs[3]) => void;
}

/**
 * `context.app` for one entry of a module. Call it before the first `await` of the entry: the
 * toast belongs to the module that is open at THIS moment. A success that arrives after the
 * person moved on is not shown in the next module; an error or a warning still is.
 */
export function moduleApp(): ModuleApp {
  const scope = feedbackScope();
  return Object.freeze<ModuleApp>({
    navigate: (path) => navigate(path),
    showToast: (message, type, duration, action) => { showToast(message, type, duration, action, { scope }); },
  });
}

/**
 * From this day on a release no longer carries the retired functions of `window.yuvomi`. At
 * least 90 days after the release that announced it (MODULES.md); test:shell-slots compares it
 * with the release dates in CHANGELOG.md. If the announcing release slips, this day moves too.
 */
const RETIRED_GLOBALS_END = '2027-03-30';

const INTERNAL = 'It is internal to the app and has no replacement.';

/** The functions that were never meant for modules, and what to do instead. */
const RETIRED: Record<string, [fn: (...args: never[]) => unknown, instead: string]> = {
  applyTheme: [applyTheme, INTERNAL],
  clearSession: [clearSession, INTERNAL],
  feedbackScope: [feedbackScope, 'context.app.showToast() already keeps a late message out of the next module.'],
  invalidateModuleCounts: [invalidateModuleCounts, 'It is internal to the app; a write through /api.js updates the counts by itself.'],
  isModuleDisabled: [isModuleDisabled, INTERNAL],
  moduleOrder: [moduleOrder, INTERNAL],
  openSearch: [openSearch, INTERNAL],
  primeModuleCountsFrom: [primeModuleCountsFrom, INTERNAL],
  refreshThirdPartyModules: [refreshThirdPartyModules, INTERNAL],
  replacePageFab: [replacePageFab, INTERNAL],
  restoreThemeColor: [restoreThemeColor, 'It is internal to the app; "accent" in module.json colors the status bar.'],
  setDisabledModules: [setDisabledModules, INTERNAL],
  setHiddenModules: [setHiddenModules, INTERNAL],
  setMobileNavOrder: [setMobileNavOrder, INTERNAL],
  setModuleOrder: [setModuleOrder, INTERNAL],
  setThemeColor: [setThemeColor, 'It is internal to the app; "accent" in module.json colors the status bar.'],
  takeStartPreferences: [takeStartPreferences, INTERNAL],
};

/** The retired function as before, with one warning per name and page load. */
function retired(name: string, fn: (...args: never[]) => unknown, instead: string) {
  let warned = false;
  return (...args: never[]): unknown => {
    if (!warned) {
      warned = true;
      console.warn(`[Yuvomi] window.yuvomi.${name}() is deprecated and goes away in the first minor release on or after ${RETIRED_GLOBALS_END}. ${instead} See MODULES.md, "Talking to the app".`);
    }
    return fn(...args);
  };
}

/** `window.yuvomi`: the two promised functions, and the retired ones until RETIRED_GLOBALS_END. */
export function moduleGlobal(): Window['yuvomi'] {
  return Object.freeze({
    navigate,
    showToast,
    ...Object.fromEntries(Object.entries(RETIRED).map(([name, [fn, instead]]) => [name, retired(name, fn, instead)])),
  }) as Window['yuvomi'];
}

export const __test = { RETIRED_GLOBALS_END };
