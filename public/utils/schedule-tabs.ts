// Schedule is ONE page module with a root (/schedule) and one exact route per address (S-10). All routes load the
// same module; moving between them runs through its update() (shell/router/routes.ts, pages/schedule/index.ts).
export const SCHEDULE_ROUTES = Object.freeze([
  '/schedule',
  '/schedule/day',
  '/schedule/week',
  '/schedule/month',
  // Behind the menu, as pages with a way back.
  '/schedule/statistics',
  '/schedule/setup',
  '/schedule/plans',
  '/schedule/plan',
  '/schedule/subjects',
  // Old addresses (bookmarks, links): they stay routes and show the view that took their place.
  '/schedule/overview',
  '/schedule/shifts',
  '/schedule/patterns',
]);

const PAGE_IDS = new Set(['day', 'week', 'month', 'statistics', 'setup', 'plans', 'plan', 'subjects']);

// Old address -> what shows it now. pages/schedule/index.ts rewrites the address (history.replaceState), so no
// further history entry appears.
const LEGACY = new Map([['overview', 'week'], ['shifts', 'setup'], ['patterns', 'month']]);

/**
 * The view of a path (an old address gives its successor), or null for the bare root and unknown paths - both are
 * the caller's to decide.
 */
export function scheduleViewFromPath(path: string) {
  if (typeof path !== 'string') return null;
  const tab = path.split('?')[0].slice('/schedule'.length).replace(/^\/+/, '');
  if (PAGE_IDS.has(tab)) return tab;
  return LEGACY.get(tab) ?? null;
}

export function scheduleRouteForView(view: string) {
  return `/schedule/${view}`;
}
