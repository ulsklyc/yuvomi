/**
 * The data state of the waste page (`state`, the name the tests reach), the module state that
 * more than one part reads or writes (`wasteState`), and the hooks through which a lower part
 * reloads the page or opens a dialog of a higher one.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

export const state = { types: [], schedules: [], occurrences: [], sources: [], loading: true, error: null, upcomingExpanded: false };

/** A fresh state for a new render(): every field back to its start value, the object stays. */
export function resetState() {
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, { types: [], schedules: [], occurrences: [], sources: [], loading: true, error: null, upcomingExpanded: false });
}

export const wasteState = {
  _container: null,

  // Router-bridged controller (#976/#977, see /utils/page-lifecycle.js) for the
  // currently active render(): a stale response applied after the page has
  // been navigated away from - or superseded by a newer render() before the
  // first one's fetch resolved - checks `.signal.aborted` and draws nothing.
  _pageController: null,
};

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export const wasteHooks = {
  reloadAndRender: null,
  openImportWizard: null,
  openTypeModal: null,
  openScheduleModal: null,
};
