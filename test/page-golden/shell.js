/**
 * Golden master page: the shell the router draws around a page (test/test-page-golden.js runs it)
 * Purpose: R4 of the Phase 4 rest cuts public/router.ts into parts under public/shell/
 *          and moves it to TypeScript. These states load the app itself (`app: true`:
 *          public/index.html with the router at `path`), so the cut is measured against
 *          the real shell - sidebar, tab bar, more sheet, search, the auth guard, the error
 *          card, the unreachable session and the offline banner - not against a stand-in.
 *          The page inside is the notes page (stable since its Phase 4 PRs); its own
 *          states stand in test/page-golden/notes.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 58;

/**
 * `/version` with a fixed number: the real one is package.json's and would move the
 * masters on every release (the router keeps it for the sidebar and the update check).
 */
/** @type {[string, string, unknown, number]} */
const VERSION = ['GET', '/api/v1/version', { version: '1.0.0', app_name: 'Yuvomi', setup_required: false, password_reset_enabled: false }, 200];
/** No release notes: the update check reads `/changelog` and would show a dot for a newer one. */
/** @type {[string, string, unknown, number]} */
const CHANGELOG = ['GET', '/api/v1/changelog', { data: { current_version: '1.0.0', latest_version: '1.0.0', releases: [] } }, 200];
/**
 * No due reminders: the seed has some, and their toast is drawn by a retry 500 ms after
 * the first poll found no toast region yet (public/reminders.ts processReminders) - later
 * than the quiet window, so it landed before or after the snapshot by machine (first run
 * of `admin-unknown`). The toast is reminders.js's, not the shell's.
 */
/** @type {[string, string, unknown, number]} */
const NO_REMINDERS = ['GET', '/api/v1/reminders/pending', { data: [] }, 200];
/** @type {Array<[string, string, unknown, number]>} */
const BASE = [VERSION, CHANGELOG, NO_REMINDERS];
/** Two releases, the newer one not installed: the account carries the dot, the dialog lists both. */
/** @type {[string, string, unknown, number]} */
const UPDATE = ['GET', '/api/v1/changelog', { data: {
  current_version: '1.0.0',
  latest_version: '1.1.0',
  current_in_releases: true,
  source: 'github',
  releases: ['1.1.0', '1.0.0'].map((version) => ({
    version,
    sections: [{ title: 'Fixed', items: ['A short line.', `The list of ${version} opens. It stays open on a phone.`], entries: [
      { lead: 'A short line.', detail: '' },
      { lead: `The list of ${version} opens.`, detail: 'It stays open on a phone.' },
    ] }],
  })),
} }, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  app: true,
  module: '/router.js',
  // The sheet the router loads for /notes; the app links the shared ones itself.
  style: '/styles/notes.css',
  navModule: null,
  states: {
    'admin': { role: 'admin', path: '/notes', stubs: BASE },
    'admin-mobile': { role: 'admin', device: 'mobile', path: '/notes', stubs: BASE },
    'admin-tablet': { role: 'admin', device: 'tablet', path: '/notes', stubs: BASE },
    // The more sheet of the tab bar and the search palette of the sidebar.
    'admin-more': { role: 'admin', device: 'mobile', path: '/notes', stubs: BASE, actions: ['#more-btn'] },
    'admin-search': { role: 'admin', path: '/notes', stubs: BASE, actions: ['.nav-sidebar__search'] },
    // What a person types into the search: pages first, then what the server found.
    'admin-search-results': { role: 'admin', path: '/notes', stubs: BASE, actions: ['.nav-sidebar__search', { fill: '#search-input', value: 'matrix' }] },
    // The parts of the sidebar a press changes: its width, the account menu, the dialogs behind it.
    'admin-collapsed': { role: 'admin', path: '/notes', stubs: BASE, actions: ['.nav-sidebar__toggle'] },
    'admin-account-menu': { role: 'admin', path: '/notes', stubs: BASE, actions: ['.nav-sidebar__account-trigger'] },
    'admin-shortcuts': { role: 'admin', path: '/notes', stubs: BASE, actions: ['.nav-sidebar__account-trigger', '.nav-account__help'] },
    'admin-update': { role: 'admin', path: '/notes', stubs: [VERSION, UPDATE, NO_REMINDERS] },
    'admin-changelog': { role: 'admin', path: '/notes', stubs: [VERSION, UPDATE, NO_REMINDERS], actions: ['.nav-sidebar__account-trigger', '.nav-sidebar__account-menu .nav-item--changelog'] },
    // Rights: read only in every module (no page button), and none in any (the navigation shrinks).
    'member-read': { role: 'member_read', path: '/notes', stubs: BASE },
    'member-none': { role: 'member_none', path: '/', stubs: BASE },
    // An address no route knows.
    'admin-unknown': { role: 'admin', path: '/golden-no-such-page', stubs: BASE },
    // The page's main read fails, its render() rejects: the router's error card with
    // the page's name and the way back to the overview.
    'admin-page-crash': {
      role: 'admin',
      path: '/notes',
      stubs: [...BASE, ['GET', '/api/v1/notes', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Notes\] Laden fehlgeschlagen: ApiError: Internal server error\.$/, /^\[Router\] Seiten-Render-Fehler: ApiError: Internal server error\.$/],
    },
    // The session check fails without a 401: the unreachable state, not the sign-in.
    'admin-session-unreachable': {
      role: 'admin',
      path: '/notes',
      stubs: [...BASE, ['GET', '/api/v1/auth/me', { error: 'Service unavailable.', code: 503 }, 503]],
    },
    // The connection drops once the page stood: the shell's offline banner.
    'admin-offline': { role: 'admin', path: '/notes', stubs: BASE, offline: true },
    // Signed out: the sign-in page through the router (its sheet, its title), and the
    // auth guard that sends a protected address there.
    'anonymous-login': { role: 'anonymous', path: '/login', stubs: BASE },
    'anonymous-guard': { role: 'anonymous', path: '/notes', stubs: BASE },
    'anonymous-login-mobile': { role: 'anonymous', device: 'mobile', path: '/login', stubs: BASE },
  },
};
