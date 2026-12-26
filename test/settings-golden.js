/**
 * Module: the settings sheets of the page golden master (test/page-golden/settings*.js)
 * Purpose: every sheet of SETTINGS_LEAVES (public/settings/registry.ts, the list
 *          test/document-guards-harness.js derives SETTINGS_ROUTES from) is a page file of
 *          its own, `settings-<leaf id>.js`, beside `settings.js` for the overview at
 *          /settings. Phase 4 R1/R2 cut the settings frame and every sheet; each cut keeps
 *          the masters of the sheets it touches. The router draws every sheet through the one
 *          page module pages/settings/index.ts, which reads the sheet from the address: a
 *          state therefore carries the sheet's path (`path`, test/test-page-golden.js), and
 *          this module adds it to every state of a sheet. The golden server serves the
 *          built app, where the module is /pages/settings/index.js (SETTINGS_MODULE).
 *
 * WHAT A SHEET DRAWS. The settings frame (title, the sidebar with every sheet the role
 * sees, the jump list) and the sections of the sheet, each from its own module under
 * public/settings/pages/. A section that rejects is replaced by the frame's retry card
 * (shell.js renderSheetSection), so a stubbed failure of a section's main read shows in
 * the master either way. A member who opens a sheet only admins see is sent to the
 * account sheet: the page replaces the address and asks the router to navigate, which the
 * harness does not do (`window.yuvomi` is a mute stand-in), so that state records an empty
 * page - the refusal itself is what it pins.
 *
 * No state writes: a switch of a settings section saves as soon as it changes, and a
 * write would leak into every later state of the run. Only openers are clicked (dialogs,
 * disclosures, panels, tabs).
 * Dependencies: none
 */

/** The page module the router draws every settings address with (public/router.ts ROUTES). */
export const SETTINGS_MODULE = '/pages/settings/index.js';
/** The page sheet the router loads for the settings (route module `settings`). */
export const SETTINGS_STYLE = '/styles/settings.css';

/**
 * A sheet's spec: the settings page at `path`, every state at that address unless it names
 * its own.
 * @param {string} path the sheet's address, as SETTINGS_LEAVES names it
 * @param {Record<string, import('./page-golden-pages.js').State>} states
 * @param {Array<[string, string, unknown, number]>} [fixed] reads every state answers the
 *   same (test/settings-golden-stubs.js, FIXED READS); they go first, so a state's own stub
 *   of the same read wins (the harness keeps the last stub of a read)
 * @returns {import('./page-golden-pages.js').PageSpec}
 */
export function settingsSheet(path, states, fixed = []) {
  return {
    module: SETTINGS_MODULE,
    style: SETTINGS_STYLE,
    navModule: 'settings',
    states: Object.fromEntries(Object.entries(states).map(([name, state]) => [name, {
      path,
      ...state,
      ...(fixed.length > 0 ? { stubs: [...fixed, ...(state.stubs ?? [])] } : {}),
    }])),
  };
}

/**
 * The three widths every sheet draws as the admin: desktop, phone, and the tablet between
 * them (#3274).
 * @returns {Record<string, import('./page-golden-pages.js').State>}
 */
export function widths() {
  return {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    'admin-tablet': { role: 'admin', device: 'tablet' },
  };
}

/**
 * A stubbed failure of one read, as the server answers an unexpected error.
 * @param {string} path the API path below /api/v1
 * @returns {Array<[string, string, unknown, number]>}
 */
export function failing(path) {
  return [['GET', `/api/v1${path}`, { error: 'Internal server error.', code: 500 }, 500]];
}

/**
 * A stubbed answer of one read.
 * @param {string} path the API path below /api/v1
 * @param {unknown} body
 * @returns {Array<[string, string, unknown, number]>}
 */
export function answering(path, body) {
  return [['GET', `/api/v1${path}`, body, 200]];
}

/**
 * The console line of a section that rejected: the frame logs it and draws its retry card
 * (shell.js renderSheetSection). A state with a stubbed failure names the sections it fails.
 * @param {...string} sections the section ids of SETTINGS_SECTIONS
 * @returns {RegExp[]}
 */
export function renderFailed(...sections) {
  return sections.map((id) => new RegExp(`^\\[Settings\\] Failed to render ${id}: ApiError: Internal server error\\.$`));
}
