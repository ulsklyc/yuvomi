/**
 * The data state of the waste page (`state`, the name the tests reach), the module state that
 * more than one part reads or writes (`wasteState`), and the hooks through which a lower part
 * reloads the page or opens a dialog of a higher one.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import type { WasteHooks, WasteModuleState, WastePageState } from './types.ts';

export const state: WastePageState = { types: [], schedules: [], occurrences: [], sources: [], loading: true, loaded: false, error: null, upcomingExpanded: false };

/** A fresh state for a new render(): every field back to its start value, the object stays. */
export function resetState() {
  for (const key of Object.keys(state)) delete (state as unknown as Record<string, unknown>)[key];
  Object.assign(state, { types: [], schedules: [], occurrences: [], sources: [], loading: true, loaded: false, error: null, upcomingExpanded: false });
}

export const wasteState: WasteModuleState = {
  _container: null,

  // Router-bridged controller (#976/#977, see /utils/page-lifecycle.ts) for the
  // currently active render(): a stale response applied after the page has
  // been navigated away from - or superseded by a newer render() before the
  // first one's fetch resolved - checks `.signal.aborted` and draws nothing.
  _pageController: null,
};

/**
 * Functions of a higher part that a lower part calls; index.ts installs them when it loads,
 * before render() can run. Until then each one does nothing.
 */
export const wasteHooks: WasteHooks = {
  reloadAndRender: async () => {},
  openImportWizard: () => {},
  openTypeModal: () => {},
  openScheduleModal: () => {},
};
